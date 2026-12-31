import { isGameType } from '../../src/games/gameTypes';
import { isServerGameRegistered } from './games/registry';
import { BiscaRoomDO, type WorkerEnv } from './BiscaRoomDO';
import { handleAccountHttpRequest } from './auth/authRouter';
import { isNicknameReservedByAccount, resolveSessionUser } from './auth/accountStore';
import { extractAccountHeaderToken } from './auth/googleAuth';
import {
  buildCorsHeaders,
  generateRandomRoomCode,
  isOriginAllowed,
  isValidRoomCode,
  MAX_HTTP_BODY_BYTES,
  sanitizePlayerName,
  sanitizeRoomCode,
} from './security';

export { BiscaRoomDO };
export type Env = WorkerEnv;

function withCors(response: Response, corsHeaders: Record<string, string>): Response {
  const headers = new Headers(response.headers);
  for (const [k, v] of Object.entries(corsHeaders)) {
    headers.set(k, v);
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function jsonError(
  code: string,
  message: string,
  status: number,
  corsHeaders: Record<string, string>
): Response {
  return new Response(JSON.stringify({ code, message }), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...corsHeaders,
    },
  });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const origin = request.headers.get('Origin');
    const corsHeaders = buildCorsHeaders(origin, env.ALLOWED_ORIGINS);

    // Health check endpoint (public, read-only)
    if (request.method === 'GET' && (url.pathname === '/' || url.pathname === '/api/health')) {
      return new Response(
        JSON.stringify({ ok: true, service: 'biscahub-realtime', serverNowMs: Date.now() }),
        {
          status: 200,
          headers: { 'Content-Type': 'application/json; charset=utf-8', ...corsHeaders },
        }
      );
    }

    if (request.method === 'OPTIONS') {
      if (origin && !isOriginAllowed(origin, env.ALLOWED_ORIGINS)) {
        return new Response(null, { status: 403, headers: { Vary: 'Origin' } });
      }
      return new Response(null, { status: 204, headers: corsHeaders });
    }

    // Enforce origin allowlist when Origin header is present (browsers & Capacitor WebView)
    if (origin && !isOriginAllowed(origin, env.ALLOWED_ORIGINS)) {
      return jsonError('FORBIDDEN_ORIGIN', 'Origine non autorizzata.', 403, corsHeaders);
    }

    // Account, Profile, and Global Leaderboard routes
    const accountResponse = await handleAccountHttpRequest(request, url, env, corsHeaders);
    if (accountResponse) {
      return accountResponse;
    }

    // POST /api/rooms — create a new room with a collision-free code
    if (request.method === 'POST' && url.pathname === '/api/rooms') {
      const contentLen = Number(request.headers.get('Content-Length') ?? '0');
      if (Number.isFinite(contentLen) && contentLen > MAX_HTTP_BODY_BYTES) {
        return jsonError('PAYLOAD_TOO_LARGE', 'Richiesta troppo grande.', 413, corsHeaders);
      }
      let rawText: string;
      try {
        rawText = await request.text();
      } catch {
        return jsonError('INVALID_BODY', 'Richiesta non leggibile.', 400, corsHeaders);
      }
      if (rawText.length > MAX_HTTP_BODY_BYTES) {
        return jsonError('PAYLOAD_TOO_LARGE', 'Richiesta troppo grande.', 413, corsHeaders);
      }
      let parsedBody: unknown;
      try {
        parsedBody = JSON.parse(rawText);
      } catch {
        return jsonError('INVALID_BODY', 'Richiesta JSON non valida.', 400, corsHeaders);
      }
      if (!parsedBody || typeof parsedBody !== 'object' || Array.isArray(parsedBody)) {
        return jsonError('INVALID_BODY', 'Richiesta JSON non valida.', 400, corsHeaders);
      }
      const body = parsedBody as Record<string, unknown>;
      let resolvedHostName = body.hostName;
      let verifiedAccountUserId: string | undefined;
      let verifiedSpecialRules: string[] | undefined;
      let verifiedIsCreator = false;
      let verifiedTitlesByGame: Record<string, string> | undefined;
      let verifiedAvatarId: string | null = null;

      if (env.DB) {
        try {
          const accountToken = extractAccountHeaderToken(request);
          const authUser = accountToken ? await resolveSessionUser(env.DB, accountToken) : null;
          if (authUser?.nickname) {
            resolvedHostName = authUser.nickname;
            verifiedAccountUserId = authUser.id;
            verifiedSpecialRules = authUser.specialRules;
            verifiedIsCreator = authUser.isCreator === true;
            verifiedTitlesByGame = { ...(authUser.titlesByGame ?? {}) };
            verifiedAvatarId = authUser.avatarId ?? null;
          } else {
            const candidateName = sanitizePlayerName(
              typeof body.hostName === 'string' ? body.hostName : '',
              'Capitano'
            );
            if (await isNicknameReservedByAccount(env.DB, candidateName)) {
              return jsonError(
                'DUPLICATE_NAME',
                `Il nickname "${candidateName}" appartiene a un account registrato. Scegli un altro nome o accedi con Google!`,
                409,
                corsHeaders
              );
            }
          }
        } catch {
          // Never block anonymous room creation if D1 is momentarily unavailable
        }
      }

      const requestedGameType =
        typeof body.gameType === 'string' &&
        isGameType(body.gameType) &&
        isServerGameRegistered(body.gameType)
          ? body.gameType
          : undefined;

      const allowlistedPayload = {
        hostUid: body.hostUid,
        hostName: resolvedHostName,
        ...(requestedGameType ? { gameType: requestedGameType } : {}),
        rules: body.rules,
        ...(typeof body.reclaimSecret === 'string' ? { reclaimSecret: body.reclaimSecret } : {}),
        ...(verifiedAccountUserId ? { accountUserId: verifiedAccountUserId } : {}),
        ...(verifiedSpecialRules && verifiedSpecialRules.length > 0
          ? { specialRules: verifiedSpecialRules }
          : {}),
        ...(verifiedIsCreator ? { isCreator: true } : {}),
        ...(verifiedTitlesByGame !== undefined ? { titlesByGame: verifiedTitlesByGame } : {}),
        ...(verifiedAvatarId ? { avatarId: verifiedAvatarId } : {}),
      };

      for (let attempt = 0; attempt < 6; attempt++) {
        const roomCode = generateRandomRoomCode();
        const stub = env.BISCA_ROOMS.get(env.BISCA_ROOMS.idFromName(roomCode));
        const res = await stub.fetch('https://room.internal/create', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...allowlistedPayload, roomCode }),
        });
        if (res.status === 409) {
          continue;
        }
        return withCors(res, corsHeaders);
      }

      return jsonError(
        'ROOM_ALLOCATION_FAILED',
        'Impossibile generare un codice stanza libero. Riprova.',
        503,
        corsHeaders
      );
    }

    // Room-scoped routes: /api/rooms/:code/{join|rejoin|alert-state|ws}
    const roomMatch = /^\/api\/rooms\/([A-Za-z0-9]{4,12})\/(join|rejoin|alert-state|ws)$/.exec(url.pathname);
    if (!roomMatch) {
      return jsonError('NOT_FOUND', 'Risorsa non trovata.', 404, corsHeaders);
    }

    const roomCode = sanitizeRoomCode(roomMatch[1]);
    const action = roomMatch[2];
    if (!isValidRoomCode(roomCode)) {
      return jsonError(
        'INVALID_CODE',
        'Inserisci un codice stanza valido (4–12 lettere o numeri).',
        400,
        corsHeaders
      );
    }

    const stub = env.BISCA_ROOMS.get(env.BISCA_ROOMS.idFromName(roomCode));

    if (action === 'ws') {
      const forwardUrl = new URL('https://room.internal/ws');
      forwardUrl.search = url.search;
      return stub.fetch(new Request(forwardUrl.toString(), request));
    }

    if (action === 'rejoin' && request.method === 'GET') {
      const forwardUrl = new URL('https://room.internal/rejoin');
      forwardUrl.search = url.search;
      const res = await stub.fetch(forwardUrl.toString(), { method: 'GET' });
      return withCors(res, corsHeaders);
    }

    if (action === 'alert-state' && request.method === 'GET') {
      const forwardUrl = new URL('https://room.internal/alert-state');
      forwardUrl.search = url.search;
      const res = await stub.fetch(forwardUrl.toString(), {
        method: 'GET',
        headers: request.headers.get('Authorization')
          ? { Authorization: request.headers.get('Authorization')! }
          : undefined,
      });
      return withCors(res, corsHeaders);
    }

    if (action === 'join' && request.method === 'POST') {
      const contentLen = Number(request.headers.get('Content-Length') ?? '0');
      if (Number.isFinite(contentLen) && contentLen > MAX_HTTP_BODY_BYTES) {
        return jsonError('PAYLOAD_TOO_LARGE', 'Richiesta troppo grande.', 413, corsHeaders);
      }
      let rawText: string;
      try {
        rawText = await request.text();
      } catch {
        return jsonError('INVALID_BODY', 'Richiesta non leggibile.', 400, corsHeaders);
      }
      if (rawText.length > MAX_HTTP_BODY_BYTES) {
        return jsonError('PAYLOAD_TOO_LARGE', 'Richiesta troppo grande.', 413, corsHeaders);
      }
      let parsedJoin: unknown;
      try {
        parsedJoin = JSON.parse(rawText);
      } catch {
        return jsonError('INVALID_BODY', 'Richiesta JSON non valida.', 400, corsHeaders);
      }
      if (!parsedJoin || typeof parsedJoin !== 'object' || Array.isArray(parsedJoin)) {
        return jsonError('INVALID_BODY', 'Richiesta JSON non valida.', 400, corsHeaders);
      }
      const joinBody = parsedJoin as Record<string, unknown>;
      let resolvedPlayerName = joinBody.playerName;
      let verifiedAccountUserId: string | undefined;
      let verifiedSpecialRules: string[] | undefined;
      let verifiedIsCreator = false;
      let verifiedTitlesByGame: Record<string, string> | undefined;
      let verifiedAvatarId: string | null = null;
      let nicknameReservedByAccount = false;

      if (env.DB) {
        try {
          const accountToken = extractAccountHeaderToken(request);
          const authUser = accountToken ? await resolveSessionUser(env.DB, accountToken) : null;
          if (authUser?.nickname) {
            resolvedPlayerName = authUser.nickname;
            verifiedAccountUserId = authUser.id;
            verifiedSpecialRules = authUser.specialRules;
            verifiedIsCreator = authUser.isCreator === true;
            verifiedTitlesByGame = { ...(authUser.titlesByGame ?? {}) };
            verifiedAvatarId = authUser.avatarId ?? null;
          } else {
            // Always verify against D1 regardless of Authorization header; the Durable Object
            // enforces this strictly for new joins while still permitting verified seat rejoins.
            const candidateName = sanitizePlayerName(
              typeof joinBody.playerName === 'string' ? joinBody.playerName : '',
              'Corsaro'
            );
            nicknameReservedByAccount = await isNicknameReservedByAccount(env.DB, candidateName);
          }
        } catch {
          // Never block anonymous room joins if D1 is momentarily unavailable
        }
      }

      // Always strip any client-supplied accountUserId/specialRules/isCreator/titleCode/titlesByGame/nicknameReservedByAccount and forward only verified fields
      const forwardedJoinBody = JSON.stringify({
        uid: joinBody.uid,
        playerName: resolvedPlayerName,
        ...(typeof joinBody.reclaimSecret === 'string'
          ? { reclaimSecret: joinBody.reclaimSecret }
          : {}),
        ...(verifiedAccountUserId ? { accountUserId: verifiedAccountUserId } : {}),
        ...(verifiedSpecialRules && verifiedSpecialRules.length > 0
          ? { specialRules: verifiedSpecialRules }
          : {}),
        ...(verifiedIsCreator ? { isCreator: true } : {}),
        ...(verifiedTitlesByGame !== undefined ? { titlesByGame: verifiedTitlesByGame } : {}),
        ...(verifiedAvatarId ? { avatarId: verifiedAvatarId } : {}),
        ...(nicknameReservedByAccount ? { nicknameReservedByAccount: true } : {}),
      });

      const res = await stub.fetch('https://room.internal/join', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(request.headers.get('Authorization')
            ? { Authorization: request.headers.get('Authorization')! }
            : {}),
        },
        body: forwardedJoinBody,
      });
      return withCors(res, corsHeaders);
    }

    return jsonError('METHOD_NOT_ALLOWED', 'Metodo non consentito.', 405, corsHeaders);
  },
};
