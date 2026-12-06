import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Check, Download, Sparkles, X } from 'lucide-react';
import {
  fetchLatestApkRelease,
  isRemoteReleaseNewer,
  type LatestApkReleaseInfo,
} from '../utils/appUpdate';

interface CapacitorAppInfo {
  version?: string;
  build?: string;
}

interface CapacitorBridgeWindow {
  Capacitor?: {
    isNativePlatform?: () => boolean;
    Plugins?: {
      App?: {
        getInfo?: () => Promise<CapacitorAppInfo>;
        addListener?: (
          event: 'appStateChange',
          cb: (state: { isActive: boolean }) => void
        ) => Promise<{ remove?: () => Promise<void> }>;
      };
    };
  };
}

const CHECK_COOLDOWN_MS = 5 * 60 * 1000;

export const AppUpdateBanner: React.FC = () => {
  const [updateInfo, setUpdateInfo] = useState<{
    currentVersion: string;
    remote: LatestApkReleaseInfo;
  } | null>(null);
  const [dismissedVersion, setDismissedVersion] = useState<string | null>(null);
  const [downloadTriggered, setDownloadTriggered] = useState(false);
  const [downloadNonce, setDownloadNonce] = useState(() => Date.now());
  const lastCheckAtRef = useRef<number>(0);

  const isNativeCapacitor =
    typeof window !== 'undefined' &&
    Boolean((window as unknown as CapacitorBridgeWindow).Capacitor?.isNativePlatform?.());

  const runCheck = useCallback(async () => {
    if (!isNativeCapacitor) return;
    if (typeof navigator !== 'undefined' && !navigator.onLine) return;
    const now = Date.now();
    if (now - lastCheckAtRef.current < CHECK_COOLDOWN_MS) return;
    lastCheckAtRef.current = now;

    let currentVersion =
      typeof __BISCAHUB_VERSION__ === 'string' && __BISCAHUB_VERSION__ !== '0.0.0'
        ? __BISCAHUB_VERSION__
        : '1.0.0';
    let currentBuildCode: number | null = null;

    const appPlugin = (window as unknown as CapacitorBridgeWindow).Capacitor?.Plugins?.App;
    if (appPlugin?.getInfo) {
      try {
        const info = await appPlugin.getInfo();
        if (typeof info?.version === 'string' && info.version.trim().length > 0) {
          currentVersion = info.version.trim();
        }
        const parsedBuild = Number(info?.build);
        if (Number.isInteger(parsedBuild) && parsedBuild > 0) {
          currentBuildCode = parsedBuild;
        }
      } catch {
        // Ignore Capacitor getInfo failures and fall back to build-time version
      }
    }

    const remote = await fetchLatestApkRelease();
    if (!remote) return;

    if (isRemoteReleaseNewer(currentVersion, currentBuildCode, remote)) {
      setUpdateInfo({ currentVersion, remote });
    }
  }, [isNativeCapacitor]);

  useEffect(() => {
    if (!isNativeCapacitor) return;
    void runCheck();

    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        void runCheck();
      }
    };
    document.addEventListener('visibilitychange', onVisible);

    const appPlugin = (window as unknown as CapacitorBridgeWindow).Capacitor?.Plugins?.App;
    let cancelled = false;
    let handle: { remove?: () => Promise<void> } | null = null;
    if (appPlugin?.addListener) {
      void Promise.resolve(
        appPlugin.addListener('appStateChange', (state) => {
          if (!cancelled && state?.isActive) {
            void runCheck();
          }
        })
      )
        .then((res) => {
          if (cancelled) {
            void res?.remove?.().catch(() => {});
          } else {
            handle = res ?? null;
          }
        })
        .catch(() => {});
    }

    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', onVisible);
      void handle?.remove?.().catch(() => {});
    };
  }, [isNativeCapacitor, runCheck]);

  if (!isNativeCapacitor || !updateInfo) return null;
  if (dismissedVersion === updateInfo.remote.version) return null;

  const downloadHref = `${updateInfo.remote.downloadUrl}${
    updateInfo.remote.downloadUrl.includes('?') ? '&' : '?'
  }v=${encodeURIComponent(updateInfo.remote.version)}-${downloadNonce}`;

  return (
    <div
      role="dialog"
      aria-label="Aggiornamento disponibile"
      data-testid="app-update-banner"
      className="fixed inset-x-3 bottom-3 sm:inset-x-auto sm:right-4 sm:bottom-4 z-50 sm:w-full sm:max-w-sm rounded-xl bg-[#19120d]/95 border border-[#d4a74a]/65 p-4 shadow-2xl backdrop-blur-md"
    >
      <div className="flex items-start gap-3">
        <div className="w-9 h-9 rounded-lg bg-[#261b12] border border-[#d4a74a]/45 flex items-center justify-center text-[#f5d078] shrink-0">
          {downloadTriggered ? (
            <Check className="w-4 h-4 text-[#34d399]" />
          ) : (
            <Sparkles className="w-4 h-4" />
          )}
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-center justify-between gap-2">
            <h3 className="font-display text-sm font-bold text-[#fdf8ec]">
              {downloadTriggered
                ? 'Download aggiornamento avviato'
                : `Nuova versione v${updateInfo.remote.version}`}
            </h3>
            <button
              type="button"
              onClick={() => setDismissedVersion(updateInfo.remote.version)}
              aria-label="Chiudi avviso aggiornamento"
              className="p-1 -mr-1 -mt-1 rounded-md text-[#cbbba0] hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
          <p className="text-xs text-[#cbbba0] leading-relaxed mt-1">
            {downloadTriggered
              ? 'Al termine del download tocca la notifica Android (o apri BiscaHub.apk) per completare l’aggiornamento automatico dell’app.'
              : `È disponibile BiscaHub v${updateInfo.remote.version} (versione attuale v${updateInfo.currentVersion}). Scarica e installa per avere le ultime correzioni.`}
          </p>
          <div className="mt-3 flex items-center gap-2">
            <a
              href={downloadHref}
              target="_blank"
              rel="noopener noreferrer"
              data-testid="app-update-download-btn"
              onClick={() => {
                setDownloadNonce(Date.now());
                setDownloadTriggered(true);
              }}
              className="flex-1 inline-flex items-center justify-center gap-1.5 h-9 px-3 rounded-lg bg-[#d4a74a] text-[#140e09] text-xs font-semibold hover:bg-[#e5b95f] transition-colors cursor-pointer whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5 shrink-0" />
              <span>{downloadTriggered ? 'Scarica di nuovo' : 'Scarica e aggiorna'}</span>
            </a>
            {!downloadTriggered && (
              <button
                type="button"
                onClick={() => setDismissedVersion(updateInfo.remote.version)}
                className="h-9 px-3 rounded-lg border border-white/15 text-xs font-medium text-[#e6dac3] hover:bg-white/10 transition-colors cursor-pointer whitespace-nowrap"
              >
                Più tardi
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
