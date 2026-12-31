import { normalizeGameType } from '../../../src/games/gameTypes';
import type {
  AuthConfigResponse,
  AuthMeResponse,
  CreatorBeerTriggerResponse,
  FriendActionResponse,
  RoomInviteFriendResponse,
} from '../../../src/services/accountProtocol';
import { sendFcmDataPush } from '../fcm';
import { isValidFcmToken } from '../roomLogic';
import { isOriginAllowed, isValidRoomCode, MAX_HTTP_BODY_BYTES } from '../security';
import {
  areUsersFriends,
  consumeExchangeCode,
  createExchangeCode,
  createSession,
  decrementCreatorBeerLedgerEntry,
  deleteUserAccount,
  getCreatorBeerLedger,
  getCreatorUserIds,
  getLeaderboard,
  getPlayerProfile,
  getPublicCreatorIdentity,
  getPublicHomepageCrewIdentities,
  getPublicPerpetualIvanIdentity,
  getUserFriendsList,
  getUserPushTokens,
  recordCreatorBeerClick,
  registerUserPushToken,
  removeFriendship,
  removeInvalidUserPushTokens,
  resolveSessionUser,
  respondToFriendRequest,
  revokeSession,
  sendFriendRequest,
  setUserAvatar,
  setUserNickname,
  unregisterUserPushToken,
  updateUserPresence,
  upsertUserByGoogleSub,
} from './accountStore';
import { recordOfflineMatchStats, validateOfflineStatsRequest } from './statsStore';
import {
  buildGoogleOAuthAuthorizeUrl,
  buildReturnRedirectUrl,
  exchangeGoogleAuthCodeForIdToken,
  extractAccountBearerOrHeaderToken,
  isAllowedAuthReturnTo,
  sanitizeClientAuthNonce,
  sha256Hex,
  signOAuthState,
  verifyGoogleIdToken,
  verifyOAuthState,
} from './googleAuth';
import type { WorkerEnv } from '../BiscaRoomDO';

const HTTP_RATE_WINDOW_MS = 60_000;
const HTTP_RATE_MAX_BUCKETS = 1_000;
const ROOM_INVITE_COOLDOWN_MS = 60_000;
const httpRateBuckets = new Map<string, number[]>();
const roomInviteCooldowns = new Map<string, number>();

export function resetAccountHttpRateLimitsForTest(): void {
  httpRateBuckets.clear();
  roomInviteCooldowns.clear();
}

function getClientIp(request: Request): string {
  return (
    request.headers.get('CF-Connecting-IP')?.trim() ||
    request.headers.get('X-Forwarded-For')?.split(',')[0]?.trim() ||
    'unknown'
  );
}

function checkAccountHttpRateLimit(
  request: Request,
  bucket: 'auth_write' | 'profile_write' | 'public_read' | 'presence',
  maxPerMinute: number,
  nowMs: number
): boolean {
  const key = `${bucket}:${getClientIp(request)}`;
  const cutoff = nowMs - HTTP_RATE_WINDOW_MS;
  const recent = (httpRateBuckets.get(key) ?? []).filter((ts) => ts > cutoff);
  if (recent.length >= maxPerMinute) {
    httpRateBuckets.set(key, recent);
    return false;
  }
  recent.push(nowMs);
  httpRateBuckets.set(key, recent);
  if (httpRateBuckets.size > HTTP_RATE_MAX_BUCKETS) {
    for (const [k, list] of httpRateBuckets.entries()) {
      const kept = list.filter((ts) => ts > cutoff);
      if (kept.length === 0) httpRateBuckets.delete(k);
      else httpRateBuckets.set(k, kept);
    }
  }
  return true;
}

function jsonResponse(
  data: unknown,
  status: number,
  corsHeaders: Record<string, string>
): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...corsHeaders,
    },
  });
}

function jsonError(
  code: string,
  message: string,
  status: number,
  corsHeaders: Record<string, string>,
  extra?: Record<string, unknown>
): Response {
  return jsonResponse({ code, message, ...(extra ?? {}) }, status, corsHeaders);
}

async function readJsonObjectBody(
  request: Request
): Promise<{ ok: true; body: Record<string, unknown> } | { ok: false; status: number; code: string; message: string }> {
  const contentLen = Number(request.headers.get('Content-Length') ?? '0');
  if (Number.isFinite(contentLen) && contentLen > MAX_HTTP_BODY_BYTES) {
    return { ok: false, status: 413, code: 'PAYLOAD_TOO_LARGE', message: 'Richiesta troppo grande.' };
  }
  let rawText: string;
  try {
    rawText = await request.text();
  } catch {
    return { ok: false, status: 400, code: 'INVALID_BODY', message: 'Richiesta non leggibile.' };
  }
  if (rawText.length > MAX_HTTP_BODY_BYTES) {
    return { ok: false, status: 413, code: 'PAYLOAD_TOO_LARGE', message: 'Richiesta troppo grande.' };
  }
  try {
    const parsed = JSON.parse(rawText);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, status: 400, code: 'INVALID_BODY', message: 'Richiesta JSON non valida.' };
    }
    return { ok: true, body: parsed as Record<string, unknown> };
  } catch {
    return { ok: false, status: 400, code: 'INVALID_BODY', message: 'Richiesta JSON non valida.' };
  }
}

function isAuthConfigured(env: WorkerEnv): boolean {
  return Boolean(env.DB && env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_ID.trim().length > 10);
}

/**
 * Handles `/api/auth/*`, `/api/me*`, `/api/profile/:userId`, and `/api/leaderboard`.
 * Returns `null` when the pathname does not match an account/leaderboard route.
 */
