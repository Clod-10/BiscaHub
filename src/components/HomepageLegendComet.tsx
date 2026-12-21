import React, { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

export interface HomepageLegendCometProps {
  launchSeq: number;
  startAnchorRef: React.RefObject<HTMLElement | null>;
  targetContainerRef: React.RefObject<HTMLElement | null>;
  onArrive?: () => void;
  active: boolean;
}

interface CometGeometry {
  vw: number;
  vh: number;
  sx: number;
  sy: number;
  ex: number;
  ey: number;
  pathD: string;
}

const FLIGHT_MS = 860;
const ABSORB_MS = 820;
const TOTAL_MS = FLIGHT_MS + ABSORB_MS;
const FLASH_MS = 380;
const SPARK_OFFSETS = [0.032, 0.068, 0.11, 0.155, 0.2] as const;
const SPARK_RADII = [2.3, 1.9, 1.5, 1.2, 0.9] as const;

function easeInOutQuad(t: number): number {
  return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
}

function measureCometGeometry(
  startEl: HTMLElement | null,
  targetRoot: HTMLElement | null
): CometGeometry | null {
  if (!startEl || !targetRoot || typeof window === 'undefined') return null;

  const startRect = startEl.getBoundingClientRect();
  if (startRect.width === 0 && startRect.height === 0) return null;

  const mobileFan = targetRoot.querySelector<HTMLElement>('[data-testid="homepage-showcase-mobile"]');
  const desktopFan = targetRoot.querySelector<HTMLElement>('[data-testid="homepage-showcase-desktop"]');
  const mobileRect = mobileFan?.getBoundingClientRect();
  const desktopRect = desktopFan?.getBoundingClientRect();

  const targetRect =
    desktopRect && desktopRect.width > 0 && desktopRect.height > 0
      ? desktopRect
      : mobileRect && mobileRect.width > 0 && mobileRect.height > 0
        ? mobileRect
        : targetRoot.getBoundingClientRect();

  if (targetRect.width <= 0 || targetRect.height <= 0) return null;

  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const sx = startRect.right - 2;
  const sy = startRect.top + startRect.height * 0.55;
  const ex = targetRect.left + targetRect.width * 0.5;
  const ey = targetRect.top + targetRect.height * 0.48;

  if (Math.hypot(ex - sx, ey - sy) < 30) return null;

  const isStacked = ey - sy > Math.abs(ex - sx) * 0.65;
  let c1x: number;
  let c1y: number;
  let c2x: number;
  let c2y: number;

  if (isStacked) {
    c1x = Math.min(vw - 18, sx + Math.max(46, vw * 0.16));
    c1y = sy + (ey - sy) * 0.16;
    c2x = Math.max(18, ex - Math.max(36, vw * 0.14));
    c2y = sy + (ey - sy) * 0.72;
  } else {
    c1x = sx + (ex - sx) * 0.34;
    c1y = Math.min(sy, ey) - Math.max(48, Math.abs(ex - sx) * 0.16);
    c2x = sx + (ex - sx) * 0.74;
    c2y = ey - 18;
  }

  return {
    vw,
    vh,
    sx,
    sy,
    ex,
    ey,
    pathD: `M ${sx.toFixed(1)} ${sy.toFixed(1)} C ${c1x.toFixed(1)} ${c1y.toFixed(1)}, ${c2x.toFixed(1)} ${c2y.toFixed(1)}, ${ex.toFixed(1)} ${ey.toFixed(1)}`,
  };
}

export const HomepageLegendComet: React.FC<HomepageLegendCometProps> = ({
  launchSeq,
  startAnchorRef,
  targetContainerRef,
  onArrive,
  active,
}) => {
  const uid = useId().replace(/:/g, '');
  const gradTrailId = `comet-trail-${uid}`;
  const gradHeadId = `comet-head-${uid}`;
  const gradFlashId = `comet-flash-${uid}`;
  const filterGlowId = `comet-glow-${uid}`;

  const [geometry, setGeometry] = useState<CometGeometry | null>(null);
  const onArriveRef = useRef(onArrive);
  onArriveRef.current = onArrive;
  const lastSeqRef = useRef(0);

  const glowPathRef = useRef<SVGPathElement | null>(null);
  const corePathRef = useRef<SVGPathElement | null>(null);
  const headGroupRef = useRef<SVGGElement | null>(null);
  const flashCircleRef = useRef<SVGCircleElement | null>(null);
  const sparkRefs = useRef<Array<SVGCircleElement | null>>([]);

  useEffect(() => {
    if (!active) {
      setGeometry(null);
      return;
    }
    if (launchSeq <= 0 || launchSeq === lastSeqRef.current) return;
    lastSeqRef.current = launchSeq;

    if (typeof window === 'undefined' || typeof document === 'undefined') return;
    if (document.hidden) return;
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;

    const measured = measureCometGeometry(startAnchorRef.current, targetContainerRef.current);
    if (!measured) return;
    setGeometry(measured);
  }, [launchSeq, active, startAnchorRef, targetContainerRef]);

  useEffect(() => {
    if (!geometry || !active) return;
    const corePath = corePathRef.current;
    const glowPath = glowPathRef.current;
    if (!corePath || !glowPath) return;

    const totalLen = corePath.getTotalLength();
    if (!Number.isFinite(totalLen) || totalLen < 1) {
      setGeometry(null);
      return;
    }

    const arrivalTail = totalLen * 0.22;
    const startTs = performance.now();
    let arrived = false;
    let rafId = 0;

    const cancelOnScroll = () => {
      if (rafId) cancelAnimationFrame(rafId);
      setGeometry(null);
    };
    window.addEventListener('scroll', cancelOnScroll, { passive: true, once: true });

    const step = (now: number) => {
      const elapsed = now - startTs;
      if (elapsed >= TOTAL_MS) {
        setGeometry(null);
        return;
      }

      let headLen: number;
      let tailLen: number;
      let trailOpacity: number;
      let headOpacity: number;
      let flashRadius = 0;
      let flashOpacity = 0;

      if (elapsed < FLIGHT_MS) {
        const t = Math.max(0, Math.min(1, elapsed / FLIGHT_MS));
        const headT = easeInOutQuad(t);
        headLen = headT * totalLen;
        tailLen = Math.pow(headT, 2.4) * arrivalTail;
        trailOpacity = t < 0.08 ? t / 0.08 : 1;
        headOpacity = t < 0.06 ? t / 0.06 : 1;
      } else {
        if (!arrived) {
          arrived = true;
          onArriveRef.current?.();
        }
        const absorbElapsed = elapsed - FLIGHT_MS;
        const v = Math.max(0, Math.min(1, absorbElapsed / ABSORB_MS));
        const vEase = 1 - Math.pow(1 - v, 2.2);
        headLen = totalLen;
        tailLen = arrivalTail + (totalLen - arrivalTail) * vEase;
        trailOpacity = Math.max(0, 1 - v * 0.88);
        headOpacity = Math.max(0, 1 - Math.min(1, absorbElapsed / 220));

        if (absorbElapsed < FLASH_MS) {
          const ft = absorbElapsed / FLASH_MS;
          flashRadius = 8 + ft * 44;
          flashOpacity = (1 - ft) * 0.78;
        }
      }

      const segLen = Math.max(0, headLen - tailLen);
      const dashArray = `${segLen.toFixed(1)} ${(totalLen + 24).toFixed(1)}`;
      const dashOffset = `${(-tailLen).toFixed(1)}`;

      glowPath.setAttribute('stroke-dasharray', dashArray);
      glowPath.setAttribute('stroke-dashoffset', dashOffset);
      glowPath.setAttribute('opacity', (trailOpacity * 0.78).toFixed(3));

      corePath.setAttribute('stroke-dasharray', dashArray);
      corePath.setAttribute('stroke-dashoffset', dashOffset);
      corePath.setAttribute('opacity', trailOpacity.toFixed(3));

      const headGroup = headGroupRef.current;
      if (headGroup) {
        const pt = corePath.getPointAtLength(Math.min(totalLen, Math.max(0, headLen)));
        headGroup.setAttribute('transform', `translate(${pt.x.toFixed(1)}, ${pt.y.toFixed(1)})`);
        headGroup.setAttribute('opacity', headOpacity.toFixed(3));
      }

      for (let i = 0; i < SPARK_OFFSETS.length; i++) {
        const sparkEl = sparkRefs.current[i];
        if (!sparkEl) continue;
        const sparkLen = headLen - SPARK_OFFSETS[i] * totalLen;
        if (sparkLen <= tailLen || sparkLen <= 0 || trailOpacity <= 0.04) {
          sparkEl.setAttribute('opacity', '0');
          continue;
        }
        const sp = corePath.getPointAtLength(Math.min(totalLen, sparkLen));
        const wobble = Math.sin(elapsed * 0.018 + i * 2.1) * 2.4;
        sparkEl.setAttribute('cx', sp.x.toFixed(1));
        sparkEl.setAttribute('cy', (sp.y + wobble).toFixed(1));
        sparkEl.setAttribute('opacity', (trailOpacity * (0.85 - i * 0.12)).toFixed(3));
      }

      const flashCircle = flashCircleRef.current;
      if (flashCircle) {
        flashCircle.setAttribute('r', flashRadius.toFixed(1));
        flashCircle.setAttribute('opacity', flashOpacity.toFixed(3));
      }

      rafId = requestAnimationFrame(step);
    };

    rafId = requestAnimationFrame(step);
    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      window.removeEventListener('scroll', cancelOnScroll);
    };
  }, [geometry, active]);

  if (!geometry || !active || typeof document === 'undefined') {
    return null;
  }

  return createPortal(
    <svg
      aria-hidden="true"
      data-testid="homepage-legend-comet"
      className="fixed inset-0 z-[70] pointer-events-none"
      width={geometry.vw}
      height={geometry.vh}
      viewBox={`0 0 ${geometry.vw} ${geometry.vh}`}
    >
      <defs>
        <linearGradient
          id={gradTrailId}
          gradientUnits="userSpaceOnUse"
          x1={geometry.sx}
          y1={geometry.sy}
          x2={geometry.ex}
          y2={geometry.ey}
        >
          <stop offset="0%" stopColor="#d4a74a" stopOpacity="0.18" />
          <stop offset="45%" stopColor="#f5d078" stopOpacity="0.72" />
          <stop offset="85%" stopColor="#ffe8a3" stopOpacity="0.95" />
          <stop offset="100%" stopColor="#fffbe8" stopOpacity="1" />
        </linearGradient>
        <radialGradient id={gradHeadId} cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="#fffdf4" stopOpacity="1" />
          <stop offset="35%" stopColor="#ffe79e" stopOpacity="0.88" />
          <stop offset="70%" stopColor="#d4a74a" stopOpacity="0.34" />
          <stop offset="100%" stopColor="#d4a74a" stopOpacity="0" />
        </radialGradient>
        <radialGradient id={gradFlashId} cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="#fffbe8" stopOpacity="0.92" />
          <stop offset="45%" stopColor="#f5d078" stopOpacity="0.45" />
          <stop offset="100%" stopColor="#d4a74a" stopOpacity="0" />
        </radialGradient>
        <filter id={filterGlowId} x="-25%" y="-25%" width="150%" height="150%">
          <feGaussianBlur stdDeviation="3.2" result="blur" />
          <feMerge>
            <feMergeNode in="blur" />
            <feMergeNode in="SourceGraphic" />
          </feMerge>
        </filter>
      </defs>

      {/* Soft outer glowing comet trail */}
      <path
        ref={glowPathRef}
        d={geometry.pathD}
        fill="none"
        stroke={`url(#${gradTrailId})`}
        strokeWidth="4.5"
        strokeLinecap="round"
        filter={`url(#${filterGlowId})`}
        opacity="0"
      />
      {/* Crisp bright core trail */}
      <path
        ref={corePathRef}
        d={geometry.pathD}
        fill="none"
        stroke={`url(#${gradTrailId})`}
        strokeWidth="2"
        strokeLinecap="round"
        opacity="0"
      />

      {/* Micro-sparkles trailing behind head */}
      {SPARK_RADII.map((radius, idx) => (
        <circle
          key={idx}
          ref={(el) => {
            sparkRefs.current[idx] = el;
          }}
          r={radius}
          fill={idx < 2 ? '#fffbe8' : '#f5d078'}
          opacity="0"
        />
      ))}

      {/* Comet head (halo + 4-point star + incandescent core) */}
      <g ref={headGroupRef} opacity="0">
        <circle r="13" fill={`url(#${gradHeadId})`} />
        <path
          d="M 0 -7.5 L 1.6 -1.6 L 7.5 0 L 1.6 1.6 L 0 7.5 L -1.6 1.6 L -7.5 0 L -1.6 -1.6 Z"
          fill="#fff9dd"
        />
        <circle r="2.2" fill="#fffdf4" />
      </g>

      {/* Soft golden arrival flash centered on the 4 cards */}
      <circle
        ref={flashCircleRef}
        cx={geometry.ex}
        cy={geometry.ey}
        r="0"
        fill={`url(#${gradFlashId})`}
        opacity="0"
      />
    </svg>,
    document.body
  );
};
