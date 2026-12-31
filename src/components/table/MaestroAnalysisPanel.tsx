import React, { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { Sparkles, X } from 'lucide-react';
import {
  gradeFromAdherence,
  type MaestroAccentTone,
  type MaestroHandReviewSummary,
  type MaestroMoveGrade,
} from '../../games/maestroAnalysis';

export interface MaestroAnalysisPanelProps {
  open: boolean;
  review: MaestroHandReviewSummary | null;
  onToggle: () => void;
  testIdPrefix?: string;
}

const ACCENT_STYLES: Readonly<
  Record<MaestroAccentTone, { text: string; bar: string; badge: string }>
> = {
  emerald: {
    text: 'text-[#6ee7b7]',
    bar: 'bg-[#34d399]',
    badge: 'bg-[#0f291c] border-[#34d399]/50 text-[#6ee7b7]',
  },
  gold: {
    text: 'text-[#f5d078]',
    bar: 'bg-[#d4a74a]',
    badge: 'bg-[#271b0d] border-[#d4a74a]/55 text-[#f5d078]',
  },
  amber: {
    text: 'text-[#fcd34d]',
    bar: 'bg-[#fbbf24]',
    badge: 'bg-[#2a1f0a] border-[#fbbf24]/45 text-[#fcd34d]',
  },
  rose: {
    text: 'text-[#fca5a5]',
    bar: 'bg-[#f87171]',
    badge: 'bg-[#2a1212] border-[#f87171]/45 text-[#fca5a5]',
  },
};

const GRADE_BADGE_META: Readonly<
  Record<MaestroMoveGrade, { symbol: string; label: string; circleClass: string }>
> = {
  best: {
    symbol: '★',
    label: 'Ottima',
    circleClass: 'bg-[#10b981] text-[#071f17] border-[#6ee7b7]',
  },
  good: {
    symbol: '✓',
    label: 'Buona',
    circleClass: 'bg-[#059669] text-[#ecfdf5] border-[#6ee7b7]/80',
  },
  inaccuracy: {
    symbol: '?!',
    label: 'Imprecisione',
    circleClass: 'bg-[#eab308] text-[#1f1603] border-[#fde047]',
  },
  mistake: {
    symbol: '?',
    label: 'Errore',
    circleClass: 'bg-[#f97316] text-[#1f0c03] border-[#fdba74]',
  },
  blunder: {
    symbol: '??',
    label: 'Errore grave',
    circleClass: 'bg-[#ef4444] text-white border-[#fca5a5]',
  },
};

export const MaestroAnalysisPanel: React.FC<MaestroAnalysisPanelProps> = ({
  open,
  review,
  onToggle,
  testIdPrefix = 'maestro-analysis',
}) => {
  const accent = review ? ACCENT_STYLES[review.accentTone] : ACCENT_STYLES.gold;

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onToggle();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onToggle]);

  const modalContent =
    open && review ? (
      <div
        className="fixed inset-0 z-[65] flex items-center justify-center bg-black/75 backdrop-blur-[2px] p-4 animate-modal-backdrop"
        role="dialog"
        aria-modal="true"
        aria-label={`Analisi Maestro Mano ${review.handNumber}`}
        data-testid={`${testIdPrefix}-modal`}
        onClick={onToggle}
      >
        <div
          data-testid={`${testIdPrefix}-panel`}
          onClick={(e) => e.stopPropagation()}
          className="relative w-full max-w-md max-h-[88dvh] overflow-y-auto rounded-2xl bg-[#16100b] border border-[#d4a74a]/55 shadow-2xl p-4 sm:p-5 space-y-3 text-xs text-[#e6dac3] animate-modal-panel"
        >
          <div className="flex items-center justify-between gap-2 pb-1 border-b border-white/10">
            <div className="flex items-center gap-2 min-w-0">
              <Sparkles className="w-4 h-4 text-[#d4a74a] shrink-0" />
              <h3 className="font-display text-base font-bold text-[#f5d078] truncate">
                Analisi Maestro · Mano {review.handNumber}
              </h3>
            </div>
            <button
              type="button"
              aria-label="Chiudi Analisi Maestro"
              data-testid={`${testIdPrefix}-close-btn`}
              onClick={onToggle}
              className="p-1.5 rounded-lg border border-white/10 text-[#cbbba0] hover:text-white hover:bg-white/10 transition-colors cursor-pointer shrink-0"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {/* Rating Maestro + Precisione % hero */}
          <div className="rounded-xl bg-[#110c09] border border-white/10 px-3.5 py-3 space-y-2">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0 space-y-1">
                <div className="text-[10px] uppercase tracking-wider text-[#9e8d73] font-semibold">
                  Rating Maestro
                </div>
                <div className="flex items-center flex-wrap gap-1.5">
                  <span
                    className={`font-mono-num text-2xl font-bold leading-none ${accent.text}`}
                  >
                    {review.estimatedRating}
                  </span>
                  <span
                    className={`inline-flex items-center px-1.5 py-0.5 rounded border text-[10px] font-semibold leading-none ${accent.badge}`}
                  >
                    {review.tierLabel}
                  </span>
                </div>
              </div>
              <div className="text-right shrink-0 space-y-0.5">
                <div className="text-[10px] uppercase tracking-wider text-[#9e8d73] font-semibold">
                  Precisione
                </div>
                <div
                  className={`font-mono-num text-2xl font-bold leading-none ${accent.text}`}
                >
                  {review.accuracyPct}%
                </div>
                <div className="text-[10px] text-[#a6957a] whitespace-nowrap">
                  Aderenza best moves
                </div>
              </div>
            </div>
            <div className="w-full h-1.5 rounded-full bg-white/10 overflow-hidden">
              <div
                className={`h-full rounded-full transition-all ${accent.bar}`}
                style={{ width: `${Math.max(0, Math.min(100, review.accuracyPct))}%` }}
              />
            </div>
          </div>

          {/* Optional game-specific highlight tiles */}
          {review.highlights && review.highlights.length > 0 && (
            <div
              className={`grid gap-2 ${
                review.highlights.length > 1 ? 'grid-cols-1 sm:grid-cols-2' : 'grid-cols-1'
              }`}
            >
              {review.highlights.map((tile) => {
                const tileGradeMeta = tile.grade ? GRADE_BADGE_META[tile.grade] : null;
                return (
                  <div
                    key={tile.title}
                    className="rounded-xl bg-[#110c09] border border-white/10 px-3 py-2.5 flex items-center justify-between gap-2.5"
                  >
                    <div className="min-w-0 space-y-0.5">
                      <div className="text-[10px] uppercase tracking-wider text-[#9e8d73] font-semibold">
                        {tile.title}
                      </div>
                      <div className="font-semibold text-[#fdf8ec] flex items-center flex-wrap gap-1.5">
                        <span>{tile.value}</span>
                        {tile.badge && (
                          <span className="inline-flex items-center px-1.5 py-0.5 rounded bg-[#271b0d] border border-[#d4a74a]/50 text-[10px] font-bold text-[#f5d078]">
                            {tile.badge}
                          </span>
                        )}
                      </div>
                      {tile.subtext && (
                        <div className="text-[11px] text-[#a6957a]">{tile.subtext}</div>
                      )}
                    </div>
                    {tileGradeMeta && (
                      <span
                        title={tileGradeMeta.label}
                        aria-label={tileGradeMeta.label}
                        className={`inline-flex items-center justify-center w-7 h-7 rounded-full border text-[11px] font-mono-num font-extrabold shrink-0 shadow-sm ${tileGradeMeta.circleClass}`}
                      >
                        {tileGradeMeta.symbol}
                      </span>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {/* Key divergences from Maestro best moves */}
          {review.keyDivergences.length > 0 ? (
            <div className="space-y-1.5">
              <div className="text-[10px] uppercase tracking-wider text-[#9e8d73] font-semibold">
                Scostamenti dalle best moves
              </div>
              <div className="space-y-1.5">
                {review.keyDivergences.slice(0, 3).map((div, idx) => {
                  const grade = div.grade ?? gradeFromAdherence(div.adherence, div.matched);
                  const gradeMeta = GRADE_BADGE_META[grade];
                  return (
                    <div
                      key={`${div.label}-${idx}`}
                      className="rounded-lg bg-[#110c09] border border-white/8 px-3 py-2 flex items-center justify-between gap-2 text-[11px]"
                    >
                      <div className="flex items-center gap-2 min-w-0 shrink-0">
                        <span
                          title={gradeMeta.label}
                          aria-label={gradeMeta.label}
                          className={`inline-flex items-center justify-center w-6 h-6 rounded-full border text-[10px] font-mono-num font-extrabold shrink-0 ${gradeMeta.circleClass}`}
                        >
                          {gradeMeta.symbol}
                        </span>
                        <span className="font-semibold text-[#f5d078] whitespace-nowrap">
                          {div.label}
                        </span>
                      </div>
                      <span className="text-[#cbbba0] flex flex-wrap items-center justify-end gap-x-2 gap-y-0.5 text-right">
                        <span className="text-[#fdf8ec] font-medium">{div.userAction}</span>
                        <span
                          title="Consigliata da Maestro"
                          className="inline-flex items-center gap-1 text-[#6ee7b7] font-semibold"
                        >
                          <span className="inline-flex items-center justify-center w-4 h-4 rounded-full bg-[#10b981] text-[#071f17] text-[9px] font-extrabold leading-none">
                            ★
                          </span>
                          <span>{div.maestroAction}</span>
                        </span>
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          ) : (
            <div className="rounded-lg bg-[#0f2419] border border-[#34d399]/35 px-3 py-2 text-[11px] font-medium text-[#6ee7b7] flex items-center gap-2">
              <span
                aria-hidden="true"
                className="inline-flex items-center justify-center w-5 h-5 rounded-full border bg-[#10b981] text-[#071f17] border-[#6ee7b7] text-[10px] font-extrabold shrink-0"
              >
                ★
              </span>
              <span>100% · Tutte le scelte in linea con Maestro</span>
            </div>
          )}

          <div className="flex items-center justify-center gap-2 rounded-lg bg-[#110c09] border border-white/8 px-3 py-2 text-[11px] text-[#cbbba0]">
            <span
              aria-hidden="true"
              className="inline-flex items-center justify-center w-5 h-5 rounded-full border bg-[#10b981] text-[#071f17] border-[#6ee7b7] text-[10px] font-extrabold shrink-0"
            >
              ★
            </span>
            <span className="font-mono-num font-bold text-[#fdf8ec]">
              {review.bestMovesCount}/{review.totalDecisionsCount}
            </span>
            <span>best moves</span>
          </div>

          <button
            type="button"
            onClick={onToggle}
            className="w-full py-2.5 rounded-lg bg-[#d4a74a] hover:bg-[#e5b95f] text-[#140e09] text-xs font-bold transition-colors cursor-pointer"
          >
            Chiudi
          </button>
        </div>
      </div>
    ) : null;

  return (
    <>
      <button
        type="button"
        data-testid={`${testIdPrefix}-btn`}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={onToggle}
        className="w-full py-2.5 px-3.5 rounded-lg bg-[#22180e] border border-[#d4a74a]/55 text-[#f5d078] hover:bg-[#2f2114] hover:border-[#f5d078]/85 text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors cursor-pointer touch-manipulation"
      >
        <Sparkles className="w-3.5 h-3.5 shrink-0 text-[#d4a74a]" />
        <span>Analisi Maestro</span>
      </button>

      {modalContent &&
        (typeof document !== 'undefined' ? createPortal(modalContent, document.body) : modalContent)}
    </>
  );
};
