import React, { useEffect, useRef, useState } from 'react';
import appIconImg from '../assets/images/00_icona_app_biscahub.webp';
import { formatAppDisplayVersion } from '../utils/appUpdate';

interface SplashCapacitorWindow {
  Capacitor?: {
    isNativePlatform?: () => boolean;
    Plugins?: {
      App?: {
        getInfo?: () => Promise<{ version?: string }>;
      };
    };
  };
}

const SPLASH_SESSION_KEY = 'biscahub_launch_splash_seen';
const SPLASH_HOLD_MS = 3050;
const SPLASH_FADE_MS = 550;

export interface LaunchSplashProps {
  onDone?: () => void;
}

export const LaunchSplash: React.FC<LaunchSplashProps> = ({ onDone }) => {
  const [phase, setPhase] = useState<'enter' | 'exit' | 'done'>(() => {
    if (typeof window === 'undefined') return 'done';
    try {
      if (window.sessionStorage.getItem(SPLASH_SESSION_KEY) === '1') {
        return 'done';
      }
      if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
        return 'done';
      }
    } catch {
      // Ignore storage access errors
    }
    return 'enter';
  });
  const clickDoneTimerRef = useRef<number | null>(null);
  const [displayVersion, setDisplayVersion] = useState<string>(() =>
    formatAppDisplayVersion(
      typeof __BISCAHUB_VERSION__ === 'string' ? __BISCAHUB_VERSION__ : null
    )
  );

  useEffect(() => {
    if (phase === 'done') return;
    let cancelled = false;
    try {
      const cap =
        typeof window !== 'undefined'
          ? (window as unknown as SplashCapacitorWindow).Capacitor
          : undefined;
      if (cap?.isNativePlatform?.() && cap.Plugins?.App?.getInfo) {
        void Promise.resolve(cap.Plugins.App.getInfo())
          .then((info) => {
            if (cancelled || !info?.version) return;
            setDisplayVersion(
              formatAppDisplayVersion(
                typeof __BISCAHUB_VERSION__ === 'string' ? __BISCAHUB_VERSION__ : null,
                info.version
              )
            );
          })
          .catch(() => {});
      }
    } catch {
      // Ignore native bridge errors on web
    }
    return () => {
      cancelled = true;
    };
  }, [phase]);

  useEffect(() => {
    if (phase === 'done') return;

    try {
      window.sessionStorage.setItem(SPLASH_SESSION_KEY, '1');
    } catch {
      // Ignore storage errors
    }

    const exitTimer = window.setTimeout(() => {
      setPhase((prev) => (prev === 'enter' ? 'exit' : prev));
    }, SPLASH_HOLD_MS);

    const doneTimer = window.setTimeout(() => {
      setPhase('done');
    }, SPLASH_HOLD_MS + SPLASH_FADE_MS);

    return () => {
      window.clearTimeout(exitTimer);
      window.clearTimeout(doneTimer);
      if (clickDoneTimerRef.current !== null) {
        window.clearTimeout(clickDoneTimerRef.current);
        clickDoneTimerRef.current = null;
      }
    };
    // Run once on mount for the initial splash lifecycle
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (phase === 'done') {
      onDone?.();
    }
  }, [phase, onDone]);

  if (phase === 'done') {
    return null;
  }

  const isExiting = phase === 'exit';

  return (
    <div
      data-testid="launch-splash"
      onClick={() => {
        setPhase('exit');
        if (clickDoneTimerRef.current !== null) {
          window.clearTimeout(clickDoneTimerRef.current);
        }
        clickDoneTimerRef.current = window.setTimeout(() => {
          clickDoneTimerRef.current = null;
          setPhase('done');
        }, 260);
      }}
      className={`fixed inset-0 z-[100] flex flex-col items-center justify-center overflow-hidden select-none bg-black transition-all duration-[550ms] ease-out ${
        isExiting
          ? 'opacity-0 scale-[1.06] pointer-events-none'
          : 'opacity-100 scale-100 cursor-pointer'
      }`}
      aria-hidden="true"
    >
      {/* Subtle warm radial aura behind emblem */}
      <div
        className="pointer-events-none absolute w-[360px] h-[360px] sm:w-[480px] sm:h-[480px] rounded-full animate-splash-glow"
        style={{
          background:
            'radial-gradient(circle, rgba(212, 167, 74, 0.26) 0%, rgba(212, 167, 74, 0.08) 45%, rgba(0, 0, 0, 0) 72%)',
        }}
      />

      {/* Centerpiece medallion with rotating compass halo */}
      <div className="relative flex flex-col items-center justify-center gap-5 sm:gap-6 px-4 sm:px-6">
        <div className="relative flex items-center justify-center w-56 h-56 sm:w-64 sm:h-64 animate-splash-emblem">
          {/* Rotating dashed compass halo */}
          <svg
            viewBox="0 0 200 200"
            className="absolute inset-0 w-full h-full animate-splash-ring pointer-events-none"
            fill="none"
          >
            <circle
              cx="100"
              cy="100"
              r="94"
              stroke="rgba(212, 167, 74, 0.42)"
              strokeWidth="1.2"
              strokeDasharray="6 6"
            />
            <circle
              cx="100"
              cy="100"
              r="86"
              stroke="rgba(245, 208, 120, 0.24)"
              strokeWidth="1"
            />
            <path
              d="M100 2L103 11H97L100 2ZM100 198L103 189H97L100 198ZM2 100L11 97V103L2 100ZM198 100L189 97V103L198 100Z"
              fill="rgba(245, 208, 120, 0.78)"
            />
          </svg>

          {/* Circular app icon frame */}
          <div className="relative w-44 h-44 sm:w-52 sm:h-52 rounded-full p-[3px] bg-gradient-to-br from-[#f5d078] via-[#d4a74a] to-[#5d3d12] shadow-[0_0_54px_rgba(212,167,74,0.34)] overflow-hidden">
            <div className="relative w-full h-full rounded-full overflow-hidden bg-[#0f0b08]">
              <img
                src={appIconImg}
                alt="BiscaHub"
                decoding="async"
                className="w-full h-full object-cover"
              />
              {/* Translucent gold light sheen */}
              <div
                className="pointer-events-none absolute inset-y-0 -left-full w-2/3 animate-splash-shimmer"
                style={{
                  background:
                    'linear-gradient(105deg, transparent 0%, rgba(253, 248, 236, 0.38) 50%, transparent 100%)',
                }}
              />
            </div>
          </div>
        </div>

        {/* Title lockup */}
        <div className="text-center flex flex-col items-center animate-splash-text">
          <div className="font-display font-bold">
            <span className="homepage-title-lockup">
              <span aria-hidden="true" className="homepage-title-aura" />
              <span className="relative inline-block text-[2.45rem] min-[390px]:text-[2.85rem] sm:text-[3.85rem] leading-[1.02] tracking-[0.055em]">
                <span aria-hidden="true" className="homepage-title-extrude">
                  BiscaHub
                </span>
                <span className="homepage-title-brand">
                  BiscaHub
                </span>
                <span aria-hidden="true" className="splash-title-sheen">
                  BiscaHub
                </span>
              </span>
              <span
                aria-hidden="true"
                className="mt-2 sm:mt-2.5 w-[88%] flex items-center justify-center gap-2 animate-splash-divider"
              >
                <span className="h-[1px] flex-1 bg-gradient-to-r from-transparent via-[#d4a74a]/80 to-[#f5d078]" />
                <span className="text-[9px] sm:text-[10px] leading-none text-[#f5d078] drop-shadow-[0_0_6px_rgba(245,208,120,0.65)]">
                  ◆
                </span>
                <span className="h-[1px] flex-1 bg-gradient-to-l from-transparent via-[#d4a74a]/80 to-[#f5d078]" />
              </span>
            </span>
          </div>
          <div className="mt-2 sm:mt-2.5 font-mono-num text-[10px] sm:text-xs uppercase tracking-[0.26em] text-[#e6c57a]/90 drop-shadow-[0_1px_6px_rgba(0,0,0,0.85)]">
            Pirates of the Technopole
          </div>
        </div>
      </div>

      <div
        data-testid="launch-splash-version"
        className="pointer-events-none absolute inset-x-0 bottom-5 sm:bottom-7 pb-[env(safe-area-inset-bottom)] flex justify-center animate-splash-text"
      >
        <span className="font-mono-num text-[10px] sm:text-[11px] tracking-[0.2em] text-[#cbbba0]/65">
          {displayVersion}
        </span>
      </div>
    </div>
  );
};
