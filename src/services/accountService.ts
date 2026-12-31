import { getRealtimeBaseUrl, isRealtimeConfigured } from '../config/realtime';
import { isPirateTitleCode, type PirateTitleCode } from '../games/elo';
import { isGameType, type GameType } from '../games/gameTypes';
import { getNativeFcmPushToken } from '../utils/notifications';
import {
  isSpecialRuleId,
  isValidAvatarId,
  type AuthConfigResponse,
  type AuthMeResponse,
  type AuthSessionResponse,
  type AuthUserSummary,
  type AvatarId,
  type CreatorBeerLedgerResponse,
  type CreatorBeerTriggerResponse,
  type FriendActionResponse,
  type FriendsListResponse,
  type LeaderboardResponse,
  type OfflineMatchStatsRequest,
  type PlayerProfileResponse,
  type RoomInviteFriendResponse,
} from './accountProtocol';

const ACCOUNT_TOKEN_STORAGE_KEY = 'biscahub_account_token_v1';
const ACCOUNT_USER_STORAGE_KEY = 'biscahub_account_user_v1';
const OAUTH_NONCE_STORAGE_KEY = 'biscahub_oauth_nonce_v1';

export class AccountApiError extends Error {
  readonly code: string;
  readonly httpStatus: number;
  readonly nextAllowedAt?: number;

  constructor(code: string, message: string, httpStatus: number, nextAllowedAt?: number) {
    super(message);
    this.name = 'AccountApiError';
    this.code = code;
    this.httpStatus = httpStatus;
    this.nextAllowedAt = nextAllowedAt;
  }
}

interface NativeBiscaUpdaterAuthBridge {
  signInWithGoogle?: (opts: { serverClientId: string }) => Promise<{
    idToken?: string;
    cancelled?: boolean;
  }>;
  signOutGoogle?: () => Promise<{ ok?: boolean }>;
}

function getNativeUpdaterBridge(): NativeBiscaUpdaterAuthBridge | null {
  if (typeof window === 'undefined') return null;
  try {
    const cap = (
      window as unknown as {
        Capacitor?: {
          isNativePlatform?: () => boolean;
          Plugins?: { BiscaUpdater?: NativeBiscaUpdaterAuthBridge };
        };
      }
    ).Capacitor;
    if (!cap?.isNativePlatform?.()) return null;
    return cap.Plugins?.BiscaUpdater ?? null;
  } catch {
    return null;
  }
}

export function isNativeAndroidGoogleSignInAvailable(): boolean {
  const bridge = getNativeUpdaterBridge();
  return Boolean(bridge && typeof bridge.signInWithGoogle === 'function');
}

export async function signInWithNativeAndroidGoogle(
  serverClientId: string
): Promise<{ idToken?: string; cancelled?: boolean }> {
  const bridge = getNativeUpdaterBridge();
  if (!bridge?.signInWithGoogle) {
    throw new AccountApiError(
      'NATIVE_UNAVAILABLE',
      'Accesso Google nativo non disponibile su questa versione dell’app. Aggiorna l’app BiscaHub.',
      0
    );
  }
  try {
    return await bridge.signInWithGoogle({ serverClientId });
  } catch (err: unknown) {
    const msg =
      err instanceof Error && err.message
        ? err.message
        : 'Accesso Google annullato o non riuscito su questo dispositivo.';
    throw new AccountApiError('NATIVE_GOOGLE_ERROR', msg, 0);
  }
}

export async function signOutNativeAndroidGoogle(): Promise<void> {
  const bridge = getNativeUpdaterBridge();
  if (!bridge?.signOutGoogle) return;
  try {
    await bridge.signOutGoogle();
  } catch {
    // Best-effort clear of native Android credential state
  }
}

export function getStoredAccountToken(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(ACCOUNT_TOKEN_STORAGE_KEY);
    const trimmed = raw?.trim() ?? '';
    return trimmed.length >= 16 ? trimmed : null;
  } catch {
    return null;
  }
}

