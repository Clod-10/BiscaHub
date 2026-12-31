import React, { useEffect } from 'react';
import { X } from 'lucide-react';
import { SuitEmblem } from '../../components/SuitArtwork';
import type { BriscolaHandHistoryEntry } from './briscolaEngine';
import {
  computeBriscolaHandSummaryRows,
  formatBriscolaCardFullLabel,
  formatBriscolaRoleLabel,
  formatBriscolaSignedScore,
  getBriscolaHandOutcomeForViewer,
  getBriscolaScoreTextClass,
  getBriscolaScoreTone,
} from './briscolaUiHelpers';

interface BriscolaHistoryDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  history: BriscolaHandHistoryEntry[];
  targetScore: number;
  humanId?: string;
}

export const BriscolaHistoryDrawer: React.FC<BriscolaHistoryDrawerProps> = React.memo(
  ({ isOpen, onClose, history, targetScore, humanId }) => {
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
        aria-label="Cronologia delle mani di Briscola a chiamata a 5"
        data-testid="briscola-history-drawer"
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
                Briscola a 5 · Obiettivo {targetScore} pt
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
              Nessuna mano completata finora. Le aste, le carte chiamate, i soci rivelati e il
              conteggio dei 120 punti appariranno qui al termine di ogni mano.
            </div>
          ) : (
            <div className="space-y-4 py-4">
              {[...history].reverse().map((entry) => {
                const rankedRows = computeBriscolaHandSummaryRows(entry);
                const callerRow = entry.results.find((r) => r.playerId === entry.callerId);
                const partnerRow =
                  !entry.isSoloCall && entry.partnerId
                    ? entry.results.find((r) => r.playerId === entry.partnerId)
                    : null;
                const isCappotto120 =
                  entry.callerTeamPoints === 120 || entry.defenderTeamPoints === 120;
                const viewerOutcome = getBriscolaHandOutcomeForViewer(entry, humanId);

                return (
                  <div
                    key={entry.handNumber}
                    className="rounded-xl bg-[#1e1510] border border-white/10 p-4 space-y-2.5"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <span className="font-display font-bold text-[#e7c97f]">
                        Mano {entry.handNumber}
                      </span>
                      <span className="inline-flex items-center gap-1.5 rounded-md bg-[#140e0a] border border-[#d4a74a]/35 px-2 py-0.5 text-[10px] font-mono-num text-[#e7c97f]">
                        <SuitEmblem
                          suit={entry.briscolaSuit}
                          className="w-3 h-3 shrink-0"
                        />
                        <span>
                          {formatBriscolaCardFullLabel(entry.calledCard)} · Asta {entry.auctionBid}
                        </span>
                      </span>
                    </div>

                    <div
                      className={`rounded-lg border px-2.5 py-1.5 text-[11px] space-y-0.5 ${
                        viewerOutcome.viewerWon
                          ? 'bg-[#0f2419] border-[#34d399]/50 text-[#6ee7b7]'
                          : 'bg-[#281312] border-[#f87171]/45 text-[#fecaca]'
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-1">
                        <strong>
                          {viewerOutcome.headline}
                          {isCappotto120 ? ' · Cappotto' : ''}
                        </strong>
                        <span className="font-semibold">
                          <span className="font-mono-num">
                            {viewerOutcome.teamPoints}/{viewerOutcome.targetPoints}
                          </span>{' '}
                          pt
                        </span>
                      </div>
                      <div className="text-[10.5px] opacity-90">
                        {entry.isSoloCall ? (
                          <>
                            <strong>{callerRow?.name ?? 'Chiamante'}</strong> da solo
                          </>
                        ) : (
                          <>
                            <strong>{callerRow?.name ?? 'Chiamante'}</strong> +{' '}
                            <strong>{partnerRow?.name ?? 'Socio'}</strong> contro la Difesa
                          </>
                        )}
                        {entry.partnerRevealedBy === 'manual' &&
                          typeof entry.partnerRevealedTrickIndex === 'number' && (
                            <span className="ml-1 text-[#f5d078]">
                              · Autorivelato alla presa {entry.partnerRevealedTrickIndex + 1}
                            </span>
                          )}
                      </div>
                    </div>

                    <div className="space-y-1.5 text-xs">
                      {rankedRows.map(({ rank, result: r }) => {
                        const scoreTone = getBriscolaScoreTone(r.totalScoreAfter, targetScore);
                        const scoreColorClass = getBriscolaScoreTextClass(scoreTone);
                        const roleLabel = formatBriscolaRoleLabel(r.role, entry.isSoloCall);
                        const roleChipClass =
                          r.role === 'caller' || r.role === 'partner'
                            ? 'bg-[#2d210f] border-[#d4a74a]/60 text-[#f5d078]'
                            : 'bg-white/5 border-white/10 text-[#cbbba0]';
                        return (
                          <div
                            key={r.playerId}
                            className="flex items-center justify-between gap-2 py-1 border-b border-white/5 last:border-b-0"
                          >
                            <span className="flex items-center flex-wrap gap-x-1.5 gap-y-0.5 min-w-0">
                              <span className="font-mono-num text-[11px] text-[#a6957a] shrink-0">
                                #{rank}
                              </span>
                              <span className="text-[#f5ecd8] truncate">{r.name}</span>
                              <span
                                className={`inline-flex items-center rounded border px-1.5 py-0.2 text-[9.5px] font-medium ${roleChipClass}`}
                              >
                                {roleLabel}
                              </span>
                            </span>
                            <div className="flex items-center gap-2 font-mono-num shrink-0">
                              <span
                                title="Punti carte catturati nella mano"
                                className="text-[10.5px] text-[#a6957a]"
                              >
                                {r.cardPoints}p
                              </span>
                              <span
                                className={`min-w-[1.75rem] text-right font-semibold ${
                                  r.scoreDelta > 0
                                    ? 'text-[#6ee7b7]'
                                    : r.scoreDelta < 0
                                      ? 'text-[#f87171]'
                                      : 'text-[#a6957a]'
                                }`}
                              >
                                {formatBriscolaSignedScore(r.scoreDelta)}
                              </span>
                              <span className={`min-w-[2.25rem] text-right ${scoreColorClass}`}>
                                {formatBriscolaSignedScore(r.totalScoreAfter)}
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

BriscolaHistoryDrawer.displayName = 'BriscolaHistoryDrawer';
