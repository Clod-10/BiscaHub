import React, { useEffect } from 'react';
import { X } from 'lucide-react';
import { InfinityPlusMark } from '../../components/InfinityPlusMark';
import type { RoundHistoryEntry } from './biscaEngine';

interface HistoryDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  history: RoundHistoryEntry[];
}

export const HistoryDrawer: React.FC<HistoryDrawerProps> = React.memo(({ isOpen, onClose, history }) => {
  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/70"
      role="dialog"
      aria-modal="true"
      aria-label="Cronologia dei round"
      onClick={onClose}
    >
      <div
        className="w-full max-w-md h-full bg-[#16100c] border-l border-[#d4a74a]/25 p-5 overflow-y-auto flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between pb-4 border-b border-white/10">
          <h2 className="font-display text-xl font-bold text-[#fdf8ec]">Diario di Bordo</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Chiudi diario"
            className="p-2 rounded-lg text-[#cbbba0] hover:text-white hover:bg-white/10 cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {history.length === 0 ? (
          <div className="flex-1 flex items-center justify-center text-center text-sm text-[#a6957a] px-6">
            Nessun round completato finora. Le dichiarazioni e le vite perse appariranno qui al termine di ogni mano.
          </div>
        ) : (
          <div className="space-y-4 py-4">
            {[...history].reverse().map((entry) => (
              <div
                key={entry.roundNumber}
                className="rounded-xl bg-[#1e1510] border border-white/10 p-4 space-y-2.5"
              >
                <div className="flex items-center justify-between text-xs">
                  <span className="font-display font-bold text-[#e7c97f]">
                    Round {entry.roundNumber} · {entry.cardsCount} {entry.cardsCount === 1 ? 'carta' : 'carte'}
                  </span>
                  {entry.isBlind && (
                    <span className="font-mono-num text-[11px] text-[#f59e0b]">Alla Cieca</span>
                  )}
                </div>
                {entry.leggeIvanTriggered && (
                  <div className="text-[11px] text-[#34d399]">
                    {entry.leggeIvanPerpetualTriggered ? (
                      <span className="inline-flex items-center flex-wrap gap-1">
                        <span className="inline-flex items-center gap-0.5 font-semibold">
                          <span>Legge Ivan</span>
                          <InfinityPlusMark className="h-[0.68em] w-auto" />
                          <span>:</span>
                        </span>
                        <span>
                          {entry.results.find((r) => r.revivedByLeggeIvan)?.name ?? 'Ivan'} risorge,
                          la Legge Ivan resta attiva!
                        </span>
                      </span>
                    ) : (
                      'Legge Ivan: rientro con 1 ♥'
                    )}
                  </div>
                )}
                {entry.tiebreakReplayTriggered && (
                  <div className="text-[11px] text-[#f5d078]">
                    Spareggio finale
                    {typeof entry.tiebreakSignedLives === 'number'
                      ? ` (${entry.tiebreakSignedLives} ${Math.abs(entry.tiebreakSignedLives) === 1 ? 'vita' : 'vite'})`
                      : ''}
                    : rientro con 1 ♥
                  </div>
                )}
                {entry.blindBonusTriggered && (
                  <div className="text-[11px] text-[#f87171]">
                    Bonus Balù: +1 ♥
                  </div>
                )}
                <div className="space-y-1.5 text-xs">
                  {entry.results.map((r) => (
                    <div
                      key={r.playerId}
                      className="flex items-center justify-between py-1 border-b border-white/5 last:border-b-0"
                    >
                      <span className="flex items-center flex-wrap gap-x-1.5">
                        <span className={r.eliminatedNow ? 'line-through text-[#8c7b64]' : 'text-[#f5ecd8]'}>
                          {r.name}
                        </span>
                        {r.revivedByLeggeIvan && (
                          <span className="text-[11px] text-[#34d399] inline-flex items-center gap-0.5">
                            {entry.leggeIvanPerpetualTriggered ? (
                              <>
                                <span>(Legge Ivan</span>
                                <InfinityPlusMark className="h-[0.66em] w-auto" />
                                <span>)</span>
                              </>
                            ) : (
                              '(Legge Ivan)'
                            )}
                          </span>
                        )}
                        {r.survivedByTiebreak && (
                          <span className="text-[11px] text-[#f5d078]">(Spareggio)</span>
                        )}
                        {r.bonusLifeByBlindWin && (
                          <span className="text-[11px] text-[#f87171]">(Bonus Balù)</span>
                        )}
                        {r.eliminatedNow && (
                          <span className="text-[11px] text-[#f87171]">(Affondato)</span>
                        )}
                      </span>
                      <div className="flex items-center gap-3 font-mono-num">
                        <span className="text-[#cbbba0]">
                          {r.won}/{r.declared}
                        </span>
                        <span
                          className={
                            r.livesDelta > 0 || r.bonusLifeByBlindWin
                              ? 'text-[#f87171] font-semibold'
                              : r.livesDelta < 0
                                ? 'text-[#f87171]'
                                : 'text-[#a6957a]'
                          }
                        >
                          {r.livesDelta > 0
                            ? `+${r.livesDelta} ${r.livesDelta === 1 ? 'vita' : 'vite'}`
                            : r.livesDelta === 0
                              ? '0 vite'
                              : r.livesDelta === -1
                                ? '-1 vita'
                                : `${r.livesDelta} vite`}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
});
