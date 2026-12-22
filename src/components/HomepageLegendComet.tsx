import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

export interface HomepageLegendCometProps {
  cycleSeq: number;
  legendStartStarRef: React.RefObject<HTMLElement | null>;
  legendTextRef: React.RefObject<HTMLElement | null>;
  legendEndStarRef: React.RefObject<HTMLElement | null>;
  targetContainerRef: React.RefObject<HTMLElement | null>;
  onArrive?: () => void;
  active: boolean;
}

interface CurveSample {
  x: number;
  y: number;
  tx: number;
  ty: number;
  arc: number;
}

interface CometGeometry {
  vw: number;
  vh: number;
  orbitStartS: number;
  textRect: { left: number; top: number; width: number; height: number } | null;
  samples: CurveSample[];
}

interface StardustParticle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
  bornAt: number;
  lifeMs: number;
  isBright: boolean;
}

const LEFT_STAR_MS = 280;
const TEXT_START_MS = 60;
const TEXT_DUR_MS = 960;
const RIGHT_STAR_START_MS = 880;
const RIGHT_STAR_DUR_MS = 340;
const COMET_START_MS = 980;
const FLIGHT_MS = 1480;
const ABSORB_MS = 680;
const TOTAL_MS = COMET_START_MS + FLIGHT_MS + ABSORB_MS + 140;
const APPROACH_SAMPLES = 70;
const ORBIT_SAMPLES = 140;
const ORBIT_SWEEP_RAD = Math.PI * 2.1;
const TRAIL_SEGMENTS = 56;
const MAX_TAIL_SPAN = 0.36;
const FLIGHT_SPARK_COUNT = 26;

