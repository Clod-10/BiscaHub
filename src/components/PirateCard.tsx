import React, { useEffect, useRef, useState } from 'react';
import {
  ACE_ARTWORKS,
  ACE_DENARI_NO_PARROT_ARTWORK,
  buildCardDef,
  CARD_BACK_EMBLEM_PATH,
  SUIT_SPRITE_PATHS,
  type Rank,
  type Suit,
} from '../data/deck';
import { useSelectedCardBack } from '../hooks/useCardBack';
import { getCardBackConfig, type CardBackId } from '../utils/cardBacks';
import { ShipWatermark, SuitEmblem } from './SuitArtwork';
import { getSwipeTowardCenterOffset } from '../utils/handHelpers';

export type CardSize = 'xs' | 'sm' | 'md' | 'lg' | 'xl';

const SIZE_CLASSES: Record<CardSize, string> = {
  xs: 'w-12 h-[72px] shrink-0',
  sm: 'w-16 h-24 shrink-0',
  md: 'w-24 h-36 shrink-0',
  lg: 'w-32 h-48 shrink-0',
  xl: 'w-44 h-[264px] shrink-0',
};

interface PirateCardBackProps {
  size?: CardSize;
  backId?: CardBackId;
  className?: string;
}

const FRAME_PALETTES: Record<
  'biscahub' | 'kraken' | 'eight_pieces',
  {
    outerGold: string;
    innerBg: string;
    patternStroke: string;
    rayFill: string;
    medallionBg: string;
    textFill: string;
    emblemTransform: string;
    emblemObjectPosition: string;
    emblemFilter?: string;
    medallionRadius: number;
    medallionWidthPct: string;
    showInnerRing: boolean;
    showHtmlBorder: boolean;
    compassOuterRay: number;
    compassDiagRay: number;
    textY: number;
  }
> = {
  biscahub: {
    outerGold: '#d8b979',
    innerBg: '#1d2426',
    patternStroke: '#293437',
    rayFill: '#d8b979',
    medallionBg: '#1d2426',
    textFill: '#d8b979',
    emblemTransform: 'scale(1.06)',
    emblemObjectPosition: '50% 50%',
    medallionRadius: 52,
    medallionWidthPct: '48%',
    showInnerRing: true,
    showHtmlBorder: true,
    compassOuterRay: 64,
    compassDiagRay: 44,
    textY: 243,
  },
  kraken: {
    outerGold: '#d4af63',
    innerBg: '#420a12',
    patternStroke: '#56101a',
    rayFill: '#d4af63',
    medallionBg: '#2b060c',
    textFill: '#e0bc72',
    emblemTransform: 'scale(1.52)',
    emblemObjectPosition: '50% 48%',
    medallionRadius: 67,
    medallionWidthPct: '65.6%',
    showInnerRing: false,
    showHtmlBorder: false,
    compassOuterRay: 78,
    compassDiagRay: 54,
    textY: 249,
  },
  eight_pieces: {
    outerGold: '#d8b263',
    innerBg: '#19120b',
    patternStroke: '#2c2013',
    rayFill: '#d4a74a',
    medallionBg: '#140e08',
    textFill: '#e6c278',
    emblemTransform: 'scale(1.18)',
    emblemObjectPosition: '50% 49%',
    medallionRadius: 67,
    medallionWidthPct: '65.6%',
    showInnerRing: false,
    showHtmlBorder: false,
    compassOuterRay: 78,
    compassDiagRay: 54,
    textY: 249,
  },
};

function buildDiamondPatternUrl(fillHex: string): string {
  const encoded = encodeURIComponent(fillHex);
  return `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='20' height='20' viewBox='0 0 20 20'%3E%3Cpath d='M10 4L14 10L10 16L6 10Z' fill='${encoded}'/%3E%3C/svg%3E")`;
}

const DIAMOND_PATTERN_URLS: Record<'biscahub' | 'kraken' | 'eight_pieces', string> = {
  biscahub: buildDiamondPatternUrl(FRAME_PALETTES.biscahub.patternStroke),
  kraken: buildDiamondPatternUrl(FRAME_PALETTES.kraken.patternStroke),
  eight_pieces: buildDiamondPatternUrl(FRAME_PALETTES.eight_pieces.patternStroke),
};

