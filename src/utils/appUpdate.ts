export const GITHUB_LATEST_RELEASE_API_URL =
  'https://api.github.com/repos/Clod-10/BiscaHub/releases/latest';
export const LATEST_APK_DOWNLOAD_URL =
  'https://github.com/Clod-10/BiscaHub/releases/latest/download/BiscaHub.apk';
export const APP_DISPLAY_VERSION_FALLBACK = '1.8';
export const MANUAL_APP_UPDATE_CHECK_EVENT = 'biscahub:manual-update-check';

export interface ManualAppUpdateEventDetail {
  currentVersion: string;
  remote: LatestApkReleaseInfo;
}

export function formatAppDisplayVersion(
  buildVersion?: string | null,
  nativeVersion?: string | null
): string {
  const normalize = (raw?: string | null): string | null => {
    if (typeof raw !== 'string') return null;
    const cleaned = raw.trim().replace(/^v/i, '');
    if (!cleaned || cleaned === '0.0.0') return null;
    return cleaned;
  };
  const resolved =
    normalize(nativeVersion) ??
    normalize(buildVersion) ??
    APP_DISPLAY_VERSION_FALLBACK;
  return `v${resolved}`;
}

export interface LatestApkReleaseInfo {
  version: string;
  buildCode: number | null;
  downloadUrl: string;
  publishedAt: string | null;
}

export function parseVersionParts(raw: string | null | undefined): number[] | null {
  if (typeof raw !== 'string') return null;
  const match = raw.trim().match(/v?(\d+(?:\.\d+)+)/i);
  if (!match) return null;
  const parts = match[1].split('.').map((segment) => Number(segment));
  if (parts.length === 0 || parts.some((n) => !Number.isInteger(n) || n < 0)) {
    return null;
  }
  return parts;
}

export function compareAppVersions(a: string, b: string): number {
  const pa = parseVersionParts(a);
  const pb = parseVersionParts(b);
  if (!pa || !pb) return 0;
  const maxLen = Math.max(pa.length, pb.length);
  for (let i = 0; i < maxLen; i++) {
    const va = pa[i] ?? 0;
    const vb = pb[i] ?? 0;
    if (va > vb) return 1;
    if (va < vb) return -1;
  }
  return 0;
}

export function parseLatestApkReleaseInfo(payload: unknown): LatestApkReleaseInfo | null {
  if (!payload || typeof payload !== 'object') return null;
  const data = payload as {
    tag_name?: unknown;
    name?: unknown;
    body?: unknown;
    published_at?: unknown;
    assets?: unknown;
  };

  const bodyStr = typeof data.body === 'string' ? data.body : '';
  const nameStr = typeof data.name === 'string' ? data.name : '';
  const tagStr = typeof data.tag_name === 'string' ? data.tag_name : '';

  const taggedVersionMatch = bodyStr.match(/\[version:\s*v?(\d+(?:\.\d+)+)\s*\]/i);
  const titleVersionMatch = nameStr.match(/v?(\d+(?:\.\d+)+)/i);
  const tagVersionMatch = tagStr.match(/v?(\d+(?:\.\d+)+)/i);
  const bodyVersionMatch = bodyStr.match(/v?(\d+(?:\.\d+)+)/i);

  const rawVersion =
    taggedVersionMatch?.[1] ??
    titleVersionMatch?.[1] ??
    tagVersionMatch?.[1] ??
    bodyVersionMatch?.[1] ??
    null;

  if (!rawVersion || !parseVersionParts(rawVersion)) {
    return null;
  }

  const buildCodeMatch = bodyStr.match(/\[versionCode:\s*(\d+)\s*\]/i);
  const parsedBuild = buildCodeMatch ? Number(buildCodeMatch[1]) : null;
  const buildCode =
    parsedBuild !== null && Number.isInteger(parsedBuild) && parsedBuild > 0
      ? parsedBuild
      : null;

  let downloadUrl = LATEST_APK_DOWNLOAD_URL;
  if (Array.isArray(data.assets)) {
    for (const item of data.assets) {
      if (!item || typeof item !== 'object') continue;
      const asset = item as { name?: unknown; browser_download_url?: unknown };
      if (
        typeof asset.name === 'string' &&
        asset.name.toLowerCase().endsWith('.apk') &&
        typeof asset.browser_download_url === 'string' &&
        asset.browser_download_url.startsWith('https://')
      ) {
        downloadUrl = asset.browser_download_url;
        break;
      }
    }
  }

  return {
    version: rawVersion,
    buildCode,
    downloadUrl,
    publishedAt: typeof data.published_at === 'string' ? data.published_at : null,
  };
}

export function isRemoteReleaseNewer(
  currentVersion: string | null | undefined,
  currentBuildCode: number | null | undefined,
  remote: LatestApkReleaseInfo | null | undefined
): boolean {
  if (!remote || !currentVersion) return false;
  const currentParts = parseVersionParts(currentVersion);
  const remoteParts = parseVersionParts(remote.version);
  if (!currentParts || !remoteParts) return false;
  if (currentParts.every((n) => n === 0)) return false;

  const cmp = compareAppVersions(remote.version, currentVersion);
  if (cmp > 0) return true;
  if (cmp < 0) return false;

  if (
    typeof currentBuildCode === 'number' &&
    Number.isFinite(currentBuildCode) &&
    currentBuildCode > 0 &&
    remote.buildCode !== null &&
    remote.buildCode > currentBuildCode
  ) {
    return true;
  }

  return false;
}

export async function fetchLatestApkRelease(
  fetchImpl: typeof fetch = fetch
): Promise<LatestApkReleaseInfo | null> {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timeoutId = controller ? setTimeout(() => controller.abort(), 8_000) : null;
  try {
    const response = await fetchImpl(GITHUB_LATEST_RELEASE_API_URL, {
      headers: { Accept: 'application/vnd.github+json' },
      cache: 'no-store',
      ...(controller ? { signal: controller.signal } : {}),
    });
    if (!response.ok) return null;
    const json: unknown = await response.json();
    return parseLatestApkReleaseInfo(json);
  } catch {
    return null;
  } finally {
    if (timeoutId !== null) {
      clearTimeout(timeoutId);
    }
  }
}

export function formatUpdateBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 MB';
  const mb = bytes / (1024 * 1024);
  if (mb >= 10) return `${mb.toFixed(1)} MB`;
  if (mb >= 0.1) return `${mb.toFixed(1)} MB`;
  const kb = Math.max(1, Math.round(bytes / 1024));
  return `${kb} KB`;
}

export function formatDownloadProgressText(
  downloadedBytes: number,
  totalBytes: number,
  progressPct: number
): string {
  const pct =
    totalBytes > 0
      ? Math.max(0, Math.min(100, Math.round(progressPct)))
      : -1;
  if (totalBytes > 0) {
    return `${pct}% · ${formatUpdateBytes(downloadedBytes)} / ${formatUpdateBytes(totalBytes)}`;
  }
  if (downloadedBytes > 0) {
    return `${formatUpdateBytes(downloadedBytes)} scaricati`;
  }
  return 'Connessione al server...';
}

