import React, { useEffect, useState } from 'react';
import { Check, Download, Share, X } from 'lucide-react';
import { useOnlineStatus, usePWAInstall } from '../hooks/usePWAInstall';

const APK_DOWNLOAD_URL =
  'https://github.com/Clod-10/BiscaHub/releases/latest/download/BiscaHub.apk';

export const PWAInstallButton: React.FC = () => {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showIOSGuide, setShowIOSGuide] = useState(false);
  const [isMobileViewport, setIsMobileViewport] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth < 768 : false
  );
  const [apkDownloading, setApkDownloading] = useState(false);

  const isNativeCapacitor =
    typeof window !== 'undefined' &&
    Boolean(
      (window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor
        ?.isNativePlatform?.()
    );

  const isAndroidBrowser =
    typeof navigator !== 'undefined' && /android/i.test(navigator.userAgent);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onResize = () => setIsMobileViewport(window.innerWidth < 768);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  if (isNativeCapacitor || isInstalled) {
    return null;
  }

  const shouldUseDirectApk = !isIOS && (isAndroidBrowser || isMobileViewport);

  if (shouldUseDirectApk) {
    return (
      <a
        href={APK_DOWNLOAD_URL}
        download="BiscaHub.apk"
        onClick={() => {
          setApkDownloading(true);
          window.setTimeout(() => setApkDownloading(false), 2600);
        }}
        data-testid="download-apk-btn"
        className="inline-flex items-center justify-center gap-1 sm:gap-2 h-8 sm:h-9 px-2 sm:px-3 rounded-lg border border-[#d4a74a]/40 bg-[#18110c]/85 text-[11px] sm:text-xs font-medium text-[#f5d078] hover:bg-[#d4a74a]/15 transition-colors cursor-pointer whitespace-nowrap shrink-0"
      >
        {apkDownloading ? (
          <Check className="w-3.5 h-3.5 text-[#34d399]" />
        ) : (
          <Download className="w-3.5 h-3.5" />
        )}
        <span className="hidden sm:inline">
          {apkDownloading ? 'Download avviato' : 'Scarica App'}
        </span>
        <span className="sm:hidden">
          {apkDownloading ? 'APK...' : 'App'}
        </span>
      </a>
    );
  }

  if (isIOS) {
    return (
      <>
        <button
          type="button"
          onClick={() => setShowIOSGuide(true)}
          className="inline-flex items-center justify-center gap-1 sm:gap-2 h-8 sm:h-9 px-2 sm:px-3 rounded-lg border border-[#d4a74a]/40 bg-[#18110c]/85 text-[11px] sm:text-xs font-medium text-[#f5d078] hover:bg-[#d4a74a]/15 transition-colors cursor-pointer whitespace-nowrap shrink-0"
        >
          <Download className="w-3.5 h-3.5" />
          <span className="hidden sm:inline">Aggiungi a Home</span>
          <span className="sm:hidden">App</span>
        </button>

        {showIOSGuide && (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
            role="dialog"
            aria-modal="true"
          >
            <div className="w-full max-w-sm rounded-xl bg-[#19120d] border border-[#d4a74a]/45 p-5 space-y-3 text-left shadow-2xl">
              <div className="flex items-center justify-between gap-2">
                <h3 className="font-display text-lg font-bold text-[#fdf8ec]">
                  Installa BiscaHub su iPhone
                </h3>
                <button
                  type="button"
                  onClick={() => setShowIOSGuide(false)}
                  aria-label="Chiudi istruzioni installazione"
                  className="p-1.5 rounded-lg text-[#cbbba0] hover:text-white hover:bg-white/10 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <ol className="text-sm text-[#cbbba0] space-y-2 list-decimal list-inside">
                <li>
                  Tocca il tasto{' '}
                  <span className="inline-flex items-center gap-1 text-[#f5d078] font-medium">
                    Condividi <Share className="w-3.5 h-3.5 inline" />
                  </span>{' '}
                  nella barra di Safari.
                </li>
                <li>
                  Scorri e tocca <strong className="text-[#fdf8ec]">Aggiungi alla schermata Home</strong>.
                </li>
              </ol>
              <button
                type="button"
                onClick={() => setShowIOSGuide(false)}
                className="w-full mt-2 py-2.5 rounded-lg bg-[#d4a74a] text-[#140e09] text-sm font-semibold hover:bg-[#e5b95f] cursor-pointer"
              >
                Ho capito
              </button>
            </div>
          </div>
        )}
      </>
    );
  }

  if (isInstallable) {
    return (
      <button
        type="button"
        onClick={() => void install()}
        className="inline-flex items-center justify-center gap-1 sm:gap-2 h-8 sm:h-9 px-2 sm:px-3 rounded-lg border border-[#d4a74a]/40 bg-[#18110c]/85 text-[11px] sm:text-xs font-medium text-[#f5d078] hover:bg-[#d4a74a]/15 transition-colors cursor-pointer whitespace-nowrap shrink-0"
      >
        <Download className="w-3.5 h-3.5" />
        <span className="hidden sm:inline">Installa App</span>
        <span className="sm:hidden">App</span>
      </button>
    );
  }

  return null;
};

export const OfflineIndicator: React.FC = () => {
  const isOnline = useOnlineStatus();
  if (isOnline) return null;

  return (
    <div
      role="status"
      className="fixed bottom-3 left-3 z-50 flex items-center gap-2 rounded-lg bg-[#2a1a10]/95 border border-[#f59e0b]/50 px-3 py-1.5 text-xs font-medium text-[#fcd34d] shadow-lg"
    >
      <span className="h-2 w-2 rounded-full bg-[#f59e0b] animate-pulse" />
      Connessione assente — Modalità locale attiva
    </div>
  );
};