export const PirateCardBack: React.FC<PirateCardBackProps> = React.memo(({
  size = 'md',
  backId,
  className = '',
}) => {
  const savedCardBack = useSelectedCardBack();
  const activeBackId = backId ?? savedCardBack;
  const backConfig = getCardBackConfig(activeBackId);
  const [emblemErr, setEmblemErr] = useState(false);
  const [svgErr, setSvgErr] = useState(false);

  useEffect(() => {
    setEmblemErr(false);
    setSvgErr(false);
  }, [activeBackId]);

  if (backConfig.svgPath && !svgErr) {
    return (
      <div
        data-card-back={activeBackId}
        className={`relative select-none rounded-xl overflow-hidden shadow-md ${SIZE_CLASSES[size]} ${className}`}
        aria-label={`Retro carta ${backConfig.label}`}
      >
        <img
          src={backConfig.svgPath}
          alt={`Retro carta ${backConfig.label}`}
          draggable={false}
          decoding="async"
          onError={() => setSvgErr(true)}
          className="w-full h-full object-cover pointer-events-none select-none"
        />
      </div>
    );
  }

  const frameKey: 'biscahub' | 'kraken' | 'eight_pieces' =
    activeBackId === 'kraken' || activeBackId === 'eight_pieces' ? activeBackId : 'biscahub';
  const palette = FRAME_PALETTES[frameKey];
  const emblemSrc = backConfig.emblemPath ?? CARD_BACK_EMBLEM_PATH;
  const outerRay = palette.compassOuterRay;
  const diagRay = palette.compassDiagRay;

  return (
    <div
      data-card-back={activeBackId}
      className={`relative select-none rounded-xl overflow-hidden shadow-md ${SIZE_CLASSES[size]} ${className}`}
      style={{
        backgroundColor: palette.outerGold,
        contain: 'layout paint style',
      }}
      aria-label={`Retro carta ${backConfig.label}`}
    >
      {/* Cached shared diamond lattice layer (avoids per-card SVG <pattern> allocation) */}
      <div
        aria-hidden="true"
        className="absolute pointer-events-none"
        style={{
          inset: '3.2% 3%',
          borderRadius: '8px',
          backgroundColor: palette.innerBg,
          backgroundImage: DIAMOND_PATTERN_URLS[frameKey],
          backgroundSize: '10% 6.67%',
        }}
      />

      {/* Lean vector frame + compass rays (no <defs>/<pattern>) */}
      <svg viewBox="0 0 200 300" className="relative z-10 w-full h-full block" role="img" aria-label={backConfig.label}>
        <rect x="12" y="12" width="176" height="276" rx="7" fill="none" stroke={palette.outerGold} strokeWidth="2.2" />
        <rect x="17" y="17" width="166" height="266" rx="5" fill="none" stroke={palette.outerGold} strokeWidth="0.9" opacity="0.8" />

        {/* Compass rose spikes behind the medallion */}
        <g transform="translate(100 126)">
          <polygon points={`0,-${outerRay} 5,-20 -5,-20`} fill={palette.rayFill} opacity="0.82" />
          <polygon points={`0,${outerRay} 5,20 -5,20`} fill={palette.rayFill} opacity="0.82" />
          <polygon points={`-${outerRay},0 -20,5 -20,-5`} fill={palette.rayFill} opacity="0.82" />
          <polygon points={`${outerRay},0 20,5 20,-5`} fill={palette.rayFill} opacity="0.82" />
          <polygon points={`-${diagRay},-${diagRay} -12,-18 -18,-12`} fill={palette.rayFill} opacity="0.52" />
          <polygon points={`${diagRay},-${diagRay} 12,-18 18,-12`} fill={palette.rayFill} opacity="0.52" />
          <polygon points={`-${diagRay},${diagRay} -12,18 -18,12`} fill={palette.rayFill} opacity="0.52" />
          <polygon points={`${diagRay},${diagRay} 12,18 18,12`} fill={palette.rayFill} opacity="0.52" />
          <circle cx="0" cy="0" r={palette.medallionRadius} fill={palette.medallionBg} stroke={palette.outerGold} strokeWidth="2.8" />
          {palette.showInnerRing && (
            <circle cx="0" cy="0" r={palette.medallionRadius - 5} fill="none" stroke={palette.outerGold} strokeWidth="0.8" opacity="0.7" />
          )}
        </g>

        {/* Bottom Branding: BISCAHUB */}
        <text
          x="100"
          y={palette.textY}
          textAnchor="middle"
          fill={palette.textFill}
          fontFamily="Cinzel, Georgia, serif"
          fontWeight="700"
          fontSize="13.5"
          letterSpacing="1.6"
        >
          BISCAHUB
        </text>
      </svg>

      {/* Center Circular Medallion Emblem */}
      {!emblemErr && (
        <div
          className={`absolute z-20 left-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full overflow-hidden pointer-events-none ${
            palette.showHtmlBorder ? 'border border-[#d8b979]/85' : ''
          }`}
          style={{
            top: '42%',
            width: palette.medallionWidthPct,
            aspectRatio: '1 / 1',
            backgroundColor: palette.medallionBg,
          }}
        >
          <img
            src={emblemSrc}
            alt={`Emblema ${backConfig.label}`}
            draggable={false}
            decoding="async"
            onError={() => setEmblemErr(true)}
            className="w-full h-full object-cover pointer-events-none"
            style={{
              objectPosition: palette.emblemObjectPosition,
              transform: palette.emblemTransform,
              transformOrigin: palette.emblemObjectPosition,
              filter: palette.emblemFilter,
            }}
          />
        </div>
      )}
    </div>
  );
});

