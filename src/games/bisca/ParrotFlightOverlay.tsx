import React, { useEffect, useMemo, useRef } from 'react';
import { COTTON_PARROT_FLYING_SPRITE } from '../../data/deck';
import {
  evaluateParrotFlightFrame,
  PARROT_FLIGHT_DURATION_MS,
} from '../../utils/handHelpers';

interface ParrotFlightOverlayProps {
  flightKey: string;
  startX: number;
  startY: number;
  startScale: number;
  onComplete: (flightKey: string) => void;
}

export const ParrotFlightOverlay: React.FC<ParrotFlightOverlayProps> = ({
  flightKey,
  startX,
  startY,
  startScale,
  onComplete,
}) => {
  const flightRef = useRef<HTMLDivElement | null>(null);
  const flapRef = useRef<HTMLDivElement | null>(null);
  const onCompleteRef = useRef(onComplete);
  onCompleteRef.current = onComplete;

  const viewportSize = useMemo(
    () => ({
      width: typeof window !== 'undefined' ? window.innerWidth : 1280,
      height: typeof window !== 'undefined' ? window.innerHeight : 800,
    }),
    // Capture viewport dimensions per takeoff instance
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [flightKey]
  );

  const initialFrame = useMemo(
    () =>
      evaluateParrotFlightFrame(0, {
        startX,
        startY,
        startScale,
        viewportWidth: viewportSize.width,
        viewportHeight: viewportSize.height,
        durationMs: PARROT_FLIGHT_DURATION_MS,
      }),
    [startX, startY, startScale, viewportSize.width, viewportSize.height]
  );

  useEffect(() => {
    const prefersReducedMotion =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    if (prefersReducedMotion) {
      const quickTimer = setTimeout(() => {
        onCompleteRef.current(flightKey);
      }, 250);
      return () => clearTimeout(quickTimer);
    }

    let rafId = 0;
    let finished = false;
    let startTime: number | null = null;

    const applyFrame = (elapsedMs: number) => {
      const frame = evaluateParrotFlightFrame(elapsedMs, {
        startX,
        startY,
        startScale,
        viewportWidth: viewportSize.width,
        viewportHeight: viewportSize.height,
        durationMs: PARROT_FLIGHT_DURATION_MS,
      });

      const flightEl = flightRef.current;
      if (flightEl) {
        flightEl.style.transform = `translate3d(${frame.x}px, ${frame.y}px, 0) scale(${frame.scale}) rotate(${frame.rotateDeg}deg)`;
        flightEl.style.opacity = String(frame.opacity);
      }

      const flapEl = flapRef.current;
      if (flapEl) {
        flapEl.style.transform = `translate3d(0, ${frame.flapOffsetY}px, 0) scale(${frame.flapScaleX}, ${frame.flapScaleY}) rotate(${frame.flapTiltDeg}deg)`;
      }

      return frame;
    };

    const tick = (now: number) => {
      if (startTime === null) {
        startTime = now;
      }
      const elapsedMs = now - startTime;
      const frame = applyFrame(elapsedMs);
      if (frame.progress >= 1) {
        finished = true;
        onCompleteRef.current(flightKey);
        return;
      }
      rafId = window.requestAnimationFrame(tick);
    };

    applyFrame(0);
    rafId = window.requestAnimationFrame(tick);

    return () => {
      if (rafId) {
        window.cancelAnimationFrame(rafId);
      }
      if (!finished) {
        // Leave cleanup to caller if unmounted mid-flight
      }
    };
  }, [flightKey, startX, startY, startScale, viewportSize.width, viewportSize.height]);

  return (
    <div
      data-testid="piccionato-parrot-flight"
      aria-hidden="true"
      className="fixed z-[70] pointer-events-none select-none"
      style={{
        left: `${startX}px`,
        top: `${startY}px`,
        transform: 'translate3d(-50%, -50%, 0)',
      }}
    >
      <div
        ref={flightRef}
        style={{
          willChange: 'transform, opacity',
          transformOrigin: '50% 55%',
          transform: `translate3d(${initialFrame.x}px, ${initialFrame.y}px, 0) scale(${initialFrame.scale}) rotate(${initialFrame.rotateDeg}deg)`,
          opacity: initialFrame.opacity,
        }}
      >
        <div
          ref={flapRef}
          style={{
            willChange: 'transform',
            transformOrigin: '50% 55%',
            transform: `translate3d(0, ${initialFrame.flapOffsetY}px, 0) scale(${initialFrame.flapScaleX}, ${initialFrame.flapScaleY}) rotate(${initialFrame.flapTiltDeg}deg)`,
          }}
        >
          <img
            src={COTTON_PARROT_FLYING_SPRITE}
            alt=""
            referrerPolicy="no-referrer"
            draggable={false}
            className="w-28 sm:w-36 h-auto drop-shadow-[0_10px_18px_rgba(0,0,0,0.6)]"
          />
        </div>
      </div>
    </div>
  );
};
