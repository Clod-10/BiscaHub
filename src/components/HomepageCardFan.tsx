import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  buildCardDef,
  pickAceHomepageShowcaseCard,
  pickNextHomepageShowcaseCard,
  type HomepageShowcaseItem,
} from '../data/deck';
import { PirateCard, PirateCardBack } from './PirateCard';
import { soundFx } from '../utils/sound';

interface HomepageCardFanProps {
  cards: readonly HomepageShowcaseItem[];
  onReplaceCard: (slotIndex: number, nextItem: HomepageShowcaseItem) => void;
}

interface CardSlotVisualState {
  frontItem: HomepageShowcaseItem | null;
  angleDeg: number;
  durationMs: number;
  easing: string;
  isFlipping: boolean;
  flashSeq: number;
}

interface TiltState {
  rotateX: number;
  rotateY: number;
  foilShiftPct: number;
  hovered: boolean;
}

const DEFAULT_TILT: TiltState = {
  rotateX: 0,
  rotateY: 0,
  foilShiftPct: -45,
  hovered: false,
};

const DEAL_DELAYS_MS = [0, 85, 170, 255] as const;
const BOB_DELAYS_S = ['0s', '0.8s', '1.6s', '2.4s'] as const;
const AUTO_SHEEN_DELAYS_S = ['0.8s', '1.05s', '1.3s', '1.55s'] as const;
const TILT_CLASSES = ['-rotate-6', '-rotate-2', 'rotate-2', 'rotate-6'] as const;

const MOBILE_SLOT_CLASSES = [
  '-mr-4 z-0 translate-y-1 [@media(hover:hover)]:hover:z-40 has-[:focus-visible]:z-40',
  '-mr-4 z-10 translate-y-0 [@media(hover:hover)]:hover:z-40 has-[:focus-visible]:z-40',
  '-mr-4 z-20 translate-y-0 [@media(hover:hover)]:hover:z-40 has-[:focus-visible]:z-40',
  'z-30 translate-y-1 [@media(hover:hover)]:hover:z-40 has-[:focus-visible]:z-40',
] as const;

const DESKTOP_SLOT_CLASSES = [
  '-mr-6 z-0 translate-y-[7px] [@media(hover:hover)]:hover:z-40 has-[:focus-visible]:z-40',
  '-mr-6 z-10 translate-y-0 [@media(hover:hover)]:hover:z-40 has-[:focus-visible]:z-40',
  '-mr-6 z-20 translate-y-0 [@media(hover:hover)]:hover:z-40 has-[:focus-visible]:z-40',
  'z-30 translate-y-[7px] [@media(hover:hover)]:hover:z-40 has-[:focus-visible]:z-40',
] as const;

function buildInitialSlotVisual(item: HomepageShowcaseItem): CardSlotVisualState {
  return {
    frontItem: item.kind === 'card' ? item : null,
    angleDeg: item.kind === 'back' ? 180 : 0,
    durationMs: 420,
    easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
    isFlipping: false,
    flashSeq: 0,
  };
}

function getCardAriaLabel(item: HomepageShowcaseItem): string {
  if (item.kind === 'back') {
    return 'Retro della carta: clicca per scoprire una nuova carta';
  }
  const def = buildCardDef(item.suit, item.rank);
  return `${def.label}: clicca per pescare una nuova carta`;
}

interface InteractiveShowcaseCardProps {
  slotIndex: number;
  size: 'md' | 'xl';
  item: HomepageShowcaseItem;
  visual: CardSlotVisualState;
  slotClassName: string;
  testId: string;
  onFlip: (slotIndex: number) => void;
}

