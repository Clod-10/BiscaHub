/**
 * Lightweight Firebase Cloud Messaging (FCM) HTTP v1 sender for Cloudflare Workers.
 * Uses standard Web Crypto API (RS256 JWT -> Google OAuth2 access token) with zero external dependencies.
 * Credentials are read strictly from Worker Secret `FCM_SERVICE_ACCOUNT_JSON`.
 */

export interface FcmServiceAccount {
  project_id: string;
  client_email: string;
  private_key: string;
}

export interface FcmPushMessage {
  token: string;
  title: string;
  body: string;
  eventType: 'match_start' | 'turn_bid' | 'turn_play';
  roomCode: string;
  eventKey?: string;
}

export interface FcmSendResult {
  ok: boolean;
  invalidToken?: boolean;
}

const GOOGLE_OAUTH_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const FCM_SCOPE = 'https://www.googleapis.com/auth/firebase.messaging';

interface CachedAccessToken {
  projectId: string;
  clientEmail: string;
  accessToken: string;
  expiresAtMs: number;
}

let cachedAccessToken: CachedAccessToken | null = null;

export function parseFcmServiceAccount(raw: string | undefined): FcmServiceAccount | null {
  if (!raw || !raw.trim()) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<FcmServiceAccount>;
    const projectId = typeof parsed.project_id === 'string' ? parsed.project_id.trim() : '';
    const clientEmail = typeof parsed.client_email === 'string' ? parsed.client_email.trim() : '';
    const privateKey = typeof parsed.private_key === 'string' ? parsed.private_key.trim() : '';
    if (!/^[a-z0-9-]+$/.test(projectId)) return null;
    if (!clientEmail || !clientEmail.includes('@')) return null;
    if (!privateKey.includes('PRIVATE KEY')) return null;
    return {
      project_id: projectId,
      client_email: clientEmail,
      private_key: privateKey.replace(/\\n/g, '\n'),
    };
  } catch {
    return null;
  }
}

function base64UrlEncodeBytes(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlEncodeJson(obj: unknown): string {
  return base64UrlEncodeBytes(new TextEncoder().encode(JSON.stringify(obj)));
}

function pemToDerBytes(pem: string): ArrayBuffer {
  const cleaned = pem
    .replace(/-----BEGIN [A-Z0-9 ]+-----/g, '')
    .replace(/-----END [A-Z0-9 ]+-----/g, '')
    .replace(/\s+/g, '');
  const binary = atob(cleaned);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
}

async function createSignedJwt(sa: FcmServiceAccount, nowSec: number): Promise<string> {
  const header = base64UrlEncodeJson({ alg: 'RS256', typ: 'JWT' });
  const claims = base64UrlEncodeJson({
    iss: sa.client_email,
    scope: FCM_SCOPE,
    aud: GOOGLE_OAUTH_TOKEN_URL,
    iat: nowSec,
    exp: nowSec + 3600,
  });
  const signingInput = `${header}.${claims}`;

  const cryptoKey = await crypto.subtle.importKey(
    'pkcs8',
    pemToDerBytes(sa.private_key),
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['sign']
  );

  const signatureBuffer = await crypto.subtle.sign(
    'RSASSA-PKCS1-v1_5',
    cryptoKey,
    new TextEncoder().encode(signingInput)
  );
  const signature = base64UrlEncodeBytes(new Uint8Array(signatureBuffer));
  return `${signingInput}.${signature}`;
}

async function getFcmAccessToken(sa: FcmServiceAccount, nowMs: number = Date.now()): Promise<string | null> {
  if (
    cachedAccessToken &&
    cachedAccessToken.projectId === sa.project_id &&
    cachedAccessToken.clientEmail === sa.client_email &&
    nowMs < cachedAccessToken.expiresAtMs - 60_000
  ) {
    return cachedAccessToken.accessToken;
  }

  try {
    const assertion = await createSignedJwt(sa, Math.floor(nowMs / 1000));
    const form = new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion,
    });
    const res = await fetch(GOOGLE_OAUTH_TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form.toString(),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { access_token?: string; expires_in?: number };
    if (!data.access_token) return null;
    const expiresInSec = typeof data.expires_in === 'number' && data.expires_in > 120 ? data.expires_in : 3000;
    cachedAccessToken = {
      projectId: sa.project_id,
      clientEmail: sa.client_email,
      accessToken: data.access_token,
      expiresAtMs: nowMs + expiresInSec * 1000,
    };
    return data.access_token;
  } catch {
    return null;
  }
}

export async function sendFcmDataPush(
  serviceAccountJson: string | undefined,
  msg: FcmPushMessage
): Promise<FcmSendResult> {
  const sa = parseFcmServiceAccount(serviceAccountJson);
  if (!sa) return { ok: false };

  const accessToken = await getFcmAccessToken(sa);
  if (!accessToken) return { ok: false };

  const endpoint = `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(sa.project_id)}/messages:send`;
  const payload = {
    message: {
      token: msg.token,
      android: {
        priority: 'HIGH',
        ttl: '120s',
      },
      data: {
        title: msg.title,
        body: msg.body,
        eventType: msg.eventType,
        roomCode: msg.roomCode,
        ...(msg.eventKey ? { eventKey: msg.eventKey } : {}),
      },
    },
  };

  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json; charset=utf-8',
      },
      body: JSON.stringify(payload),
    });
    if (res.ok) {
      return { ok: true };
    }
    let errorText = '';
    try {
      errorText = await res.text();
    } catch {
      errorText = '';
    }
    const invalidToken =
      res.status === 404 ||
      errorText.includes('UNREGISTERED') ||
      errorText.includes('registration-token-not-registered') ||
      (res.status === 400 && errorText.includes('Invalid registration token'));
    return { ok: false, invalidToken };
  } catch {
    return { ok: false };
  }
}
