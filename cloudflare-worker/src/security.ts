export const MAX_HTTP_BODY_BYTES = 8_192;
export const MAX_WS_MESSAGE_BYTES = 8_192;

const DEFAULT_ALLOWED_ORIGINS = new Set<string>([
  'https://biscahub.ai.studio',
  'http://localhost:3000',
  'http://127.0.0.1:3000',
  'https://localhost',
  'http://localhost',
  'capacitor://localhost',
]);

export function isOriginAllowed(origin: string | null, extraOriginsCsv?: string): boolean {
  if (!origin) return false;
  if (DEFAULT_ALLOWED_ORIGINS.has(origin)) {
    return true;
  }
  try {
    const parsed = new URL(origin);
    if (parsed.protocol === 'https:' && parsed.hostname.endsWith('.run.app')) {
      return true;
    }
    if (parsed.protocol === 'https:' && parsed.hostname.endsWith('.ai.studio')) {
      return true;
    }
    if (
      parsed.protocol === 'https:' &&
      parsed.hostname.endsWith('.workers.dev') &&
      parsed.hostname.startsWith('biscahub')
    ) {
      return true;
    }
  } catch {
    return false;
  }
  if (extraOriginsCsv) {
    const extras = extraOriginsCsv
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (extras.includes(origin)) {
      return true;
    }
  }
  return false;
}

export function buildCorsHeaders(
  origin: string | null,
  extraOriginsCsv?: string
): Record<string, string> {
  const headers: Record<string, string> = {
    'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Account-Token',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
  if (origin && isOriginAllowed(origin, extraOriginsCsv)) {
    headers['Access-Control-Allow-Origin'] = origin;
  }
  return headers;
}

export function generateSessionToken(): string {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

export function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export function sanitizeRoomCode(raw: string): string {
  return raw
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 12);
}

export function isValidRoomCode(code: string): boolean {
  return /^[A-Z0-9]{4,12}$/.test(code);
}

export function isValidUserId(uid: string): boolean {
  return /^[a-zA-Z0-9_-]{4,128}$/.test(uid);
}

export function createCryptoRng(): () => number {
  return () => {
    const buf = new Uint32Array(2);
    crypto.getRandomValues(buf);
    // 53-bit uniform double in [0, 1)
    const high = buf[0] >>> 5; // 27 bits
    const low = buf[1] >>> 6; // 26 bits
    return (high * 67108864 + low) / 9007199254740992;
  };
}

export function isValidReclaimSecret(secret: unknown): secret is string {
  return typeof secret === 'string' && /^[a-f0-9]{24,128}$/i.test(secret);
}

export function stripUnsafeUnicode(raw: string): string {
  return raw
    .replace(/[\u0000-\u001F\u007F]/g, '')
    .replace(/[\u200B\u200C\u200E\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g, '');
}

export function sliceCodePoints(raw: string, maxChars: number): string {
  return Array.from(raw).slice(0, maxChars).join('');
}

export function sanitizePlayerName(raw: string, fallback: string = 'Pirata'): string {
  if (typeof raw !== 'string') return fallback;
  const cleaned = stripUnsafeUnicode(raw).trim().replace(/\s+/g, ' ');
  const trimmed = sliceCodePoints(cleaned, 24).trim();
  return trimmed || fallback;
}

export function normalizePlayerNameKey(name: string): string {
  if (typeof name !== 'string') return '';
  return stripUnsafeUnicode(name).trim().replace(/\s+/g, ' ').toLowerCase();
}

export function generateRandomRoomCode(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  let code = '';
  for (let i = 0; i < 6; i++) {
    code += chars[bytes[i] % chars.length];
  }
  return code;
}

export function extractBearerToken(authHeader: string | null): string | null {
  if (!authHeader) return null;
  const match = /^Bearer\s+([a-f0-9]{32,128})$/i.exec(authHeader.trim());
  return match ? match[1] : null;
}

export function extractWsSubprotocolToken(
  protocolHeader: string | null,
  expectedProtocol: string
): { acceptedProtocol: string | null; token: string | null } {
  if (!protocolHeader) {
    return { acceptedProtocol: null, token: null };
  }
  const parts = protocolHeader
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean);
  const acceptedProtocol = parts.includes(expectedProtocol) ? expectedProtocol : null;
  let token: string | null = null;
  for (const part of parts) {
    if (part.startsWith('token.')) {
      const candidate = part.slice('token.'.length);
      if (/^[a-f0-9]{32,128}$/i.test(candidate)) {
        token = candidate;
      }
    }
  }
  return { acceptedProtocol, token };
}