const InteractiveShowcaseCard: React.FC<InteractiveShowcaseCardProps> = ({
  slotIndex,
  size,
  item,
  visual,
  slotClassName,
  testId,
  onFlip,
}) => {
  const [tilt, setTilt] = useState<TiltState>(DEFAULT_TILT);

  const handlePointerMove = useCallback(
    (e: React.PointerEvent<HTMLButtonElement>) => {
      if (e.pointerType !== 'mouse' || visual.isFlipping) return;
      const rect = e.currentTarget.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const nx = Math.max(-1, Math.min(1, ((e.clientX - rect.left) / rect.width) * 2 - 1));
      const ny = Math.max(-1, Math.min(1, ((e.clientY - rect.top) / rect.height) * 2 - 1));
      setTilt({
        rotateX: Number((-ny * 7).toFixed(2)),
        rotateY: Number((nx * 7).toFixed(2)),
        foilShiftPct: Number((nx * 36).toFixed(1)),
        hovered: true,
      });
    },
    [visual.isFlipping]
  );

  const handlePointerLeave = useCallback(() => {
    setTilt(DEFAULT_TILT);
  }, []);

  const showFoilHover = tilt.hovered && !visual.isFlipping;

  return (
    <div className={`group ${slotClassName} ${visual.isFlipping ? '!z-40' : ''}`}>
      {/* Staggered deal-in entry wrapper (runs once on mount) */}
      <div
        className="animate-showcase-deal"
        style={{ animationDelay: `${DEAL_DELAYS_MS[slotIndex]}ms` }}
      >
        {/* Fan angle */}
        <div
          data-testid={testId}
          data-card-key={item.key}
          data-flipping={visual.isFlipping ? 'true' : 'false'}
          className={TILT_CLASSES[slotIndex]}
        >
          <button
            type="button"
            onClick={(e) => {
              if (e.detail > 0) {
                e.currentTarget.blur();
              }
              onFlip(slotIndex);
            }}
            onPointerMove={handlePointerMove}
            onPointerLeave={handlePointerLeave}
            aria-label={getCardAriaLabel(item)}
            className="showcase-card-scene relative block p-0 border-0 bg-transparent rounded-xl cursor-pointer touch-manipulation select-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#f5d078] focus-visible:ring-offset-2 focus-visible:ring-offset-[#0f0b08]"
          >
            {/* Hover lift (desktop/pointer hover only so mobile taps never stay stuck lifted) */}
            <div className="transition-transform duration-200 [@media(hover:hover)]:group-hover:-translate-y-3">
              {/* Gentle staggered "onda del mare" vertical bob */}
              <div
                className={`animate-showcase-bob ${visual.isFlipping ? 'showcase-bob-paused' : ''}`}
                style={{ animationDelay: BOB_DELAYS_S[slotIndex] }}
              >
                {/* PC 3D micro-tilt wrapper */}
                <div
                  className={`showcase-card-tilt ${showFoilHover ? 'showcase-card-tilt-active' : ''}`}
                  style={{
                    transform: showFoilHover
                      ? `rotateX(${tilt.rotateX}deg) rotateY(${tilt.rotateY}deg)`
                      : 'rotateX(0deg) rotateY(0deg)',
                  }}
                >
                  {/* 3D Flipper (Front = figure/ace, Back = real PirateCardBack) */}
                  <div
                    className="showcase-card-flipper"
                    style={{
                      transform: `rotateY(${visual.angleDeg}deg)`,
                      transition: `transform ${visual.durationMs}ms ${visual.easing}`,
                    }}
                  >
                    {/* Front face */}
                    <div className="showcase-card-face relative rounded-xl">
                      {visual.frontItem && visual.frontItem.kind === 'card' ? (
                        <PirateCard
                          suit={visual.frontItem.suit}
                          rank={visual.frontItem.rank}
                          size={size}
                        />
                      ) : (
                        <PirateCardBack size={size} />
                      )}

                      {/* Diagonal warm gold foil sheen (hover on PC, periodic 5s wave on app/touch, flash on flip) */}
                      <div className="showcase-foil-overlay" aria-hidden="true">
                        <div
                          className="showcase-foil-glint"
                          style={{
                            opacity: showFoilHover ? 0.85 : 0,
                            transform: `translate3d(${tilt.foilShiftPct}%, 0, 0)`,
                          }}
                        />
                        {!visual.isFlipping && (
                          <div
                            className="showcase-foil-glint showcase-foil-glint-auto"
                            style={{ animationDelay: AUTO_SHEEN_DELAYS_S[slotIndex] }}
                          />
                        )}
                        {visual.flashSeq > 0 && (
                          <div
                            key={`front-flash-${visual.flashSeq}`}
                            className="showcase-foil-glint animate-showcase-foil-flash"
                          />
                        )}
                      </div>
                    </div>

                    {/* Back face (always real PirateCardBack at 180deg) */}
                    <div className="showcase-card-face showcase-card-face-back rounded-xl">
                      <PirateCardBack size={size} />
                      <div className="showcase-foil-overlay" aria-hidden="true">
                        <div
                          className="showcase-foil-glint"
                          style={{
                            opacity: showFoilHover ? 0.72 : 0,
                            transform: `translate3d(${tilt.foilShiftPct}%, 0, 0)`,
                          }}
                        />
                        {!visual.isFlipping && (
                          <div
                            className="showcase-foil-glint showcase-foil-glint-auto"
                            style={{ animationDelay: AUTO_SHEEN_DELAYS_S[slotIndex] }}
                          />
                        )}
                        {visual.flashSeq > 0 && (
                          <div
                            key={`back-flash-${visual.flashSeq}`}
                            className="showcase-foil-glint animate-showcase-foil-flash"
                          />
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </button>
        </div>
      </div>
    </div>
  );
};

export const HomepageCardFan: React.FC<HomepageCardFanProps> = ({ cards, onReplaceCard }) => {
  const [slotVisuals, setSlotVisuals] = useState<CardSlotVisualState[]>(() =>
    cards.map((item) => buildInitialSlotVisual(item))
  );
  const cardsRef = useRef(cards);
  cardsRef.current = cards;
  const visualsRef = useRef(slotVisuals);
  visualsRef.current = slotVisuals;
  const timersRef = useRef<Set<ReturnType<typeof setTimeout>>>(new Set());

  const lastTapAtRef = useRef<number[]>([0, 0, 0, 0]);
  const pendingMidpointTargetRef = useRef<Array<HomepageShowcaseItem | null>>([
    null,
    null,
    null,
    null,
  ]);
  const queuedAceAfterFlipRef = useRef<boolean[]>([false, false, false, false]);

  const scheduleTimer = useCallback((fn: () => void, ms: number) => {
    const id = setTimeout(() => {
      timersRef.current.delete(id);
      fn();
    }, ms);
    timersRef.current.add(id);
    return id;
  }, []);

  useEffect(() => {
    const activeTimers = timersRef.current;
    return () => {
      activeTimers.forEach((id) => clearTimeout(id));
      activeTimers.clear();
    };
  }, []);

  const launchFaceFlip = useCallback(
    (slotIndex: number, initialTarget: HomepageShowcaseItem) => {
      pendingMidpointTargetRef.current[slotIndex] = initialTarget;
      queuedAceAfterFlipRef.current[slotIndex] = false;
      soundFx.playCardSelect();
      onReplaceCard(slotIndex, initialTarget);

      // Stage 1: turn face-down onto real PirateCardBack (240ms gives double-taps a seamless override window)
      setSlotVisuals((prev) =>
        prev.map((slot, idx) =>
          idx === slotIndex
            ? {
                ...slot,
                angleDeg: slot.angleDeg + 180,
                durationMs: 235,
                easing: 'cubic-bezier(0.45, 0, 0.85, 0.55)',
                isFlipping: true,
              }
            : slot
        )
      );

      scheduleTimer(() => {
        const resolvedTarget = pendingMidpointTargetRef.current[slotIndex] ?? initialTarget;
        pendingMidpointTargetRef.current[slotIndex] = null;

        // Stage 2: swap hidden front face to resolved target and flip open
        setSlotVisuals((prev) =>
          prev.map((slot, idx) =>
            idx === slotIndex
              ? {
                  ...slot,
                  frontItem: resolvedTarget.kind === 'card' ? resolvedTarget : slot.frontItem,
                  angleDeg: slot.angleDeg + 180,
                  durationMs: 295,
                  easing: 'cubic-bezier(0.16, 1, 0.3, 1)',
                  flashSeq: slot.flashSeq + 1,
                }
              : slot
          )
        );

        scheduleTimer(() => {
          setSlotVisuals((prev) =>
            prev.map((slot, idx) =>
              idx === slotIndex ? { ...slot, isFlipping: false } : slot
            )
          );

          // If a slightly slower double-tap landed during Stage 2, immediately flip to the Ace
          if (queuedAceAfterFlipRef.current[slotIndex]) {
            queuedAceAfterFlipRef.current[slotIndex] = false;
            const aceItem = pickAceHomepageShowcaseCard(slotIndex);
            if (cardsRef.current[slotIndex]?.key !== aceItem.key) {
              launchFaceFlip(slotIndex, aceItem);
            }
          }
        }, 315);
      }, 240);
    },
    [onReplaceCard, scheduleTimer]
  );

  const handleFlipSlot = useCallback(
    (slotIndex: number) => {
      const currentVisual = visualsRef.current[slotIndex];
      const currentCards = cardsRef.current;
      const currentItem = currentCards[slotIndex];
      if (!currentVisual || !currentItem) return;

      const now = Date.now();
      const prevTapAt = lastTapAtRef.current[slotIndex] ?? 0;
      const isDoubleTap = prevTapAt > 0 && now - prevTapAt <= 360;
      lastTapAtRef.current[slotIndex] = isDoubleTap ? 0 : now;

      if (isDoubleTap) {
        const aceItem = pickAceHomepageShowcaseCard(slotIndex);
        if (pendingMidpointTargetRef.current[slotIndex] !== null) {
          // Still turning face-down in Stage 1: seamlessly redirect reveal straight to the Ace!
          pendingMidpointTargetRef.current[slotIndex] = aceItem;
          onReplaceCard(slotIndex, aceItem);
          return;
        }
        if (currentVisual.isFlipping) {
          // Already opening in Stage 2: queue an immediate follow-up flip to the Ace
          if (currentItem.key !== aceItem.key) {
            queuedAceAfterFlipRef.current[slotIndex] = true;
          }
          return;
        }
        launchFaceFlip(slotIndex, aceItem);
        return;
      }

      if (currentVisual.isFlipping) return;

      const nextItem = pickNextHomepageShowcaseCard(currentCards, slotIndex);
      launchFaceFlip(slotIndex, nextItem);
    },
    [launchFaceFlip, onReplaceCard]
  );

  return (
    <div className="lg:col-span-6 flex flex-col items-center justify-center">
      {/* Mobile compact symmetric fan with optically level top line */}
      <div
        data-testid="homepage-showcase-mobile"
        className="relative flex sm:hidden items-center justify-center py-2"
      >
        {cards.map((item, idx) => (
          <InteractiveShowcaseCard
            key={`mobile-slot-${idx}`}
            slotIndex={idx}
            size="md"
            item={item}
            visual={slotVisuals[idx] ?? buildInitialSlotVisual(item)}
            slotClassName={MOBILE_SLOT_CLASSES[idx]}
            testId="homepage-showcase-card-mobile"
            onFlip={handleFlipSlot}
          />
        ))}
      </div>

      {/* Desktop / Tablet XL symmetric fan with optically level top line */}
      <div
        data-testid="homepage-showcase-desktop"
        className="relative hidden sm:flex items-center justify-center py-8"
      >
        {cards.map((item, idx) => (
          <InteractiveShowcaseCard
            key={`desktop-slot-${idx}`}
            slotIndex={idx}
            size="xl"
            item={item}
            visual={slotVisuals[idx] ?? buildInitialSlotVisual(item)}
            slotClassName={DESKTOP_SLOT_CLASSES[idx]}
            testId="homepage-showcase-card-desktop"
            onFlip={handleFlipSlot}
          />
        ))}
      </div>
    </div>
  );
};
