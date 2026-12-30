import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Check, Download, RefreshCw, ShieldCheck, Sparkles, X } from 'lucide-react';
import {
  fetchLatestApkRelease,
  formatDownloadProgressText,
  isRemoteReleaseNewer,
  MANUAL_APP_UPDATE_CHECK_EVENT,
  type LatestApkReleaseInfo,
  type ManualAppUpdateEventDetail,
} from '../utils/appUpdate';

interface CapacitorAppInfo {
  version?: string;
  build?: string;
}

interface BiscaUpdaterProgressEvent {
  stage?: 'downloading' | 'ready';
  progress?: number;
  downloadedBytes?: number;
  totalBytes?: number;
}

type BiscaUpdaterInstallStatus = 'installer_opened' | 'needs_permission' | 'missing';

interface BiscaUpdaterPlugin {
  downloadAndInstall: (options: { url: string }) => Promise<{ status?: BiscaUpdaterInstallStatus }>;
  installDownloadedApk: () => Promise<{ status?: BiscaUpdaterInstallStatus }>;
  canInstallPackages: () => Promise<{ allowed?: boolean }>;
  openInstallPermissionSettings: () => Promise<{ opened?: boolean }>;
  cleanupCachedApks: () => Promise<{ cleaned?: boolean }>;
  addListener?: (
    event: 'downloadProgress',
    cb: (event: BiscaUpdaterProgressEvent) => void
  ) => Promise<{ remove?: () => Promise<void> }>;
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
      BiscaUpdater?: BiscaUpdaterPlugin;
    };
  };
}

type UpdateUiPhase =
  | 'available'
  | 'downloading'
  | 'needs_permission'
  | 'installing'
  | 'legacy_browser_download'
  | 'error';

const CHECK_COOLDOWN_MS = 5 * 60 * 1000;
const FAILED_CHECK_COOLDOWN_MS = 30 * 1000;
const DISMISSED_UPDATE_SESSION_KEY = 'biscahub_dismissed_update_v1';

function readDismissedUpdateVersion(): string | null {
  try {
    if (typeof sessionStorage === 'undefined') return null;
    return sessionStorage.getItem(DISMISSED_UPDATE_SESSION_KEY);
  } catch {
    return null;
  }
}

