import { useCallback, useEffect, useRef, useState } from 'react';
import type { AuthConfigResponse, AuthUserSummary, AvatarId } from '../services/accountProtocol';
import {
  AccountApiError,
  clearStoredAccountSession,
  consumeAndVerifyOAuthClientNonce,
  deleteCurrentAccount,
  exchangeAuthCode,
  extractAuthCallbackHash,
  fetchAuthConfig,
  fetchCurrentAccount,
  getStoredAccountToken,
  getStoredAccountUser,
  isNativeAndroidGoogleSignInAvailable,
  loginWithGoogleIdToken,
  logoutAccount,
  saveAccountSession,
  saveCachedAccountUser,
  signInWithNativeAndroidGoogle,
  updateAccountAvatar,
  updateAccountNickname,
} from '../services/accountService';

export interface UseAccountAuthReturn {
  authConfig: AuthConfigResponse | null;
  user: AuthUserSummary | null;
  isLoggedIn: boolean;
  initializing: boolean;
  busy: boolean;
  error: string | null;
  webSignInModalOpen: boolean;
  clearError: () => void;
  closeWebSignInModal: () => void;
  startSignIn: () => Promise<void>;
  completeGoogleIdTokenLogin: (idToken: string) => Promise<boolean>;
  saveNickname: (nickname: string) => Promise<{ ok: true; user: AuthUserSummary } | { ok: false; message: string }>;
  saveAvatar: (avatarId: AvatarId | null) => Promise<{ ok: true; user: AuthUserSummary } | { ok: false; message: string }>;
  logout: () => Promise<void>;
  deleteAccount: () => Promise<{ ok: true } | { ok: false; message: string }>;
  refreshAccount: () => Promise<void>;
}