// Pip grid coordinates (x%, y%) inside the card body for ranks 1..7
const PIP_LAYOUTS: Record<number, { x: number; y: number; flip?: boolean }[]> = {
  1: [{ x: 50, y: 50 }],
  2: [
    { x: 50, y: 29 },
    { x: 50, y: 71, flip: true },
  ],
  3: [
    { x: 50, y: 24 },
    { x: 50, y: 50 },
    { x: 50, y: 76, flip: true },
  ],
  4: [
    { x: 36, y: 28 },
    { x: 64, y: 28 },
    { x: 36, y: 72, flip: true },
    { x: 64, y: 72, flip: true },
  ],
  5: [
    { x: 36, y: 27 },
    { x: 64, y: 27 },
    { x: 50, y: 50 },
    { x: 36, y: 73, flip: true },
    { x: 64, y: 73, flip: true },
  ],
  6: [
    { x: 36, y: 23 },
    { x: 64, y: 23 },
    { x: 36, y: 50 },
    { x: 64, y: 50 },
    { x: 36, y: 77, flip: true },
    { x: 64, y: 77, flip: true },
  ],
  7: [
    { x: 36, y: 22 },
    { x: 64, y: 22 },
    { x: 50, y: 36 },
    { x: 36, y: 50 },
    { x: 64, y: 50 },
    { x: 36, y: 78, flip: true },
    { x: 64, y: 78, flip: true },
  ],
};

function getPipDimensions(suit: Suit, rank: Rank, size: CardSize): string {
  const isTall = suit === 'spade' || suit === 'bastoni';
  if (rank === 1) {
    if (isTall) {
      switch (size) {
        case 'xl':
          return 'w-16 h-36';
        case 'lg':
          return 'w-12 h-26';
        case 'md':
          return 'w-9 h-20';
        default:
          return 'w-6 h-12';
      }
    }
    switch (size) {
      case 'xl':
        return 'w-28 h-28';
      case 'lg':
        return 'w-20 h-20';
      case 'md':
        return 'w-14 h-14';
      default:
        return 'w-9 h-9';
    }
  }

  if (isTall) {
    switch (size) {
      case 'xl':
        return 'w-8 h-16';
      case 'lg':
        return 'w-6 h-12';
      case 'md':
        return 'w-4 h-8';
      default:
        return 'w-2.5 h-5';
    }
  }

  switch (size) {
    case 'xl':
      return 'w-11 h-11';
    case 'lg':
      return 'w-7 h-7';
    case 'md':
      return 'w-[21px] h-[21px]';
    default:
      return 'w-3 h-3';
  }
}

interface PirateCardProps {
  suit: Suit;
  rank: Rank;
  size?: CardSize;
  faceDown?: boolean;
  flipOnReveal?: boolean;
  parrotFled?: boolean;
  highlight?: 'playable' | 'winner' | 'selected' | 'dimmed' | 'none';
  goldenBorder?: boolean;
  badgeText?: string;
  onClick?: () => void;
  onSwipePlay?: () => void;
  onDragStateChange?: (state: { dragging: boolean; readyToPlay: boolean }) => void;
  disabled?: boolean;
  className?: string;
}