export const AppUpdateBanner: React.FC = () => {
  const [updateInfo, setUpdateInfo] = useState<{
    currentVersion: string;
    remote: LatestApkReleaseInfo;
  } | null>(null);
  const [dismissedVersion, setDismissedVersion] = useState<string | null>(() =>
    readDismissedUpdateVersion()
  );
  const [phase, setPhase] = useState<UpdateUiPhase>('available');
  const [progressState, setProgressState] = useState<{
    progress: number;
    downloadedBytes: number;
    totalBytes: number;
  }>({ progress: 0, downloadedBytes: 0, totalBytes: -1 });
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [downloadNonce, setDownloadNonce] = useState(() => Date.now());
  const lastCheckAtRef = useRef<number>(0);
  const mountedRef = useRef<boolean>(true);
  const phaseRef = useRef<UpdateUiPhase>('available');
  phaseRef.current = phase;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (typeof document === 'undefined') return;
    if (phase === 'downloading') {
      document.documentElement.dataset.apkDownloading = '1';
    } else {
      delete document.documentElement.dataset.apkDownloading;
    }
    return () => {
      delete document.documentElement.dataset.apkDownloading;
    };
  }, [phase]);

  let bridge: CapacitorBridgeWindow['Capacitor'] | undefined;
  let isNativeCapacitor = false;
  let updaterPlugin: BiscaUpdaterPlugin | undefined;
  try {
    bridge =
      typeof window !== 'undefined'
        ? (window as unknown as CapacitorBridgeWindow).Capacitor
        : undefined;
    isNativeCapacitor = Boolean(bridge?.isNativePlatform?.());
    updaterPlugin = isNativeCapacitor ? bridge?.Plugins?.BiscaUpdater : undefined;
  } catch {
    isNativeCapacitor = false;
    updaterPlugin = undefined;
  }
  const hasNativeUpdater = Boolean(updaterPlugin?.downloadAndInstall);

  const runCheck = useCallback(async () => {
    if (!isNativeCapacitor) return;
    if (phaseRef.current === 'downloading' || phaseRef.current === 'needs_permission' || phaseRef.current === 'installing') {
      return;
    }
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
    if (!mountedRef.current) return;
    if (!remote) {
      // Allow a retry sooner than 5 min after a transient network error
      lastCheckAtRef.current = Date.now() - (CHECK_COOLDOWN_MS - FAILED_CHECK_COOLDOWN_MS);
      return;
    }

    if (isRemoteReleaseNewer(currentVersion, currentBuildCode, remote)) {
      setUpdateInfo({ currentVersion, remote });
    }
  }, [isNativeCapacitor]);

  const resumeInstallIfPermitted = useCallback(async () => {
    if (!updaterPlugin || phaseRef.current !== 'needs_permission') return;
    try {
      const perm = await updaterPlugin.canInstallPackages();
      if (!perm?.allowed) return;
      const result = await updaterPlugin.installDownloadedApk();
      if (result?.status === 'installer_opened') {
        setPhase('installing');
        setErrorMessage(null);
      } else if (result?.status === 'missing') {
        setPhase('available');
      }
    } catch {
      setPhase('error');
      setErrorMessage('Impossibile aprire il programma di installazione Android.');
    }
  }, [updaterPlugin]);

  useEffect(() => {
    if (!isNativeCapacitor) return;
    void runCheck();

    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        void runCheck();
        void resumeInstallIfPermitted();
      }
    };
    document.addEventListener('visibilitychange', onVisible);

    let appPlugin: NonNullable<NonNullable<CapacitorBridgeWindow['Capacitor']>['Plugins']>['App'] | undefined;
    try {
      appPlugin = (window as unknown as CapacitorBridgeWindow).Capacitor?.Plugins?.App;
    } catch {
      appPlugin = undefined;
    }
    let cancelled = false;
    let appHandle: { remove?: () => Promise<void> } | null = null;
    if (appPlugin?.addListener) {
      try {
        void Promise.resolve(
          appPlugin.addListener('appStateChange', (state) => {
            if (!cancelled && state?.isActive) {
              void runCheck();
              void resumeInstallIfPermitted();
            }
          })
        )
          .then((res) => {
            if (cancelled) {
              void res?.remove?.().catch(() => {});
            } else {
              appHandle = res ?? null;
            }
          })
          .catch(() => {});
      } catch {
        // Ignore synchronous Capacitor bridge listener errors
      }
    }

    let progressHandle: { remove?: () => Promise<void> } | null = null;
    if (updaterPlugin?.addListener) {
      try {
        void Promise.resolve(
          updaterPlugin.addListener('downloadProgress', (ev) => {
            if (cancelled) return;
            setProgressState({
              progress: typeof ev?.progress === 'number' ? ev.progress : 0,
              downloadedBytes: typeof ev?.downloadedBytes === 'number' ? ev.downloadedBytes : 0,
              totalBytes: typeof ev?.totalBytes === 'number' ? ev.totalBytes : -1,
            });
          })
        )
          .then((res) => {
            if (cancelled) {
              void res?.remove?.().catch(() => {});
            } else {
              progressHandle = res ?? null;
            }
          })
          .catch(() => {});
      } catch {
        // Ignore synchronous Capacitor bridge listener errors
      }
    }

    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', onVisible);
      void appHandle?.remove?.().catch(() => {});
      void progressHandle?.remove?.().catch(() => {});
    };
  }, [isNativeCapacitor, resumeInstallIfPermitted, runCheck, updaterPlugin]);

  useEffect(() => {
    if (!isNativeCapacitor) return;
    const onManualUpdate = (ev: Event) => {
      const detail = (ev as CustomEvent<ManualAppUpdateEventDetail>).detail;
      if (!detail?.remote) return;
      try {
        sessionStorage.removeItem(DISMISSED_UPDATE_SESSION_KEY);
      } catch {
        // Ignore storage errors
      }
      setDismissedVersion(null);
      setUpdateInfo({
        currentVersion: detail.currentVersion,
        remote: detail.remote,
      });
      if (
        phaseRef.current !== 'downloading' &&
        phaseRef.current !== 'needs_permission' &&
        phaseRef.current !== 'installing'
      ) {
        setPhase('available');
        setErrorMessage(null);
      }
    };
    window.addEventListener(MANUAL_APP_UPDATE_CHECK_EVENT, onManualUpdate);
    return () => {
      window.removeEventListener(MANUAL_APP_UPDATE_CHECK_EVENT, onManualUpdate);
    };
  }, [isNativeCapacitor]);

  const handleStartNativeUpdate = async () => {
    if (!updateInfo || !updaterPlugin) return;
    setErrorMessage(null);
    setProgressState({ progress: 0, downloadedBytes: 0, totalBytes: -1 });
    setPhase('downloading');
    try {
      const result = await updaterPlugin.downloadAndInstall({
        url: updateInfo.remote.downloadUrl,
      });
      if (result?.status === 'needs_permission') {
        setPhase('needs_permission');
      } else if (result?.status === 'installer_opened') {
        setPhase('installing');
      } else {
        setPhase('error');
        setErrorMessage('File di aggiornamento non pronto. Riprova.');
      }
    } catch (err: unknown) {
      const msg =
        err && typeof err === 'object' && 'message' in err && typeof err.message === 'string'
          ? err.message
          : 'Download dell’aggiornamento non riuscito.';
      setPhase('error');
      setErrorMessage(msg);
    }
  };

  const handleOpenPermissionSettings = async () => {
    if (!updaterPlugin) return;
    try {
      await updaterPlugin.openInstallPermissionSettings();
    } catch {
      setPhase('error');
      setErrorMessage('Apri Impostazioni > App > BiscaHub > Installa app sconosciute.');
    }
  };

  const handleReopenInstaller = async () => {
    if (!updaterPlugin) return;
    try {
      const result = await updaterPlugin.installDownloadedApk();
      if (result?.status === 'needs_permission') {
        setPhase('needs_permission');
      } else if (result?.status === 'missing') {
        await handleStartNativeUpdate();
      } else {
        setPhase('installing');
      }
    } catch {
      setPhase('error');
      setErrorMessage('Impossibile riaprire il programma di installazione.');
    }
  };

  const handleDismiss = () => {
    if (!updateInfo) return;
    if (phase === 'downloading') return;
    setDismissedVersion(updateInfo.remote.version);
    try {
      sessionStorage.setItem(DISMISSED_UPDATE_SESSION_KEY, updateInfo.remote.version);
    } catch {
      // Ignore storage errors
    }
    void updaterPlugin?.cleanupCachedApks?.().catch(() => {});
  };

  if (!isNativeCapacitor || !updateInfo) return null;
  if (dismissedVersion === updateInfo.remote.version) return null;

  const downloadHref = `${updateInfo.remote.downloadUrl}${
    updateInfo.remote.downloadUrl.includes('?') ? '&' : '?'
  }v=${encodeURIComponent(updateInfo.remote.version)}-${downloadNonce}`;

  const pct =
    progressState.totalBytes > 0
      ? Math.max(0, Math.min(100, Math.round(progressState.progress)))
      : null;

  return (
    <div
      role="dialog"
      aria-label="Aggiornamento disponibile"
      data-testid="app-update-banner"
      className="fixed inset-x-3 bottom-3 sm:inset-x-auto sm:right-4 sm:bottom-4 z-[70] sm:w-full sm:max-w-sm rounded-xl bg-[#19120d]/95 border border-[#d4a74a]/65 p-4 shadow-2xl backdrop-blur-md"
    >
      <div className="flex items-start gap-3">
        <div className="w-9 h-9 rounded-lg bg-[#261b12] border border-[#d4a74a]/45 flex items-center justify-center text-[#f5d078] shrink-0">
          {phase === 'installing' || phase === 'legacy_browser_download' ? (
            <Check className="w-4 h-4 text-[#34d399]" />
          ) : phase === 'needs_permission' ? (
            <ShieldCheck className="w-4 h-4 text-[#f5d078]" />
          ) : (
            <Sparkles className="w-4 h-4" />
          )}
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-center justify-between gap-2">
            <h3 className="font-display text-sm font-bold text-[#fdf8ec]">
              {phase === 'downloading'
                ? 'Download aggiornamento...'
                : phase === 'needs_permission'
                  ? 'Autorizzazione richiesta'
                  : phase === 'installing'
                    ? 'Aggiornamento pronto'
                    : phase === 'legacy_browser_download'
                      ? 'Download aggiornamento avviato'
                      : phase === 'error'
                        ? 'Aggiornamento non riuscito'
                        : 'Nuovo Aggiornamento'}
            </h3>
            {phase !== 'downloading' && (
              <button
                type="button"
                onClick={handleDismiss}
                aria-label="Chiudi avviso aggiornamento"
                className="p-1 -mr-1 -mt-1 rounded-md text-[#cbbba0] hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>

          <p className="text-xs text-[#cbbba0] leading-relaxed mt-1">
            {phase === 'downloading'
              ? formatDownloadProgressText(
                  progressState.downloadedBytes,
                  progressState.totalBytes,
                  progressState.progress
                )
              : phase === 'needs_permission'
                ? "Consenti l'installazione da sorgenti sconosciute per questa app per procedere con l'aggiornamento."
                : phase === 'installing'
                  ? 'Conferma "Aggiorna" nella finestra Android. Il file temporaneo verrà eliminato automaticamente al riavvio.'
                  : phase === 'legacy_browser_download'
                    ? 'Al termine del download tocca la notifica Android per completare l’aggiornamento dell’app.'
                    : phase === 'error'
                      ? errorMessage || 'Controlla la connessione e riprova.'
                      : `È disponibile BiscaHub v${updateInfo.remote.version} (attuale v${updateInfo.currentVersion}). Aggiornala direttamente in app.`}
          </p>

          {phase === 'downloading' && (
            <div
              className="mt-2.5 h-2 w-full rounded-full bg-black/45 overflow-hidden border border-white/10"
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={pct ?? 0}
            >
              {pct !== null ? (
                <div
                  className="h-full bg-[#d4a74a] transition-all duration-150"
                  style={{ width: `${pct}%` }}
                />
              ) : (
                <div
                  className="h-full bg-[#d4a74a]/45 animate-pulse transition-all duration-300"
                  style={{ width: progressState.downloadedBytes > 0 ? '100%' : '0%' }}
                />
              )}
            </div>
          )}

          <div className="mt-3 flex items-center gap-2">
            {hasNativeUpdater ? (
              phase === 'downloading' ? (
                <button
                  type="button"
                  disabled
                  data-testid="app-update-downloading-btn"
                  className="flex-1 inline-flex items-center justify-center gap-1.5 h-9 px-3 rounded-lg bg-[#d4a74a]/60 text-[#140e09] text-xs font-semibold cursor-wait whitespace-nowrap"
                >
                  <RefreshCw className="w-3.5 h-3.5 shrink-0 animate-spin" />
                  <span>Download in corso...</span>
                </button>
              ) : phase === 'needs_permission' ? (
                <button
                  type="button"
                  onClick={() => void handleOpenPermissionSettings()}
                  data-testid="app-update-permission-btn"
                  className="flex-1 inline-flex items-center justify-center gap-1.5 h-9 px-3 rounded-lg bg-[#d4a74a] text-[#140e09] text-xs font-semibold hover:bg-[#e5b95f] transition-colors cursor-pointer whitespace-nowrap"
                >
                  <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
                  <span>Consenti e installa</span>
                </button>
              ) : phase === 'installing' ? (
                <button
                  type="button"
                  onClick={() => void handleReopenInstaller()}
                  data-testid="app-update-reinstall-btn"
                  className="flex-1 inline-flex items-center justify-center gap-1.5 h-9 px-3 rounded-lg bg-[#d4a74a] text-[#140e09] text-xs font-semibold hover:bg-[#e5b95f] transition-colors cursor-pointer whitespace-nowrap"
                >
                  <Download className="w-3.5 h-3.5 shrink-0" />
                  <span>Apri installazione</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => void handleStartNativeUpdate()}
                  data-testid="app-update-download-btn"
                  className="flex-1 inline-flex items-center justify-center gap-1.5 h-9 px-3 rounded-lg bg-[#d4a74a] text-[#140e09] text-xs font-semibold hover:bg-[#e5b95f] transition-colors cursor-pointer whitespace-nowrap"
                >
                  <Download className="w-3.5 h-3.5 shrink-0" />
                  <span>{phase === 'error' ? 'Riprova' : 'Scarica e aggiorna'}</span>
                </button>
              )
            ) : (
              <a
                href={downloadHref}
                target="_blank"
                rel="noopener noreferrer"
                data-testid="app-update-download-btn"
                onClick={() => {
                  setDownloadNonce(Date.now());
                  setPhase('legacy_browser_download');
                }}
                className="flex-1 inline-flex items-center justify-center gap-1.5 h-9 px-3 rounded-lg bg-[#d4a74a] text-[#140e09] text-xs font-semibold hover:bg-[#e5b95f] transition-colors cursor-pointer whitespace-nowrap"
              >
                <Download className="w-3.5 h-3.5 shrink-0" />
                <span>
                  {phase === 'legacy_browser_download' ? 'Scarica di nuovo' : 'Scarica e aggiorna'}
                </span>
              </a>
            )}

            {(phase === 'available' || phase === 'needs_permission' || phase === 'error') && (
              <button
                type="button"
                onClick={handleDismiss}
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