export function useAccountAuth(): UseAccountAuthReturn {
  const [authConfig, setAuthConfig] = useState<AuthConfigResponse | null>(null);
  const [user, setUser] = useState<AuthUserSummary | null>(() => {
    const token = getStoredAccountToken();
    return token ? getStoredAccountUser() : null;
  });
  const [initializing, setInitializing] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [webSignInModalOpen, setWebSignInModalOpen] = useState(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const refreshAccount = useCallback(async () => {
    const token = getStoredAccountToken();
    if (!token) {
      if (mountedRef.current) setUser(null);
      return;
    }
    try {
      const me = await fetchCurrentAccount(token);
      if (!mountedRef.current) return;
      if (me.authenticated && me.user) {
        saveCachedAccountUser(me.user);
        setUser(me.user);
      } else {
        clearStoredAccountSession();
        setUser(null);
      }
    } catch {
      // Keep cached user while offline so offline play & special rules still work
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    const init = async () => {
      try {
        // 1. Check web redirect fallback hash (#auth_code=... / #auth_error=...)
        const hashPayload =
          typeof window !== 'undefined' ? extractAuthCallbackHash(window.location.hash) : null;
        if (hashPayload && typeof window !== 'undefined') {
          try {
            const cleanUrl = `${window.location.pathname}${window.location.search}`;
            window.history.replaceState(null, '', cleanUrl);
          } catch {
            // Ignore history restrictions
          }
          if (hashPayload.code) {
            if (!consumeAndVerifyOAuthClientNonce(hashPayload.nonce)) {
              if (!cancelled) {
                setError('Sessione di accesso non valida o scaduta. Riprova ad accedere.');
              }
            } else {
              try {
                const session = await exchangeAuthCode(hashPayload.code);
                if (!cancelled) {
                  saveAccountSession(session.sessionToken, session.user);
                  setUser(session.user);
                  setError(null);
                }
              } catch (err) {
                if (!cancelled && err instanceof AccountApiError) {
                  setError(err.message);
                }
              }
            }
          } else if (hashPayload.error && hashPayload.error !== 'cancelled' && !cancelled) {
            setError('Accesso con Google non riuscito. Riprova.');
          }
        }

        // 2. Load public auth config (non-blocking) & refresh active session in parallel
        const [cfgResult] = await Promise.allSettled([
          fetchAuthConfig(),
          hashPayload?.code ? Promise.resolve() : refreshAccount(),
        ]);
        if (!cancelled && cfgResult.status === 'fulfilled') {
          setAuthConfig(cfgResult.value);
        }
      } finally {
        if (!cancelled) {
          setInitializing(false);
        }
      }
    };
    void init();
    return () => {
      cancelled = true;
    };
  }, [refreshAccount]);

  const completeGoogleIdTokenLogin = useCallback(async (idToken: string): Promise<boolean> => {
    setBusy(true);
    setError(null);
    try {
      const session = await loginWithGoogleIdToken(idToken);
      if (!mountedRef.current) return false;
      saveAccountSession(session.sessionToken, session.user);
      setUser(session.user);
      setWebSignInModalOpen(false);
      return true;
    } catch (err) {
      if (mountedRef.current) {
        setError(
          err instanceof AccountApiError
            ? err.message
            : 'Impossibile completare l’accesso con Google. Riprova.'
        );
      }
      return false;
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  }, []);

  const startSignIn = useCallback(async () => {
    setError(null);
    let cfg = authConfig;
    if (!cfg) {
      setBusy(true);
      try {
        cfg = await fetchAuthConfig();
        if (mountedRef.current) setAuthConfig(cfg);
      } catch (err) {
        if (mountedRef.current) {
          setBusy(false);
          setError(
            err instanceof AccountApiError
              ? err.message
              : 'Impossibile contattare il server di accesso. Controlla la connessione.'
          );
        }
        return;
      }
      if (mountedRef.current) setBusy(false);
    }

    if (!cfg?.enabled || !cfg.googleClientId) {
      setError('Accesso con Google temporaneamente non disponibile.');
      return;
    }

    // Native Android APK: open Android Credential Manager bottom sheet directly over BiscaHub (zero browser!)
    if (isNativeAndroidGoogleSignInAvailable()) {
      setBusy(true);
      try {
        const res = await signInWithNativeAndroidGoogle(cfg.googleClientId);
        if (!mountedRef.current) return;
        if (res.cancelled) {
          setBusy(false);
          return;
        }
        if (!res.idToken) {
          setBusy(false);
          setError('Token Google non ricevuto dal dispositivo. Riprova.');
          return;
        }
        const session = await loginWithGoogleIdToken(res.idToken);
        if (!mountedRef.current) return;
        saveAccountSession(session.sessionToken, session.user);
        setUser(session.user);
      } catch (err) {
        if (mountedRef.current) {
          setError(
            err instanceof AccountApiError
              ? err.message
              : 'Accesso Google non riuscito. Riprova.'
          );
        }
      } finally {
        if (mountedRef.current) setBusy(false);
      }
      return;
    }

    // Web / PWA: open in-page Google Identity Services popup modal (never leaves the app!)
    setWebSignInModalOpen(true);
  }, [authConfig]);

  const saveNickname = useCallback(
    async (
      nickname: string
    ): Promise<{ ok: true; user: AuthUserSummary } | { ok: false; message: string }> => {
      setBusy(true);
      setError(null);
      try {
        const updated = await updateAccountNickname(nickname);
        if (mountedRef.current) {
          saveCachedAccountUser(updated);
          setUser(updated);
          void fetchAuthConfig()
            .then((fresh) => {
              if (mountedRef.current) setAuthConfig(fresh);
            })
            .catch(() => {});
        }
        return { ok: true, user: updated };
      } catch (err) {
        const message =
          err instanceof AccountApiError
            ? err.message
            : 'Impossibile salvare il nickname. Riprova.';
        return { ok: false, message };
      } finally {
        if (mountedRef.current) setBusy(false);
      }
    },
    []
  );

  const saveAvatar = useCallback(
    async (
      avatarId: AvatarId | null
    ): Promise<{ ok: true; user: AuthUserSummary } | { ok: false; message: string }> => {
      setBusy(true);
      setError(null);
      try {
        const updated = await updateAccountAvatar(avatarId);
        if (mountedRef.current) {
          saveCachedAccountUser(updated);
          setUser(updated);
        }
        return { ok: true, user: updated };
      } catch (err) {
        const message =
          err instanceof AccountApiError
            ? err.message
            : 'Impossibile salvare l’avatar. Riprova.';
        return { ok: false, message };
      } finally {
        if (mountedRef.current) setBusy(false);
      }
    },
    []
  );

  const logout = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      await logoutAccount();
      if (mountedRef.current) {
        setUser(null);
        setWebSignInModalOpen(false);
      }
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  }, []);

  const deleteAccount = useCallback(async (): Promise<
    { ok: true } | { ok: false; message: string }
  > => {
    setBusy(true);
    setError(null);
    try {
      await deleteCurrentAccount();
      if (mountedRef.current) {
        setUser(null);
        setWebSignInModalOpen(false);
      }
      return { ok: true };
    } catch (err) {
      const message =
        err instanceof AccountApiError
          ? err.message
          : 'Impossibile eliminare l’account in questo momento. Riprova.';
      return { ok: false, message };
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  }, []);

  return {
    authConfig,
    user,
    isLoggedIn: Boolean(user),
    initializing,
    busy,
    error,
    webSignInModalOpen,
    clearError: () => setError(null),
    closeWebSignInModal: () => setWebSignInModalOpen(false),
    startSignIn,
    completeGoogleIdTokenLogin,
    saveNickname,
    saveAvatar,
    logout,
    deleteAccount,
    refreshAccount,
  };
}