export const PirateCard: React.FC<PirateCardProps> = React.memo(({
  suit,
  rank,
  size = 'md',
  faceDown = false,
  flipOnReveal = false,
  parrotFled = false,
  highlight = 'none',
  goldenBorder = false,
  badgeText,
  onClick,
  onSwipePlay,
  onDragStateChange,
  disabled = false,
  className = '',
}) => {
  const [imgError, setImgError] = useState(false);
  const [aceImgError, setAceImgError] = useState(false);
  const [spriteError, setSpriteError] = useState(false);
  const [dragOffset, setDragOffset] = useState<{ x: number; y: number; rot: number }>({
    x: 0,
    y: 0,
    rot: 0,
  });
  const prevFaceDownRef = useRef<boolean>(faceDown);
  const [flipAnimNonce, setFlipAnimNonce] = useState(0);

  useEffect(() => {
    setImgError(false);
    setAceImgError(false);
    setSpriteError(false);
  }, [suit, rank]);

  useEffect(() => {
    if (prevFaceDownRef.current !== faceDown) {
      prevFaceDownRef.current = faceDown;
      setFlipAnimNonce((n) => n + 1);
    }
  }, [faceDown]);
  const pointerStartRef = useRef<{
    x: number;
    y: number;
    pointerId: number;
    cardCenterX: number;
    viewportCenterX: number;
  } | null>(null);
  const swipedRef = useRef(false);
  const swipeResetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cleanupWindowListenersRef = useRef<(() => void) | null>(null);

  const lastDragReportRef = useRef<{ dragging: boolean; readyToPlay: boolean }>({
    dragging: false,
    readyToPlay: false,
  });
  const onDragStateChangeRef = useRef(onDragStateChange);
  onDragStateChangeRef.current = onDragStateChange;

  const reportDragState = (dragging: boolean, readyToPlay: boolean) => {
    if (
      lastDragReportRef.current.dragging === dragging &&
      lastDragReportRef.current.readyToPlay === readyToPlay
    ) {
      return;
    }
    lastDragReportRef.current = { dragging, readyToPlay };
    onDragStateChangeRef.current?.({ dragging, readyToPlay });
  };

  useEffect(() => {
    return () => {
      cleanupWindowListenersRef.current?.();
      reportDragState(false, false);
      if (swipeResetTimerRef.current) {
        clearTimeout(swipeResetTimerRef.current);
        swipeResetTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (disabled) {
      cleanupWindowListenersRef.current?.();
      pointerStartRef.current = null;
      swipedRef.current = false;
      reportDragState(false, false);
      if (swipeResetTimerRef.current) {
        clearTimeout(swipeResetTimerRef.current);
        swipeResetTimerRef.current = null;
      }
      setDragOffset({ x: 0, y: 0, rot: 0 });
    }
  }, [disabled]);

  const handlePointerDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (disabled || (!onClick && !onSwipePlay)) return;
    cleanupWindowListenersRef.current?.();
    swipedRef.current = false;
    if (swipeResetTimerRef.current) {
      clearTimeout(swipeResetTimerRef.current);
      swipeResetTimerRef.current = null;
    }
    const rect = e.currentTarget.getBoundingClientRect();
    const start = {
      x: e.clientX,
      y: e.clientY,
      pointerId: e.pointerId,
      cardCenterX: rect.left + rect.width / 2,
      viewportCenterX: typeof window !== 'undefined' ? window.innerWidth / 2 : rect.left + rect.width / 2,
    };
    pointerStartRef.current = start;

    const onMove = (ev: PointerEvent) => {
      if (ev.pointerId !== start.pointerId) return;
      const dy = ev.clientY - start.y;
      const dx = ev.clientX - start.x;
      const next = getSwipeTowardCenterOffset({
        dx,
        dy,
        cardCenterX: start.cardCenterX,
        viewportCenterX: start.viewportCenterX,
      });
      if (next.active) {
        setDragOffset({ x: next.x, y: next.y, rot: next.rot });
        reportDragState(true, next.shouldPlay);
      } else {
        reportDragState(false, false);
        setDragOffset((prev) =>
          prev.x === 0 && prev.y === 0 && prev.rot === 0 ? prev : { x: 0, y: 0, rot: 0 }
        );
      }
    };

    const cleanup = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      cleanupWindowListenersRef.current = null;
    };

    const onUp = (ev: PointerEvent) => {
      if (ev.pointerId !== start.pointerId) return;
      cleanup();
      pointerStartRef.current = null;
      reportDragState(false, false);
      setDragOffset({ x: 0, y: 0, rot: 0 });
      const dy = ev.clientY - start.y;
      const dx = ev.clientX - start.x;
      const res = getSwipeTowardCenterOffset({
        dx,
        dy,
        cardCenterX: start.cardCenterX,
        viewportCenterX: start.viewportCenterX,
      });
      if (res.shouldPlay) {
        swipedRef.current = true;
        swipeResetTimerRef.current = setTimeout(() => {
          swipedRef.current = false;
          swipeResetTimerRef.current = null;
        }, 120);
        (onSwipePlay ?? onClick)?.();
      }
    };

    const onCancel = (ev: PointerEvent) => {
      if (ev.pointerId !== start.pointerId) return;
      cleanup();
      pointerStartRef.current = null;
      reportDragState(false, false);
      setDragOffset({ x: 0, y: 0, rot: 0 });
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    cleanupWindowListenersRef.current = cleanup;
  };

  const handleButtonClick = (e: React.MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    if (swipedRef.current) {
      swipedRef.current = false;
      if (swipeResetTimerRef.current) {
        clearTimeout(swipeResetTimerRef.current);
        swipeResetTimerRef.current = null;
      }
      return;
    }
    onClick?.();
  };

  const ringClass =
    highlight === 'winner'
      ? 'ring-2 ring-[#eab308] shadow-[0_0_24px_rgba(234,179,8,0.45)]'
      : goldenBorder
        ? highlight === 'selected'
          ? 'ring-[2.5px] ring-[#fbbf24] border-[#fde047] -translate-y-3.5 shadow-[0_12px_28px_rgba(250,204,21,0.55)] cursor-pointer'
          : highlight === 'playable'
            ? 'ring-[2.5px] ring-[#fbbf24] border-[#fde047] shadow-[0_0_16px_rgba(251,191,36,0.55)] hover:-translate-y-2 hover:ring-[#fde047] cursor-pointer'
            : 'ring-[2.5px] ring-[#fbbf24] border-[#fde047] shadow-[0_0_16px_rgba(251,191,36,0.55)]'
        : highlight === 'playable'
          ? 'ring-2 ring-[#d4a74a]/80 hover:-translate-y-2 hover:ring-[#f5d078] cursor-pointer'
          : highlight === 'selected'
            ? 'ring-2 ring-[#f5d078] -translate-y-3.5 shadow-[0_12px_28px_rgba(245,208,120,0.35)] cursor-pointer'
            : highlight === 'dimmed'
              ? 'opacity-45 grayscale-[30%] cursor-not-allowed'
              : '';

  const flipAnimClass =
    flipOnReveal || flipAnimNonce > 0 ? 'animate-card-3d-flip' : '';

  if (faceDown) {
    if (onClick || onSwipePlay) {
      return (
        <button
          type="button"
          draggable={false}
          onDragStart={(e) => e.preventDefault()}
          onClick={handleButtonClick}
          onPointerDown={handlePointerDown}
          disabled={disabled}
          aria-label="Gioca carta coperta"
          style={{
            touchAction: !disabled ? 'pan-x' : undefined,
            transform:
              dragOffset.y !== 0
                ? `translate3d(${dragOffset.x}px, ${dragOffset.y}px, 0) rotate(${dragOffset.rot}deg)`
                : undefined,
          }}
          className={`select-none rounded-xl focus:outline-none focus-visible:ring-2 focus-visible:ring-[#f5d078] disabled:cursor-not-allowed ${
            dragOffset.y !== 0 ? 'relative z-50 transition-none' : 'transition-transform duration-150'
          } ${className}`}
        >
          <PirateCardBack
            size={size}
            className={`transition-transform duration-150 ${ringClass} ${flipAnimClass}`}
          />
        </button>
      );
    }
    return (
      <PirateCardBack
        key={flipAnimNonce > 0 ? `flip-back-${flipAnimNonce}` : undefined}
        size={size}
        className={`${ringClass} ${flipAnimClass} ${className}`}
      />
    );
  }

  const def = buildCardDef(suit, rank);
  const isSmall = size === 'xs' || size === 'sm';
  const indexColor =
    suit === 'coppe' ? 'text-[#8b1a1a]' : suit === 'bastoni' ? 'text-[#14532d]' : 'text-[#2b1d0e]';

  const pipSizeClass = getPipDimensions(suit, rank, size);
  const spriteSrc = SUIT_SPRITE_PATHS[suit];

  const cornerSuitSizeClass =
    suit === 'denari'
      ? size === 'xl'
        ? 'w-3 h-3 mt-0.5'
        : size === 'lg'
          ? 'w-[9px] h-[9px] mt-0.5'
          : size === 'md'
            ? 'w-[6.75px] h-[6.75px] mt-[1px]'
            : size === 'sm'
              ? 'w-[4.5px] h-[4.5px] mt-[1px]'
              : 'w-[3.5px] h-[3.5px] mt-[1px]'
      : isSmall
        ? 'w-2.5 h-2.5 mt-0.5'
        : size === 'xl'
          ? 'w-4 h-4 mt-0.5'
          : 'w-3 h-3 mt-0.5';

  const renderCornerSuit = (cls: string) =>
    !spriteError ? (
      <img
        src={spriteSrc}
        alt=""
        draggable={false}
        decoding="async"
        onError={() => setSpriteError(true)}
        className={`${cls} object-contain pointer-events-none select-none`}
      />
    ) : (
      <SuitEmblem suit={suit} className={cls} />
    );

  const isInteractive = Boolean(onClick || onSwipePlay);

  const content = (
    <div
      key={flipAnimNonce > 0 ? `flip-front-${flipAnimNonce}` : undefined}
      role={!isInteractive ? 'img' : undefined}
      aria-label={!isInteractive ? def.label : undefined}
      className={`relative select-none rounded-xl overflow-hidden border border-[#7c5c2e]/85 shadow-[0_8px_20px_rgba(0,0,0,0.55)] transition-transform duration-150 ${SIZE_CLASSES[size]} ${ringClass} ${flipAnimClass} ${className}`}
      style={{
        background:
          'radial-gradient(circle at 50% 45%, #f6ebd1 0%, #ead8b3 68%, #d7c090 100%)',
      }}
    >
      {/* Inner parchment hairline */}
      <div className="absolute inset-[4px] rounded-[8px] border border-[#8a6a3b]/50 pointer-events-none z-20" />

      {/* Top-left index — clean directly on parchment (never inside a contrasting box) */}
      <div
        className={`absolute ${isSmall ? 'top-1 left-1' : 'top-1.5 left-1.5'} z-30 flex flex-col items-center leading-none ${indexColor}`}
        style={{ textShadow: '0 1px 0 rgba(246,235,209,0.95), 0 0 4px rgba(246,235,209,0.9)' }}
      >
        <span className={`font-display font-bold ${isSmall ? 'text-[10px]' : size === 'xl' ? 'text-lg' : 'text-xs'}`}>
          {def.shortIndex}
        </span>
        {renderCornerSuit(cornerSuitSizeClass)}
      </div>

      {/* Bottom-right inverted index (1-7 cards only so figure nameplate stays clean) */}
      {!isSmall && !def.isFigure && (
        <div
          aria-hidden="true"
          className={`absolute bottom-1.5 right-1.5 z-30 flex flex-col items-center leading-none rotate-180 ${indexColor}`}
        >
          <span className={`font-display font-bold ${size === 'xl' ? 'text-lg' : 'text-xs'}`}>
            {def.shortIndex}
          </span>
          {renderCornerSuit(cornerSuitSizeClass)}
        </div>
      )}

      {/* Card Body: Vintage Figure Illustration (8-10), Illustrated Ace (1), OR Pips (2-7) */}
      {def.isFigure && def.character ? (
        <div className="absolute inset-[5px] rounded-[7px] overflow-hidden">
          {!imgError ? (
            <img
              src={def.character.imagePath}
              alt={`${def.character.name} - ${def.label}`}
              referrerPolicy="no-referrer"
              draggable={false}
              decoding="async"
              onError={() => setImgError(true)}
              className="w-full h-full object-cover object-top pointer-events-none select-none"
            />
          ) : (
            <div className="w-full h-full flex flex-col items-center justify-center p-2 text-center">
              <SuitEmblem suit={suit} className="w-8 h-8 mb-1" />
              <span className="font-display text-[10px] text-[#2b1d0e]">{def.character.name}</span>
            </div>
          )}

          {/* Vintage Parchment Nameplate showing Character Name cleanly */}
          <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-[#eddab2] via-[#eddab2]/95 to-transparent pt-4 pb-1.5 px-1 text-center">
            <div
              className={`font-display font-bold text-[#1f1207] truncate leading-tight ${
                isSmall
                  ? 'text-[7px]'
                  : size === 'xl'
                    ? 'text-[11.5px]'
                    : def.character.name.length > 13
                      ? 'text-[8px] tracking-tight'
                      : 'text-[9px]'
              }`}
            >
              {def.character.name}
            </div>
          </div>
        </div>
      ) : rank === 1 ? (
        <div className="absolute inset-[5px] rounded-[7px] overflow-hidden pointer-events-none">
          {!aceImgError ? (
            suit === 'denari' ? (
              <>
                <img
                  src={ACE_ARTWORKS.denari}
                  alt={def.label}
                  referrerPolicy="no-referrer"
                  draggable={false}
                  decoding="async"
                  onError={() => setAceImgError(true)}
                  className={`w-full h-full object-cover object-center scale-[1.06] pointer-events-none select-none ${
                    parrotFled ? 'opacity-0' : 'opacity-100'
                  }`}
                />
                <img
                  src={ACE_DENARI_NO_PARROT_ARTWORK}
                  alt=""
                  aria-hidden="true"
                  referrerPolicy="no-referrer"
                  draggable={false}
                  decoding="async"
                  onError={() => setAceImgError(true)}
                  className={`absolute inset-0 w-full h-full object-cover object-center scale-[1.06] pointer-events-none select-none ${
                    parrotFled ? 'opacity-100' : 'opacity-0'
                  }`}
                />
              </>
            ) : (
              <img
                src={ACE_ARTWORKS[suit]}
                alt={def.label}
                referrerPolicy="no-referrer"
                draggable={false}
                decoding="async"
                onError={() => setAceImgError(true)}
                className="w-full h-full object-cover object-center scale-[1.06] pointer-events-none select-none"
              />
            )
          ) : (
            <div className="w-full h-full flex items-center justify-center">
              <SuitEmblem suit={suit} className={pipSizeClass} />
            </div>
          )}
        </div>
      ) : (
        <div className="absolute inset-0 pointer-events-none">
          <ShipWatermark className="absolute inset-0 m-auto w-[66%] h-[66%]" />
          {(PIP_LAYOUTS[rank] ?? []).map((pip, idx) => (
            <div
              key={idx}
              className={`absolute -translate-x-1/2 -translate-y-1/2 ${pip.flip ? 'rotate-180' : ''}`}
              style={{ left: `${pip.x}%`, top: `${pip.y}%` }}
            >
              {!spriteError ? (
                <img
                  src={spriteSrc}
                  alt=""
                  draggable={false}
                  decoding="async"
                  onError={() => setSpriteError(true)}
                  className={`${pipSizeClass} object-contain pointer-events-none select-none`}
                />
              ) : (
                <SuitEmblem suit={suit} className={pipSizeClass} />
              )}
            </div>
          ))}
        </div>
      )}

      {badgeText && (
        <div className="absolute top-1.5 right-1.5 z-30 px-1.5 py-0.5 rounded bg-[#140e0a]/90 border border-[#d4a74a]/70 text-[9px] font-mono-num font-bold text-[#f7d98e]">
          {badgeText}
        </div>
      )}
    </div>
  );

  if (isInteractive) {
    return (
      <button
        type="button"
        draggable={false}
        onDragStart={(e) => e.preventDefault()}
        onClick={handleButtonClick}
        onPointerDown={handlePointerDown}
        disabled={disabled}
        aria-label={def.label}
        aria-pressed={highlight === 'selected'}
          style={{
            touchAction: !disabled ? 'pan-x' : undefined,
            transform:
              dragOffset.y !== 0
                ? `translate3d(${dragOffset.x}px, ${dragOffset.y}px, 0) rotate(${dragOffset.rot}deg)`
                : undefined,
          }}
        className={`select-none focus:outline-none focus-visible:ring-2 focus-visible:ring-[#f5d078] rounded-xl text-left ${
          dragOffset.y !== 0 ? 'relative z-50 transition-none' : 'transition-transform duration-150'
        }`}
      >
        {content}
      </button>
    );
  }

  return content;
});
