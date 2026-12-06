import React, { useEffect, useRef, useState } from 'react';
import { Check, Download, Share, Smartphone, X } from 'lucide-react';
import { useOnlineStatus, usePWAInstall } from '../hooks/usePWAInstall';

const APK_DOWNLOAD_URL =
  'https://github.com/Clod-10/BiscaHub/releases/latest/download/BiscaHub.apk';

export const PWAInstallButton: React.FC = () => {
  const { isInstalled, isIOS } = usePWAInstall();
  const [showIOSGuide, setShowIOSGuide] = useState(false);
  const [showApkConfirm, setShowApkConfirm] = useState(false);
  const [apkDownloading, setApkDownloading] = useState(false);
  const [downloadNonce, setDownloadNonce] = useState(() => Date.now());
  const apkCloseTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (apkCloseTimerRef.current !== null) {
        window.clearTimeout(apkCloseTimerRef.current);
      }
    };
  }, []);

  const closeApkModal = () => {
    if (apkCloseTimerRef.current !== null) {
      window.clearTimeout(apkCloseTimerRef.current);
      apkCloseTimerRef.current = null;
    }
    setShowApkConfirm(false);
    setApkDownloading(false);
  };

  const isNativeCapacitor =
    typeof window !== 'undefined' &&
    Boolean(
      (window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor
        ?.isNativePlatform?.()
    );

  if (isNativeCapacitor || isInstalled) {
    return null;
  }

  if (isIOS) {
    return (
      <>
        <span aria-hidden="true" className="text-xs text-[#d4a74a]/70">
          •
        </span>
        <button
          type="button"
          onClick={() => setShowIOSGuide(true)}
          className="text-xs text-[#d4a74a] hover:text-[#f5d078] underline underline-offset-4 decoration-[#d4a74a]/45 hover:decoration-[#f5d078]/80 transition-colors cursor-pointer"
        >
          Installa App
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

  return (
    <>
      <span aria-hidden="true" className="text-xs text-[#d4a74a]/70">
        •
      </span>
      <button
        type="button"
        onClick={() => {
          if (apkCloseTimerRef.current !== null) {
            window.clearTimeout(apkCloseTimerRef.current);
            apkCloseTimerRef.current = null;
          }
          setDownloadNonce(Date.now());
          setApkDownloading(false);
          setShowApkConfirm(true);
        }}
        data-testid="download-apk-btn"
        className="text-xs text-[#d4a74a] hover:text-[#f5d078] underline underline-offset-4 decoration-[#d4a74a]/45 hover:decoration-[#f5d078]/80 transition-colors cursor-pointer"
      >
        Scarica APK
      </button>

      {showApkConfirm && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
          role="dialog"
          aria-modal="true"
          data-testid="apk-download-modal"
          onClick={closeApkModal}
        >
          <div
            className="w-full max-w-sm rounded-xl bg-[#19120d] border border-[#d4a74a]/50 p-5 space-y-4 text-center shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mx-auto w-11 h-11 rounded-full bg-[#241a12] border border-[#d4a74a]/45 flex items-center justify-center text-[#f5d078]">
              {apkDownloading ? <Check className="w-5 h-5 text-[#34d399]" /> : <Smartphone className="w-5 h-5" />}
            </div>
            <div className="space-y-1.5">
              <h3 className="font-display text-xl font-bold text-[#fdf8ec]">
                {apkDownloading ? 'Download avviato!' : 'Scaricare BiscApp?'}
              </h3>
              <p className="text-xs sm:text-sm text-[#cbbba0] leading-relaxed">
                {apkDownloading
                  ? 'Grazie per aver scaricato BiscaHub! Controlla le notifiche del tuo browser per aprire e installare l’app.'
                  : 'Vuoi scaricare l’ultima versione aggiornata di BiscaHub.apk per Android?'}
              </p>
            </div>
            {!apkDownloading && (
              <div className="grid grid-cols-2 gap-2.5 pt-1">
                <button
                  type="button"
                  onClick={closeApkModal}
                  className="h-11 px-3 rounded-lg border border-white/15 text-xs sm:text-sm font-medium text-[#e6dac3] hover:bg-white/10 transition-colors cursor-pointer"
                >
                  Annulla
                </button>
                <a
                  href={`${APK_DOWNLOAD_URL}?v=${downloadNonce}`}
                  download="BiscaHub.apk"
                  data-testid="confirm-apk-download-btn"
                  onClick={() => {
                    setApkDownloading(true);
                    if (apkCloseTimerRef.current !== null) {
                      window.clearTimeout(apkCloseTimerRef.current);
                    }
                    apkCloseTimerRef.current = window.setTimeout(() => {
                      apkCloseTimerRef.current = null;
                      setShowApkConfirm(false);
                      setApkDownloading(false);
                    }, 2400);
                  }}
                  className="h-11 px-3 rounded-lg bg-[#d4a74a] text-[#140e09] text-xs sm:text-sm font-semibold hover:bg-[#e5b95f] transition-colors cursor-pointer inline-flex items-center justify-center gap-1.5 whitespace-nowrap"
                >
                  <Download className="w-4 h-4 shrink-0" />
                  <span>Scarica ora</span>
                </a>
              </div>
            )}
          </div>
        </div>
      )}
    </>
  );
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
