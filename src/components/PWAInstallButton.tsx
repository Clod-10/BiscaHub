import React, { useEffect, useRef, useState } from 'react';
import { Check, Download, Share, Smartphone } from 'lucide-react';
import { useOnlineStatus, usePWAInstall } from '../hooks/usePWAInstall';
import { getDownloadModalContent } from '../utils/pwaHelpers';

const APK_DOWNLOAD_URL =
  'https://github.com/Clod-10/BiscaHub/releases/latest/download/BiscaHub.apk';

export interface PWAInstallButtonProps {
  onModalOpenChange?: (open: boolean) => void;
  closeSignal?: number;
}

export const PWAInstallButton: React.FC<PWAInstallButtonProps> = ({
  onModalOpenChange,
  closeSignal = 0,
}) => {
  const { isInstalled, isIOS } = usePWAInstall();
  const [showDownloadModal, setShowDownloadModal] = useState(false);
  const [downloadStarted, setDownloadStarted] = useState(false);
  const [iosShareTriggered, setIosShareTriggered] = useState(false);
  const [downloadNonce, setDownloadNonce] = useState(() => Date.now());
  const modalCloseTimerRef = useRef<number | null>(null);
  const prevCloseSignalRef = useRef(closeSignal);

  useEffect(() => {
    onModalOpenChange?.(showDownloadModal);
  }, [showDownloadModal, onModalOpenChange]);

  useEffect(() => {
    if (closeSignal !== prevCloseSignalRef.current) {
      prevCloseSignalRef.current = closeSignal;
      if (showDownloadModal) {
        if (modalCloseTimerRef.current !== null) {
          window.clearTimeout(modalCloseTimerRef.current);
          modalCloseTimerRef.current = null;
        }
        setShowDownloadModal(false);
        setDownloadStarted(false);
        setIosShareTriggered(false);
      }
    }
  }, [closeSignal, showDownloadModal]);

  useEffect(() => {
    return () => {
      if (modalCloseTimerRef.current !== null) {
        window.clearTimeout(modalCloseTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!showDownloadModal) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (modalCloseTimerRef.current !== null) {
          window.clearTimeout(modalCloseTimerRef.current);
          modalCloseTimerRef.current = null;
        }
        setShowDownloadModal(false);
        setDownloadStarted(false);
        setIosShareTriggered(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [showDownloadModal]);

  const closeModal = () => {
    if (modalCloseTimerRef.current !== null) {
      window.clearTimeout(modalCloseTimerRef.current);
      modalCloseTimerRef.current = null;
    }
    setShowDownloadModal(false);
    setDownloadStarted(false);
    setIosShareTriggered(false);
  };

  const handleIOSInstall = () => {
    let shareLaunched = false;
    if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
      try {
        shareLaunched = true;
        void navigator
          .share({
            title: 'BiscaHub',
            text: 'Aggiungi BiscaHub alla schermata Home',
            url: window.location.origin,
          })
          .catch((err: unknown) => {
            // AbortError means the user closed the iOS share sheet manually.
            // Any other error (e.g. restricted WebView) falls back to manual Share guidance.
            if ((err as { name?: string } | null)?.name !== 'AbortError') {
              setIosShareTriggered(false);
            }
          });
      } catch {
        shareLaunched = false;
      }
    }
    setIosShareTriggered(shareLaunched);
    setDownloadStarted(true);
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

  const modalContent = getDownloadModalContent(isIOS, iosShareTriggered);

  return (
    <>
      <span aria-hidden="true" className="text-xs text-[#d4a74a]/70">
        •
      </span>
      <button
        type="button"
        onClick={() => {
          if (modalCloseTimerRef.current !== null) {
            window.clearTimeout(modalCloseTimerRef.current);
            modalCloseTimerRef.current = null;
          }
          setDownloadNonce(Date.now());
          setDownloadStarted(false);
          setIosShareTriggered(false);
          setShowDownloadModal(true);
        }}
        data-testid="download-apk-btn"
        className="text-xs text-[#d4a74a] hover:text-[#f5d078] underline underline-offset-4 decoration-[#d4a74a]/45 hover:decoration-[#f5d078]/80 transition-colors cursor-pointer"
      >
        {modalContent.triggerLabel}
      </button>

      {showDownloadModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 animate-modal-backdrop"
          role="dialog"
          aria-modal="true"
          data-testid="apk-download-modal"
          onClick={closeModal}
        >
          <div
            className="w-full max-w-sm rounded-xl bg-[#19120d] border border-[#d4a74a]/50 p-5 space-y-4 text-center shadow-2xl animate-modal-panel"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mx-auto w-11 h-11 rounded-full bg-[#241a12] border border-[#d4a74a]/45 flex items-center justify-center text-[#f5d078]">
              {downloadStarted ? (
                isIOS && !iosShareTriggered ? (
                  <Share className="w-5 h-5 text-[#f5d078]" />
                ) : (
                  <Check className="w-5 h-5 text-[#34d399]" />
                )
              ) : (
                <Smartphone className="w-5 h-5" />
              )}
            </div>
            <div className="space-y-1.5">
              <h3 className="font-display text-xl font-bold text-[#fdf8ec]">
                {downloadStarted ? modalContent.doneTitle : modalContent.confirmTitle}
              </h3>
              <p className="text-xs sm:text-sm text-[#cbbba0] leading-relaxed">
                {downloadStarted ? modalContent.doneDescription : modalContent.confirmDescription}
              </p>
            </div>
            {!downloadStarted ? (
              <div className="grid grid-cols-2 gap-2.5 pt-1">
                <button
                  type="button"
                  onClick={closeModal}
                  className="h-11 px-3 rounded-lg border border-white/15 text-xs sm:text-sm font-medium text-[#e6dac3] hover:bg-white/10 transition-colors cursor-pointer"
                >
                  Annulla
                </button>
                {isIOS ? (
                  <button
                    type="button"
                    onClick={handleIOSInstall}
                    data-testid="confirm-apk-download-btn"
                    className="h-11 px-3 rounded-lg bg-[#d4a74a] text-[#140e09] text-xs sm:text-sm font-semibold hover:bg-[#e5b95f] transition-colors cursor-pointer inline-flex items-center justify-center gap-1.5 whitespace-nowrap"
                  >
                    <Download className="w-4 h-4 shrink-0" />
                    <span>Scarica ora</span>
                  </button>
                ) : (
                  <a
                    href={`${APK_DOWNLOAD_URL}?v=${downloadNonce}`}
                    download="BiscaHub.apk"
                    data-testid="confirm-apk-download-btn"
                    onClick={() => {
                      setDownloadStarted(true);
                      if (modalCloseTimerRef.current !== null) {
                        window.clearTimeout(modalCloseTimerRef.current);
                      }
                      modalCloseTimerRef.current = window.setTimeout(() => {
                        modalCloseTimerRef.current = null;
                        setShowDownloadModal(false);
                        setDownloadStarted(false);
                      }, 2400);
                    }}
                    className="h-11 px-3 rounded-lg bg-[#d4a74a] text-[#140e09] text-xs sm:text-sm font-semibold hover:bg-[#e5b95f] transition-colors cursor-pointer inline-flex items-center justify-center gap-1.5 whitespace-nowrap"
                  >
                    <Download className="w-4 h-4 shrink-0" />
                    <span>Scarica ora</span>
                  </a>
                )}
              </div>
            ) : isIOS ? (
              <button
                type="button"
                onClick={closeModal}
                className="w-full h-11 px-3 rounded-lg bg-[#d4a74a] text-[#140e09] text-xs sm:text-sm font-semibold hover:bg-[#e5b95f] transition-colors cursor-pointer"
              >
                Ho capito
              </button>
            ) : null}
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
