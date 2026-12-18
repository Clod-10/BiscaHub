import React, { useEffect, useMemo, useRef } from 'react';
import { LEGGE_IVAN_PIRATE_SPRITE } from '../data/deck';
import {
  evaluateLeggeIvanPeekFrame,
  LEGGE_IVAN_HOLD_MS,
  LEGGE_IVAN_OVERLAY_DURATION_MS,
  LEGGE_IVAN_SPRITE_FRAME_COUNT,
} from '../utils/handHelpers';

interface LeggeIvanPeekOverlayProps {
  overlayKey: string;
  onComplete: (overlayKey: string) => void;
}

const FRAME_WIDTH_PX = 542;
const FRAME_HEIGHT_PX = 576;
const FRAME_SHIFT_STEP_PCT = 100 / LEGGE_IVAN_SPRITE_FRAME_COUNT;

/**
 * Full-screen non-interactive overlay that brings Pirate Ivan smoothly from off-screen left
 * to the center of the viewport for 2 seconds, advancing a 4x1 static RGBA sprite sheet frame-by-frame
 * via requestAnimationFrame (reliable real body/arm/cutlass/wink animation on all browsers and Android WebViews),
 * then exits back left.
 */
export const LeggeIvanPeekOverlay: React.FC<LeggeIvanPeekOverlayProps> = ({
  overlayKey,
  onComplete,
}) => {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const motionRef = useRef<HTMLDivElement | null>(null);
  const spriteImgRef = useRef<HTMLImageElement | null>(null);
  const lastSpriteFrameRef = useRef<number>(-1);
  const onCompleteRef = useRef(onComplete);
  onCompleteRef.current = onComplete;

  const viewportWidth = useMemo(
    () => (typeof window !== 'undefined' ? window.innerWidth : 1280),
    // Capture viewport width per trigger instance
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [overlayKey]
  );

  const initialFrame = useMemo(
    () => evaluateLeggeIvanPeekFrame(0, { viewportWidth }),
    [viewportWidth]
  );

  useEffect(() => {
    lastSpriteFrameRef.current = -1;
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
      const stageEl = stageRef.current;
      if (stageEl) {
        stageEl.style.transform = 'translate3d(0px, 0px, 0) scale(1) rotate(0deg)';
        stageEl.style.opacity = '1';
      }
      const motionEl = motionRef.current;
      if (motionEl) {
        motionEl.style.transform = 'translate3d(0px, 0px, 0) scale(1, 1) rotate(0deg)';
      }
      const spriteEl = spriteImgRef.current;
      if (spriteEl) {
        // Show the peak triumphant wink + salute pose (frame 3)
        spriteEl.style.transform = `translate3d(-${3 * FRAME_SHIFT_STEP_PCT}%, 0, 0)`;
      }
      const timer = window.setTimeout(finish, LEGGE_IVAN_HOLD_MS);
      return () => window.clearTimeout(timer);
    }

    let rafId = 0;
    let startTime: number | null = null;

    const applyFrame = (elapsedMs: number) => {
      const frame = evaluateLeggeIvanPeekFrame(elapsedMs, { viewportWidth });
      const stageEl = stageRef.current;
      if (stageEl) {
        stageEl.style.transform = `translate3d(${frame.x}px, ${frame.y}px, 0) scale(${frame.scale}) rotate(${frame.rotateDeg}deg)`;
        stageEl.style.opacity = String(frame.opacity);
      }
      const motionEl = motionRef.current;
      if (motionEl) {
        motionEl.style.transform = `translate3d(${frame.animOffsetX}px, ${frame.animOffsetY}px, 0) scale(${frame.animScaleX}, ${frame.animScaleY}) rotate(${frame.animTiltDeg}deg)`;
      }
      const spriteEl = spriteImgRef.current;
      if (spriteEl && frame.spriteFrameIndex !== lastSpriteFrameRef.current) {
        lastSpriteFrameRef.current = frame.spriteFrameIndex;
        spriteEl.style.transform = `translate3d(-${frame.spriteFrameIndex * FRAME_SHIFT_STEP_PCT}%, 0, 0)`;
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
  }, [overlayKey, viewportWidth]);

  return (
    <div
      data-testid="legge-ivan-peek-overlay"
      aria-hidden="true"
      className="fixed inset-0 z-[75] pointer-events-none select-none flex items-center justify-center overflow-hidden"
    >
      <div
        ref={stageRef}
        style={{
          willChange: 'transform, opacity',
          transformOrigin: '50% 60%',
          transform: `translate3d(${initialFrame.x}px, ${initialFrame.y}px, 0) scale(${initialFrame.scale}) rotate(${initialFrame.rotateDeg}deg)`,
          opacity: initialFrame.opacity,
        }}
      >
        <div
          ref={motionRef}
          className="drop-shadow-[0_0_24px_rgba(245,208,120,0.3)] drop-shadow-[0_18px_32px_rgba(0,0,0,0.78)]"
          style={{
            willChange: 'transform',
            transformOrigin: '50% 85%',
            transform: `translate3d(${initialFrame.animOffsetX}px, ${initialFrame.animOffsetY}px, 0) scale(${initialFrame.animScaleX}, ${initialFrame.animScaleY}) rotate(${initialFrame.animTiltDeg}deg)`,
          }}
        >
          <div
            className="relative overflow-hidden [mask-image:linear-gradient(to_bottom,black_84%,transparent_100%)] [-webkit-mask-image:linear-gradient(to_bottom,black_84%,transparent_100%)]"
            style={{
              width: `min(20rem, 88vw, calc(64dvh * ${FRAME_WIDTH_PX} / ${FRAME_HEIGHT_PX}))`,
              aspectRatio: `${FRAME_WIDTH_PX} / ${FRAME_HEIGHT_PX}`,
            }}
          >
            <img
              ref={spriteImgRef}
              key={overlayKey}
              src={LEGGE_IVAN_PIRATE_SPRITE}
              alt=""
              referrerPolicy="no-referrer"
              draggable={false}
              className="block h-full w-[400%] max-w-none select-none pointer-events-none"
              style={{
                willChange: 'transform',
                transform: `translate3d(-${initialFrame.spriteFrameIndex * FRAME_SHIFT_STEP_PCT}%, 0, 0)`,
              }}
            />
          </div>
        </div>
      </div>
    </div>
  );
};
