/**
 * Cloudflare Workers + Durable Objects realtime backend configuration.
 *
 * Once you deploy `cloudflare-worker` via GitHub Actions, either:
 *  - set `VITE_REALTIME_URL` in your build environment, OR
 *  - paste your `https://biscahub-realtime.<subdomain>.workers.dev` URL into
 *    `DEFAULT_REALTIME_WORKER_URL` below.
 */
export const DEFAULT_REALTIME_WORKER_URL = 'https://biscahub-realtime.claudiomuzi1999.workers.dev';

function normalizeBaseUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  return trimmed.replace(/\/+$/, '');
}

export function getRealtimeBaseUrl(): string {
  const envUrl =
    typeof import.meta !== 'undefined' && import.meta.env
      ? (import.meta.env.VITE_REALTIME_URL as string | undefined)
      : undefined;
  return normalizeBaseUrl(envUrl || DEFAULT_REALTIME_WORKER_URL);
}

export function isRealtimeConfigured(): boolean {
  const base = getRealtimeBaseUrl();
  return base.startsWith('https://') || base.startsWith('http://');
}

export function getRealtimeWsBaseUrl(): string {
  const base = getRealtimeBaseUrl();
  if (!base) return '';
  if (base.startsWith('https://')) {
    return `wss://${base.slice('https://'.length)}`;
  }
  if (base.startsWith('http://')) {
    return `ws://${base.slice('http://'.length)}`;
  }
  return base;
}

export const REALTIME_NOT_CONFIGURED_MESSAGE =
  'Server multiplayer Cloudflare non ancora collegato. Completa la configurazione del Worker (o gioca subito coi Bot!).';
