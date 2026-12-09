const PLAYER_UID_STORAGE_KEY = 'biscahub_player_uid_v1';
const PLAYER_RECLAIM_SECRET_STORAGE_KEY = 'biscahub_player_secret_v1';

let memoryFallbackUid: string | null = null;
let memoryFallbackSecret: string | null = null;

function generateRandomHex(byteLength: number): string {
  const bytes = new Uint8Array(byteLength);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  let hex = '';
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }
  return hex;
}

function generateAnonymousPirateUid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `pirate_${crypto.randomUUID().replace(/-/g, '')}`;
  }
  return `pirate_${generateRandomHex(16)}`;
}

function isValidStoredUid(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(value);
}

function isValidReclaimSecret(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{24,128}$/i.test(value);
}

/**
 * Returns a stable, non-secret anonymous guest identifier for this browser/device.
 * Note: Cryptographic room session tokens are NEVER stored in localStorage;
 * they remain strictly in JS memory inside `roomService.ts`.
 */
export function getOrCreatePlayerUid(): string {
  if (memoryFallbackUid) {
    return memoryFallbackUid;
  }
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const existing = window.localStorage.getItem(PLAYER_UID_STORAGE_KEY);
      if (isValidStoredUid(existing)) {
        memoryFallbackUid = existing;
        return existing;
      }
      const created = generateAnonymousPirateUid();
      window.localStorage.setItem(PLAYER_UID_STORAGE_KEY, created);
      memoryFallbackUid = created;
      return created;
    }
  } catch {
    // Ignore private-mode / storage restrictions
  }
  const created = generateAnonymousPirateUid();
  memoryFallbackUid = created;
  return created;
}

/**
 * Returns a private per-device secret used strictly on HTTP /create and /join
 * to prove seat ownership after a page reload without ever broadcasting it to other players.
 */
export function getOrCreatePlayerReclaimSecret(): string {
  if (memoryFallbackSecret) {
    return memoryFallbackSecret;
  }
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const existing = window.localStorage.getItem(PLAYER_RECLAIM_SECRET_STORAGE_KEY);
      if (isValidReclaimSecret(existing)) {
        memoryFallbackSecret = existing;
        return existing;
      }
      const created = generateRandomHex(24);
      window.localStorage.setItem(PLAYER_RECLAIM_SECRET_STORAGE_KEY, created);
      memoryFallbackSecret = created;
      return created;
    }
  } catch {
    // Ignore private-mode / storage restrictions
  }
  const created = generateRandomHex(24);
  memoryFallbackSecret = created;
  return created;
}
