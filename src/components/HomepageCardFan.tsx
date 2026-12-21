import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronLeft, ChevronRight, Crown, X } from 'lucide-react';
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
import type { HomepageCrewCardId } from '../services/accountProtocol';

interface HomepageCardFanProps {
  cards: readonly HomepageShowcaseItem[];
  onReplaceCard: (slotIndex: number, nextItem: HomepageShowcaseItem) => void;
  crewNamesById?: Partial<Record<HomepageCrewCardId, string>>;
  readyForIntroGlint?: boolean;
  onSpotlightOpenChange?: (open: boolean) => void;
  spotlightCloseSignal?: number;
  cardsContainerRef?: React.RefObject<HTMLDivElement | null>;
  externalGlintSeq?: number;
  onCrewModeActiveChange?: (active: boolean) => void;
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
  legendGlintSeq: number;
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
const TILT_CLASSES_IDLE = ['-rotate-6', '-rotate-2', 'rotate-2', 'rotate-6'] as const;
const TILT_CLASSES_CREW = ['-rotate-8', '-rotate-3', 'rotate-3', 'rotate-8'] as const;

const MOBILE_SLOT_CLASSES_IDLE = [
  '-mr-4 z-0 translate-y-1 [@media(hover:hover)]:hover:z-40 has-[:focus-visible]:z-40',
  '-mr-4 z-10 translate-y-0 [@media(hover:hover)]:hover:z-40 has-[:focus-visible]:z-40',
  '-mr-4 z-20 translate-y-0 [@media(hover:hover)]:hover:z-40 has-[:focus-visible]:z-40',
  'z-30 translate-y-1 [@media(hover:hover)]:hover:z-40 has-[:focus-visible]:z-40',
] as const;

const MOBILE_SLOT_CLASSES_CREW = [
  '-mr-9 z-10 translate-y-2 [@media(hover:hover)]:hover:z-40 has-[:focus-visible]:z-40',
  'mr-8 z-20 translate-y-0.5 [@media(hover:hover)]:hover:z-40 has-[:focus-visible]:z-40',
  '-mr-9 z-20 translate-y-0.5 [@media(hover:hover)]:hover:z-40 has-[:focus-visible]:z-40',
  'mr-0 z-10 translate-y-2 [@media(hover:hover)]:hover:z-40 has-[:focus-visible]:z-40',
] as const;

const DESKTOP_SLOT_CLASSES_IDLE = [
  '-mr-6 z-0 translate-y-[7px] [@media(hover:hover)]:hover:z-40 has-[:focus-visible]:z-40',
  '-mr-6 z-10 translate-y-0 [@media(hover:hover)]:hover:z-40 has-[:focus-visible]:z-40',
  '-mr-6 z-20 translate-y-0 [@media(hover:hover)]:hover:z-40 has-[:focus-visible]:z-40',
  'z-30 translate-y-[7px] [@media(hover:hover)]:hover:z-40 has-[:focus-visible]:z-40',
] as const;

const DESKTOP_SLOT_CLASSES_CREW = [
  '-mr-14 z-10 translate-y-3 [@media(hover:hover)]:hover:z-40 has-[:focus-visible]:z-40',
  'mr-14 z-20 translate-y-1 [@media(hover:hover)]:hover:z-40 has-[:focus-visible]:z-40',
  '-mr-14 z-20 translate-y-1 [@media(hover:hover)]:hover:z-40 has-[:focus-visible]:z-40',
  'mr-0 z-10 translate-y-3 [@media(hover:hover)]:hover:z-40 has-[:focus-visible]:z-40',
] as const;

const CREW_CARD_SIZE_CLASSES = {
  md: 'w-24 h-36 shrink-0',
  xl: 'w-44 h-[264px] shrink-0',
  spotlight: 'w-[min(78vw,320px)] aspect-[2/3] shrink-0',
} as const;

const CREW_EMBERS = [
  { left: '6%', top: '72%', size: 3.5, delay: '0s', dur: '3.1s', dx: '-10px', op: 0.78, blur: 0.4 },
  { left: '12%', top: '44%', size: 2.5, delay: '0.7s', dur: '2.7s', dx: '12px', op: 0.65, blur: 0.8 },
  { left: '18%', top: '82%', size: 4, delay: '1.2s', dur: '3.5s', dx: '-6px', op: 0.82, blur: 0.2 },
  { left: '24%', top: '28%', size: 2.5, delay: '0.3s', dur: '2.6s', dx: '14px', op: 0.7, blur: 0.6 },
  { left: '31%', top: '76%', size: 3, delay: '1.6s', dur: '3.0s', dx: '-12px', op: 0.75, blur: 0.3 },
  { left: '37%', top: '22%', size: 4.5, delay: '0.9s', dur: '3.7s', dx: '8px', op: 0.88, blur: 0.2 },
  { left: '43%', top: '84%', size: 2.5, delay: '0.2s', dur: '2.5s', dx: '-8px', op: 0.72, blur: 0.5 },
  { left: '48%', top: '16%', size: 3.5, delay: '1.4s', dur: '3.2s', dx: '10px', op: 0.9, blur: 0 },
  { left: '53%', top: '80%', size: 4, delay: '0.5s', dur: '3.6s', dx: '-14px', op: 0.84, blur: 0.3 },
  { left: '58%', top: '20%', size: 2.5, delay: '1.8s', dur: '2.8s', dx: '12px', op: 0.74, blur: 0.7 },
  { left: '64%', top: '74%', size: 3.5, delay: '0.4s', dur: '3.1s', dx: '-6px', op: 0.8, blur: 0.2 },
  { left: '70%', top: '26%', size: 4.5, delay: '1.1s', dur: '3.8s', dx: '10px', op: 0.85, blur: 0.3 },
  { left: '76%', top: '82%', size: 2.5, delay: '0.8s', dur: '2.6s', dx: '-12px', op: 0.68, blur: 0.8 },
  { left: '82%', top: '38%', size: 3.5, delay: '1.5s', dur: '3.3s', dx: '14px', op: 0.76, blur: 0.2 },
  { left: '88%', top: '70%', size: 3, delay: '0.6s', dur: '2.9s', dx: '-8px', op: 0.72, blur: 0.5 },
  { left: '94%', top: '48%', size: 2.5, delay: '1.3s', dur: '3.4s', dx: '8px', op: 0.62, blur: 0.9 },
] as const;

const TRIPLE_TAP_WINDOW_MS = 420;
const DOUBLE_TAP_ACE_WINDOW_MS = 360;
const CREW_EXIT_TAP_WINDOW_MS = 360;
const CREW_SINGLE_TAP_WAIT_MS = 260;
const CREW_DOUBLE_TAP_WAIT_MS = 270;

function slotIndexToVisualCrewIndex(slotIndex: number): number {
  return slotIndex <= 1 ? slotIndex : slotIndex + 1;
}

function buildInitialSlotVisual(item: HomepageShowcaseItem): CardSlotVisualState {
  return {
    frontItem: item.kind === 'card' ? item : null,
    crewCard: null,
    angleDeg: item.kind === 'back' ? 180 : 0,
    durationMs: 420,
    easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
    isFlipping: false,
    flashSeq: 0,
    legendGlintSeq: 0,
  };
}

function getCardAriaLabel(item: HomepageShowcaseItem, crewCard: HomepageCrewCard | null): string {
  if (crewCard) {
    return `${crewCard.name}: tocca per ingrandire, doppio tap per gli Assi, triplo tap per nuove carte`;
  }
  if (item.kind === 'back') {
    return 'Retro della carta: clicca per scoprire una nuova carta';
  }
  const def = buildCardDef(item.suit, item.rank);
  return `${def.label}: clicca per pescare una nuova carta`;
}

interface CrewCardFaceProps {
  card: HomepageCrewCard;
  size: 'md' | 'xl' | 'spotlight';
}

const CrewCardFace: React.FC<CrewCardFaceProps> = React.memo(({ card, size }) => {
  const isCreator = Boolean(card.isCreator);
  const nameLength = card.name.length;
  const isSpotlight = size === 'spotlight';

  return (
    <div
      role="img"
      aria-label={card.name}
      className={`relative select-none rounded-xl overflow-hidden border transition-transform duration-150 ${
        CREW_CARD_SIZE_CLASSES[size]
      } ${
        isSpotlight
          ? isCreator
            ? 'rounded-2xl border-2 border-[#f5d078] shadow-[0_0_52px_rgba(245,208,120,0.52),0_26px_54px_rgba(0,0,0,0.82)]'
            : 'rounded-2xl border-2 border-[#d4a74a]/90 shadow-[0_0_38px_rgba(212,167,74,0.34),0_26px_54px_rgba(0,0,0,0.82)]'
          : isCreator
            ? 'border-[#f5d078] shadow-[0_0_30px_rgba(245,208,120,0.5),0_16px_34px_rgba(0,0,0,0.74)]'
            : 'border-[#7c5c2e]/85 shadow-[0_8px_20px_rgba(0,0,0,0.55)]'
      }`}
      style={{
        background:
          'radial-gradient(circle at 50% 45%, #f6ebd1 0%, #ead8b3 68%, #d7c090 100%)',
      }}
    >
      {/* Inner parchment hairline */}
      <div
        className={`absolute pointer-events-none z-20 ${
          isSpotlight ? 'inset-[7px] rounded-[11px]' : 'inset-[4px] rounded-[8px]'
        } border ${isCreator ? 'border-[#d4a74a]/85' : 'border-[#8a6a3b]/50'}`}
      />

      {/* Corner emblem */}
      <div
        aria-hidden="true"
        className={`absolute z-30 flex items-center justify-center leading-none text-[#7a5010] ${
          isSpotlight ? 'top-3 left-3' : 'top-1.5 left-1.5'
        }`}
        style={{ textShadow: '0 1px 0 rgba(246,235,209,0.95), 0 0 4px rgba(246,235,209,0.9)' }}
      >
        {isCreator ? (
          <span
            className={`inline-flex items-center justify-center rounded-full bg-[#1b1209]/85 border border-[#f5d078]/90 shadow-[0_2px_6px_rgba(0,0,0,0.5)] ${
              isSpotlight ? 'p-1.5' : 'p-1'
            }`}
          >
            <Crown
              className={
                isSpotlight
                  ? 'w-5 h-5 text-[#f5d078]'
                  : size === 'xl'
                    ? 'w-4 h-4 text-[#f5d078]'
                    : 'w-2.5 h-2.5 text-[#f5d078]'
              }
            />
          </span>
        ) : (
          <span
            className={
              isSpotlight
                ? 'text-xl font-bold'
                : size === 'xl'
                  ? 'text-base font-bold'
                  : 'text-[10px] font-bold'
            }
          >
            ✦
          </span>
        )}
      </div>

      {/* Portrait artwork */}
      <div
        className={`absolute overflow-hidden ${
          isSpotlight ? 'inset-[8px] rounded-[10px]' : 'inset-[5px] rounded-[7px]'
        }`}
      >
        <img
          src={card.imagePath}
          alt={card.name}
          referrerPolicy="no-referrer"
          draggable={false}
          decoding="async"
          className="w-full h-full object-cover object-top pointer-events-none select-none"
        />

        {/* Vintage parchment nameplate matching figure cards */}
        <div
          className={`absolute inset-x-0 bottom-0 bg-gradient-to-t from-[#eddab2] via-[#eddab2]/95 to-transparent text-center ${
            isSpotlight ? 'pt-8 pb-3 px-2' : 'pt-4 pb-1.5 px-1'
          }`}
        >
          <div
            className={`font-display font-bold text-[#1f1207] truncate leading-tight ${
              isSpotlight
                ? 'text-lg sm:text-xl tracking-wide'
                : size === 'xl'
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

interface CrewLightsBackdropProps {
  visible: boolean;
}

const CrewLightsBackdrop: React.FC<CrewLightsBackdropProps> = ({ visible }) => {
  if (!visible) return null;
  return (
    <>
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 -m-6 rounded-full bg-[radial-gradient(circle,rgba(218,160,64,0.28)_0%,rgba(140,86,20,0.12)_42%,transparent_72%)] animate-crew-aura-burst z-0"
      />
      <div aria-hidden="true" className="pointer-events-none absolute inset-0 -inset-x-4 -inset-y-5 z-[32] overflow-visible">
        {CREW_EMBERS.map((e, idx) => (
          <span
            key={idx}
            className="absolute rounded-full animate-crew-ember"
            style={
              {
                left: e.left,
                top: e.top,
                width: `${e.size}px`,
                height: `${e.size}px`,
                background: 'radial-gradient(circle, #fff6d6 0%, #f5b841 55%, rgba(212,135,40,0) 100%)',
                boxShadow: '0 0 8px rgba(245,190,82,0.85), 0 0 16px rgba(212,135,40,0.45)',
                filter: e.blur > 0 ? `blur(${e.blur}px)` : undefined,
                animationDelay: e.delay,
                '--ember-dur': e.dur,
                '--ember-dx': e.dx,
                '--ember-op': e.op,
              } as React.CSSProperties
            }
          />
        ))}
      </div>
    </>
  );
};

interface InteractiveShowcaseCardProps {
  slotIndex: number;
  size: 'md' | 'xl';
  item: HomepageShowcaseItem;
  visual: CardSlotVisualState;
  slotClassName: string;
  tiltClassName: string;
  testId: string;
  onCardClick: (slotIndex: number) => void;
}

const InteractiveShowcaseCard: React.FC<InteractiveShowcaseCardProps> = ({
  slotIndex,
  size,
  item,
  visual,
  slotClassName,
  tiltClassName,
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
    <div
      className={`group transition-[margin,transform] duration-500 ease-[cubic-bezier(0.22,1,0.36,1)] ${slotClassName} ${
        visual.isFlipping ? '!z-40' : ''
      }`}
    >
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
          className={`transition-transform duration-500 ease-[cubic-bezier(0.22,1,0.36,1)] ${tiltClassName}`}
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
                        {!visual.isFlipping && Boolean(visual.crewCard) && (
                          <div
                            className="showcase-foil-glint showcase-foil-glint-auto"
                            style={{ animationDelay: AUTO_SHEEN_DELAYS_S[slotIndex] }}
                          />
                        )}
                        {visual.legendGlintSeq > 0 && !visual.crewCard && (
                          <>
                            <div
                              key={`legend-sweep-${visual.legendGlintSeq}`}
                              className="showcase-legend-glint-sweep"
                            />
                            <div
                              key={`legend-rim-${visual.legendGlintSeq}`}
                              className="showcase-legend-rim-glow"
                            />
                          </>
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
  card: HomepageCrewCard;
  phase: CreatorPhase;
  flashSeq: number;
  onClick: () => void;
}

const CenterCreatorOverlay: React.FC<CenterCreatorOverlayProps> = ({
  size,
  card,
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
        ? '-translate-y-7 scale-[1.07] opacity-100'
        : '-translate-y-4 scale-[1.07] opacity-100'
      : 'translate-y-8 scale-[0.80] opacity-0';

  return (
    <div
      data-testid={`homepage-crew-creator-${size}`}
      data-phase={phase}
      className={`absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 transition-all ease-[cubic-bezier(0.22,1,0.36,1)] ${
        isBehind ? 'z-[5] pointer-events-none' : 'z-[30]'
      } ${phase === 'hiding' ? 'duration-300' : 'duration-500'}`}
    >
      <div
        className={`relative transition-all ease-[cubic-bezier(0.22,1,0.36,1)] ${
          phase === 'hiding' ? 'duration-300' : 'duration-500'
        } ${transformClass}`}
      >
        {/* Rotating golden sunburst behind Clod.ai */}
        {isVisible && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute -inset-10 sm:-inset-14 rounded-full opacity-[0.38] -z-10 animate-crew-sunburst"
            style={{
              background:
                'conic-gradient(from 0deg, rgba(245,208,120,0.34) 0deg 16deg, transparent 16deg 36deg, rgba(245,208,120,0.22) 36deg 50deg, transparent 50deg 72deg, rgba(245,208,120,0.34) 72deg 88deg, transparent 88deg 108deg, rgba(245,208,120,0.22) 108deg 122deg, transparent 122deg 144deg, rgba(245,208,120,0.34) 144deg 160deg, transparent 160deg 180deg, rgba(245,208,120,0.22) 180deg 194deg, transparent 194deg 216deg, rgba(245,208,120,0.34) 216deg 232deg, transparent 232deg 252deg, rgba(245,208,120,0.22) 252deg 266deg, transparent 266deg 288deg, rgba(245,208,120,0.34) 288deg 304deg, transparent 304deg 324deg, rgba(245,208,120,0.22) 324deg 338deg, transparent 338deg 360deg)',
              maskImage: 'radial-gradient(circle, black 18%, transparent 72%)',
              WebkitMaskImage: 'radial-gradient(circle, black 18%, transparent 72%)',
            }}
          />
        )}

        <button
          type="button"
          tabIndex={interactive ? 0 : -1}
          disabled={!interactive}
          aria-hidden={!isVisible && !interactive}
          aria-label={`${card.name}: tocca per ingrandire, doppio tap per gli Assi, triplo tap per nuove carte`}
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
              <CrewCardFace card={card} size={size} />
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

interface CrewSpotlightModalProps {
  cards: readonly HomepageCrewCard[];
  activeIndex: number;
  onChangeIndex: (nextIndex: number) => void;
  onClose: () => void;
}

const CrewSpotlightModal: React.FC<CrewSpotlightModalProps> = ({
  cards,
  activeIndex,
  onChangeIndex,
  onClose,
}) => {
  const [tilt, setTilt] = useState<TiltState>(DEFAULT_TILT);
  const card = cards[activeIndex];

  useEffect(() => {
    setTilt(DEFAULT_TILT);
  }, [activeIndex]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      } else if (e.key === 'ArrowLeft') {
        onChangeIndex((activeIndex - 1 + cards.length) % cards.length);
      } else if (e.key === 'ArrowRight') {
        onChangeIndex((activeIndex + 1) % cards.length);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeIndex, cards.length, onChangeIndex, onClose]);

  const handlePointerMove = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType !== 'mouse') return;
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const nx = Math.max(-1, Math.min(1, ((e.clientX - rect.left) / rect.width) * 2 - 1));
    const ny = Math.max(-1, Math.min(1, ((e.clientY - rect.top) / rect.height) * 2 - 1));
    setTilt({
      rotateX: Number((-ny * 8).toFixed(2)),
      rotateY: Number((nx * 8).toFixed(2)),
      foilShiftPct: Number((nx * 36).toFixed(1)),
      hovered: true,
    });
  }, []);

  const handlePointerLeave = useCallback(() => {
    setTilt(DEFAULT_TILT);
  }, []);

  if (!card) return null;

  const goPrev = () => {
    soundFx.playCardSelect();
    onChangeIndex((activeIndex - 1 + cards.length) % cards.length);
  };

  const goNext = () => {
    soundFx.playCardSelect();
    onChangeIndex((activeIndex + 1) % cards.length);
  };

  const modalContent = (
    <div
      data-testid="homepage-crew-spotlight"
      role="dialog"
      aria-modal="true"
      aria-label={card.name}
      onClick={onClose}
      className="fixed inset-0 z-[95] bg-black/82 backdrop-blur-md flex items-center justify-center p-4"
    >
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onClose();
        }}
        aria-label="Chiudi anteprima carta"
        className="absolute top-4 right-4 z-20 inline-flex items-center justify-center w-10 h-10 rounded-full bg-[#1b1209]/90 border border-[#d4a74a]/50 text-[#f5d078] hover:bg-[#2a1c10] transition-colors cursor-pointer"
      >
        <X className="w-5 h-5" />
      </button>

      <div
        onClick={(e) => e.stopPropagation()}
        className="relative flex flex-col items-center gap-4 max-w-full animate-crew-spotlight-pop"
      >
        <div className="relative flex items-center justify-center gap-3 sm:gap-6">
          <button
            type="button"
            onClick={goPrev}
            aria-label="Carta precedente"
            className="hidden min-[440px]:inline-flex items-center justify-center w-10 h-10 rounded-full bg-[#1b1209]/85 border border-[#d4a74a]/45 text-[#f5d078] hover:bg-[#2a1c10] hover:border-[#f5d078] transition-colors cursor-pointer shrink-0"
          >
            <ChevronLeft className="w-5 h-5" />
          </button>

          <div
            className="relative showcase-card-scene"
            onPointerMove={handlePointerMove}
            onPointerLeave={handlePointerLeave}
          >
            {/* Soft golden aura behind spotlight card */}
            <div
              aria-hidden="true"
              className="pointer-events-none absolute -inset-8 rounded-full bg-[radial-gradient(circle,rgba(245,208,120,0.34)_0%,transparent_70%)] -z-10"
            />
            <div
              className={`showcase-card-tilt ${tilt.hovered ? 'showcase-card-tilt-active' : ''}`}
              style={{
                transform: tilt.hovered
                  ? `rotateX(${tilt.rotateX}deg) rotateY(${tilt.rotateY}deg)`
                  : 'rotateX(0deg) rotateY(0deg)',
              }}
            >
              <div className="relative rounded-2xl">
                <CrewCardFace card={card} size="spotlight" />
                <div className="showcase-foil-overlay rounded-2xl" aria-hidden="true">
                  <div
                    className="showcase-foil-glint"
                    style={{
                      opacity: tilt.hovered ? 0.85 : 0,
                      transform: `translate3d(${tilt.foilShiftPct}%, 0, 0)`,
                    }}
                  />
                  <div
                    key={`spotlight-flash-${activeIndex}`}
                    className="showcase-foil-glint animate-showcase-foil-flash"
                  />
                </div>
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={goNext}
            aria-label="Carta successiva"
            className="hidden min-[440px]:inline-flex items-center justify-center w-10 h-10 rounded-full bg-[#1b1209]/85 border border-[#d4a74a]/45 text-[#f5d078] hover:bg-[#2a1c10] hover:border-[#f5d078] transition-colors cursor-pointer shrink-0"
          >
            <ChevronRight className="w-5 h-5" />
          </button>
        </div>

        {/* Caption & compact mobile navigation */}
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={goPrev}
            aria-label="Carta precedente"
            className="min-[440px]:hidden inline-flex items-center justify-center w-9 h-9 rounded-full bg-[#1b1209]/85 border border-[#d4a74a]/45 text-[#f5d078] active:bg-[#2a1c10] cursor-pointer"
          >
            <ChevronLeft className="w-4 h-4" />
          </button>

          <div className="text-center px-5 py-2 rounded-2xl bg-[#140e09]/92 border border-[#d4a74a]/40 shadow-[0_8px_24px_rgba(0,0,0,0.6)]">
            <div className="font-display text-sm sm:text-base font-bold text-[#f5d078] tracking-wide leading-tight">
              {card.roleTitle}
            </div>
            <div className="font-display text-[11px] sm:text-xs font-medium text-[#e7c97f]/85 tracking-wide leading-tight mt-0.5">
              di BiscaHub
            </div>
          </div>

          <button
            type="button"
            onClick={goNext}
            aria-label="Carta successiva"
            className="min-[440px]:hidden inline-flex items-center justify-center w-9 h-9 rounded-full bg-[#1b1209]/85 border border-[#d4a74a]/45 text-[#f5d078] active:bg-[#2a1c10] cursor-pointer"
          >
            <ChevronRight className="w-4 h-4" />
          </button>
        </div>
      </div>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(modalContent, document.body) : modalContent;
};

export const HomepageCardFan: React.FC<HomepageCardFanProps> = ({
  cards,
  onReplaceCard,
  crewNamesById,
  readyForIntroGlint = true,
  onSpotlightOpenChange,
  spotlightCloseSignal = 0,
  cardsContainerRef,
  externalGlintSeq,
  onCrewModeActiveChange,
}) => {
  const [slotVisuals, setSlotVisuals] = useState<CardSlotVisualState[]>(() =>
    cards.map((item) => buildInitialSlotVisual(item))
  );
  const [crewMode, setCrewMode] = useState<CrewMode>('idle');
  const [creatorPhase, setCreatorPhase] = useState<CreatorPhase>('hidden');
  const [creatorFlashSeq, setCreatorFlashSeq] = useState(0);
  const [spotlightIndex, setSpotlightIndex] = useState<number | null>(null);
  const [showTapWhisper, setShowTapWhisper] = useState(false);

  const cardsRef = useRef(cards);
  cardsRef.current = cards;
  const visualsRef = useRef(slotVisuals);
  visualsRef.current = slotVisuals;
  const crewModeRef = useRef<CrewMode>('idle');
  crewModeRef.current = crewMode;

  const timersRef = useRef<Set<ReturnType<typeof setTimeout>>>(new Set());
  const whisperTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const exploreTapCountRef = useRef(0);
  const whisperShownRef = useRef(false);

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
  // Crew mode tap tracker: 1 tap -> spotlight, 2 taps -> Aces, 3 taps -> random cards
  const crewTapStreakRef = useRef<{ count: number; lastAt: number }>({ count: 0, lastAt: 0 });
  const crewSingleTapTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const crewDoubleTapTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const scheduleTimer = useCallback((fn: () => void, ms: number) => {
    const id = setTimeout(() => {
      timersRef.current.delete(id);
      fn();
    }, ms);
    timersRef.current.add(id);
    return id;
  }, []);

  const clearCrewTapTimers = useCallback(() => {
    if (crewSingleTapTimerRef.current) {
      clearTimeout(crewSingleTapTimerRef.current);
      crewSingleTapTimerRef.current = null;
    }
    if (crewDoubleTapTimerRef.current) {
      clearTimeout(crewDoubleTapTimerRef.current);
      crewDoubleTapTimerRef.current = null;
    }
  }, []);

  const clearAllScheduledTimers = useCallback(() => {
    timersRef.current.forEach((id) => clearTimeout(id));
    timersRef.current.clear();
    clearCrewTapTimers();
    if (whisperTimerRef.current) {
      clearTimeout(whisperTimerRef.current);
      whisperTimerRef.current = null;
    }
  }, [clearCrewTapTimers]);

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

  const prevSpotlightCloseSignalRef = useRef(spotlightCloseSignal);
  const lastExternalGlintSeqRef = useRef(externalGlintSeq ?? 0);

  useEffect(() => {
    onCrewModeActiveChange?.(crewMode !== 'idle');
  }, [crewMode, onCrewModeActiveChange]);

  useEffect(() => {
    return () => {
      onCrewModeActiveChange?.(false);
    };
  }, [onCrewModeActiveChange]);

  useEffect(() => {
    onSpotlightOpenChange?.(spotlightIndex !== null);
  }, [spotlightIndex, onSpotlightOpenChange]);

  useEffect(() => {
    return () => {
      onSpotlightOpenChange?.(false);
    };
  }, [onSpotlightOpenChange]);

  useEffect(() => {
    if (spotlightCloseSignal !== prevSpotlightCloseSignalRef.current) {
      prevSpotlightCloseSignalRef.current = spotlightCloseSignal;
      setSpotlightIndex(null);
    }
  }, [spotlightCloseSignal]);

  const triggerLegendGlintSweep = useCallback(() => {
    if (crewModeRef.current !== 'idle') return;
    [0, 1, 2, 3].forEach((idx) => {
      scheduleTimer(() => {
        if (crewModeRef.current !== 'idle') return;
        setSlotVisuals((prev) =>
          prev.map((slot, sIdx) =>
            sIdx === idx && !slot.isFlipping
              ? { ...slot, legendGlintSeq: slot.legendGlintSeq + 1 }
              : slot
          )
        );
      }, idx * 165);
    });
  }, [scheduleTimer]);

  // External comet arrival trigger (disables standalone internal timer when provided)
  useEffect(() => {
    if (externalGlintSeq === undefined) return;
    if (externalGlintSeq <= 0 || externalGlintSeq === lastExternalGlintSeqRef.current) return;
    lastExternalGlintSeqRef.current = externalGlintSeq;
    triggerLegendGlintSweep();
  }, [externalGlintSeq, triggerLegendGlintSweep]);

  // Standalone fallback golden glint sweep when external comet coordinator is not supplied
  useEffect(() => {
    if (externalGlintSeq !== undefined || !readyForIntroGlint) return;
    const startId = scheduleTimer(triggerLegendGlintSweep, 1100);
    const repeatId = window.setInterval(triggerLegendGlintSweep, 7200);
    return () => {
      clearTimeout(startId);
      timersRef.current.delete(startId);
      window.clearInterval(repeatId);
    };
  }, [externalGlintSeq, readyForIntroGlint, scheduleTimer, triggerLegendGlintSweep]);

  const resolveCrewName = useCallback(
    (card: HomepageCrewCard): HomepageCrewCard => {
      const liveName = crewNamesById?.[card.id as HomepageCrewCardId];
      if (!liveName || liveName === card.name) return card;
      return { ...card, name: liveName };
    },
    [crewNamesById]
  );

  const resolvedCreatorCard = useMemo(
    () => resolveCrewName(HOMEPAGE_CREW_CREATOR),
    [resolveCrewName]
  );

  const crewSpotlightCards = useMemo<HomepageCrewCard[]>(() => {
    const f0 = resolveCrewName(slotVisuals[0]?.crewCard ?? HOMEPAGE_CREW_FRIENDS[0]);
    const f1 = resolveCrewName(slotVisuals[1]?.crewCard ?? HOMEPAGE_CREW_FRIENDS[1]);
    const f2 = resolveCrewName(slotVisuals[2]?.crewCard ?? HOMEPAGE_CREW_FRIENDS[2]);
    const f3 = resolveCrewName(slotVisuals[3]?.crewCard ?? HOMEPAGE_CREW_FRIENDS[3]);
    return [f0, f1, resolvedCreatorCard, f2, f3];
  }, [slotVisuals, resolveCrewName, resolvedCreatorCard]);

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
    setSpotlightIndex(null);
    setShowTapWhisper(false);
    whisperShownRef.current = true;
    pendingMidpointTargetRef.current = [null, null, null, null];
    queuedAceAfterFlipRef.current = [false, false, false, false];
    normalTapStreakRef.current = { count: 0, lastAt: 0 };
    crewTapStreakRef.current = { count: 0, lastAt: 0 };

    crewModeRef.current = 'revealing';
    setCrewMode('revealing');
    setCreatorPhase('hidden');
    soundFx.playCrewRevealFanfare();

    const shuffledFriends = pickShuffledHomepageCrewFriends();

    shuffledFriends.forEach((friend, idx) => {
      const delay = idx * 65;
      scheduleTimer(() => {
        soundFx.playCrewFlipStep(idx);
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

    // Rise creator card into the center slot right after all 4 friends finish opening
    scheduleTimer(() => {
      setCreatorPhase('rising');
      scheduleTimer(() => {
        soundFx.playCrewCreatorRise();
        setCreatorPhase('shown');
        setCreatorFlashSeq((n) => n + 1);
      }, 30);
    }, 960);

    scheduleTimer(() => {
      crewModeRef.current = 'shown';
      setCrewMode('shown');
    }, 1480);
  }, [clearAllScheduledTimers, scheduleTimer]);

  const exitCrewCards = useCallback(
    (mode: 'aces' | 'random') => {
      clearAllScheduledTimers();
      setSpotlightIndex(null);
      crewTapStreakRef.current = { count: 0, lastAt: 0 };
      normalTapStreakRef.current = { count: 0, lastAt: 0 };
      lastTapAtRef.current = [0, 0, 0, 0];

      crewModeRef.current = 'exiting';
      setCrewMode('exiting');
      setCreatorPhase('hiding');
      soundFx.playCrewExitCascade();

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

  const handleCrewCardTap = useCallback(
    (visualCrewIdx: number) => {
      if (crewModeRef.current !== 'shown') return;
      const now = Date.now();
      const prev = crewTapStreakRef.current;
      const nextCount = now - prev.lastAt <= CREW_EXIT_TAP_WINDOW_MS ? prev.count + 1 : 1;
      crewTapStreakRef.current = { count: nextCount, lastAt: now };

      clearCrewTapTimers();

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
        return;
      }

      crewSingleTapTimerRef.current = setTimeout(() => {
        crewSingleTapTimerRef.current = null;
        if (crewModeRef.current === 'shown') {
          soundFx.playCardSelect();
          setSpotlightIndex(visualCrewIdx);
        }
      }, CREW_SINGLE_TAP_WAIT_MS);
    },
    [clearCrewTapTimers, exitCrewCards]
  );

  const handleCardClick = useCallback(
    (slotIndex: number) => {
      if (crewModeRef.current === 'revealing' || crewModeRef.current === 'exiting') {
        return;
      }
      if (crewModeRef.current === 'shown') {
        handleCrewCardTap(slotIndexToVisualCrewIndex(slotIndex));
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

      exploreTapCountRef.current += 1;
      if (!whisperShownRef.current && exploreTapCountRef.current >= 2) {
        whisperShownRef.current = true;
        setShowTapWhisper(true);
        if (whisperTimerRef.current) {
          clearTimeout(whisperTimerRef.current);
        }
        whisperTimerRef.current = setTimeout(() => {
          whisperTimerRef.current = null;
          setShowTapWhisper(false);
        }, 3800);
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
    [handleCrewCardTap, launchFaceFlip, onReplaceCard, revealCrewCards]
  );

  const isCrewSpread = crewMode === 'revealing' || crewMode === 'shown';
  const showLights = crewMode !== 'idle';

  return (
    <div
      ref={cardsContainerRef}
      className="relative lg:col-span-6 flex flex-col items-center justify-center"
      data-crew-mode={crewMode}
    >
      {/* Mobile compact symmetric fan (splits at center for 5-card crew layout) */}
      <div
        data-testid="homepage-showcase-mobile"
        className={`relative flex sm:hidden items-center justify-center py-2 transition-transform duration-500 ease-[cubic-bezier(0.22,1,0.36,1)] ${
          isCrewSpread ? 'max-[360px]:scale-[0.88]' : ''
        }`}
      >
        <CrewLightsBackdrop visible={showLights} />
        <CenterCreatorOverlay
          size="md"
          card={resolvedCreatorCard}
          phase={creatorPhase}
          flashSeq={creatorFlashSeq}
          onClick={() => handleCrewCardTap(2)}
        />
        {cards.map((item, idx) => {
          const baseVisual = slotVisuals[idx] ?? buildInitialSlotVisual(item);
          const resolvedVisual = baseVisual.crewCard
            ? { ...baseVisual, crewCard: resolveCrewName(baseVisual.crewCard) }
            : baseVisual;
          return (
            <InteractiveShowcaseCard
              key={`mobile-slot-${idx}`}
              slotIndex={idx}
              size="md"
              item={item}
              visual={resolvedVisual}
              slotClassName={
                isCrewSpread ? MOBILE_SLOT_CLASSES_CREW[idx] : MOBILE_SLOT_CLASSES_IDLE[idx]
              }
              tiltClassName={isCrewSpread ? TILT_CLASSES_CREW[idx] : TILT_CLASSES_IDLE[idx]}
              testId="homepage-showcase-card-mobile"
              onCardClick={handleCardClick}
            />
          );
        })}
      </div>

      {/* Desktop / Tablet XL symmetric fan (splits at center for 5-card crew layout) */}
      <div
        data-testid="homepage-showcase-desktop"
        className={`relative hidden sm:flex items-center justify-center py-8 transition-transform duration-500 ease-[cubic-bezier(0.22,1,0.36,1)] ${
          isCrewSpread ? 'sm:scale-[0.88] lg:scale-100' : ''
        }`}
      >
        <CrewLightsBackdrop visible={showLights} />
        <CenterCreatorOverlay
          size="xl"
          card={resolvedCreatorCard}
          phase={creatorPhase}
          flashSeq={creatorFlashSeq}
          onClick={() => handleCrewCardTap(2)}
        />
        {cards.map((item, idx) => {
          const baseVisual = slotVisuals[idx] ?? buildInitialSlotVisual(item);
          const resolvedVisual = baseVisual.crewCard
            ? { ...baseVisual, crewCard: resolveCrewName(baseVisual.crewCard) }
            : baseVisual;
          return (
            <InteractiveShowcaseCard
              key={`desktop-slot-${idx}`}
              slotIndex={idx}
              size="xl"
              item={item}
              visual={resolvedVisual}
              slotClassName={
                isCrewSpread ? DESKTOP_SLOT_CLASSES_CREW[idx] : DESKTOP_SLOT_CLASSES_IDLE[idx]
              }
              tiltClassName={isCrewSpread ? TILT_CLASSES_CREW[idx] : TILT_CLASSES_IDLE[idx]}
              testId="homepage-showcase-card-desktop"
              onCardClick={handleCardClick}
            />
          );
        })}
      </div>

      {/* Subtle one-time whisper after exploratory taps (zero layout shift) */}
      <p
        aria-hidden={!showTapWhisper}
        className={`pointer-events-none select-none absolute left-1/2 -bottom-4 sm:-bottom-1 -translate-x-1/2 whitespace-nowrap text-[10.5px] sm:text-xs italic text-[#d4a74a]/80 tracking-wide transition-opacity duration-500 ${
          showTapWhisper ? 'opacity-100' : 'opacity-0'
        }`}
      >
        Doppio tap per l’Asso · triplo tap per la Ciurma
      </p>

      {/* Single-tap spotlight preview modal */}
      {spotlightIndex !== null && (
        <CrewSpotlightModal
          cards={crewSpotlightCards}
          activeIndex={spotlightIndex}
          onChangeIndex={setSpotlightIndex}
          onClose={() => setSpotlightIndex(null)}
        />
      )}
    </div>
  );
};
