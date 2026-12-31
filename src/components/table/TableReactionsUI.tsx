import React from 'react';
import { MessageCircle } from 'lucide-react';
import { PIRATE_QUICK_REACTIONS, type PirateQuickReaction } from '../../utils/handHelpers';
import type { ActiveReactionBubble } from '../../hooks/useTableReactions';

export const OpponentReactionBubble: React.FC<{
  playerId: string;
  bubble: ActiveReactionBubble;
}> = ({ playerId, bubble }) => (
  <div
    key={bubble.key}
    data-testid={`opponent-bubble-${playerId}`}
    className={`${
      bubble.text === 'Busso' ? 'animate-emote-busso' : 'animate-emote-pop'
    } absolute bottom-full mb-1 left-1/2 -translate-x-1/2 z-30 pointer-events-none w-max max-w-full rounded-xl bg-[#19120d]/95 border border-[#d4a74a] px-2 py-0.5 text-[10px] sm:text-[11px] font-semibold text-[#fdf8ec] shadow-xl text-center leading-tight break-words`}
  >
    <span className="mr-1">{bubble.emoji}</span>
    {bubble.text}
  </div>
);

export const SelfReactionBubble: React.FC<{ bubble: ActiveReactionBubble }> = ({ bubble }) => (
  <div
    key={bubble.key}
    className={`${
      bubble.text === 'Busso' ? 'animate-emote-busso' : 'animate-emote-pop'
    } absolute -top-3 left-1/2 -translate-x-1/2 z-30 pointer-events-none rounded-full bg-[#19120d]/95 border border-[#d4a74a] px-3 py-1 text-xs font-semibold text-[#fdf8ec] shadow-xl whitespace-nowrap`}
  >
    <span className="mr-1.5">{bubble.emoji}</span>
    {bubble.text}
  </div>
);

export interface ReactionsDrawerProps {
  remaining: number;
  maxPerHand: number;
  scopeLabel?: string;
  reactions?: readonly PirateQuickReaction[];
  onPick: (emoji: string, text: string) => void;
}

export const ReactionsDrawer: React.FC<ReactionsDrawerProps> = ({
  remaining,
  maxPerHand,
  scopeLabel = 'questo round',
  reactions = PIRATE_QUICK_REACTIONS,
  onPick,
}) => (
  <div
    data-testid="reactions-drawer"
    className="rounded-xl bg-[#1d140e] border border-[#d4a74a]/40 p-2 space-y-1.5"
  >
    <div className="text-[10px] font-mono-num text-[#cbbba0] text-center">
      Frasi rimaste {scopeLabel}:{' '}
      <strong className="text-[#f5d078]">
        {remaining}/{maxPerHand}
      </strong>
    </div>
    <div className="flex flex-wrap gap-1.5 justify-center">
      {reactions.map((item) => (
        <button
          key={item.text}
          type="button"
          onClick={() => onPick(item.emoji, item.text)}
          className="inline-flex items-center justify-center gap-1.5 px-2.5 py-2 rounded-lg bg-[#120d0a] border border-white/10 text-xs font-medium text-[#fdf8ec] hover:border-[#d4a74a]/60 hover:bg-[#2a1d14] transition-colors cursor-pointer whitespace-nowrap"
        >
          <span>{item.emoji}</span>
          <span>{item.text}</span>
        </button>
      ))}
    </div>
  </div>
);

export interface ReactionsToggleButtonProps {
  open: boolean;
  locked: boolean;
  remaining: number;
  maxPerHand: number;
  scopeLabel?: string;
  onToggle: () => void;
}

export const ReactionsToggleButton: React.FC<ReactionsToggleButtonProps> = ({
  open,
  locked,
  remaining,
  maxPerHand,
  scopeLabel = 'questo round',
  onToggle,
}) => (
  <button
    type="button"
    disabled={locked}
    onClick={onToggle}
    aria-expanded={open}
    aria-label={`Invia frase pirata (${remaining} rimaste ${scopeLabel})`}
    title={
      locked
        ? `Hai usato tutte le ${maxPerHand} frasi di ${scopeLabel}`
        : `Invia una frase al tavolo (${remaining}/${maxPerHand} rimaste ${scopeLabel})`
    }
    className={`inline-flex items-center gap-1.5 px-2.5 py-2 sm:px-2.5 sm:py-2.5 rounded-xl border text-xs font-medium transition-colors shrink-0 ${
      locked
        ? 'bg-[#110c09] border-white/5 text-[#6d5f4b] cursor-not-allowed'
        : open
          ? 'bg-[#d4a74a] text-[#140e09] border-[#d4a74a] cursor-pointer'
          : 'bg-[#110c09] border-white/12 text-[#e7c97f] hover:border-[#d4a74a]/50 cursor-pointer'
    }`}
  >
    <MessageCircle className="w-4 h-4" />
    <span className="hidden sm:inline">{locked ? `0/${maxPerHand}` : `Frasi (${remaining})`}</span>
    <span className="sm:hidden font-mono-num text-[10px]">{remaining}</span>
  </button>
);
