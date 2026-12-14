import React, { useEffect, useRef, useState } from 'react';
import { ShieldCheck, X } from 'lucide-react';
import {
  buildGoogleRedirectFallbackUrl,
  createAndStoreOAuthClientNonce,
} from '../services/accountService';

interface GoogleIdentityCredentialResponse {
  credential?: string;
}

interface GoogleAccountsIdApi {
  initialize: (config: {
    client_id: string;
    callback: (response: GoogleIdentityCredentialResponse) => void;
    ux_mode?: 'popup' | 'redirect';
    auto_select?: boolean;
    cancel_on_tap_outside?: boolean;
  }) => void;
  renderButton: (
    parent: HTMLElement,
    options: {
      theme?: 'outline' | 'filled_blue' | 'filled_black';
      size?: 'large' | 'medium' | 'small';
      text?: 'signin_with' | 'signup_with' | 'continue_with' | 'signin';
      shape?: 'rectangular' | 'pill' | 'circle' | 'square';
      locale?: string;
      width?: number;
    }
  ) => void;
}

declare global {
  interface Window {
    google?: {
      accounts?: {
        id?: GoogleAccountsIdApi;
      };
    };
  }
}

let gsiScriptPromise: Promise<void> | null = null;

function loadGoogleIdentityScript(): Promise<void> {
  if (typeof window === 'undefined') {
    return Promise.reject(new Error('Window unavailable'));
  }
  if (window.google?.accounts?.id) {
    return Promise.resolve();
  }
  if (gsiScriptPromise) {
    return gsiScriptPromise;
  }
  gsiScriptPromise = new Promise<void>((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>(
      'script[src^="https://accounts.google.com/gsi/client"]'
    );
    if (existing) {
      existing.addEventListener('load', () => resolve(), { once: true });
      existing.addEventListener('error', () => {
        gsiScriptPromise = null;
        reject(new Error('Impossibile caricare Google Sign-In.'));
      }, { once: true });
      return;
    }
    const script = document.createElement('script');
    script.src = 'https://accounts.google.com/gsi/client';
    script.async = true;
    script.defer = true;
    script.onload = () => resolve();
    script.onerror = () => {
      gsiScriptPromise = null;
      reject(new Error('Impossibile caricare Google Sign-In.'));
    };
    document.head.appendChild(script);
  });
  return gsiScriptPromise;
}

export interface GoogleSignInModalProps {
  isOpen: boolean;
  googleClientId: string | null;
  busy: boolean;
  error: string | null;
  onIdToken: (idToken: string) => Promise<boolean>;
  onClose: () => void;
}

export const GoogleSignInModal: React.FC<GoogleSignInModalProps> = ({
  isOpen,
  googleClientId,
  busy,
  error,
  onIdToken,
  onClose,
}) => {
  const buttonContainerRef = useRef<HTMLDivElement | null>(null);
  const onIdTokenRef = useRef(onIdToken);
  onIdTokenRef.current = onIdToken;
  const [scriptState, setScriptState] = useState<'loading' | 'ready' | 'failed'>('loading');

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, busy, onClose]);

  useEffect(() => {
    if (!isOpen || !googleClientId) return;
    let cancelled = false;
    setScriptState('loading');

    void loadGoogleIdentityScript()
      .then(() => {
        if (cancelled) return;
        const gsi = window.google?.accounts?.id;
        const container = buttonContainerRef.current;
        if (!gsi || !container) {
          setScriptState('failed');
          return;
        }
        container.innerHTML = '';
        gsi.initialize({
          client_id: googleClientId,
          ux_mode: 'popup',
          auto_select: false,
          cancel_on_tap_outside: true,
          callback: (resp) => {
            if (resp?.credential) {
              void onIdTokenRef.current(resp.credential);
            }
          },
        });
        gsi.renderButton(container, {
          theme: 'filled_black',
          size: 'large',
          text: 'continue_with',
          shape: 'pill',
          locale: 'it',
          width: 280,
        });
        setScriptState('ready');
      })
      .catch(() => {
        if (!cancelled) setScriptState('failed');
      });

    return () => {
      cancelled = true;
    };
  }, [isOpen, googleClientId]);

  if (!isOpen) return null;

  const handleStartFallbackRedirect = () => {
    if (typeof window === 'undefined') return;
    const nonce = createAndStoreOAuthClientNonce();
    const targetUrl = buildGoogleRedirectFallbackUrl(
      `${window.location.origin}${window.location.pathname}`,
      nonce
    );
    if (targetUrl) {
      window.location.assign(targetUrl);
    }
  };

  const canUseFallbackRedirect = Boolean(
    typeof window !== 'undefined' &&
      buildGoogleRedirectFallbackUrl(`${window.location.origin}${window.location.pathname}`)
  );

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 animate-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="google-signin-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget && !busy) onClose();
      }}
    >
      <div className="w-full max-w-sm rounded-xl bg-[#19120d] border border-[#d4a74a]/45 shadow-2xl p-5 sm:p-6 text-[#f5ecd8] space-y-4 animate-modal-panel">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2
              id="google-signin-modal-title"
              className="font-display text-xl font-bold text-[#fdf8ec]"
            >
              Accedi a BiscaHub
            </h2>
            <p className="text-xs text-[#cbbba0] mt-1">
              Salva il tuo profilo, il nickname verificato e scala la classifica ELO.
            </p>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            aria-label="Chiudi accesso"
            className="p-1.5 rounded-lg text-[#cbbba0] hover:text-white hover:bg-white/10 disabled:opacity-40 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex flex-col items-center justify-center min-h-[54px] py-1">
          <div
            ref={buttonContainerRef}
            className={`flex items-center justify-center ${
              busy ? 'opacity-50 pointer-events-none' : ''
            }`}
          />
          {scriptState === 'loading' && (
            <p className="text-xs text-[#cbbba0]">Caricamento accesso Google...</p>
          )}
          {scriptState === 'failed' && (
            <div className="text-center space-y-2.5">
              <p className="text-xs text-[#fca5a5]">
                Il pulsante Google è stato bloccato dal browser o da un ad-blocker.
              </p>
              {canUseFallbackRedirect && (
                <button
                  type="button"
                  onClick={handleStartFallbackRedirect}
                  className="inline-flex items-center justify-center px-4 py-2.5 rounded-lg bg-[#d4a74a] text-[#140e09] text-xs font-semibold hover:bg-[#e5b95f] transition-colors cursor-pointer"
                >
                  Continua con accesso alternativo
                </button>
              )}
            </div>
          )}
        </div>

        {busy && (
          <p className="text-center text-xs text-[#e7c97f] font-medium">
            Verifica account in corso...
          </p>
        )}

        {error && (
          <div
            role="alert"
            className="rounded-lg bg-[#2a1212] border border-[#f87171]/40 px-3 py-2 text-xs text-[#fca5a5]"
          >
            {error}
          </div>
        )}

        <div className="rounded-lg bg-[#110c09] border border-white/10 px-3 py-2.5 flex items-start gap-2 text-[11px] text-[#b4a489] leading-relaxed">
          <ShieldCheck className="w-4 h-4 text-[#d4a74a] shrink-0 mt-0.5" />
          <span>
            Privacy garantita: usiamo solo l’identificativo tecnico di Google. Il tuo nome reale e la tua email non vengono mai salvati né mostrati.
          </span>
        </div>
      </div>
    </div>
  );
};
