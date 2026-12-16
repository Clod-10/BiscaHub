import React from 'react';
import { Bot } from 'lucide-react';
import { InfinityPlusMark } from '../InfinityPlusMark';
import { PirateCompassIcon } from '../PirateCompassIcon';

export function getOpponentSeatBoxClass(params: {
  isTurn: boolean;
  isOfflineHuman: boolean;
  eliminated?: boolean;
  isCreator?: boolean;
  compactDesktop: boolean;
  clickable: boolean;
}): string {
  const widthClass = params.compactDesktop
    ? 'lg:min-w-[116px] xl:min-w-[144px]'
    : 'lg:min-w-[156px]';
  const stateClass = params.isTurn
    ? 'bg-gradient-to-br from-[#5c3d11]/95 via-[#432b0b]/95 to-[#2b1a07]/95 border-[#f8cf6a] ring-1 ring-[#f8cf6a]/55 shadow-[0_0_24px_rgba(245,196,81,0.52)] animate-turn-glow'
    : params.isOfflineHuman
      ? 'bg-[#1b0e0e]/90 border-[#f87171]/65'
      : params.isCreator
        ? 'bg-gradient-to-br from-[#23180d]/95 via-[#18110a]/90 to-[#120d09]/90 border-[#e7b952]/70 shadow-[0_0_16px_rgba(212,167,74,0.18)]'
        : 'bg-[#120d0a]/85 border-white/10';
  return `rounded-xl px-1.5 min-[390px]:px-2 py-1.5 sm:px-3.5 sm:py-2 border text-[11px] sm:text-xs w-full min-w-0 lg:w-auto ${widthClass} transition-all duration-200 ${
    params.eliminated ? 'opacity-40' : ''
  } ${params.clickable ? 'cursor-pointer' : ''} ${stateClass}`;
}

export function getHumanDockClass(params: {
  nudgeBellFlash: boolean;
  isMyTurn: boolean;
}): string {
  const toneClass = params.nudgeBellFlash
    ? 'bg-gradient-to-b from-[#3d260a] via-[#21160a] to-[#16100c] border-[#fde047] shadow-[0_-6px_30px_rgba(250,204,21,0.42)]'
    : params.isMyTurn
      ? 'bg-gradient-to-b from-[#0f2f23] via-[#141d18] to-[#140e0a] border-[#34d399]/75 shadow-[0_-6px_28px_rgba(16,185,129,0.28)]'
      : 'bg-[#16100c] border-[#d4a74a]/25';
  return `relative rounded-2xl border p-2 sm:p-4 space-y-2 sm:space-y-4 transition-all duration-200 ${toneClass}`;
}

export function getHumanInfoBoxClass(params: {
  nudgeBellFlash: boolean;
  isMyTurn: boolean;
  isCreator?: boolean;
}): string {
  const toneClass = params.nudgeBellFlash
    ? 'bg-gradient-to-r from-[#5c3a0f] via-[#754b14] to-[#52330c] border-[#fde047] ring-2 ring-[#facc15]/75 shadow-[0_0_28px_rgba(250,204,21,0.58)]'
    : params.isMyTurn
      ? 'bg-gradient-to-r from-[#0e5239] via-[#136949] to-[#0c4430] border-[#5eead4] ring-2 ring-[#34d399]/70 shadow-[0_0_26px_rgba(52,211,153,0.52)] animate-turn-glow'
      : params.isCreator
        ? 'bg-gradient-to-r from-[#23180d] via-[#18110a] to-[#120d09] border-[#e7b952]/70 shadow-[0_0_16px_rgba(212,167,74,0.16)]'
        : 'bg-[#110c09] border-white/10';
  return `flex-1 min-w-0 xl:flex-initial rounded-xl px-2.5 py-2 sm:px-3.5 sm:py-2.5 border flex items-center justify-between xl:justify-start gap-2 sm:gap-2.5 text-xs transition-all duration-200 ${toneClass}`;
}

export const OnlineStatusDot: React.FC<{ isOnline: boolean; compact?: boolean }> = ({
  isOnline,
  compact = false,
}) => (
  <span
    className={`inline-block rounded-full shrink-0 ${
      compact ? 'w-1.5 h-1.5 sm:w-2 sm:h-2' : 'w-2 h-2'
    } ${isOnline ? 'bg-[#34d399]' : 'bg-[#ef4444]'}`}
    title={isOnline ? 'Online' : 'Offline'}
  />
);

export const SeatBotBadge: React.FC = () => (
  <Bot className="w-3 h-3 text-[#d4a74a] shrink-0" aria-hidden="true" />
);

