import { constantTimeEqual, isOriginAllowed } from '../security';

const GOOGLE_JWKS_URL = 'https://www.googleapis.com/oauth2/v3/certs';
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const GOOGLE_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const OAUTH_STATE_TTL_MS = 10 * 60 * 1000;
const CLOCK_SKEW_TOLERANCE_MS = 60 * 1000;

export interface GoogleJwk extends JsonWebKey {
  kid: string;
  alg?: string;
  use?: string;
  kty: string;
}

interface JwksCacheEntry {
  keys: Map<string, GoogleJwk>;
  expiresAtMs: number;
}

let cachedGoogleJwks: JwksCacheEntry | null = null;

function base64UrlToUint8Array(input: string): Uint8Array | null {
  if (!input || !/^[A-Za-z0-9_-]+$/.test(input)) return null;
  const padded = input + '='.repeat((4 - (input.length % 4)) % 4);
  const base64 = padded.replace(/-/g, '+').replace(/_/g, '/');
  try {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  } catch {
    return null;
  }
}

function uint8ArrayToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function decodeBase64UrlJson(segment: string): Record<string, unknown> | null {
  const bytes = base64UrlToUint8Array(segment);
  if (!bytes) return null;
  try {
    const text = new TextDecoder().decode(bytes);
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

export async function sha256Hex(raw: string): Promise<string> {
  const data = new TextEncoder().encode(raw);
  const digest = await crypto.subtle.digest('SHA-256', data);
  const bytes = new Uint8Array(digest);
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

export function generateSecureAccountToken(byteLength: number = 32): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

export function isValidAccountToken(raw: unknown): raw is string {
  return typeof raw === 'string' && /^[a-f0-9]{48,128}$/i.test(raw.trim());
}

export function extractAccountHeaderToken(request: Request): string | null {
  const headerToken = request.headers.get('X-Account-Token')?.trim();
  if (headerToken && isValidAccountToken(headerToken)) {
    return headerToken;
  }
  return null;
}

export function extractAccountBearerOrHeaderToken(request: Request): string | null {
  const headerToken = extractAccountHeaderToken(request);
  if (headerToken) return headerToken;
  const auth = request.headers.get('Authorization')?.trim();
  if (!auth) return null;
  const match = /^Bearer\s+([a-f0-9]{48,128})$/i.exec(auth);
  return match ? match[1] : null;
}

function parseMaxAgeMs(cacheControl: string | null): number {
  if (!cacheControl) return 60 * 60 * 1000;
  const match = /max-age=(\d+)/i.exec(cacheControl);
  if (!match) return 60 * 60 * 1000;
  const seconds = Number(match[1]);
  if (!Number.isFinite(seconds) || seconds < 60) return 60 * 1000;
  return Math.min(seconds * 1000, 24 * 60 * 60 * 1000);
}

async function fetchGoogleJwks(
  nowMs: number,
  forceRefresh: boolean = false
): Promise<Map<string, GoogleJwk>> {
  if (!forceRefresh && cachedGoogleJwks && cachedGoogleJwks.expiresAtMs > nowMs) {
    return cachedGoogleJwks.keys;
  }
  const res = await fetch(GOOGLE_JWKS_URL, { method: 'GET' });
  if (!res.ok) {
    throw new Error(`Google JWKS fetch failed (${res.status})`);
  }
  const data = (await res.json()) as { keys?: GoogleJwk[] };
  const map = new Map<string, GoogleJwk>();
  for (const key of data.keys ?? []) {
    if (key && typeof key.kid === 'string' && key.kty === 'RSA') {
      map.set(key.kid, key);
    }
  }
  cachedGoogleJwks = {
    keys: map,
    expiresAtMs: nowMs + parseMaxAgeMs(res.headers.get('Cache-Control')),
  };
  return map;
}

export interface VerifiedGoogleIdentity {
  googleSub: string;
}

export interface VerifyGoogleIdTokenOptions {
  idToken: string;
  expectedClientId: string;
  nowMs?: number;
  /** Optional custom JWK lookup for deterministic offline unit tests. */
  resolveJwk?: (kid: string) => Promise<GoogleJwk | null>;
}

/**
 * Cryptographically verifies a Google OIDC ID Token (RS256) and returns ONLY
 * the immutable `sub` subject identifier. Name, email, and avatar are ignored.
 */
export async function verifyGoogleIdToken(
  options: VerifyGoogleIdTokenOptions
): Promise<VerifiedGoogleIdentity | null> {
  const { idToken, expectedClientId, resolveJwk } = options;
  const nowMs = options.nowMs ?? Date.now();
  if (typeof idToken !== 'string' || !expectedClientId) return null;

  const parts = idToken.trim().split('.');
  if (parts.length !== 3) return null;
  const [headerB64, payloadB64, sigB64] = parts;

  const header = decodeBase64UrlJson(headerB64);
  const payload = decodeBase64UrlJson(payloadB64);
  const sigBytes = base64UrlToUint8Array(sigB64);
  if (!header || !payload || !sigBytes) return null;

  if (header.alg !== 'RS256' || typeof header.kid !== 'string' || !header.kid) {
    return null;
  }

  // Validate standard OIDC claims before touching crypto
  const iss = payload.iss;
  if (iss !== 'https://accounts.google.com' && iss !== 'accounts.google.com') {
    return null;
  }
  if (payload.aud !== expectedClientId) {
    return null;
  }
  const exp = payload.exp;
  if (typeof exp !== 'number' || !Number.isFinite(exp) || exp * 1000 < nowMs - CLOCK_SKEW_TOLERANCE_MS) {
    return null;
  }
  const iat = payload.iat;
  if (typeof iat === 'number' && Number.isFinite(iat) && iat * 1000 > nowMs + CLOCK_SKEW_TOLERANCE_MS) {
    return null;
  }
  const sub = payload.sub;
  if (typeof sub !== 'string' || sub.length < 6 || sub.length > 128) {
    return null;
  }

  let jwk: GoogleJwk | null = null;
  if (resolveJwk) {
    jwk = await resolveJwk(header.kid);
  } else {
    let keys = await fetchGoogleJwks(nowMs, false);
    jwk = keys.get(header.kid) ?? null;
    if (!jwk) {
      keys = await fetchGoogleJwks(nowMs, true);
      jwk = keys.get(header.kid) ?? null;
    }
  }
  if (!jwk) return null;

  try {
    const publicKey = await crypto.subtle.importKey(
      'jwk',
      jwk,
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
      false,
      ['verify']
    );
    const signingInput = new TextEncoder().encode(`${headerB64}.${payloadB64}`);
    const valid = await crypto.subtle.verify(
      'RSASSA-PKCS1-v1_5',
      publicKey,
      sigBytes.buffer as ArrayBuffer,
      signingInput
    );
    if (!valid) return null;
    return { googleSub: sub };
  } catch {
    return null;
  }
}

export function isAllowedAuthReturnTo(raw: string, extraOriginsCsv?: string): boolean {
  if (!raw || raw.length > 512) return false;
  if (raw === 'biscahub://auth/callback') return true;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
    // Strip credentials or tricky paths; only exact trusted origins allowed
    if (parsed.username || parsed.password) return false;
    return isOriginAllowed(parsed.origin, extraOriginsCsv);
  } catch {
    return false;
  }
}

export function sanitizeClientAuthNonce(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return /^[A-Za-z0-9_-]{16,64}$/.test(trimmed) ? trimmed : null;
}

async function importHmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify']
  );
}

