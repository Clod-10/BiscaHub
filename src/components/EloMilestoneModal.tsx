import React, { useEffect } from 'react';
import { Trophy, X } from 'lucide-react';
import { getEloTier, getPirateTitleByCode, type PirateTitleCode } from '../games/elo';
import { PirateTitleEmblem, PirateTitleTag } from './VerifiedAccountBadge';

export interface EloMilestoneModalProps {
  isOpen: boolean;
  newElo: number;
  reachedMilestoneElo?: number | null;
  unlockedTitleCode?: PirateTitleCode | null;
  onClose: () => void;
}

interface ConfettiPiece {
  leftPct: number;
  delaySec: number;
  durationSec: number;
  driftPx: number;
  rotDeg: number;
  widthPx: number;
  heightPx: number;
  color: string;
}

const CONFETTI_COLORS = ['#f5d078', '#d4a74a', '#fdf8ec', '#b8832c', '#6ee7b7'] as const;

const CONFETTI_PIECES: readonly ConfettiPiece[] = Array.from({ length: 30 }, (_, idx) => ({
  leftPct: 3 + ((idx * 37) % 94),
  delaySec: ((idx * 13) % 14) * 0.08,
  durationSec: 2.3 + ((idx * 7) % 10) * 0.16,
  driftPx: ((idx % 2 === 0 ? 1 : -1) * (12 + ((idx * 19) % 34))),
  rotDeg: (idx % 2 === 0 ? 1 : -1) * (240 + ((idx * 53) % 320)),
  widthPx: idx % 3 === 0 ? 8 : 6,
  heightPx: idx % 3 === 0 ? 4 : 10,
  color: CONFETTI_COLORS[idx % CONFETTI_COLORS.length],
}));

export const EloMilestoneModal: React.FC<EloMilestoneModalProps> = ({
  isOpen,
  newElo,
  reachedMilestoneElo = null,
  unlockedTitleCode = null,
  onClose,
}) => {
  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen || (!unlockedTitleCode && !reachedMilestoneElo)) {
    return null;
  }

  const titleDef = unlockedTitleCode ? getPirateTitleByCode(unlockedTitleCode) : null;
  const currentTier = getEloTier(newElo);

  return (
    <div
      className="fixed inset-0 z-[75] flex items-center justify-center bg-black/80 p-4 overflow-hidden"
      role="dialog"
      aria-modal="true"
      aria-labelledby="elo-milestone-modal-title"
      data-testid="elo-milestone-modal"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      {/* Lightweight CSS gold & ivory confetti */}
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 overflow-hidden z-0"
      >
        {CONFETTI_PIECES.map((piece, idx) => (
          <span
            key={idx}
            className="animate-milestone-confetti absolute top-[-14px] rounded-[2px]"
            style={
              {
                left: `${piece.leftPct}%`,
                width: `${piece.widthPx}px`,
                height: `${piece.heightPx}px`,
                backgroundColor: piece.color,
                '--confetti-delay': `${piece.delaySec.toFixed(2)}s`,
                '--confetti-dur': `${piece.durationSec.toFixed(2)}s`,
                '--confetti-drift': `${piece.driftPx}px`,
                '--confetti-rot': `${piece.rotDeg}deg`,
              } as React.CSSProperties
            }
          />
        ))}
      </div>

      <div className="relative z-10 w-full max-w-sm rounded-2xl bg-gradient-to-b from-[#231910] via-[#19120d] to-[#130d09] border border-[#f5d078]/60 shadow-[0_24px_60px_rgba(0,0,0,0.85),0_0_38px_rgba(212,167,74,0.22)] text-[#f5ecd8] overflow-hidden">
        <button
          type="button"
          onClick={onClose}
          aria-label="Chiudi congratulazioni"
          className="absolute top-3 right-3 p-1.5 rounded-lg text-[#cbbba0] hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>

        <div className="px-6 pt-7 pb-6 text-center flex flex-col items-center">
          {/* Medallion */}
          <div className="w-20 h-20 rounded-2xl bg-[#140e09] border border-[#f5d078]/55 shadow-[0_0_26px_rgba(245,208,120,0.28)] flex items-center justify-center mb-4">
            {titleDef ? (
              <PirateTitleEmblem code={titleDef.code} size="lg" className="scale-[1.75]" />
            ) : (
              <Trophy className="w-10 h-10 text-[#f5d078] drop-shadow-[0_0_10px_rgba(245,208,120,0.45)]" />
            )}
          </div>

          <div className="text-[11px] font-semibold uppercase tracking-[0.2em] text-[#d4a74a] mb-1">
            {titleDef ? 'Nuovo Titolo Sbloccato' : 'Traguardo Raggiunto'}
          </div>

          <h2
            id="elo-milestone-modal-title"
            className="font-display text-2xl sm:text-3xl font-bold text-[#fdf8ec] leading-tight"
          >
            {titleDef ? titleDef.label : `${reachedMilestoneElo} ELO!`}
          </h2>

          {titleDef && (
            <div className="mt-2.5">
              <PirateTitleTag code={titleDef.code} showLabel={false} size="sm" />
            </div>
          )}

          <p className="mt-3 text-xs sm:text-sm text-[#cbbba0] leading-relaxed max-w-[30ch]">
            {titleDef
              ? `Congratulazioni! Hai sbloccato per sempre il titolo ${titleDef.label} (${titleDef.code}). Il tuo stemma brillerà accanto al tuo nome in lobby, partita e classifica.`
              : `Congratulazioni! Hai toccato quota ${reachedMilestoneElo} ELO per la prima volta come ${currentTier.label}.`}
          </p>

          <div className="mt-4 inline-flex items-center gap-2 px-3.5 py-1.5 rounded-lg bg-[#110c09] border border-[#d4a74a]/35">
            <span className="text-[11px] uppercase tracking-wider text-[#9e8d73] font-semibold">
              Nuovo record
            </span>
            <span className="font-mono-num text-base font-bold text-[#f5d078]">
              {newElo} ELO
            </span>
          </div>

          <button
            type="button"
            onClick={onClose}
            data-testid="elo-milestone-dismiss-btn"
            className="mt-5 w-full min-h-[44px] px-4 py-2.5 rounded-xl bg-[#d4a74a] text-[#140e09] text-sm font-bold hover:bg-[#e5b95f] transition-colors cursor-pointer shadow-lg"
          >
            Fantastico!
          </button>
        </div>
      </div>
    </div>
  );
};

export default EloMilestoneModal;
