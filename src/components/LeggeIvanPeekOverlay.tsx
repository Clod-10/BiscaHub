import React, { useEffect, useMemo, useRef } from 'react';
import { LEGGE_IVAN_PIRATE_SPRITE } from '../data/deck';
import {
  evaluateLeggeIvanPeekFrame,
  LEGGE_IVAN_HOLD_MS,
  LEGGE_IVAN_OVERLAY_DURATION_MS,
} from '../utils/handHelpers';

interface LeggeIvanPeekOverlayProps {
  overlayKey: string;
  onComplete: (overlayKey: string) => void;
}

/**
 * Full-screen non-interactive overlay that peeks Pirate Ivan smoothly from the left edge
 * for 2 seconds whenever Legge Ivan triggers, then slides smoothly back out.
 */
export const LeggeIvanPeekOverlay: React.FC<LeggeIvanPeekOverlayProps> = ({
  overlayKey,
  onComplete,
}) => {
  const peekRef = useRef<HTMLDivElement | null>(null);
  const onCompleteRef = useRef(onComplete);
  onCompleteRef.current = onComplete;

  const initialFrame = useMemo(() => evaluateLeggeIvanPeekFrame(0), []);

  useEffect(() => {
    const prefersReducedMotion =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    let completed = false;
    const finish = () => {
      if (completed) return;
      completed = true;
      onCompleteRef.current(overlayKey);
    };

    if (prefersReducedMotion) {
      const el = peekRef.current;
      if (el) {
        el.style.transform = 'translate3d(-4%, 0%, 0) rotate(3.5deg)';
        el.style.opacity = '1';
      }
      const timer = window.setTimeout(finish, LEGGE_IVAN_HOLD_MS);
      return () => window.clearTimeout(timer);
    }

    let rafId = 0;
    let startTime: number | null = null;

    const applyFrame = (elapsedMs: number) => {
      const frame = evaluateLeggeIvanPeekFrame(elapsedMs);
      const el = peekRef.current;
      if (el) {
        el.style.transform = `translate3d(${frame.translateXPercent}%, ${frame.translateYPercent}%, 0) rotate(${frame.rotateDeg}deg)`;
        el.style.opacity = String(frame.opacity);
      }
      return frame;
    };

    const tick = (now: number) => {
      if (completed) return;
      if (startTime === null) {
        startTime = now;
      }
      const frame = applyFrame(now - startTime);
      if (frame.phase === 'done' || frame.progress >= 1) {
        finish();
        return;
      }
      rafId = window.requestAnimationFrame(tick);
    };

    applyFrame(0);
    rafId = window.requestAnimationFrame(tick);
    // Guarantee unlock even if the browser throttles requestAnimationFrame in background
    const safetyTimer = window.setTimeout(finish, LEGGE_IVAN_OVERLAY_DURATION_MS + 900);

    return () => {
      if (rafId) {
        window.cancelAnimationFrame(rafId);
      }
      window.clearTimeout(safetyTimer);
    };
  }, [overlayKey]);

  return (
    <div
      data-testid="legge-ivan-peek-overlay"
      aria-hidden="true"
      className="fixed left-0 bottom-0 z-[75] pointer-events-none select-none overflow-visible"
    >
      <div
        ref={peekRef}
        style={{
          willChange: 'transform, opacity',
          transformOrigin: '0% 100%',
          transform: `translate3d(${initialFrame.translateXPercent}%, ${initialFrame.translateYPercent}%, 0) rotate(${initialFrame.rotateDeg}deg)`,
          opacity: initialFrame.opacity,
        }}
      >
        <img
          src={LEGGE_IVAN_PIRATE_SPRITE}
          alt=""
          referrerPolicy="no-referrer"
          draggable={false}
          className="w-44 sm:w-60 md:w-72 max-h-[60dvh] h-auto object-contain object-left-bottom drop-shadow-[0_14px_28px_rgba(0,0,0,0.78)]"
        />
      </div>
    </div>
  );
};