function easeInOutCubic(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

function easeOutCubic(t: number): number {
  return 1 - Math.pow(1 - t, 3);
}

function cubicBezierPoint(
  p0x: number,
  p0y: number,
  p1x: number,
  p1y: number,
  p2x: number,
  p2y: number,
  p3x: number,
  p3y: number,
  t: number
): { x: number; y: number } {
  const u = 1 - t;
  const tt = t * t;
  const uu = u * u;
  const uuu = uu * u;
  const ttt = tt * t;
  return {
    x: uuu * p0x + 3 * uu * t * p1x + 3 * u * tt * p2x + ttt * p3x,
    y: uuu * p0y + 3 * uu * t * p1y + 3 * u * tt * p2y + ttt * p3y,
  };
}

function buildCometGeometry(
  textEl: HTMLElement | null,
  endStarEl: HTMLElement | null,
  targetRoot: HTMLElement | null
): CometGeometry | null {
  if (!endStarEl || !targetRoot || typeof window === 'undefined') return null;

  const endStarRect = endStarEl.getBoundingClientRect();
  if (endStarRect.width === 0 && endStarRect.height === 0) return null;

  const rawTextRect = textEl?.getBoundingClientRect();
  const textRect =
    rawTextRect && rawTextRect.width > 0 && rawTextRect.height > 0
      ? {
          left: rawTextRect.left,
          top: rawTextRect.top,
          width: rawTextRect.width,
          height: rawTextRect.height,
        }
      : null;

  const mobileFan = targetRoot.querySelector<HTMLElement>('[data-testid="homepage-showcase-mobile"]');
  const desktopFan = targetRoot.querySelector<HTMLElement>('[data-testid="homepage-showcase-desktop"]');
  const mobileRect = mobileFan?.getBoundingClientRect();
  const desktopRect = desktopFan?.getBoundingClientRect();

  const usingDesktopFan = Boolean(desktopRect && desktopRect.width > 0 && desktopRect.height > 0);
  const targetRect = usingDesktopFan
    ? desktopRect!
    : mobileRect && mobileRect.width > 0 && mobileRect.height > 0
      ? mobileRect
      : targetRoot.getBoundingClientRect();

  if (targetRect.width <= 0 || targetRect.height <= 0) return null;

  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const sx = endStarRect.left + endStarRect.width * 0.5;
  const sy = endStarRect.top + endStarRect.height * 0.5;
  const cx = targetRect.left + targetRect.width * 0.5;
  const cy = targetRect.top + targetRect.height * 0.5;

  if (Math.hypot(cx - sx, cy - sy) < 30) return null;

  // Elliptical orbit wrapping outside the 4 cards:
  // Desktop keeps its tuned py-8 geometry; mobile/app mirrors the desktop elliptical aspect ratio
  // around the compact py-2 fan without becoming overly tall or collapsing inside the cards.
  const rx = usingDesktopFan
    ? Math.max(44, Math.min(targetRect.width * 0.53 + 10, cx - 10, vw - 10 - cx))
    : Math.max(44, Math.min(targetRect.width * 0.58 + 16, cx - 6, vw - 6 - cx));
  const ry = usingDesktopFan
    ? Math.max(40, Math.min(targetRect.height * 0.52 + 10, cy - 10, vh - 10 - cy))
    : Math.max(
        targetRect.height * 0.54 + 8,
        Math.min(targetRect.height * 0.57 + 12, rx * 0.57, cy - 8, vh - 8 - cy)
      );

  const isStacked = cy - sy > Math.abs(cx - sx) * 0.5;
  // Mobile enters at left side (9 o'clock) going counter-clockwise; desktop enters at top (12 o'clock) going clockwise
  const theta0 = isStacked ? Math.PI : -Math.PI * 0.5;
  const dir = isStacked ? -1 : 1;

  const joinX = cx + rx * Math.cos(theta0);
  const joinY = cy + ry * Math.sin(theta0);

  // Orbit entry tangent for seamless C1 continuity from Bezier approach into ellipse
  const ovx = dir * -Math.sin(theta0) * rx;
  const ovy = dir * Math.cos(theta0) * ry;
  const olen = Math.hypot(ovx, ovy) || 1;
  const utx = ovx / olen;
  const uty = ovy / olen;

  const dist = Math.hypot(joinX - sx, joinY - sy);
  const handle2 = Math.min(dist * 0.42, 120);
  const c2x = joinX - utx * handle2;
  const c2y = joinY - uty * handle2;

  let c1x: number;
  let c1y: number;
  if (isStacked) {
    const rightRoom = Math.max(0, vw - 12 - sx);
    c1x = sx + Math.min(rightRoom, Math.max(10, vw * 0.06));
    c1y = sy + (joinY - sy) * 0.25;
  } else {
    c1x = sx + (joinX - sx) * 0.4;
    c1y = sy - Math.max(24, Math.abs(joinX - sx) * 0.1);
  }

  const rawPoints: Array<{ x: number; y: number; rawArc: number }> = [];
  let accum = 0;

  // Approach cubic Bezier (0..APPROACH_SAMPLES)
  for (let i = 0; i <= APPROACH_SAMPLES; i++) {
    const t = i / APPROACH_SAMPLES;
    const pt = cubicBezierPoint(sx, sy, c1x, c1y, c2x, c2y, joinX, joinY, t);
    if (i > 0) {
      const prev = rawPoints[rawPoints.length - 1];
      accum += Math.hypot(pt.x - prev.x, pt.y - prev.y);
    }
    rawPoints.push({ x: pt.x, y: pt.y, rawArc: accum });
  }
  const approachArc = accum;

  // Continuous elliptical orbit around the 4 cards (1..ORBIT_SAMPLES)
  for (let i = 1; i <= ORBIT_SAMPLES; i++) {
    const u = i / ORBIT_SAMPLES;
    const theta = theta0 + dir * ORBIT_SWEEP_RAD * u;
    const x = cx + rx * Math.cos(theta);
    const y = cy + ry * Math.sin(theta);
    const prev = rawPoints[rawPoints.length - 1];
    accum += Math.hypot(x - prev.x, y - prev.y);
    rawPoints.push({ x, y, rawArc: accum });
  }

  const totalArc = Math.max(1, accum);
  const orbitStartS = Math.max(0.05, Math.min(0.9, approachArc / totalArc));

  const samples: CurveSample[] = rawPoints.map((pt, idx) => {
    const prev = rawPoints[Math.max(0, idx - 1)];
    const next = rawPoints[Math.min(rawPoints.length - 1, idx + 1)];
    const dx = next.x - prev.x;
    const dy = next.y - prev.y;
    const len = Math.hypot(dx, dy) || 1;
    return {
      x: pt.x,
      y: pt.y,
      tx: dx / len,
      ty: dy / len,
      arc: pt.rawArc / totalArc,
    };
  });

  return { vw, vh, orbitStartS, textRect, samples };
}

function sampleAtArc(samples: CurveSample[], sRaw: number): CurveSample {
  const s = Math.max(0, Math.min(1, sRaw));
  if (s <= 0) return samples[0];
  if (s >= 1) return samples[samples.length - 1];

  let lo = 0;
  let hi = samples.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (samples[mid].arc < s) {
      lo = mid;
    } else {
      hi = mid;
    }
  }

  const a = samples[lo];
  const b = samples[hi];
  const span = Math.max(1e-6, b.arc - a.arc);
  const f = (s - a.arc) / span;
  const tx = a.tx + (b.tx - a.tx) * f;
  const ty = a.ty + (b.ty - a.ty) * f;
  const len = Math.hypot(tx, ty) || 1;

  return {
    x: a.x + (b.x - a.x) * f,
    y: a.y + (b.y - a.y) * f,
    tx: tx / len,
    ty: ty / len,
    arc: s,
  };
}

