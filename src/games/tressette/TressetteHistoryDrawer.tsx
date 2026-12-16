import React, { useEffect } from 'react';
import { X } from 'lucide-react';
import { SUIT_LABELS } from '../../data/deck';
import { SuitEmblem } from '../../components/SuitArtwork';
import type { TressetteHandHistoryEntry } from './tressetteEngine';
import {
  computeTressetteHandSummaryRows,
  formatTressetteSciacquoneCopy,
  getTressetteScoreTextClass,
  getTressetteScoreTone,
} from './tressetteUiHelpers';

interface TressetteHistoryDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  history: TressetteHandHistoryEntry[];
  targetScore: number;
}

export const TressetteHistoryDrawer: React.FC<TressetteHistoryDrawerProps> = React.memo(
  ({ isOpen, onClose, history, targetScore }) => {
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
        aria-label="Cronologia delle mani di Tressette a perdere"
        data-testid="tressette-history-drawer"
        onClick={onClose}
      >
        <div
          className="w-full max-w-md h-full bg-[#16100c] border-l border-[#d4a74a]/25 p-5 overflow-y-auto flex flex-col"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="flex items-center justify-between pb-4 border-b border-white/10">
            <div>
              <h2 className="font-display text-xl font-bold text-[#fdf8ec]">Diario di Bordo</h2>
              <p className="text-[11px] text-[#a6957a] mt-0.5">
                Tressette a perdere · Soglia {targetScore} pt
              </p>
            </div>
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
              Nessuna mano completata finora. I punti presi (solo interi), lo Sciacquone e gli
              eventuali Cappotti appariranno qui al termine di ogni mano.
            </div>
          ) : (
            <div className="space-y-4 py-4">
              {[...history].reverse().map((entry) => {
                const rankedRows = computeTressetteHandSummaryRows(entry);
                const cappottoMaker = entry.cappottoPlayerId
                  ? entry.results.find((r) => r.playerId === entry.cappottoPlayerId)
                  : null;
                const lastTrickWinner = entry.results.find(
                  (r) => r.playerId === entry.lastTrickWinnerId
                );
                const tiedWorstNames = (entry.tiedWorstPlayerIds ?? [])
                  .map((id) => entry.results.find((r) => r.playerId === id)?.name)
                  .filter((n): n is string => Boolean(n));

                return (
                  <div
                    key={entry.handNumber}
                    className="rounded-xl bg-[#1e1510] border border-white/10 p-4 space-y-2.5"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <span className="font-display font-bold text-[#e7c97f]">
                        Mano {entry.handNumber} · {entry.cardsPerPlayer} carte
                      </span>
                      {entry.exposedRemovedCard && (
                        <span
                          title="Carta rimossa e scoperta in 7 giocatori"
                          className="inline-flex items-center gap-1 rounded-md bg-[#140e0a] border border-[#d4a74a]/35 px-1.5 py-0.5 text-[10px] font-mono-num text-[#e7c97f]"
                        >
                          <SuitEmblem
                            suit={entry.exposedRemovedCard.suit}
                            className="w-3 h-3 shrink-0"
                          />
                          <span>
                            5 di {SUIT_LABELS[entry.exposedRemovedCard.suit]} escluso
                          </span>
                        </span>
                      )}
                    </div>

                    {entry.leggeIvanTriggered && (() => {
                      const revived = entry.results.filter((r) => r.revivedByLeggeIvan);
                      const revivePts = entry.leggeIvanReviveScore;
                      return (
                        <div className="rounded-lg bg-[#0f2419] border border-[#34d399]/50 px-2.5 py-1.5 text-[11px] text-[#6ee7b7]">
                          <strong>Legge Ivan attivata:</strong>{' '}
                          {revived.map((r) => r.name).join(', ')}{' '}
                          {revived.length > 1 ? 'rientrano' : 'rientra'}
                          {typeof revivePts === 'number' ? ` a ${revivePts} punti` : ''}.
                        </div>
                      );
                    })()}

                    {cappottoMaker ? (
                      <div className="rounded-lg bg-[#0f2419] border border-[#34d399]/50 px-2.5 py-1.5 text-[11px] text-[#6ee7b7]">
                        <strong>Cappotto!</strong> {cappottoMaker.name} chiude a 21 →{' '}
                        <strong className="font-mono-num">0 pt</strong> per lui,{' '}
                        <strong className="font-mono-num text-[#fca5a5]">+21 pt</strong> a tutti
                        gli altri.
                      </div>
                    ) : (
                      lastTrickWinner && (
                        <div className="text-[11px] text-[#cbbba0]">
                          <strong className="text-[#f5d078]">Sciacquone:</strong>{' '}
                          {formatTressetteSciacquoneCopy({
                            playerName: lastTrickWinner.name,
                            rawCardPoints: lastTrickWinner.rawCardPoints,
                            sciacquonePoints: entry.sciacquonePoints,
                          })}
                        </div>
                      )
                    )}

                    {entry.tiebreakOvertimeTriggered && (
                      <div className="rounded-lg bg-[#271b0d] border border-[#d4a74a]/55 px-2.5 py-1.5 text-[11px] text-[#f5d078]">
                        <strong>Spareggio al limite:</strong>{' '}
                        {tiedWorstNames.length > 0
                          ? `${tiedWorstNames.join(', ')} in parità in coda`
                          : 'Parità in coda oltre soglia'}
                        {' — mano extra!'}
                      </div>
                    )}

                    <div className="space-y-1.5 text-xs">
                      {rankedRows.map(({ rank, result: r }) => {
                        const scoreTone = getTressetteScoreTone(r.totalScoreAfter, targetScore);
                        const scoreColorClass = getTressetteScoreTextClass(scoreTone);
                        return (
                          <div
                            key={r.playerId}
                            className="flex items-center justify-between gap-2 py-1 border-b border-white/5 last:border-b-0"
                          >
                            <span className="flex items-center flex-wrap gap-x-1.5 min-w-0">
                              <span className="font-mono-num text-[11px] text-[#a6957a] shrink-0">
                                #{rank}
                              </span>
                              <span className="text-[#f5ecd8] truncate">{r.name}</span>
                              {r.isCappottoMaker && (
                                <span className="text-[10px] font-semibold text-[#34d399]">
                                  Cappotto!
                                </span>
                              )}
                              {!r.isCappottoMaker && r.wonLastTrick && (
                                <span className="text-[10px] text-[#f5d078]">Ultima presa</span>
                              )}
                              {r.revivedByLeggeIvan && (
                                <span className="text-[10px] text-[#34d399]">Legge Ivan</span>
                              )}
                            </span>
                            <div className="flex items-center gap-2.5 font-mono-num shrink-0">
                              <span
                                className={
                                  r.isCappottoMaker
                                    ? 'text-[#6ee7b7] font-semibold'
                                    : r.pointsDelta === 0
                                      ? 'text-[#a6957a]'
                                      : r.pointsDelta >= 11
                                        ? 'text-[#f87171] font-semibold'
                                        : 'text-[#f87171]'
                                }
                              >
                                {r.pointsDelta === 0 ? '0 pt' : `+${r.pointsDelta} pt`}
                              </span>
                              <span
                                className={`min-w-[2.5rem] text-right ${
                                  r.revivedByLeggeIvan
                                    ? 'text-[#6ee7b7] font-semibold'
                                    : scoreColorClass
                                }`}
                              >
                                {r.totalScoreAfter}
                              </span>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    );
  }
);

TressetteHistoryDrawer.displayName = 'TressetteHistoryDrawer';