function sanitizeCachedUser(raw: unknown): AuthUserSummary | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.id !== 'string' || !obj.id.trim()) return null;
  const nickname =
    typeof obj.nickname === 'string' && obj.nickname.trim().length > 0 ? obj.nickname.trim() : null;
  const specialRules = Array.isArray(obj.specialRules)
    ? obj.specialRules.filter(isSpecialRuleId)
    : [];
  let titlesByGame: Partial<Record<GameType, PirateTitleCode>> | undefined;
  if (obj.titlesByGame && typeof obj.titlesByGame === 'object' && !Array.isArray(obj.titlesByGame)) {
    const cleanMap: Partial<Record<GameType, PirateTitleCode>> = {};
    for (const [k, v] of Object.entries(obj.titlesByGame as Record<string, unknown>)) {
      if (isGameType(k) && isPirateTitleCode(v)) {
        cleanMap[k] = v;
      }
    }
    if (Object.keys(cleanMap).length > 0) {
      titlesByGame = cleanMap;
    }
  }
  return {
    id: obj.id,
    nickname,
    nicknameChangedAt: typeof obj.nicknameChangedAt === 'number' ? obj.nicknameChangedAt : null,
    nextNicknameChangeAt:
      typeof obj.nextNicknameChangeAt === 'number' ? obj.nextNicknameChangeAt : null,
    needsNickname: Boolean(obj.needsNickname ?? !nickname),
    specialRules,
    ...(isValidAvatarId(obj.avatarId) ? { avatarId: obj.avatarId } : {}),
    ...(typeof obj.avatarChangesRemaining24h === 'number'
      ? { avatarChangesRemaining24h: obj.avatarChangesRemaining24h }
      : {}),
    ...(typeof obj.nextAvatarChangeAt === 'number'
      ? { nextAvatarChangeAt: obj.nextAvatarChangeAt }
      : {}),
    ...(obj.isCreator === true ? { isCreator: true } : {}),
    ...(isPirateTitleCode(obj.titleCode) ? { titleCode: obj.titleCode } : {}),
    ...(titlesByGame ? { titlesByGame } : {}),
    createdAt: typeof obj.createdAt === 'number' ? obj.createdAt : Date.now(),
  };
}

export function getStoredAccountUser(): AuthUserSummary | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(ACCOUNT_USER_STORAGE_KEY);
    if (!raw) return null;
    return sanitizeCachedUser(JSON.parse(raw));
  } catch {
    return null;
  }
}

export function saveAccountSession(token: string, user: AuthUserSummary): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(ACCOUNT_TOKEN_STORAGE_KEY, token);
    window.localStorage.setItem(ACCOUNT_USER_STORAGE_KEY, JSON.stringify(user));
  } catch {
    // Ignore storage quota or private-mode errors
  }
}

export function saveCachedAccountUser(user: AuthUserSummary): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(ACCOUNT_USER_STORAGE_KEY, JSON.stringify(user));
  } catch {
    // Ignore storage quota or private-mode errors
  }
}

export function clearStoredAccountSession(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(ACCOUNT_TOKEN_STORAGE_KEY);
    window.localStorage.removeItem(ACCOUNT_USER_STORAGE_KEY);
  } catch {
    // Ignore storage errors
  }
}

export function extractAuthCallbackHash(
  rawHash: string
): { code?: string; nonce?: string; error?: string } | null {
  if (!rawHash) return null;
  const trimmed = rawHash.startsWith('#') ? rawHash.slice(1) : rawHash;
  if (!trimmed.includes('auth_code=') && !trimmed.includes('auth_error=')) {
    return null;
  }
  const params = new URLSearchParams(trimmed);
  const code = params.get('auth_code')?.trim();
  const nonce = params.get('auth_nonce')?.trim() || undefined;
  const error = params.get('auth_error')?.trim();
  if (code) return { code, ...(nonce ? { nonce } : {}) };
  if (error) return { error };
  return null;
}

export function createAndStoreOAuthClientNonce(): string {
  const bytes = new Uint8Array(16);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  const nonce = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  if (typeof window !== 'undefined') {
    try {
      window.sessionStorage.setItem(OAUTH_NONCE_STORAGE_KEY, nonce);
    } catch {
      // Ignore private-mode storage failures
    }
  }
  return nonce;
}

export function consumeAndVerifyOAuthClientNonce(returnedNonce: string | undefined): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const expected = window.sessionStorage.getItem(OAUTH_NONCE_STORAGE_KEY);
    window.sessionStorage.removeItem(OAUTH_NONCE_STORAGE_KEY);
    return Boolean(expected && returnedNonce && expected === returnedNonce);
  } catch {
    return false;
  }
}

export function buildGoogleRedirectFallbackUrl(returnTo: string, nonce?: string): string | null {
  if (!isRealtimeConfigured()) return null;
  const baseUrl = getRealtimeBaseUrl();
  const nonceParam = nonce ? `&nonce=${encodeURIComponent(nonce)}` : '';
  return `${baseUrl}/api/auth/google/start?returnTo=${encodeURIComponent(returnTo)}${nonceParam}`;
}