export async function signOAuthState(params: {
  returnTo: string;
  clientNonce?: string | null;
  secret: string;
  nowMs?: number;
}): Promise<string> {
  const nowMs = params.nowMs ?? Date.now();
  const cleanClientNonce = sanitizeClientAuthNonce(params.clientNonce);
  const payload = {
    r: params.returnTo,
    n: generateSecureAccountToken(12),
    ...(cleanClientNonce ? { c: cleanClientNonce } : {}),
    exp: nowMs + OAUTH_STATE_TTL_MS,
  };
  const payloadB64 = uint8ArrayToBase64Url(new TextEncoder().encode(JSON.stringify(payload)));
  const key = await importHmacKey(params.secret);
  const sigBuf = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(payloadB64));
  const sigB64 = uint8ArrayToBase64Url(new Uint8Array(sigBuf));
  return `${payloadB64}.${sigB64}`;
}

export async function verifyOAuthState(params: {
  state: string;
  secret: string;
  nowMs?: number;
}): Promise<{ returnTo: string; clientNonce?: string } | null> {
  const nowMs = params.nowMs ?? Date.now();
  const parts = params.state.split('.');
  if (parts.length !== 2) return null;
  const [payloadB64, sigB64] = parts;
  if (!payloadB64 || !sigB64) return null;

  const key = await importHmacKey(params.secret);
  const expectedBuf = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(payloadB64));
  const expectedB64 = uint8ArrayToBase64Url(new Uint8Array(expectedBuf));
  if (!constantTimeEqual(sigB64, expectedB64)) return null;

  const decoded = decodeBase64UrlJson(payloadB64);
  if (!decoded) return null;
  if (typeof decoded.r !== 'string' || typeof decoded.exp !== 'number') return null;
  if (decoded.exp < nowMs) return null;
  const clientNonce = sanitizeClientAuthNonce(typeof decoded.c === 'string' ? decoded.c : null);
  return {
    returnTo: decoded.r,
    ...(clientNonce ? { clientNonce } : {}),
  };
}

export function buildGoogleOAuthAuthorizeUrl(params: {
  clientId: string;
  redirectUri: string;
  state: string;
}): string {
  const url = new URL(GOOGLE_AUTH_URL);
  url.searchParams.set('client_id', params.clientId);
  url.searchParams.set('redirect_uri', params.redirectUri);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('scope', 'openid');
  url.searchParams.set('state', params.state);
  url.searchParams.set('prompt', 'select_account');
  return url.toString();
}

export async function exchangeGoogleAuthCodeForIdToken(params: {
  code: string;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
}): Promise<string | null> {
  const body = new URLSearchParams();
  body.set('code', params.code);
  body.set('client_id', params.clientId);
  body.set('client_secret', params.clientSecret);
  body.set('redirect_uri', params.redirectUri);
  body.set('grant_type', 'authorization_code');

  const res = await fetch(GOOGLE_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  });
  if (!res.ok) return null;
  const data = (await res.json()) as { id_token?: unknown };
  return typeof data.id_token === 'string' && data.id_token.length > 20 ? data.id_token : null;
}

export function buildReturnRedirectUrl(
  returnTo: string,
  authCode: string,
  clientNonce?: string | null
): string {
  const cleanNonce = sanitizeClientAuthNonce(clientNonce);
  if (returnTo.startsWith('biscahub://')) {
    const sep = returnTo.includes('?') ? '&' : '?';
    const nonceSuffix = cleanNonce ? `&nonce=${encodeURIComponent(cleanNonce)}` : '';
    return `${returnTo}${sep}code=${encodeURIComponent(authCode)}${nonceSuffix}`;
  }
  const url = new URL(returnTo);
  const nonceSuffix = cleanNonce ? `&auth_nonce=${encodeURIComponent(cleanNonce)}` : '';
  url.hash = `auth_code=${encodeURIComponent(authCode)}${nonceSuffix}`;
  return url.toString();
}
