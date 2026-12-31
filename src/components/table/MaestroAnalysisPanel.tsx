import React from 'react';
import { ChevronDown, ChevronUp, Sparkles } from 'lucide-react';
import type { MaestroAccentTone, MaestroHandReviewSummary } from '../../games/maestroAnalysis';

export interface MaestroAnalysisPanelProps {
  open: boolean;
  review: MaestroHandReviewSummary | null;
  onToggle: () => void;
  testIdPrefix?: string;
}

const ACCENT_STYLES: Readonly<
  Record<
    MaestroAccentTone,
    { text: string; bar: string; badge: string }
  >
> = {
  emerald: {
    text: 'text-[#6ee7b7]',
    bar: 'bg-[#34d399]',
    badge: 'bg-[#0f291c] border-[#34d399]/50 text-[#6ee7b7]',
  },
  gold: {
    text: 'text-[#f5d078]',
    bar: 'bg-[#f5d078]',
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

export const MaestroAnalysisPanel: React.FC<MaestroAnalysisPanelProps> = ({
  open,
  review,
  onToggle,
  testIdPrefix = 'maestro-analysis',
}) => {
  const accent = review ? ACCENT_STYLES[review.accentTone] : ACCENT_STYLES.gold;

  return (
    <div className="space-y-2">
      <button
        type="button"
        data-testid={`${testIdPrefix}-btn`}
        aria-expanded={open}
        onClick={onToggle}
        className="w-full py-2.5 px-3.5 rounded-lg bg-[#140e0a] border border-[#d4a74a]/45 text-[#f5d078] hover:bg-[#231910] hover:border-[#f5d078]/75 text-xs font-semibold flex items-center justify-between gap-2 transition-colors cursor-pointer touch-manipulation"
      >
        <span className="inline-flex items-center gap-1.5">
          <Sparkles className="w-3.5 h-3.5 shrink-0" />
          <span>Analisi Maestro</span>
        </span>
        {open ? (
          <ChevronUp className="w-4 h-4 shrink-0" />
        ) : (
          <ChevronDown className="w-4 h-4 shrink-0" />
        )}
      </button>

      {open && review && (
        <div
          data-testid={`${testIdPrefix}-panel`}
          className="rounded-lg bg-[#120d09] border border-[#d4a74a]/35 px-3.5 py-3 text-xs space-y-2.5 text-[#e6dac3]"
        >
          {/* Chess.com-style Rating Maestro + Precisione % hero */}
          <div className="rounded-md bg-[#19120d] border border-white/10 px-3 py-2.5 space-y-2">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0 space-y-1">
                <div className="text-[10px] uppercase tracking-wider text-[#9e8d73] font-semibold">
                  Rating Maestro
                </div>
                <div className="flex items-center flex-wrap gap-1.5">
                  <span
                    className={`font-mono-num text-xl sm:text-2xl font-bold leading-none ${accent.text}`}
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
                  className={`font-mono-num text-xl sm:text-2xl font-bold leading-none ${accent.text}`}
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

          {/* Optional game-specific highlight tiles (e.g. Dichiarazione / Asta / Carta consigliata) */}
          {review.highlights && review.highlights.length > 0 && (
            <div
              className={`grid gap-2 ${
                review.highlights.length > 1 ? 'grid-cols-1 sm:grid-cols-2' : 'grid-cols-1'
              }`}
            >
              {review.highlights.map((tile) => (
                <div
                  key={tile.title}
                  className="rounded-md bg-[#19120d] border border-white/10 px-2.5 py-2 space-y-0.5"
                >
                  <div className="text-[10px] uppercase tracking-wider text-[#9e8d73] font-semibold">
                    {tile.title}
                  </div>
                  <div className="font-semibold text-[#fdf8ec] flex items-center flex-wrap gap-1.5">
                    <span>{tile.value}</span>
                    {tile.badge && (
                      <span className="inline-flex items-center px-1.5 py-0.2 rounded bg-[#271b0d] border border-[#d4a74a]/50 text-[10px] font-bold text-[#f5d078]">
                        {tile.badge}
                      </span>
                    )}
                  </div>
                  {tile.subtext && (
                    <div className="text-[11px] text-[#a6957a]">{tile.subtext}</div>
                  )}
                </div>
              ))}
            </div>
          )}

          {/* Key divergences from Maestro best moves */}
          {review.keyDivergences.length > 0 ? (
            <div className="space-y-1">
              <div className="text-[10px] uppercase tracking-wider text-[#9e8d73] font-semibold">
                Scostamenti dalle best moves
              </div>
              <div className="space-y-1">
                {review.keyDivergences.slice(0, 3).map((div, idx) => (
                  <div
                    key={`${div.label}-${idx}`}
                    className="rounded-md bg-[#19120d] border border-white/8 px-2.5 py-1.5 flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 text-[11px]"
                  >
                    <span className="font-semibold text-[#f5d078] shrink-0">{div.label}</span>
                    <span className="text-[#cbbba0] flex flex-wrap items-center gap-x-2 gap-y-0.5">
                      <span>
                        Tu: <span className="text-[#fdf8ec] font-medium">{div.userAction}</span>
                      </span>
                      <span className="text-[#6ee7b7]">
                        Maestro: <span className="font-semibold">{div.maestroAction}</span>
                      </span>
                    </span>
                  </div>
                ))}
              </div>
            </div>
          ) : (
            <div className="rounded-md bg-[#0f2419] border border-[#34d399]/35 px-2.5 py-1.5 text-[11px] font-medium text-[#6ee7b7]">
              100% in linea con le best moves di Maestro in questa mano!
            </div>
          )}

          <p className="text-[11px] text-[#cbbba0] leading-relaxed">{review.verdictSummary}</p>
        </div>
      )}
    </div>
  );
};