async function accountFetchJson<T>(
  path: string,
  init: RequestInit = {},
  options: { token?: string | null; timeoutMs?: number } = {}
): Promise<T> {
  if (!isRealtimeConfigured()) {
    throw new AccountApiError(
      'NOT_CONFIGURED',
      'Server BiscaHub non configurato per gli account.',
      0
    );
  }
  const baseUrl = getRealtimeBaseUrl();
  const token = options.token !== undefined ? options.token : getStoredAccountToken();
  const timeoutMs = options.timeoutMs ?? 10_000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const headers: Record<string, string> = {
      ...(init.headers as Record<string, string> | undefined),
    };
    if (token) {
      headers['X-Account-Token'] = token;
    }
    const response = await fetch(`${baseUrl}${path}`, {
      ...init,
      headers,
      signal: controller.signal,
    });
    let payload: unknown = null;
    try {
      payload = await response.json();
    } catch {
      payload = null;
    }
    if (!response.ok) {
      const errObj = (payload && typeof payload === 'object' ? payload : {}) as {
        code?: string;
        message?: string;
        nextAllowedAt?: number;
      };
      throw new AccountApiError(
        errObj.code || 'HTTP_ERROR',
        errObj.message || 'Errore di comunicazione con il server.',
        response.status,
        typeof errObj.nextAllowedAt === 'number' ? errObj.nextAllowedAt : undefined
      );
    }
    return payload as T;
  } catch (err) {
    if (err instanceof AccountApiError) {
      throw err;
    }
    throw new AccountApiError(
      'NETWORK_ERROR',
      'Impossibile raggiungere il server. Controlla la connessione e riprova.',
      0
    );
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchAuthConfig(): Promise<AuthConfigResponse> {
  return accountFetchJson<AuthConfigResponse>(
    '/api/auth/config',
    { method: 'GET' },
    { token: null, timeoutMs: 8_000 }
  );
}

export async function loginWithGoogleIdToken(idToken: string): Promise<AuthSessionResponse> {
  return accountFetchJson<AuthSessionResponse>(
    '/api/auth/google/token',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ idToken }),
    },
    { token: null }
  );
}

export async function exchangeAuthCode(code: string): Promise<AuthSessionResponse> {
  return accountFetchJson<AuthSessionResponse>(
    '/api/auth/exchange',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code }),
    },
    { token: null }
  );
}

export async function fetchCurrentAccount(
  tokenOverride?: string | null
): Promise<AuthMeResponse> {
  const token = tokenOverride !== undefined ? tokenOverride : getStoredAccountToken();
  if (!token) {
    return { authenticated: false, user: null };
  }
  return accountFetchJson<AuthMeResponse>('/api/me', { method: 'GET' }, { token, timeoutMs: 8_000 });
}

export async function updateAccountNickname(nickname: string): Promise<AuthUserSummary> {
  const res = await accountFetchJson<{ user: AuthUserSummary }>('/api/me/nickname', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ nickname }),
  });
  return res.user;
}

export async function updateAccountAvatar(avatarId: AvatarId | null): Promise<AuthUserSummary> {
  const res = await accountFetchJson<{ user: AuthUserSummary }>('/api/me/avatar', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ avatarId }),
  });
  return res.user;
}

export async function registerAccountPushToken(token: string): Promise<boolean> {
  const clean = token.trim();
  const accountToken = getStoredAccountToken();
  if (!clean || !accountToken) return false;
  try {
    await accountFetchJson<{ ok: boolean }>(
      '/api/me/push-token',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: clean }),
      },
      { token: accountToken, timeoutMs: 8_000 }
    );
    return true;
  } catch {
    return false;
  }
}

export async function unregisterAccountPushToken(token?: string): Promise<void> {
  const accountToken = getStoredAccountToken();
  if (!accountToken) return;
  try {
    await accountFetchJson<{ ok: boolean }>(
      '/api/me/push-token',
      {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(token ? { token } : {}),
      },
      { token: accountToken, timeoutMs: 6_000 }
    );
  } catch {
    // Best-effort cleanup
  }
}

export async function triggerCreatorBeer(
  creatorUserId: string,
  guestName?: string | null
): Promise<CreatorBeerTriggerResponse> {
  const trimmedGuest = typeof guestName === 'string' ? guestName.trim() : '';
  return accountFetchJson<CreatorBeerTriggerResponse>(
    `/api/profile/${encodeURIComponent(creatorUserId)}/creator-beer`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(trimmedGuest ? { guestName: trimmedGuest } : {}),
    },
    { timeoutMs: 8_000 }
  );
}

export async function fetchCreatorBeerLedger(
  creatorUserId: string
): Promise<CreatorBeerLedgerResponse> {
  const token = getStoredAccountToken();
  if (!token) {
    throw new AccountApiError('UNAUTHORIZED', 'Accesso richiesto.', 401);
  }
  return accountFetchJson<CreatorBeerLedgerResponse>(
    `/api/profile/${encodeURIComponent(creatorUserId)}/beer-ledger`,
    { method: 'GET' },
    { token, timeoutMs: 8_000 }
  );
}