function resetLegendStyles(
  startEl: HTMLElement | null,
  textEl: HTMLElement | null,
  endEl: HTMLElement | null
) {
  if (startEl) {
    startEl.style.transform = '';
    startEl.style.filter = '';
  }
  if (endEl) {
    endEl.style.transform = '';
    endEl.style.filter = '';
  }
  if (textEl) {
    textEl.classList.remove('homepage-legend-sweeping');
    textEl.style.removeProperty('--legend-sweep-pos');
    textEl.style.filter = '';
  }
}

export const HomepageLegendComet: React.FC<HomepageLegendCometProps> = ({
  cycleSeq,
  legendStartStarRef,
  legendTextRef,
  legendEndStarRef,
  targetContainerRef,
  onArrive,
  active,
}) => {
  const [geometry, setGeometry] = useState<CometGeometry | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const onArriveRef = useRef(onArrive);
  onArriveRef.current = onArrive;
  const lastCycleRef = useRef(0);

  useEffect(() => {
    if (!active) {
      resetLegendStyles(
        legendStartStarRef.current,
        legendTextRef.current,
        legendEndStarRef.current
      );
      setGeometry(null);
      return;
    }
    if (cycleSeq <= 0 || cycleSeq === lastCycleRef.current) return;
    lastCycleRef.current = cycleSeq;

    if (typeof window === 'undefined' || typeof document === 'undefined') return;
    if (document.hidden) return;
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;

    const built = buildCometGeometry(
      legendTextRef.current,
      legendEndStarRef.current,
      targetContainerRef.current
    );
    if (!built) return;
    setGeometry(built);
  }, [
    cycleSeq,
    active,
    legendStartStarRef,
    legendTextRef,
    legendEndStarRef,
    targetContainerRef,
  ]);

  useEffect(() => {
    if (!geometry || !active) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      setGeometry(null);
      return;
    }

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.max(1, Math.round(geometry.vw * dpr));
    canvas.height = Math.max(1, Math.round(geometry.vh * dpr));
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const startStarEl = legendStartStarRef.current;
    const textEl = legendTextRef.current;
    const endStarEl = legendEndStarRef.current;

    const particles: StardustParticle[] = [];
    let spawnedFlightSparks = 0;
    let arrived = false;
    let rafId = 0;
    const startTs = performance.now();

    const finish = () => {
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
      resetLegendStyles(startStarEl, textEl, endStarEl);
      setGeometry(null);
    };

    // Lo scroll non deve interrompere la cometa: la geometria è calcolata sulla pagina,
    // quindi spostiamo il canvas insieme al contenuto così l'animazione prosegue ancorata alle carte.
    const readScrollY = () => window.scrollY || document.documentElement.scrollTop || 0;
    const baseScrollY = readScrollY();
    const onScroll = () => {
      canvas.style.transform = `translate3d(0, ${baseScrollY - readScrollY()}px, 0)`;
    };
    window.addEventListener('scroll', onScroll, { passive: true });

    const drawStar4 = (
      x: number,
      y: number,
      outerR: number,
      innerR: number,
      rotRad: number,
      fillStyle: string
    ) => {
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(rotRad);
      ctx.beginPath();
      for (let i = 0; i < 8; i++) {
        const r = i % 2 === 0 ? outerR : innerR;
        const a = (i * Math.PI) / 4;
        if (i === 0) ctx.moveTo(Math.cos(a) * r, Math.sin(a) * r);
        else ctx.lineTo(Math.cos(a) * r, Math.sin(a) * r);
      }
      ctx.closePath();
      ctx.fillStyle = fillStyle;
      ctx.fill();
      ctx.restore();
    };

    const step = (now: number) => {
      const elapsed = now - startTs;
      if (elapsed >= TOTAL_MS) {
        finish();
        return;
      }

      // 1. Left star warm pulse (0..280ms)
      if (startStarEl) {
        if (elapsed <= LEFT_STAR_MS) {
          const p = Math.sin((elapsed / LEFT_STAR_MS) * Math.PI);
          startStarEl.style.transform = `scale(${(1 + p * 0.42).toFixed(3)}) rotate(${(p * 18).toFixed(1)}deg)`;
          startStarEl.style.filter = `drop-shadow(0 0 ${(6 + p * 12).toFixed(1)}px rgba(255, 240, 178, ${(0.55 + p * 0.45).toFixed(2)})) brightness(${(1 + p * 0.65).toFixed(2)})`;
        } else if (startStarEl.style.transform !== '') {
          startStarEl.style.transform = '';
          startStarEl.style.filter = '';
        }
      }

      // 2. Continuous golden wave sweeping across the text (60..1020ms)
      if (textEl) {
        if (elapsed >= TEXT_START_MS && elapsed <= TEXT_START_MS + TEXT_DUR_MS) {
          const t = (elapsed - TEXT_START_MS) / TEXT_DUR_MS;
          const posPct = 118 - 136 * t;
          if (!textEl.classList.contains('homepage-legend-sweeping')) {
            textEl.classList.add('homepage-legend-sweeping');
          }
          textEl.style.setProperty('--legend-sweep-pos', `${posPct.toFixed(2)}%`);
          const glowStrength = Math.sin(t * Math.PI);
          const innerR = (4 + glowStrength * 10).toFixed(1);
          const outerR = (10 + glowStrength * 22).toFixed(1);
          const innerA = (0.38 + glowStrength * 0.54).toFixed(2);
          const outerA = (0.2 + glowStrength * 0.44).toFixed(2);
          textEl.style.filter = `drop-shadow(0 0 ${innerR}px rgba(255, 246, 204, ${innerA})) drop-shadow(0 0 ${outerR}px rgba(245, 196, 84, ${outerA})) brightness(${(1 + glowStrength * 0.24).toFixed(2)})`;
        } else if (elapsed > TEXT_START_MS + TEXT_DUR_MS) {
          if (textEl.classList.contains('homepage-legend-sweeping')) {
            textEl.classList.remove('homepage-legend-sweeping');
            textEl.style.removeProperty('--legend-sweep-pos');
            textEl.style.filter = '';
          }
        }
      }

      // 3. Right star ignites as the wave reaches the end of the phrase (880..1220ms)
      if (endStarEl) {
        if (elapsed >= RIGHT_STAR_START_MS && elapsed <= RIGHT_STAR_START_MS + RIGHT_STAR_DUR_MS) {
          const p = Math.sin(((elapsed - RIGHT_STAR_START_MS) / RIGHT_STAR_DUR_MS) * Math.PI);
          endStarEl.style.transform = `scale(${(1 + p * 0.62).toFixed(3)}) rotate(${(p * 28).toFixed(1)}deg)`;
          endStarEl.style.filter = `drop-shadow(0 0 ${(6 + p * 16).toFixed(1)}px rgba(255, 248, 210, ${(0.55 + p * 0.45).toFixed(2)})) brightness(${(1 + p * 0.95).toFixed(2)})`;
        } else if (endStarEl.style.transform !== '') {
          endStarEl.style.transform = '';
          endStarEl.style.filter = '';
        }
      }

      // 4. Canvas 2D glow sweep over legend text + orbital tapered comet
      ctx.clearRect(0, 0, geometry.vw, geometry.vh);

      if (
        geometry.textRect &&
        elapsed >= TEXT_START_MS &&
        elapsed <= TEXT_START_MS + TEXT_DUR_MS
      ) {
        const t = (elapsed - TEXT_START_MS) / TEXT_DUR_MS;
        const glowX = geometry.textRect.left + geometry.textRect.width * t;
        const glowY = geometry.textRect.top + geometry.textRect.height * 0.5;
        const rx = 52;
        const ry = Math.max(16, geometry.textRect.height * 0.72);
        const haloAlpha = 0.24 * Math.sin(t * Math.PI);

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.translate(glowX, glowY);
        ctx.scale(rx, ry);
        const textHaloGrad = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
        textHaloGrad.addColorStop(0, `rgba(255, 250, 224, ${haloAlpha.toFixed(3)})`);
        textHaloGrad.addColorStop(0.5, `rgba(245, 208, 120, ${(haloAlpha * 0.52).toFixed(3)})`);
        textHaloGrad.addColorStop(1, 'rgba(212, 167, 74, 0)');
        ctx.fillStyle = textHaloGrad;
        ctx.beginPath();
        ctx.arc(0, 0, 1, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }

      if (elapsed >= COMET_START_MS) {
        const cometElapsed = elapsed - COMET_START_MS;
        let headS = 0;
        let tailS = 0;
        let trailFade = 1;
        let headOpacity = 1;

        if (cometElapsed < FLIGHT_MS) {
          const t = Math.max(0, Math.min(1, cometElapsed / FLIGHT_MS));
          // Smooth non-zero exit velocity flowing seamlessly into the elliptical orbit
          headS = 0.22 * t + 0.78 * easeInOutCubic(t);

          // Trigger the 4-card golden sheen right as the comet starts orbiting them
          if (!arrived && headS >= geometry.orbitStartS) {
            arrived = true;
            onArriveRef.current?.();
          }

          const spanFactor = 0.45 + 0.55 * Math.min(1, headS / Math.max(0.2, geometry.orbitStartS));
          tailS = Math.max(0, headS - MAX_TAIL_SPAN * spanFactor);
          trailFade = t < 0.06 ? t / 0.06 : 1;
          headOpacity = t < 0.05 ? t / 0.05 : 1;

          // Spawn stardust gently along approach & orbit
          const targetSparks = Math.min(
            FLIGHT_SPARK_COUNT,
            Math.floor(t * (FLIGHT_SPARK_COUNT + 1))
          );
          while (spawnedFlightSparks < targetSparks) {
            const pt = sampleAtArc(geometry.samples, Math.max(0, headS - 0.012));
            const perpX = -pt.ty;
            const perpY = pt.tx;
            const side = spawnedFlightSparks % 2 === 0 ? 1 : -1;
            const spread = (Math.random() * 0.8 + 0.25) * side;
            particles.push({
              x: pt.x + perpX * spread * 2.5,
              y: pt.y + perpY * spread * 2.5,
              vx: perpX * spread * 0.016 - pt.tx * (0.008 + Math.random() * 0.012),
              vy: perpY * spread * 0.016 - pt.ty * (0.008 + Math.random() * 0.012),
              radius: 0.9 + Math.random() * 1.2,
              bornAt: elapsed,
              lifeMs: 420 + Math.random() * 260,
              isBright: spawnedFlightSparks % 3 === 0,
            });
            spawnedFlightSparks += 1;
          }
        } else {
          if (!arrived) {
            arrived = true;
            onArriveRef.current?.();
          }
          const absorbElapsed = cometElapsed - FLIGHT_MS;
          const v = Math.max(0, Math.min(1, absorbElapsed / ABSORB_MS));
          const tailStart = Math.max(0, 1 - MAX_TAIL_SPAN);
          headS = 1;
          tailS = tailStart + (1 - tailStart) * easeOutCubic(v);
          trailFade = Math.max(0, 1 - v * 0.9);
          headOpacity = Math.max(0, 1 - v * 1.45);
        }

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';

        // Tapered 3-pass glowing comet trail wrapping around the 4 cards
        if (headS > tailS + 0.002 && trailFade > 0.01) {
          for (let i = 0; i < TRAIL_SEGMENTS; i++) {
            const p0 = i / TRAIL_SEGMENTS;
            const p1 = (i + 1) / TRAIL_SEGMENTS;
            const s0 = tailS + (headS - tailS) * p0;
            const s1 = tailS + (headS - tailS) * p1;
            const a = sampleAtArc(geometry.samples, s0);
            const b = sampleAtArc(geometry.samples, s1);
            const pMid = (p0 + p1) * 0.5;
            const taper = Math.pow(pMid, 1.55);

            // Pass 1: Soft outer warm aura
            ctx.beginPath();
            ctx.moveTo(a.x, a.y);
            ctx.lineTo(b.x, b.y);
            ctx.strokeStyle = `rgba(212, 167, 74, ${(trailFade * taper * 0.22).toFixed(3)})`;
            ctx.lineWidth = 1.2 + taper * 10.5;
            ctx.stroke();

            // Pass 2: Warm gold body
            ctx.beginPath();
            ctx.moveTo(a.x, a.y);
            ctx.lineTo(b.x, b.y);
            ctx.strokeStyle = `rgba(248, 214, 128, ${(trailFade * taper * 0.68).toFixed(3)})`;
            ctx.lineWidth = 0.6 + taper * 4.4;
            ctx.stroke();

            // Pass 3: Incandescent white-gold core
            ctx.beginPath();
            ctx.moveTo(a.x, a.y);
            ctx.lineTo(b.x, b.y);
            ctx.strokeStyle = `rgba(255, 252, 234, ${(trailFade * Math.pow(pMid, 2.1) * 0.96).toFixed(3)})`;
            ctx.lineWidth = 0.35 + taper * 1.9;
            ctx.stroke();
          }
        }

        // Stardust particles drifting along approach & orbit
        for (let i = 0; i < particles.length; i++) {
          const sp = particles[i];
          const age = elapsed - sp.bornAt;
          if (age < 0 || age >= sp.lifeMs) continue;
          const lifeFrac = age / sp.lifeMs;
          const alpha = (1 - lifeFrac) * (1 - lifeFrac) * 0.78;
          const px = sp.x + sp.vx * age;
          const py = sp.y + sp.vy * age + 0.000016 * age * age;
          const r = sp.radius * (1 - lifeFrac * 0.45);
          ctx.beginPath();
          ctx.arc(px, py, Math.max(0.3, r), 0, Math.PI * 2);
          ctx.fillStyle = sp.isBright
            ? `rgba(255, 252, 232, ${alpha.toFixed(3)})`
            : `rgba(245, 208, 120, ${alpha.toFixed(3)})`;
          ctx.fill();
        }

        // Comet head (radial halo + gently rotating 4-point star + incandescent core)
        if (headOpacity > 0.02) {
          const headPt = sampleAtArc(geometry.samples, headS);
          const haloGrad = ctx.createRadialGradient(
            headPt.x,
            headPt.y,
            0,
            headPt.x,
            headPt.y,
            16
          );
          haloGrad.addColorStop(0, `rgba(255, 253, 244, ${headOpacity.toFixed(3)})`);
          haloGrad.addColorStop(0.35, `rgba(255, 232, 160, ${(headOpacity * 0.76).toFixed(3)})`);
          haloGrad.addColorStop(0.7, `rgba(212, 167, 74, ${(headOpacity * 0.28).toFixed(3)})`);
          haloGrad.addColorStop(1, 'rgba(212, 167, 74, 0)');
          ctx.fillStyle = haloGrad;
          ctx.beginPath();
          ctx.arc(headPt.x, headPt.y, 16, 0, Math.PI * 2);
          ctx.fill();

          drawStar4(
            headPt.x,
            headPt.y,
            9.5,
            1.8,
            cometElapsed * 0.0044,
            `rgba(255, 249, 222, ${(headOpacity * 0.96).toFixed(3)})`
          );

          ctx.beginPath();
          ctx.arc(headPt.x, headPt.y, 2.5, 0, Math.PI * 2);
          ctx.fillStyle = `rgba(255, 253, 246, ${headOpacity.toFixed(3)})`;
          ctx.fill();
        }

        ctx.restore();
      }

      rafId = requestAnimationFrame(step);
    };

    rafId = requestAnimationFrame(step);
    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      window.removeEventListener('scroll', onScroll);
      canvas.style.transform = '';
      resetLegendStyles(startStarEl, textEl, endStarEl);
    };
  }, [geometry, active, legendStartStarRef, legendTextRef, legendEndStarRef]);

  if (!geometry || !active || typeof document === 'undefined') {
    return null;
  }

  return createPortal(
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      data-testid="homepage-legend-comet"
      className="fixed inset-0 z-[25] pointer-events-none"
      style={{ width: `${geometry.vw}px`, height: `${geometry.vh}px` }}
    />,
    document.body
  );
};