export const OpponentTurnBadge: React.FC<{ playerId: string }> = ({ playerId }) => (
  <span
    data-testid={`opponent-turn-badge-${playerId}`}
    className="hidden sm:inline-flex items-center px-1.5 py-0.2 rounded-full bg-[#f5c451]/25 border border-[#f8cf6a]/60 text-[9px] font-bold uppercase tracking-wider text-[#fef08a] shrink-0"
  >
    Turno
  </span>
);

export const HumanTurnPill: React.FC = () => (
  <span
    data-testid="human-turn-pill"
    className="inline-flex items-center px-1.5 py-0.5 rounded-full bg-[#34d399]/25 border border-[#6ee7b7]/75 text-[9px] sm:text-[10px] font-bold uppercase tracking-wider text-[#d1fae5] shrink-0"
  >
    Tocca a te
  </span>
);

export const PerpetualIvanBadge: React.FC<{ playerId: string; compact?: boolean }> = ({
  playerId,
  compact = false,
}) => (
  <span
    data-testid={`perpetual-ivan-badge-${playerId}`}
    title="Legge Ivan ∞+ attiva"
    aria-label="Legge Ivan ∞+ attiva"
    className={`inline-flex items-center justify-center rounded-full bg-[#0f291c] border border-[#34d399]/70 text-[#6ee7b7] font-bold shrink-0 shadow-[0_0_8px_rgba(52,211,153,0.35)] ${
      compact ? 'px-1.5 py-0.5 text-[10px] leading-none' : 'px-1.5 py-0.5 text-[10px] leading-none gap-1'
    }`}
  >
    {!compact && <span className="hidden sm:inline text-[9px] uppercase tracking-wider">Legge Ivan</span>}
    <InfinityPlusMark className={compact ? 'h-[8px] w-auto' : 'h-[8.5px] w-auto'} />
  </span>
);

export const DealerCompassBadge: React.FC<{ showLabel?: boolean }> = ({ showLabel = false }) => (
  <span
    title="Mazziere di questo round"
    aria-label="Mazziere di questo round"
    data-testid="dealer-compass-icon"
    className={
      showLabel
        ? 'ml-0.5 inline-flex items-center gap-1 font-mono-num text-[10px] text-[#e7c97f] align-middle shrink-0'
        : 'inline-flex items-center justify-center shrink-0'
    }
  >
    <PirateCompassIcon className="w-3.5 h-3.5 shrink-0" />
    {showLabel && <span className="hidden sm:inline">Mazziere</span>}
  </span>
);

export interface ConvertToBotPopoverProps {
  mobilePopoverAlignClass: string;
  isMenuVisible: boolean;
  isConfirming: boolean;
  isOppOnline: boolean;
  onStartConfirm: () => void;
  onConfirm: () => void;
  onCancel: () => void;
}

export const ConvertToBotPopover: React.FC<ConvertToBotPopoverProps> = ({
  mobilePopoverAlignClass,
  isMenuVisible,
  isConfirming,
  isOppOnline,
  onStartConfirm,
  onConfirm,
  onCancel,
}) => (
  <div
    onClick={(e) => e.stopPropagation()}
    className={`absolute ${mobilePopoverAlignClass} top-full pt-1 z-30 ${
      isMenuVisible ? 'flex' : 'hidden sm:group-hover/opp:flex'
    }`}
  >
    <div
      className={`rounded-lg bg-[#19120d]/95 border px-2.5 py-1.5 sm:py-1 shadow-2xl whitespace-nowrap ${
        isMenuVisible || !isOppOnline ? 'border-[#d4a74a]/75' : 'border-white/20'
      }`}
    >
      {isConfirming ? (
        <div className="flex items-center gap-2.5 sm:gap-2 text-[11px] sm:text-[10px]">
          <button
            type="button"
            onClick={onConfirm}
            className="py-0.5 font-semibold text-[#f5d078] hover:underline cursor-pointer"
          >
            Conferma Bot
          </button>
          <button
            type="button"
            onClick={onCancel}
            className="py-0.5 text-[#9e8d73] hover:text-white cursor-pointer"
          >
            Annulla
          </button>
        </div>
      ) : (
        <button
          type="button"
          onClick={onStartConfirm}
          className={`inline-flex items-center gap-1 py-0.5 text-[11px] sm:text-[10px] cursor-pointer transition-colors ${
            isOppOnline
              ? 'text-[#e6dac3] hover:text-[#f5d078]'
              : 'text-[#f87171] font-semibold hover:text-[#fca5a5]'
          }`}
        >
          <Bot className="w-3 h-3 sm:w-2.5 sm:h-2.5 shrink-0" />
          {isOppOnline ? 'Passa a Bot' : 'Offline · Passa a Bot'}
        </button>
      )}
    </div>
  </div>
);