export async function decrementCreatorBeerLedger(
  creatorUserId: string,
  actorKey: string
): Promise<CreatorBeerLedgerResponse> {
  const token = getStoredAccountToken();
  if (!token) {
    throw new AccountApiError('UNAUTHORIZED', 'Accesso richiesto.', 401);
  }
  return accountFetchJson<CreatorBeerLedgerResponse>(
    `/api/profile/${encodeURIComponent(creatorUserId)}/beer-ledger/decrement`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ actorKey }),
    },
    { token, timeoutMs: 8_000 }
  );
}

export async function logoutAccount(): Promise<void> {
  const token = getStoredAccountToken();
  if (token) {
    try {
      const deviceToken = await getNativeFcmPushToken();
      if (deviceToken) {
        await unregisterAccountPushToken(deviceToken);
      }
    } catch {
      // Ignore push cleanup error
    }
    try {
      await accountFetchJson<{ ok: boolean }>('/api/auth/logout', { method: 'POST' }, { token });
    } catch {
      // Clear local session even if server is unreachable
    }
  }
  clearStoredAccountSession();
  await signOutNativeAndroidGoogle();
}

export async function deleteCurrentAccount(): Promise<void> {
  await accountFetchJson<{ deleted: boolean }>('/api/me', { method: 'DELETE' });
  clearStoredAccountSession();
  await signOutNativeAndroidGoogle();
}

export async function fetchPlayerProfile(userId: string): Promise<PlayerProfileResponse> {
  return accountFetchJson<PlayerProfileResponse>(
    `/api/profile/${encodeURIComponent(userId)}`,
    { method: 'GET' }
  );
}

export async function fetchLeaderboard(params: {
  gameType: GameType;
  sortBy?: string;
  sortDir?: 'asc' | 'desc';
  limit?: number;
}): Promise<LeaderboardResponse> {
  const search = new URLSearchParams();
  search.set('game', params.gameType);
  if (params.sortBy) search.set('sortBy', params.sortBy);
  if (params.sortDir) search.set('sortDir', params.sortDir);
  if (typeof params.limit === 'number') search.set('limit', String(params.limit));
  return accountFetchJson<LeaderboardResponse>(`/api/leaderboard?${search.toString()}`, {
    method: 'GET',
  });
}

export async function submitOfflineMatchStats(
  payload: OfflineMatchStatsRequest
): Promise<boolean> {
  const token = getStoredAccountToken();
  if (!token) return false;
  try {
    await accountFetchJson<{ ok: boolean }>(
      '/api/stats/offline',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      },
      { token, timeoutMs: 8_000 }
    );
    return true;
  } catch {
    return false;
  }
}

export async function fetchFriendsList(): Promise<FriendsListResponse> {
  const token = getStoredAccountToken();
  if (!token) {
    return { friends: [], incomingRequests: [], outgoingRequests: [] };
  }
  return accountFetchJson<FriendsListResponse>(
    '/api/friends',
    { method: 'GET' },
    { token, timeoutMs: 8_000 }
  );
}

export async function sendFriendRequest(targetUserId: string): Promise<FriendActionResponse> {
  return accountFetchJson<FriendActionResponse>('/api/friends/request', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ targetUserId }),
  });
}

export async function respondFriendRequest(
  requesterId: string,
  action: 'accept' | 'decline'
): Promise<FriendActionResponse> {
  return accountFetchJson<FriendActionResponse>('/api/friends/respond', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ requesterId, action }),
  });
}

export async function removeFriend(targetUserId: string): Promise<FriendActionResponse> {
  return accountFetchJson<FriendActionResponse>(
    `/api/friends/${encodeURIComponent(targetUserId)}`,
    { method: 'DELETE' }
  );
}

export async function inviteFriendToRoom(
  targetUserId: string,
  roomCode: string
): Promise<RoomInviteFriendResponse> {
  return accountFetchJson<RoomInviteFriendResponse>('/api/friends/invite', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ targetUserId, roomCode }),
  });
}

export async function sendAccountPresence(
  status: 'online' | 'offline',
  opts?: { keepalive?: boolean }
): Promise<void> {
  if (!isRealtimeConfigured()) return;
  const token = getStoredAccountToken();
  if (!token) return;
  try {
    await fetch(`${getRealtimeBaseUrl()}/api/me/presence`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Account-Token': token,
      },
      body: JSON.stringify({ status }),
      keepalive: Boolean(opts?.keepalive),
    });
  } catch {
    // Presence heartbeat is strictly best-effort and must never interrupt gameplay
  }
}

