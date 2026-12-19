import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Crown } from 'lucide-react';
import {
  buildCardDef,
  HOMEPAGE_CREW_CREATOR,
  HOMEPAGE_CREW_FRIENDS,
  pickAceHomepageShowcaseCard,
  pickAllAcesHomepageShowcaseCards,
  pickHomepageShowcaseCards,
  pickNextHomepageShowcaseCard,
  pickShuffledHomepageCrewFriends,
  type HomepageCrewCard,
  type HomepageShowcaseItem,
} from '../data/deck';
import { PirateCard, PirateCardBack } from './PirateCard';
import { soundFx } from '../utils/sound';

interface HomepageCardFanProps {
  cards: readonly HomepageShowcaseItem[];
  onReplaceCard: (slotIndex: number, nextItem: HomepageShowcaseItem) => void;
}

type CrewMode = 'idle' | 'revealing' | 'shown' | 'exiting';
type CreatorPhase = 'hidden' | 'rising' | 'shown' | 'hiding';

interface CardSlotVisualState {
  frontItem: HomepageShowcaseItem | null;
  crewCard: HomepageCrewCard | null;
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

const CREW_CARD_SIZE_CLASSES = {
  md: 'w-24 h-36 shrink-0',
  xl: 'w-44 h-[264px] shrink-0',
} as const;

const TRIPLE_TAP_WINDOW_MS = 420;
const DOUBLE_TAP_ACE_WINDOW_MS = 360;
const CREW_EXIT_TAP_WINDOW_MS = 380;
const CREW_DOUBLE_TAP_WAIT_MS = 270;

function buildInitialSlotVisual(item: HomepageShowcaseItem): CardSlotVisualState {
  return {
    frontItem: item.kind === 'card' ? item : null,
    crewCard: null,
    angleDeg: item.kind === 'back' ? 180 : 0,
    durationMs: 420,
    easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
    isFlipping: false,
    flashSeq: 0,
  };
}

function getCardAriaLabel(item: HomepageShowcaseItem, crewCard: HomepageCrewCard | null): string {
  if (crewCard) {
    return `${crewCard.name}: doppio tap per gli Assi, triplo tap per nuove carte`;
  }
  if (item.kind === 'back') {
    return 'Retro della carta: clicca per scoprire una nuova carta';
  }
  const def = buildCardDef(item.suit, item.rank);
  return `${def.label}: clicca per pescare una nuova carta`;
}

interface CrewCardFaceProps {
  card: HomepageCrewCard;
  size: 'md' | 'xl';
}

const CrewCardFace: React.FC<CrewCardFaceProps> = React.memo(({ card, size }) => {
  const isCreator = Boolean(card.isCreator);
  const nameLength = card.name.length;

  return (
    <div
      role="img"
      aria-label={card.name}
      className={`relative select-none rounded-xl overflow-hidden border transition-transform duration-150 ${
        CREW_CARD_SIZE_CLASSES[size]
      } ${
        isCreator
          ? 'border-[#f5d078] shadow-[0_0_28px_rgba(245,208,120,0.46),0_16px_34px_rgba(0,0,0,0.74)]'
          : 'border-[#7c5c2e]/85 shadow-[0_8px_20px_rgba(0,0,0,0.55)]'
      }`}
      style={{
        background:
          'radial-gradient(circle at 50% 45%, #f6ebd1 0%, #ead8b3 68%, #d7c090 100%)',
      }}
    >
      {/* Inner parchment hairline */}
      <div
        className={`absolute inset-[4px] rounded-[8px] border pointer-events-none z-20 ${
          isCreator ? 'border-[#d4a74a]/80' : 'border-[#8a6a3b]/50'
        }`}
      />

      {/* Corner emblem */}
      <div
        aria-hidden="true"
        className="absolute top-1.5 left-1.5 z-30 flex items-center justify-center leading-none text-[#7a5010]"
        style={{ textShadow: '0 1px 0 rgba(246,235,209,0.95), 0 0 4px rgba(246,235,209,0.9)' }}
      >
        {isCreator ? (
          <span className="inline-flex items-center justify-center rounded-full bg-[#1b1209]/85 border border-[#f5d078]/85 p-1 shadow-[0_2px_6px_rgba(0,0,0,0.5)]">
            <Crown className={size === 'xl' ? 'w-4 h-4 text-[#f5d078]' : 'w-2.5 h-2.5 text-[#f5d078]'} />
          </span>
        ) : (
          <span className={size === 'xl' ? 'text-base font-bold' : 'text-[10px] font-bold'}>✦</span>
        )}
      </div>

      {/* Portrait artwork */}
      <div className="absolute inset-[5px] rounded-[7px] overflow-hidden">
        <img
          src={card.imagePath}
          alt={card.name}
          referrerPolicy="no-referrer"
          draggable={false}
          decoding="async"
          className="w-full h-full object-cover object-top pointer-events-none select-none"
        />

        {/* Vintage parchment nameplate matching figure cards */}
        <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-[#eddab2] via-[#eddab2]/95 to-transparent pt-4 pb-1.5 px-1 text-center">
          <div
            className={`font-display font-bold text-[#1f1207] truncate leading-tight ${
              size === 'xl'
                ? nameLength > 13
                  ? 'text-[10.5px] tracking-tight'
                  : 'text-[11.5px]'
                : nameLength > 13
                  ? 'text-[7.5px] tracking-tight'
                  : 'text-[9px]'
            }`}
          >
            {card.name}
          </div>
        </div>
      </div>
    </div>
  );
});

interface InteractiveShowcaseCardProps {
  slotIndex: number;
  size: 'md' | 'xl';
  item: HomepageShowcaseItem;
  visual: CardSlotVisualState;
  slotClassName: string;
  testId: string;
  onCardClick: (slotIndex: number) => void;
}

const InteractiveShowcaseCard: React.FC<InteractiveShowcaseCardProps> = ({
  slotIndex,
  size,
  item,
  visual,
  slotClassName,
  testId,
  onCardClick,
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
          data-card-key={visual.crewCard ? `crew-${visual.crewCard.id}` : item.key}
          data-flipping={visual.isFlipping ? 'true' : 'false'}
          className={TILT_CLASSES[slotIndex]}
        >
          <button
            type="button"
            onClick={(e) => {
              if (e.detail > 0) {
                e.currentTarget.blur();
              }
              onCardClick(slotIndex);
            }}
            onPointerMove={handlePointerMove}
            onPointerLeave={handlePointerLeave}
            aria-label={getCardAriaLabel(item, visual.crewCard)}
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
                  {/* 3D Flipper (Front = figure/ace or crew portrait, Back = real PirateCardBack) */}
                  <div
                    className="showcase-card-flipper"
                    style={{
                      transform: `rotateY(${visual.angleDeg}deg)`,
                      transition: `transform ${visual.durationMs}ms ${visual.easing}`,
                    }}
                  >
                    {/* Front face */}
                    <div className="showcase-card-face relative rounded-xl">
                      {visual.crewCard ? (
                        <CrewCardFace card={visual.crewCard} size={size} />
                      ) : visual.frontItem && visual.frontItem.kind === 'card' ? (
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

interface CenterCreatorOverlayProps {
  size: 'md' | 'xl';
  phase: CreatorPhase;
  flashSeq: number;
  onClick: () => void;
}

const CenterCreatorOverlay: React.FC<CenterCreatorOverlayProps> = ({
  size,
  phase,
  flashSeq,
  onClick,
}) => {
  const isVisible = phase === 'shown';
  const isBehind = phase === 'hidden' || phase === 'rising' || phase === 'hiding';
  const interactive = phase === 'shown';

  const transformClass =
    phase === 'shown'
      ? size === 'xl'
        ? 'translate-y-[10px] scale-[1.04] opacity-100'
        : 'translate-y-[6px] scale-[1.03] opacity-100'
      : size === 'xl'
        ? 'translate-y-[244px] scale-[0.82] opacity-0'
        : 'translate-y-[142px] scale-[0.82] opacity-0';

  return (
    <div
      data-testid={`homepage-crew-creator-${size}`}
      data-phase={phase}
      className={`absolute left-1/2 top-0 -translate-x-1/2 transition-all ease-[cubic-bezier(0.22,1,0.36,1)] ${
        isBehind ? 'z-[5] pointer-events-none' : 'z-[35]'
      } ${phase === 'hiding' ? 'duration-300' : 'duration-550'}`}
    >
      <div className={`transition-all ease-[cubic-bezier(0.22,1,0.36,1)] ${phase === 'hiding' ? 'duration-300' : 'duration-550'} ${transformClass}`}>
        <button
          type="button"
          tabIndex={interactive ? 0 : -1}
          disabled={!interactive}
          aria-hidden={!isVisible && !interactive}
          aria-label="Clod.ai: doppio tap per gli Assi, triplo tap per nuove carte"
          onClick={(e) => {
            if (e.detail > 0) {
              e.currentTarget.blur();
            }
            onClick();
          }}
          className={`relative block p-0 border-0 bg-transparent rounded-xl select-none touch-manipulation focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#f5d078] focus-visible:ring-offset-2 focus-visible:ring-offset-[#0f0b08] ${
            interactive ? 'cursor-pointer' : 'pointer-events-none'
          }`}
        >
          <div className={isVisible ? 'animate-showcase-bob' : ''}>
            <div className="relative rounded-xl">
              <CrewCardFace card={HOMEPAGE_CREW_CREATOR} size={size} />
              <div className="showcase-foil-overlay" aria-hidden="true">
                {isVisible && (
                  <div
                    className="showcase-foil-glint showcase-foil-glint-auto"
                    style={{ animationDelay: '0.4s' }}
                  />
                )}
                {flashSeq > 0 && (
                  <div
                    key={`creator-flash-${flashSeq}`}
                    className="showcase-foil-glint animate-showcase-foil-flash"
                  />
                )}
              </div>
            </div>
          </div>
        </button>
      </div>
    </div>
  );
};

export const HomepageCardFan: React.FC<HomepageCardFanProps> = ({ cards, onReplaceCard }) => {
  const [slotVisuals, setSlotVisuals] = useState<CardSlotVisualState[]>(() =>
    cards.map((item) => buildInitialSlotVisual(item))
  );
  const [crewMode, setCrewMode] = useState<CrewMode>('idle');
  const [creatorPhase, setCreatorPhase] = useState<CreatorPhase>('hidden');
  const [creatorFlashSeq, setCreatorFlashSeq] = useState(0);

  const cardsRef = useRef(cards);
  cardsRef.current = cards;
  const visualsRef = useRef(slotVisuals);
  visualsRef.current = slotVisuals;
  const crewModeRef = useRef<CrewMode>('idle');
  crewModeRef.current = crewMode;

  const timersRef = useRef<Set<ReturnType<typeof setTimeout>>>(new Set());

  const lastTapAtRef = useRef<number[]>([0, 0, 0, 0]);
  const pendingMidpointTargetRef = useRef<Array<HomepageShowcaseItem | null>>([
    null,
    null,
    null,
    null,
  ]);
  const queuedAceAfterFlipRef = useRef<boolean[]>([false, false, false, false]);

  // Global tap streak tracker (across any of the 4 cards) for triple-tap crew reveal
  const normalTapStreakRef = useRef<{ count: number; lastAt: number }>({ count: 0, lastAt: 0 });
  // Crew mode tap tracker for double-tap (Aces) vs triple-tap (random cards)
  const crewTapStreakRef = useRef<{ count: number; lastAt: number }>({ count: 0, lastAt: 0 });
  const crewDoubleTapTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const scheduleTimer = useCallback((fn: () => void, ms: number) => {
    const id = setTimeout(() => {
      timersRef.current.delete(id);
      fn();
    }, ms);
    timersRef.current.add(id);
    return id;
  }, []);

  const clearAllScheduledTimers = useCallback(() => {
    timersRef.current.forEach((id) => clearTimeout(id));
    timersRef.current.clear();
    if (crewDoubleTapTimerRef.current) {
      clearTimeout(crewDoubleTapTimerRef.current);
      crewDoubleTapTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => {
      clearAllScheduledTimers();
    };
  }, [clearAllScheduledTimers]);

  // Silently preload the 5 crew portraits during idle time so triple-tap reveals instantly
  useEffect(() => {
    if (typeof window === 'undefined' || typeof Image === 'undefined') return;
    const urls = [...HOMEPAGE_CREW_FRIENDS, HOMEPAGE_CREW_CREATOR].map((c) => c.imagePath);
    const timer = window.setTimeout(() => {
      urls.forEach((url) => {
        const img = new Image();
        img.decoding = 'async';
        img.src = url;
      });
    }, 1200);
    return () => window.clearTimeout(timer);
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
                  crewCard: null,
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
          if (queuedAceAfterFlipRef.current[slotIndex] && crewModeRef.current === 'idle') {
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

  const revealCrewCards = useCallback(() => {
    clearAllScheduledTimers();
    pendingMidpointTargetRef.current = [null, null, null, null];
    queuedAceAfterFlipRef.current = [false, false, false, false];
    normalTapStreakRef.current = { count: 0, lastAt: 0 };
    crewTapStreakRef.current = { count: 0, lastAt: 0 };

    crewModeRef.current = 'revealing';
    setCrewMode('revealing');
    setCreatorPhase('hidden');
    soundFx.playBlindBonusLife();

    const shuffledFriends = pickShuffledHomepageCrewFriends();

    shuffledFriends.forEach((friend, idx) => {
      const delay = idx * 55;
      scheduleTimer(() => {
        setSlotVisuals((prev) =>
          prev.map((slot, sIdx) => {
            if (sIdx !== idx) return slot;
            // Snap to next multiple of 360 + 180 so the card always lands face-down cleanly
            const nextBackAngle = Math.ceil((slot.angleDeg + 1) / 360) * 360 - 180;
            return {
              ...slot,
              angleDeg: nextBackAngle,
              durationMs: 210,
              easing: 'cubic-bezier(0.45, 0, 0.85, 0.55)',
              isFlipping: true,
            };
          })
        );

        scheduleTimer(() => {
          setSlotVisuals((prev) =>
            prev.map((slot, sIdx) => {
              if (sIdx !== idx) return slot;
              return {
                ...slot,
                crewCard: friend,
                angleDeg: slot.angleDeg + 180,
                durationMs: 275,
                easing: 'cubic-bezier(0.16, 1, 0.3, 1)',
                flashSeq: slot.flashSeq + 1,
              };
            })
          );

          scheduleTimer(() => {
            setSlotVisuals((prev) =>
              prev.map((slot, sIdx) =>
                sIdx === idx ? { ...slot, isFlipping: false } : slot
              )
            );
          }, 290);
        }, 215);
      }, delay);
    });

    // Rise creator card from behind center into the top crown only after all 4 friends finish revealing
    scheduleTimer(() => {
      setCreatorPhase('rising');
      scheduleTimer(() => {
        soundFx.playCardSnap();
        setCreatorPhase('shown');
        setCreatorFlashSeq((n) => n + 1);
      }, 30);
    }, 1050);

    scheduleTimer(() => {
      crewModeRef.current = 'shown';
      setCrewMode('shown');
    }, 1600);
  }, [clearAllScheduledTimers, scheduleTimer]);

  const exitCrewCards = useCallback(
    (mode: 'aces' | 'random') => {
      clearAllScheduledTimers();
      crewTapStreakRef.current = { count: 0, lastAt: 0 };
      normalTapStreakRef.current = { count: 0, lastAt: 0 };
      lastTapAtRef.current = [0, 0, 0, 0];

      crewModeRef.current = 'exiting';
      setCrewMode('exiting');
      setCreatorPhase('hiding');
      soundFx.playCardSelect();

      const targets =
        mode === 'aces' ? pickAllAcesHomepageShowcaseCards() : pickHomepageShowcaseCards();

      scheduleTimer(() => {
        targets.forEach((target, idx) => {
          const delay = idx * 45;
          scheduleTimer(() => {
            onReplaceCard(idx, target);
            setSlotVisuals((prev) =>
              prev.map((slot, sIdx) => {
                if (sIdx !== idx) return slot;
                const nextBackAngle = Math.ceil((slot.angleDeg + 1) / 360) * 360 - 180;
                return {
                  ...slot,
                  angleDeg: nextBackAngle,
                  durationMs: 200,
                  easing: 'cubic-bezier(0.45, 0, 0.85, 0.55)',
                  isFlipping: true,
                };
              })
            );

            scheduleTimer(() => {
              setSlotVisuals((prev) =>
                prev.map((slot, sIdx) => {
                  if (sIdx !== idx) return slot;
                  return {
                    ...slot,
                    crewCard: null,
                    frontItem: target.kind === 'card' ? target : slot.frontItem,
                    angleDeg: slot.angleDeg + 180,
                    durationMs: 270,
                    easing: 'cubic-bezier(0.16, 1, 0.3, 1)',
                    flashSeq: slot.flashSeq + 1,
                  };
                })
              );

              scheduleTimer(() => {
                setSlotVisuals((prev) =>
                  prev.map((slot, sIdx) =>
                    sIdx === idx ? { ...slot, isFlipping: false } : slot
                  )
                );
              }, 285);
            }, 205);
          }, delay);
        });
      }, 90);

      scheduleTimer(() => {
        setCreatorPhase('hidden');
        crewModeRef.current = 'idle';
        setCrewMode('idle');
      }, 720);
    },
    [clearAllScheduledTimers, onReplaceCard, scheduleTimer]
  );

  const handleCrewModeTap = useCallback(() => {
    if (crewModeRef.current !== 'shown') return;
    const now = Date.now();
    const prev = crewTapStreakRef.current;
    const nextCount = now - prev.lastAt <= CREW_EXIT_TAP_WINDOW_MS ? prev.count + 1 : 1;
    crewTapStreakRef.current = { count: nextCount, lastAt: now };

    if (crewDoubleTapTimerRef.current) {
      clearTimeout(crewDoubleTapTimerRef.current);
      crewDoubleTapTimerRef.current = null;
    }

    if (nextCount >= 3) {
      exitCrewCards('random');
      return;
    }

    if (nextCount === 2) {
      crewDoubleTapTimerRef.current = setTimeout(() => {
        crewDoubleTapTimerRef.current = null;
        if (crewModeRef.current === 'shown') {
          exitCrewCards('aces');
        }
      }, CREW_DOUBLE_TAP_WAIT_MS);
    }
  }, [exitCrewCards]);

  const handleCardClick = useCallback(
    (slotIndex: number) => {
      if (crewModeRef.current === 'revealing' || crewModeRef.current === 'exiting') {
        return;
      }
      if (crewModeRef.current === 'shown') {
        handleCrewModeTap();
        return;
      }

      const now = Date.now();
      const streak = normalTapStreakRef.current;
      const nextStreakCount =
        now - streak.lastAt <= TRIPLE_TAP_WINDOW_MS ? streak.count + 1 : 1;
      normalTapStreakRef.current = { count: nextStreakCount, lastAt: now };

      if (nextStreakCount >= 3) {
        revealCrewCards();
        return;
      }

      const currentVisual = visualsRef.current[slotIndex];
      const currentCards = cardsRef.current;
      const currentItem = currentCards[slotIndex];
      if (!currentVisual || !currentItem) return;

      const prevTapAt = lastTapAtRef.current[slotIndex] ?? 0;
      const isDoubleTap = prevTapAt > 0 && now - prevTapAt <= DOUBLE_TAP_ACE_WINDOW_MS;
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
    [handleCrewModeTap, launchFaceFlip, onReplaceCard, revealCrewCards]
  );

  const isCrewExpanded = crewMode === 'revealing' || crewMode === 'shown';

  return (
    <div
      className="lg:col-span-6 flex flex-col items-center justify-center"
      data-crew-mode={crewMode}
    >
      {/* Mobile compact symmetric fan with optically level top line */}
      <div
        data-testid="homepage-showcase-mobile"
        className={`relative flex sm:hidden items-center justify-center transition-[padding] duration-500 ease-[cubic-bezier(0.22,1,0.36,1)] ${
          isCrewExpanded ? 'pt-[134px] pb-2' : 'py-2'
        }`}
      >
        <CenterCreatorOverlay
          size="md"
          phase={creatorPhase}
          flashSeq={creatorFlashSeq}
          onClick={handleCrewModeTap}
        />
        {cards.map((item, idx) => (
          <InteractiveShowcaseCard
            key={`mobile-slot-${idx}`}
            slotIndex={idx}
            size="md"
            item={item}
            visual={slotVisuals[idx] ?? buildInitialSlotVisual(item)}
            slotClassName={MOBILE_SLOT_CLASSES[idx]}
            testId="homepage-showcase-card-mobile"
            onCardClick={handleCardClick}
          />
        ))}
      </div>

      {/* Desktop / Tablet XL symmetric fan with optically level top line */}
      <div
        data-testid="homepage-showcase-desktop"
        className={`relative hidden sm:flex items-center justify-center transition-[padding] duration-500 ease-[cubic-bezier(0.22,1,0.36,1)] ${
          isCrewExpanded ? 'pt-[236px] pb-6' : 'py-8'
        }`}
      >
        <CenterCreatorOverlay
          size="xl"
          phase={creatorPhase}
          flashSeq={creatorFlashSeq}
          onClick={handleCrewModeTap}
        />
        {cards.map((item, idx) => (
          <InteractiveShowcaseCard
            key={`desktop-slot-${idx}`}
            slotIndex={idx}
            size="xl"
            item={item}
            visual={slotVisuals[idx] ?? buildInitialSlotVisual(item)}
            slotClassName={DESKTOP_SLOT_CLASSES[idx]}
            testId="homepage-showcase-card-desktop"
            onCardClick={handleCardClick}
          />
        ))}
      </div>
    </div>
  );
};