export async function handleAccountHttpRequest(
  request: Request,
  url: URL,
  env: WorkerEnv,
  corsHeaders: Record<string, string>
): Promise<Response | null> {
  const path = url.pathname;
  const method = request.method;
  const nowMs = Date.now();

  // 1. Public Auth configuration (exposes ONLY the public Google OAuth Client ID and public identities)
  if (method === 'GET' && path === '/api/auth/config') {
    const enabled = isAuthConfigured(env);
    let creator: AuthConfigResponse['creator'] = null;
    let perpetualIvan: AuthConfigResponse['perpetualIvan'] = null;
    let crewMembers: AuthConfigResponse['crewMembers'] = undefined;
    if (env.DB) {
      try {
        const [creatorRes, ivanRes, crewRes] = await Promise.all([
          getPublicCreatorIdentity(env.DB),
          getPublicPerpetualIvanIdentity(env.DB),
          getPublicHomepageCrewIdentities(env.DB),
        ]);
        creator = creatorRes;
        perpetualIvan = ivanRes;
        if (Object.keys(crewRes).length > 0) {
          crewMembers = crewRes;
        }
      } catch {
        creator = null;
        perpetualIvan = null;
        crewMembers = undefined;
      }
    }
    const payload: AuthConfigResponse = {
      enabled,
      googleClientId: enabled ? env.GOOGLE_CLIENT_ID!.trim() : null,
      creator,
      perpetualIvan,
      ...(crewMembers ? { crewMembers } : {}),
    };
    return jsonResponse(payload, 200, corsHeaders);
  }

  // 2. Direct Google ID Token login (used by Native Android Credential Manager & Web GIS popup)
  if (method === 'POST' && path === '/api/auth/google/token') {
    if (!checkAccountHttpRateLimit(request, 'auth_write', 20, nowMs)) {
      return jsonError('RATE_LIMITED', 'Troppi tentativi di accesso. Attendi un minuto e riprova.', 429, corsHeaders);
    }
    if (!env.DB || !env.GOOGLE_CLIENT_ID) {
      return jsonError('AUTH_DISABLED', 'Accesso con Google non ancora configurato sul server.', 503, corsHeaders);
    }
    const parsed = await readJsonObjectBody(request);
    if (!parsed.ok) {
      return jsonError(parsed.code, parsed.message, parsed.status, corsHeaders);
    }
    const idToken = typeof parsed.body.idToken === 'string' ? parsed.body.idToken : '';
    const verified = await verifyGoogleIdToken({
      idToken,
      expectedClientId: env.GOOGLE_CLIENT_ID.trim(),
      nowMs,
    });
    if (!verified) {
      return jsonError('INVALID_GOOGLE_TOKEN', 'Token Google non valido o scaduto. Riprova ad accedere.', 401, corsHeaders);
    }
    const user = await upsertUserByGoogleSub(env.DB, verified.googleSub, nowMs);
    const sessionToken = await createSession(env.DB, user.id, nowMs);
    return jsonResponse({ sessionToken, user }, 200, corsHeaders);
  }

  // 3. Web redirect OAuth fallback: start
  if (method === 'GET' && path === '/api/auth/google/start') {
    if (!checkAccountHttpRateLimit(request, 'auth_write', 20, nowMs)) {
      return jsonError('RATE_LIMITED', 'Troppi tentativi di accesso. Attendi un minuto e riprova.', 429, corsHeaders);
    }
    if (!env.DB || !env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET || !env.AUTH_SESSION_SECRET) {
      return jsonError('AUTH_DISABLED', 'Accesso con Google non ancora configurato sul server.', 503, corsHeaders);
    }
    const returnTo = url.searchParams.get('returnTo') ?? '';
    if (!isAllowedAuthReturnTo(returnTo, env.ALLOWED_ORIGINS)) {
      return jsonError('INVALID_RETURN_URL', 'Indirizzo di ritorno non consentito.', 400, corsHeaders);
    }
    const clientNonce = sanitizeClientAuthNonce(url.searchParams.get('nonce'));
    const state = await signOAuthState({
      returnTo,
      clientNonce,
      secret: env.AUTH_SESSION_SECRET,
      nowMs,
    });
    const redirectUri = `${url.origin}/api/auth/google/callback`;
    const authUrl = buildGoogleOAuthAuthorizeUrl({
      clientId: env.GOOGLE_CLIENT_ID.trim(),
      redirectUri,
      state,
    });
    return Response.redirect(authUrl, 302);
  }

  // 4. Web redirect OAuth fallback: callback
  if (method === 'GET' && path === '/api/auth/google/callback') {
    if (!env.DB || !env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET || !env.AUTH_SESSION_SECRET) {
      return jsonError('AUTH_DISABLED', 'Accesso con Google non configurato.', 503, corsHeaders);
    }
    const oauthError = url.searchParams.get('error');
    const stateRaw = url.searchParams.get('state') ?? '';
    const code = url.searchParams.get('code') ?? '';
    const verifiedState = await verifyOAuthState({
      state: stateRaw,
      secret: env.AUTH_SESSION_SECRET,
      nowMs,
    });
    if (!verifiedState || !isAllowedAuthReturnTo(verifiedState.returnTo, env.ALLOWED_ORIGINS)) {
      return jsonError('INVALID_STATE', 'Sessione di accesso scaduta o non valida. Riprova.', 400, corsHeaders);
    }
    if (oauthError || !code) {
      const errTarget = verifiedState.returnTo.startsWith('biscahub://')
        ? `${verifiedState.returnTo}?error=cancelled`
        : `${verifiedState.returnTo}#auth_error=cancelled`;
      return Response.redirect(errTarget, 302);
    }

    const redirectUri = `${url.origin}/api/auth/google/callback`;
    const idToken = await exchangeGoogleAuthCodeForIdToken({
      code,
      clientId: env.GOOGLE_CLIENT_ID.trim(),
      clientSecret: env.GOOGLE_CLIENT_SECRET.trim(),
      redirectUri,
    });
    if (!idToken) {
      return jsonError('TOKEN_EXCHANGE_FAILED', 'Impossibile completare l’accesso con Google.', 502, corsHeaders);
    }
    const verified = await verifyGoogleIdToken({
      idToken,
      expectedClientId: env.GOOGLE_CLIENT_ID.trim(),
      nowMs,
    });
    if (!verified) {
      return jsonError('INVALID_GOOGLE_TOKEN', 'Verifica identità Google non riuscita.', 401, corsHeaders);
    }

    const user = await upsertUserByGoogleSub(env.DB, verified.googleSub, nowMs);
    const exchangeCode = await createExchangeCode(env.DB, user.id, nowMs);
    return Response.redirect(
      buildReturnRedirectUrl(verifiedState.returnTo, exchangeCode, verifiedState.clientNonce),
      302
    );
  }

  // 5. Exchange single-use redirect code for bearer session token
  if (method === 'POST' && path === '/api/auth/exchange') {
    if (!checkAccountHttpRateLimit(request, 'auth_write', 20, nowMs)) {
      return jsonError('RATE_LIMITED', 'Troppi tentativi di accesso. Attendi un minuto e riprova.', 429, corsHeaders);
    }
    if (!env.DB) {
      return jsonError('AUTH_DISABLED', 'Database account non disponibile.', 503, corsHeaders);
    }
    const parsed = await readJsonObjectBody(request);
    if (!parsed.ok) {
      return jsonError(parsed.code, parsed.message, parsed.status, corsHeaders);
    }
    const code = typeof parsed.body.code === 'string' ? parsed.body.code.trim() : '';
    const user = await consumeExchangeCode(env.DB, code, nowMs);
    if (!user) {
      return jsonError('INVALID_CODE', 'Codice di accesso scaduto o già usato. Riprova.', 401, corsHeaders);
    }
    const sessionToken = await createSession(env.DB, user.id, nowMs);
    return jsonResponse({ sessionToken, user }, 200, corsHeaders);
  }

  // 6. Logout
  if (method === 'POST' && path === '/api/auth/logout') {
    const token = extractAccountBearerOrHeaderToken(request);
    if (env.DB && token) {
      const user = await resolveSessionUser(env.DB, token, nowMs);
      if (user) {
        await updateUserPresence(env.DB, user.id, 0);
      }
      await revokeSession(env.DB, token);
    }
    return jsonResponse({ ok: true }, 200, corsHeaders);
  }

  // 7. Current logged-in user summary + live special rules snapshot
  if (method === 'GET' && path === '/api/me') {
    const token = extractAccountBearerOrHeaderToken(request);
    if (!env.DB || !token) {
      const payload: AuthMeResponse = { authenticated: false, user: null };
      return jsonResponse(payload, 200, corsHeaders);
    }
    const user = await resolveSessionUser(env.DB, token, nowMs);
    const payload: AuthMeResponse = { authenticated: Boolean(user), user };
    return jsonResponse(payload, 200, corsHeaders);
  }

  // 8. Set or update unique nickname (3–16 chars, 1 free change then cooldown)
  if (method === 'POST' && path === '/api/me/nickname') {
    if (!checkAccountHttpRateLimit(request, 'profile_write', 15, nowMs)) {
      return jsonError('RATE_LIMITED', 'Troppe richieste ravvicinate. Attendi un minuto e riprova.', 429, corsHeaders);
    }
    if (!env.DB) {
      return jsonError('AUTH_DISABLED', 'Database account non disponibile.', 503, corsHeaders);
    }
    const token = extractAccountBearerOrHeaderToken(request);
    const user = await resolveSessionUser(env.DB, token, nowMs);
    if (!user) {
      return jsonError('UNAUTHORIZED', 'Devi accedere con Google per impostare il nickname.', 401, corsHeaders);
    }
    const parsed = await readJsonObjectBody(request);
    if (!parsed.ok) {
      return jsonError(parsed.code, parsed.message, parsed.status, corsHeaders);
    }
    const result = await setUserNickname(env.DB, user.id, parsed.body.nickname, nowMs);
    if (!result.ok) {
      return jsonError(
        result.code,
        result.message,
        result.httpStatus,
        corsHeaders,
        result.nextAllowedAt ? { nextAllowedAt: result.nextAllowedAt } : undefined
      );
    }
    return jsonResponse({ user: result.user }, 200, corsHeaders);
  }

  // 8a. Update cosmetic pirate avatar (max 3 changes per 24h)
  if (method === 'POST' && path === '/api/me/avatar') {
    if (!checkAccountHttpRateLimit(request, 'profile_write', 15, nowMs)) {
      return jsonError('RATE_LIMITED', 'Troppe richieste ravvicinate. Attendi un minuto e riprova.', 429, corsHeaders);
    }
    if (!env.DB) {
      return jsonError('AUTH_DISABLED', 'Database account non disponibile.', 503, corsHeaders);
    }
    const token = extractAccountBearerOrHeaderToken(request);
    const user = await resolveSessionUser(env.DB, token, nowMs);
    if (!user) {
      return jsonError('UNAUTHORIZED', 'Devi accedere con Google per cambiare avatar.', 401, corsHeaders);
    }
    const parsed = await readJsonObjectBody(request);
    if (!parsed.ok) {
      return jsonError(parsed.code, parsed.message, parsed.status, corsHeaders);
    }
    const result = await setUserAvatar(env.DB, user.id, parsed.body.avatarId, nowMs);
    if (!result.ok) {
      return jsonError(
        result.code,
        result.message,
        result.httpStatus,
        corsHeaders,
        result.nextAllowedAt ? { nextAllowedAt: result.nextAllowedAt } : undefined
      );
    }
    return jsonResponse({ user: result.user }, 200, corsHeaders);
  }

  // 8b. Lightweight D1 presence heartbeat for friends online/offline dot
  if (method === 'POST' && path === '/api/me/presence') {
    if (!checkAccountHttpRateLimit(request, 'presence', 60, nowMs)) {
      return jsonError('RATE_LIMITED', 'Troppe richieste ravvicinate.', 429, corsHeaders);
    }
    if (!env.DB) {
      return jsonError('AUTH_DISABLED', 'Database account non disponibile.', 503, corsHeaders);
    }
    const token = extractAccountBearerOrHeaderToken(request);
    const user = await resolveSessionUser(env.DB, token, nowMs);
    if (!user) {
      return jsonError('UNAUTHORIZED', 'Sessione non valida.', 401, corsHeaders);
    }
    const parsed = await readJsonObjectBody(request);
    if (!parsed.ok) {
      return jsonError(parsed.code, parsed.message, parsed.status, corsHeaders);
    }
    const status = parsed.body.status === 'offline' ? 'offline' : 'online';
    await updateUserPresence(env.DB, user.id, status === 'online' ? nowMs : 0);
    return jsonResponse({ ok: true, isOnline: status === 'online' }, 200, corsHeaders);
  }

  // 9. Delete account permanently (frees nickname & wipes all stats/sessions)
  if (method === 'DELETE' && path === '/api/me') {
    if (!checkAccountHttpRateLimit(request, 'profile_write', 15, nowMs)) {
      return jsonError('RATE_LIMITED', 'Troppe richieste ravvicinate. Attendi un minuto e riprova.', 429, corsHeaders);
    }
    if (!env.DB) {
      return jsonError('AUTH_DISABLED', 'Database account non disponibile.', 503, corsHeaders);
    }
    const token = extractAccountBearerOrHeaderToken(request);
    const user = await resolveSessionUser(env.DB, token, nowMs);
    if (!user) {
      return jsonError('UNAUTHORIZED', 'Sessione non valida.', 401, corsHeaders);
    }
    await deleteUserAccount(env.DB, user.id);
    return jsonResponse({ deleted: true }, 200, corsHeaders);
  }

  // 10. Public (or self) player profile: GET /api/profile/:userId
  const profileMatch = /^\/api\/profile\/([A-Za-z0-9_-]{6,64})$/.exec(path);
  if (method === 'GET' && profileMatch) {
    if (!checkAccountHttpRateLimit(request, 'public_read', 60, nowMs)) {
      return jsonError('RATE_LIMITED', 'Troppe richieste. Attendi un attimo e riprova.', 429, corsHeaders);
    }
    if (!env.DB) {
      return jsonError('AUTH_DISABLED', 'Profili non disponibili al momento.', 503, corsHeaders);
    }
    const targetUserId = profileMatch[1];
    const token = extractAccountBearerOrHeaderToken(request);
    const viewer = token ? await resolveSessionUser(env.DB, token, nowMs) : null;
    const profile = await getPlayerProfile(env.DB, targetUserId, viewer?.id ?? null);
    if (!profile) {
      return jsonError('NOT_FOUND', 'Profilo giocatore non trovato.', 404, corsHeaders);
    }
    return jsonResponse(profile, 200, corsHeaders);
  }

  // 11. Global Leaderboard (public read-only, optional selfEntry when authenticated)
  if (method === 'GET' && path === '/api/leaderboard') {
    if (!checkAccountHttpRateLimit(request, 'public_read', 60, nowMs)) {
      return jsonError('RATE_LIMITED', 'Troppe richieste. Attendi un attimo e riprova.', 429, corsHeaders);
    }
    if (!env.DB) {
      return jsonError('AUTH_DISABLED', 'Classifica non disponibile al momento.', 503, corsHeaders);
    }
    const gameType = normalizeGameType(url.searchParams.get('game'));
    const sortBy = url.searchParams.get('sortBy');
    const sortDir = url.searchParams.get('sortDir');
    const limitParam = Number(url.searchParams.get('limit') ?? '100');
    const token = extractAccountBearerOrHeaderToken(request);
    const viewer = token ? await resolveSessionUser(env.DB, token, nowMs) : null;
    const board = await getLeaderboard(env.DB, {
      gameType,
      sortBy,
      sortDir,
      limit: Number.isFinite(limitParam) ? limitParam : 100,
      viewerUserId: viewer?.id ?? null,
    });
    return jsonResponse(board, 200, corsHeaders);
  }

  // 12. Record offline stats vs bots for an authenticated user (never enters leaderboard)
  if (method === 'POST' && path === '/api/stats/offline') {
    if (!checkAccountHttpRateLimit(request, 'profile_write', 15, nowMs)) {
      return jsonError('RATE_LIMITED', 'Troppe richieste ravvicinate. Attendi un minuto e riprova.', 429, corsHeaders);
    }
    if (!env.DB) {
      return jsonError('AUTH_DISABLED', 'Database account non disponibile.', 503, corsHeaders);
    }
    const token = extractAccountBearerOrHeaderToken(request);
    const user = await resolveSessionUser(env.DB, token, nowMs);
    if (!user || !user.nickname) {
      return jsonError('UNAUTHORIZED', 'Devi accedere con Google e scegliere un nickname.', 401, corsHeaders);
    }
    const parsed = await readJsonObjectBody(request);
    if (!parsed.ok) {
      return jsonError(parsed.code, parsed.message, parsed.status, corsHeaders);
    }
    const validated = validateOfflineStatsRequest(parsed.body);
    if (!validated.ok) {
      return jsonError('INVALID_STATS', validated.message, 400, corsHeaders);
    }
    await recordOfflineMatchStats(env.DB, user.id, validated.payload, nowMs);
    return jsonResponse({ ok: true }, 200, corsHeaders);
  }

  // 13. Register / clear account-level FCM push token (for WhatsApp-style push notifications outside rooms)
  if ((method === 'POST' || method === 'DELETE') && path === '/api/me/push-token') {
    if (!checkAccountHttpRateLimit(request, 'profile_write', 20, nowMs)) {
      return jsonError('RATE_LIMITED', 'Troppe richieste ravvicinate.', 429, corsHeaders);
    }
    if (!env.DB) {
      return jsonError('AUTH_DISABLED', 'Database account non disponibile.', 503, corsHeaders);
    }
    const token = extractAccountBearerOrHeaderToken(request);
    const user = await resolveSessionUser(env.DB, token, nowMs);
    if (!user) {
      return jsonError('UNAUTHORIZED', 'Sessione non valida.', 401, corsHeaders);
    }
    if (method === 'DELETE') {
      let bodyToken: string | undefined;
      try {
        const raw = await request.text();
        if (raw.trim().length > 0 && raw.length <= MAX_HTTP_BODY_BYTES) {
          const parsed = JSON.parse(raw) as { token?: unknown };
          if (typeof parsed.token === 'string') bodyToken = parsed.token;
        }
      } catch {
        // Optional body on DELETE
      }
      await unregisterUserPushToken(env.DB, user.id, bodyToken);
      return jsonResponse({ ok: true }, 200, corsHeaders);
    }
    const parsed = await readJsonObjectBody(request);
    if (!parsed.ok) {
      return jsonError(parsed.code, parsed.message, parsed.status, corsHeaders);
    }
    if (!isValidFcmToken(parsed.body.token)) {
      return jsonError('INVALID_TOKEN', 'Token notifiche non valido.', 400, corsHeaders);
    }
    await registerUserPushToken(env.DB, user.id, parsed.body.token.trim(), nowMs);
    return jsonResponse({ ok: true }, 200, corsHeaders);
  }

  // 14. Creator profile visit beer trigger -> popup + FCM push + permanent ledger (anti-spam: max 3 per 24h per caller)
  const creatorBeerMatch = /^\/api\/profile\/([A-Za-z0-9_-]{6,64})\/creator-beer$/.exec(path);
  if (method === 'POST' && creatorBeerMatch) {
    if (!checkAccountHttpRateLimit(request, 'profile_write', 12, nowMs)) {
      return jsonError('RATE_LIMITED', 'Troppe richieste ravvicinate. Attendi un attimo.', 429, corsHeaders);
    }
    if (!env.DB) {
      return jsonError('AUTH_DISABLED', 'Database account non disponibile.', 503, corsHeaders);
    }
    const targetUserId = creatorBeerMatch[1];
    const creatorIds = await getCreatorUserIds(env.DB, [targetUserId]);
    if (!creatorIds.has(targetUserId)) {
      return jsonError('FORBIDDEN', 'Questa funzione è riservata al profilo del Creator.', 403, corsHeaders);
    }

    const token = extractAccountBearerOrHeaderToken(request);
    const viewer = token ? await resolveSessionUser(env.DB, token, nowMs) : null;

    // Never trigger beer popup/push/ledger when the Creator opens their own profile
    if (viewer?.id === targetUserId) {
      const selfPayload: CreatorBeerTriggerResponse = {
        ok: true,
        notified: false,
        rateLimited: false,
        remainingToday: 3,
      };
      return jsonResponse(selfPayload, 200, corsHeaders);
    }

    let cleanGuestName: string | null = null;
    try {
      const rawBody = await request.text();
      if (rawBody && rawBody.length <= 2048) {
        const parsedBody = JSON.parse(rawBody) as { guestName?: unknown };
        if (typeof parsedBody?.guestName === 'string') {
          const cleaned = parsedBody.guestName
            .replace(/[\u0000-\u001f\u007f-\u009f]/g, '')
            .replace(/\s+/g, ' ')
            .trim()
            .slice(0, 24);
          if (cleaned.length > 0) {
            cleanGuestName = cleaned;
          }
        }
      }
    } catch {
      // Ignore malformed optional body; treat as unnamed guest
    }

    // Ignore anonymous visitors without a chosen username, or freshly signed-in users
    // who haven't completed nickname onboarding yet (prevents null displayName crash)
    const resolvedDisplayName = viewer?.nickname ? viewer.nickname : cleanGuestName;
    if (!resolvedDisplayName) {
      const ignoredPayload: CreatorBeerTriggerResponse = {
        ok: true,
        notified: false,
        rateLimited: false,
        remainingToday: 3,
      };
      return jsonResponse(ignoredPayload, 200, corsHeaders);
    }

    const ipSalt = env.AUTH_SESSION_SECRET?.trim() ?? '';
    const ipHash = viewer?.id
      ? null
      : await sha256Hex(`${ipSalt}:${getClientIp(request)}`);
    const rateLimitKey = viewer?.id ? `user:${viewer.id}` : `ip:${ipHash}`;
    const displayName = resolvedDisplayName;
    const ledgerActorKey = viewer?.id
      ? `user:${viewer.id}`
      : `guest:${resolvedDisplayName.toLowerCase()}`;

    const clickResult = await recordCreatorBeerClick(env.DB, {
      actorKey: rateLimitKey,
      ledgerActorKey,
      userId: viewer?.id ?? null,
      displayName,
      nowMs,
    });
    if (!clickResult.allowed) {
      const limitedPayload: CreatorBeerTriggerResponse = {
        ok: true,
        notified: false,
        rateLimited: true,
        remainingToday: 0,
      };
      return jsonResponse(limitedPayload, 200, corsHeaders);
    }

    let notified = false;
    if (env.FCM_SERVICE_ACCOUNT_JSON) {
      const creatorTokens = await getUserPushTokens(env.DB, targetUserId);
      if (creatorTokens.length > 0) {
        const safeSenderLabel = displayName.replace(/\./g, '.\u200B');
        const invalidTokens: string[] = [];
        const pushResults = await Promise.all(
          creatorTokens.map(async (fcmToken) => ({
            fcmToken,
            res: await sendFcmDataPush(env.FCM_SERVICE_ACCOUNT_JSON!, {
              token: fcmToken,
              title: 'Birra in arrivo!',
              body: `${safeSenderLabel} ha aperto il tuo profilo: ora ti deve ufficialmente una birra!`,
              eventType: 'creator_beer',
              roomCode: '',
              eventKey: `creator_beer:${rateLimitKey}:${nowMs}`,
            }),
          }))
        );
        for (const item of pushResults) {
          if (item.res.ok) {
            notified = true;
          } else if (item.res.invalidToken) {
            invalidTokens.push(item.fcmToken);
          }
        }
        if (invalidTokens.length > 0) {
          await removeInvalidUserPushTokens(env.DB, invalidTokens);
        }
      }
    }

    const payload: CreatorBeerTriggerResponse = {
      ok: true,
      notified,
      rateLimited: false,
      remainingToday: clickResult.remainingToday,
    };
    return jsonResponse(payload, 200, corsHeaders);
  }

  // 15. Creator-only permanent beer ledger (ordered oldest -> newest)
  const creatorLedgerMatch = /^\/api\/profile\/([A-Za-z0-9_-]{6,64})\/beer-ledger$/.exec(path);
  if (method === 'GET' && creatorLedgerMatch) {
    if (!checkAccountHttpRateLimit(request, 'public_read', 30, nowMs)) {
      return jsonError('RATE_LIMITED', 'Troppe richieste. Riprova tra un minuto.', 429, corsHeaders);
    }
    if (!env.DB) {
      return jsonError('AUTH_DISABLED', 'Database account non disponibile.', 503, corsHeaders);
    }
    const token = extractAccountBearerOrHeaderToken(request);
    if (!token) {
      return jsonError('UNAUTHORIZED', 'Accesso richiesto.', 401, corsHeaders);
    }
    const viewer = await resolveSessionUser(env.DB, token, nowMs);
    if (!viewer) {
      return jsonError('UNAUTHORIZED', 'Sessione scaduta o non valida.', 401, corsHeaders);
    }
    const targetUserId = creatorLedgerMatch[1];
    const creatorIds = await getCreatorUserIds(env.DB, [targetUserId]);
    if (viewer.id !== targetUserId || !creatorIds.has(targetUserId)) {
      return jsonError('FORBIDDEN', 'Registro riservato esclusivamente al Creator.', 403, corsHeaders);
    }
    const ledger = await getCreatorBeerLedger(env.DB);
    return jsonResponse(ledger, 200, corsHeaders);
  }

  // 15b. Creator-only decrement of a player's owed beers by 1 (removes entry automatically when reaching 0)
  const creatorLedgerDecrementMatch =
    /^\/api\/profile\/([A-Za-z0-9_-]{6,64})\/beer-ledger\/decrement$/.exec(path);
  if (method === 'POST' && creatorLedgerDecrementMatch) {
    if (!checkAccountHttpRateLimit(request, 'profile_write', 60, nowMs)) {
      return jsonError('RATE_LIMITED', 'Troppe richieste. Riprova tra un minuto.', 429, corsHeaders);
    }
    if (!env.DB) {
      return jsonError('AUTH_DISABLED', 'Database account non disponibile.', 503, corsHeaders);
    }
    const token = extractAccountBearerOrHeaderToken(request);
    if (!token) {
      return jsonError('UNAUTHORIZED', 'Accesso richiesto.', 401, corsHeaders);
    }
    const viewer = await resolveSessionUser(env.DB, token, nowMs);
    if (!viewer) {
      return jsonError('UNAUTHORIZED', 'Sessione scaduta o non valida.', 401, corsHeaders);
    }
    const targetUserId = creatorLedgerDecrementMatch[1];
    const creatorIds = await getCreatorUserIds(env.DB, [targetUserId]);
    if (viewer.id !== targetUserId || !creatorIds.has(targetUserId)) {
      return jsonError('FORBIDDEN', 'Registro riservato esclusivamente al Creator.', 403, corsHeaders);
    }
    const parsed = await readJsonObjectBody(request);
    if (!parsed.ok) {
      return jsonError(parsed.code, parsed.message, parsed.status, corsHeaders);
    }
    const actorKey =
      typeof parsed.body.actorKey === 'string' ? parsed.body.actorKey.trim() : '';
    if (!actorKey || actorKey.length > 128) {
      return jsonError('INVALID_BODY', 'Giocatore non valido.', 400, corsHeaders);
    }
    const ledger = await decrementCreatorBeerLedgerEntry(env.DB, actorKey);
    return jsonResponse(ledger, 200, corsHeaders);
  }

  // 16. Friends list (accepted + incoming/outgoing requests)
  if (method === 'GET' && path === '/api/friends') {
    if (!checkAccountHttpRateLimit(request, 'public_read', 60, nowMs)) {
      return jsonError('RATE_LIMITED', 'Troppe richieste. Riprova tra un minuto.', 429, corsHeaders);
    }
    if (!env.DB) {
      return jsonError('AUTH_DISABLED', 'Database account non disponibile.', 503, corsHeaders);
    }
    const token = extractAccountBearerOrHeaderToken(request);
    if (!token) {
      return jsonError('UNAUTHORIZED', 'Accesso richiesto.', 401, corsHeaders);
    }
    const user = await resolveSessionUser(env.DB, token, nowMs);
    if (!user) {
      return jsonError('UNAUTHORIZED', 'Sessione scaduta o non valida.', 401, corsHeaders);
    }
    const list = await getUserFriendsList(env.DB, user.id, nowMs);
    return jsonResponse(list, 200, corsHeaders);
  }

  // 17. Send friend request (or auto-accept reciprocal pending request)
  if (method === 'POST' && path === '/api/friends/request') {
    if (!checkAccountHttpRateLimit(request, 'profile_write', 25, nowMs)) {
      return jsonError('RATE_LIMITED', 'Troppe richieste. Riprova tra un minuto.', 429, corsHeaders);
    }
    if (!env.DB) {
      return jsonError('AUTH_DISABLED', 'Database account non disponibile.', 503, corsHeaders);
    }
    const token = extractAccountBearerOrHeaderToken(request);
    if (!token) {
      return jsonError('UNAUTHORIZED', 'Accesso richiesto.', 401, corsHeaders);
    }
    const user = await resolveSessionUser(env.DB, token, nowMs);
    if (!user || !user.nickname) {
      return jsonError('UNAUTHORIZED', 'Sessione non valida o nickname mancante.', 401, corsHeaders);
    }
    const parsed = await readJsonObjectBody(request);
    if (!parsed.ok) {
      return jsonError(parsed.code, parsed.message, parsed.status, corsHeaders);
    }
    const targetUserId =
      typeof parsed.body.targetUserId === 'string' ? parsed.body.targetUserId.trim() : '';
    if (!/^[A-Za-z0-9_-]{6,64}$/.test(targetUserId)) {
      return jsonError('INVALID_TARGET', 'ID giocatore non valido.', 400, corsHeaders);
    }
    const result = await sendFriendRequest(env.DB, user.id, targetUserId, nowMs);
    if (!result.ok) {
      return jsonError(result.code, result.message, result.httpStatus, corsHeaders);
    }

    if ((result.createdNewPending || result.autoAccepted) && env.FCM_SERVICE_ACCOUNT_JSON) {
      const targetTokens = await getUserPushTokens(env.DB, targetUserId);
      if (targetTokens.length > 0) {
        const safeSender = user.nickname.replace(/\./g, '.\u200B');
        const invalidTokens: string[] = [];
        const pushResults = await Promise.all(
          targetTokens.map(async (fcmToken) => ({
            fcmToken,
            res: await sendFcmDataPush(env.FCM_SERVICE_ACCOUNT_JSON!, {
              token: fcmToken,
              title: result.autoAccepted ? 'Nuovo amico a bordo!' : 'Richiesta di amicizia',
              body: result.autoAccepted
                ? `${safeSender} ha accettato la tua richiesta di amicizia.`
                : `${safeSender} vuole aggiungerti alla lista amici.`,
              eventType: 'friend_request',
              roomCode: '',
              eventKey: `friend_req:${user.id}:${targetUserId}:${nowMs}`,
            }),
          }))
        );
        for (const item of pushResults) {
          if (!item.res.ok && item.res.invalidToken) {
            invalidTokens.push(item.fcmToken);
          }
        }
        if (invalidTokens.length > 0) {
          await removeInvalidUserPushTokens(env.DB, invalidTokens);
        }
      }
    }

    const payload: FriendActionResponse = {
      ok: true,
      friendshipStatus: result.friendshipStatus,
    };
    return jsonResponse(payload, 200, corsHeaders);
  }

  // 18. Accept or decline incoming friend request
  if (method === 'POST' && path === '/api/friends/respond') {
    if (!checkAccountHttpRateLimit(request, 'profile_write', 30, nowMs)) {
      return jsonError('RATE_LIMITED', 'Troppe richieste. Riprova tra un minuto.', 429, corsHeaders);
    }
    if (!env.DB) {
      return jsonError('AUTH_DISABLED', 'Database account non disponibile.', 503, corsHeaders);
    }
    const token = extractAccountBearerOrHeaderToken(request);
    if (!token) {
      return jsonError('UNAUTHORIZED', 'Accesso richiesto.', 401, corsHeaders);
    }
    const user = await resolveSessionUser(env.DB, token, nowMs);
    if (!user) {
      return jsonError('UNAUTHORIZED', 'Sessione scaduta o non valida.', 401, corsHeaders);
    }
    const parsed = await readJsonObjectBody(request);
    if (!parsed.ok) {
      return jsonError(parsed.code, parsed.message, parsed.status, corsHeaders);
    }
    const requesterId =
      typeof parsed.body.requesterId === 'string' ? parsed.body.requesterId.trim() : '';
    const action =
      parsed.body.action === 'accept' || parsed.body.action === 'decline'
        ? parsed.body.action
        : null;
    if (!/^[A-Za-z0-9_-]{6,64}$/.test(requesterId) || !action) {
      return jsonError('INVALID_BODY', 'Parametri non validi.', 400, corsHeaders);
    }
    const result = await respondToFriendRequest(env.DB, user.id, requesterId, action, nowMs);
    if (!result.ok) {
      return jsonError(result.code, result.message, result.httpStatus, corsHeaders);
    }
    const payload: FriendActionResponse = {
      ok: true,
      friendshipStatus: result.friendshipStatus,
    };
    return jsonResponse(payload, 200, corsHeaders);
  }

  // 19. Invite an accepted friend to an active online room via FCM push
  if (method === 'POST' && path === '/api/friends/invite') {
    if (!checkAccountHttpRateLimit(request, 'profile_write', 25, nowMs)) {
      return jsonError('RATE_LIMITED', 'Troppe richieste. Riprova tra un minuto.', 429, corsHeaders);
    }
    if (!env.DB) {
      return jsonError('AUTH_DISABLED', 'Database account non disponibile.', 503, corsHeaders);
    }
    const token = extractAccountBearerOrHeaderToken(request);
    if (!token) {
      return jsonError('UNAUTHORIZED', 'Accesso richiesto.', 401, corsHeaders);
    }
    const user = await resolveSessionUser(env.DB, token, nowMs);
    if (!user || !user.nickname) {
      return jsonError('UNAUTHORIZED', 'Sessione scaduta o non valida.', 401, corsHeaders);
    }
    const parsed = await readJsonObjectBody(request);
    if (!parsed.ok) {
      return jsonError(parsed.code, parsed.message, parsed.status, corsHeaders);
    }
    const targetUserId =
      typeof parsed.body.targetUserId === 'string' ? parsed.body.targetUserId.trim() : '';
    const roomCode =
      typeof parsed.body.roomCode === 'string' ? parsed.body.roomCode.trim().toUpperCase() : '';
    if (!/^[A-Za-z0-9_-]{6,64}$/.test(targetUserId) || !isValidRoomCode(roomCode)) {
      return jsonError('INVALID_BODY', 'Parametri invito non validi.', 400, corsHeaders);
    }
    const isFriend = await areUsersFriends(env.DB, user.id, targetUserId);
    if (!isFriend) {
      return jsonError(
        'NOT_FRIENDS',
        'Puoi invitare direttamente solo giocatori presenti nella tua lista amici.',
        403,
        corsHeaders
      );
    }

    // Verify room exists in LOBBY, has free seats, and actually contains the inviter
    if (env.BISCA_ROOMS) {
      try {
        const stub = env.BISCA_ROOMS.get(env.BISCA_ROOMS.idFromName(roomCode));
        const verifyRes = await stub.fetch(
          `https://room.internal/internal/verify-invite?accountUserId=${encodeURIComponent(user.id)}`
        );
        if (!verifyRes.ok) {
          const errBody = (await verifyRes.json().catch(() => null)) as {
            code?: string;
            message?: string;
          } | null;
          return jsonError(
            errBody?.code || 'INVALID_ROOM',
            errBody?.message || 'Puoi invitare amici solo da una sala d’attesa attiva in cui sei presente.',
            verifyRes.status >= 400 && verifyRes.status < 500 ? verifyRes.status : 409,
            corsHeaders
          );
        }
      } catch {
        return jsonError(
          'ROOM_VERIFY_FAILED',
          'Impossibile verificare la stanza in questo momento. Riprova.',
          503,
          corsHeaders
        );
      }
    }

    // Cooldown per (inviter, target) regardless of roomCode so varying fake codes cannot spam push
    const cooldownKey = `${user.id}:${targetUserId}`;
    const lastSentAt = roomInviteCooldowns.get(cooldownKey) ?? 0;
    if (nowMs - lastSentAt < ROOM_INVITE_COOLDOWN_MS) {
      const cooldownPayload: RoomInviteFriendResponse = {
        ok: true,
        notified: false,
        cooldown: true,
      };
      return jsonResponse(cooldownPayload, 200, corsHeaders);
    }
    if (roomInviteCooldowns.size > 500) {
      for (const [k, ts] of roomInviteCooldowns.entries()) {
        if (nowMs - ts >= ROOM_INVITE_COOLDOWN_MS) roomInviteCooldowns.delete(k);
      }
    }
    roomInviteCooldowns.set(cooldownKey, nowMs);

    let notified = false;
    if (env.FCM_SERVICE_ACCOUNT_JSON) {
      const targetTokens = await getUserPushTokens(env.DB, targetUserId);
      if (targetTokens.length > 0) {
        const safeSender = user.nickname.replace(/\./g, '.\u200B');
        const invalidTokens: string[] = [];
        const pushResults = await Promise.all(
          targetTokens.map(async (fcmToken) => ({
            fcmToken,
            res: await sendFcmDataPush(env.FCM_SERVICE_ACCOUNT_JSON!, {
              token: fcmToken,
              title: 'Invito al tavolo',
              body: `${safeSender} ti invita a giocare con lui!`,
              eventType: 'room_invite',
              roomCode,
              eventKey: `room_invite:${roomCode}:${user.id}:${nowMs}`,
            }),
          }))
        );
        for (const item of pushResults) {
          if (item.res.ok) {
            notified = true;
          } else if (item.res.invalidToken) {
            invalidTokens.push(item.fcmToken);
          }
        }
        if (invalidTokens.length > 0) {
          await removeInvalidUserPushTokens(env.DB, invalidTokens);
        }
      }
    }

    const payload: RoomInviteFriendResponse = {
      ok: true,
      notified,
    };
    return jsonResponse(payload, 200, corsHeaders);
  }

  // 20. Remove friend or cancel outgoing request
  const removeFriendMatch = /^\/api\/friends\/([A-Za-z0-9_-]{6,64})$/.exec(path);
  if (method === 'DELETE' && removeFriendMatch) {
    if (!checkAccountHttpRateLimit(request, 'profile_write', 30, nowMs)) {
      return jsonError('RATE_LIMITED', 'Troppe richieste. Riprova tra un minuto.', 429, corsHeaders);
    }
    if (!env.DB) {
      return jsonError('AUTH_DISABLED', 'Database account non disponibile.', 503, corsHeaders);
    }
    const token = extractAccountBearerOrHeaderToken(request);
    if (!token) {
      return jsonError('UNAUTHORIZED', 'Accesso richiesto.', 401, corsHeaders);
    }
    const user = await resolveSessionUser(env.DB, token, nowMs);
    if (!user) {
      return jsonError('UNAUTHORIZED', 'Sessione scaduta o non valida.', 401, corsHeaders);
    }
    const targetUserId = removeFriendMatch[1];
    const nextStatus = await removeFriendship(env.DB, user.id, targetUserId);
    const payload: FriendActionResponse = {
      ok: true,
      friendshipStatus: nextStatus,
    };
    return jsonResponse(payload, 200, corsHeaders);
  }

  // Not an account/leaderboard route (fall through to room routes)
  return null;
}

export { isOriginAllowed };
