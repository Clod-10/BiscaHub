import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  History,
  Sparkles,
  Trash2,
} from 'lucide-react';
import type { GameType } from '../games/gameTypes';
import type { MaestroAccentTone } from '../games/maestroAnalysis';
import {
  MOVE_CLASSIFICATION_META,
  MOVE_CLASSIFICATION_ORDER,
  type MatchReviewReport,
  type MoveClassification,
  type ReviewedMove,
} from '../games/matchReview';
import { evaluateMatchReviewAsync } from '../games/matchReviewEvaluator';
import {
  cacheMatchReviewReport,
  deleteSavedMatchReview,
  loadSavedMatchReviews,
  type SavedMatchReviewEntry,
} from '../services/matchReviewStorage';
import { PirateCard } from './PirateCard';
import { PirateCompassIcon } from './PirateCompassIcon';

export interface MatchReviewScreenProps {
  initialMode: 'archive' | 'match';
  initialMatchId?: string;
  returnLabel: string;
  onExit: () => void;
  onArchiveChanged?: (count: number) => void;
}

const GAME_LABELS: Readonly<Record<GameType, string>> = {
  bisca: 'Bisca',
  tressette_perdere: 'Tressette a perdere',
  briscola_chiamata: 'Briscola a 5',
};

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

function formatPlayedDate(ts: number): string {
  try {
    return new Intl.DateTimeFormat('it-IT', {
      day: '2-digit',
      month: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(ts));
  } catch {
    return '';
  }
}

function formatEvalSigned(val: number): string {
  return val > 0 ? `+${val}` : String(val);
}

interface EvaluationChartProps {
  moves: readonly ReviewedMove[];
  activeIndex: number;
  onSelectMove: (index: number) => void;
}

const EvaluationChart: React.FC<EvaluationChartProps> = ({
  moves,
  activeIndex,
  onSelectMove,
}) => {
  const width = 600;
  const height = 104;
  const padX = 12;
  const padY = 12;
  const innerW = width - padX * 2;
  const innerH = height - padY * 2;
  const midY = padY + innerH / 2;

  const points = useMemo(() => {
    const n = moves.length;
    return moves.map((m, idx) => {
      const x = n <= 1 ? padX + innerW / 2 : padX + (idx / (n - 1)) * innerW;
      const y = midY - (m.evalAfter / 100) * (innerH / 2);
      return { x, y, move: m };
    });
  }, [moves, innerW, innerH, midY]);

  const handDividers = useMemo(() => {
    const out: number[] = [];
    for (let i = 1; i < points.length; i++) {
      if (points[i].move.handNumber !== points[i - 1].move.handNumber) {
        out.push((points[i].x + points[i - 1].x) / 2);
      }
    }
    return out;
  }, [points]);

  if (points.length === 0) return null;

  const linePath = points
    .map((p, idx) => `${idx === 0 ? 'M' : 'L'}${p.x.toFixed(1)},${p.y.toFixed(1)}`)
    .join(' ');
  const areaPath = `${linePath} L${points[points.length - 1].x.toFixed(1)},${midY.toFixed(1)} L${points[0].x.toFixed(1)},${midY.toFixed(1)} Z`;
  const activePt = points[Math.min(activeIndex, points.length - 1)];

  return (
    <div className="rounded-lg bg-[#110c09] border border-white/10 p-2 sm:p-3">
      <div className="flex items-center justify-between text-[10px] uppercase tracking-wider text-[#9e8d73] font-semibold mb-1.5 px-1">
        <span>Andamento valutazione</span>
        <span className="font-mono-num text-[#cbbba0]">
          {formatEvalSigned(activePt.move.evalAfter)} · Mano {activePt.move.handNumber}
        </span>
      </div>
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="w-full h-[84px] sm:h-[98px] block select-none"
        role="img"
        aria-label="Grafico valutazione partita"
      >
        <defs>
          <clipPath id="review-eval-above">
            <rect x="0" y="0" width={width} height={midY} />
          </clipPath>
          <clipPath id="review-eval-below">
            <rect x="0" y={midY} width={width} height={height - midY} />
          </clipPath>
        </defs>

        {handDividers.map((dx, i) => (
          <line
            key={`hd-${i}`}
            x1={dx}
            y1={padY}
            x2={dx}
            y2={height - padY}
            stroke="rgba(255,255,255,0.08)"
            strokeWidth="1"
          />
        ))}

        <line
          x1={padX}
          y1={midY}
          x2={width - padX}
          y2={midY}
          stroke="rgba(212,167,74,0.35)"
          strokeDasharray="4 4"
          strokeWidth="1"
        />

        <path d={areaPath} fill="rgba(52,211,153,0.22)" clipPath="url(#review-eval-above)" />
        <path d={areaPath} fill="rgba(248,113,113,0.22)" clipPath="url(#review-eval-below)" />
        <path d={linePath} fill="none" stroke="#e7c97f" strokeWidth="2" strokeLinejoin="round" />

        {points.map((p, idx) => {
          const isError =
            p.move.classification === 'mistake' || p.move.classification === 'blunder';
          const isActive = idx === activeIndex;
          return (
            <g
              key={p.move.index}
              onClick={() => onSelectMove(idx)}
              className="cursor-pointer"
            >
              <rect
                x={p.x - Math.max(8, innerW / Math.max(1, points.length * 2))}
                y={0}
                width={Math.max(16, innerW / Math.max(1, points.length))}
                height={height}
                fill="transparent"
              />
              {isError && (
                <circle
                  cx={p.x}
                  cy={p.y}
                  r={isActive ? 5.5 : 3.6}
                  fill={MOVE_CLASSIFICATION_META[p.move.classification].dotColor}
                  stroke="#0f0b08"
                  strokeWidth="1.2"
                />
              )}
              {isActive && (
                <>
                  <line
                    x1={p.x}
                    y1={padY - 2}
                    x2={p.x}
                    y2={height - padY + 2}
                    stroke="#f5d078"
                    strokeWidth="1.4"
                    opacity="0.7"
                  />
                  <circle
                    cx={p.x}
                    cy={p.y}
                    r={5.5}
                    fill="#f5d078"
                    stroke="#0f0b08"
                    strokeWidth="2"
                  />
                </>
              )}
            </g>
          );
        })}
      </svg>
    </div>
  );
};

export const MatchReviewScreen: React.FC<MatchReviewScreenProps> = ({
  initialMode,
  initialMatchId,
  returnLabel,
  onExit,
  onArchiveChanged,
}) => {
  const [entries, setEntries] = useState<SavedMatchReviewEntry[]>(() =>
    loadSavedMatchReviews()
  );
  const [view, setView] = useState<'archive' | 'match'>(() =>
    initialMode === 'match' && initialMatchId ? 'match' : 'archive'
  );
  const [selectedMatchId, setSelectedMatchId] = useState<string | null>(
    initialMode === 'match' ? (initialMatchId ?? null) : null
  );
  const [activeReport, setActiveReport] = useState<MatchReviewReport | null>(null);
  const [analyzing, setAnalyzing] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number; handNumber: number }>({
    done: 0,
    total: 0,
    handNumber: 1,
  });
  const [activeMoveIdx, setActiveMoveIdx] = useState(0);
  const [analysisError, setAnalysisError] = useState<string | null>(null);

  const cancelRef = useRef(false);
  const [openedFromArchive, setOpenedFromArchive] = useState(initialMode === 'archive');
  const openedDirectlyFromMatch = initialMode === 'match' && Boolean(initialMatchId);

  const selectedEntry = useMemo(
    () => (selectedMatchId ? entries.find((e) => e.id === selectedMatchId) ?? null : null),
    [entries, selectedMatchId]
  );

  // Kick off async client-side review whenever a match without a cached report is selected
  useEffect(() => {
    if (view !== 'match' || !selectedMatchId) return;
    const entry = loadSavedMatchReviews().find((e) => e.id === selectedMatchId) ?? null;
    if (!entry) {
      setAnalysisError('Partita non trovata nell’archivio locale.');
      setAnalyzing(false);
      setActiveReport(null);
      return;
    }

    if (entry.report) {
      setAnalysisError(null);
      setAnalyzing(false);
      setActiveReport(entry.report);
      setActiveMoveIdx(0);
      return;
    }

    if (!entry.rawMatch) {
      setAnalysisError('Dati di analisi non disponibili per questa partita.');
      setAnalyzing(false);
      setActiveReport(null);
      return;
    }

    cancelRef.current = false;
    setAnalysisError(null);
    setActiveReport(null);
    setAnalyzing(true);
    setProgress({
      done: 0,
      total: entry.rawMatch.decisions.length,
      handNumber: entry.rawMatch.decisions[0]?.handNumber ?? 1,
    });

    void evaluateMatchReviewAsync(entry.rawMatch, {
      isCancelled: () => cancelRef.current,
      onProgress: (done, total, handNumber) => {
        if (!cancelRef.current) {
          setProgress({ done, total, handNumber });
        }
      },
    })
      .then((report) => {
        if (cancelRef.current || !report) return;
        cacheMatchReviewReport(entry.id, report);
        const refreshed = loadSavedMatchReviews();
        setEntries(refreshed);
        onArchiveChanged?.(refreshed.length);
        setActiveReport(report);
        setActiveMoveIdx(0);
        setAnalyzing(false);
      })
      .catch(() => {
        if (cancelRef.current) return;
        setAnalysisError('Impossibile completare l’analisi di questa partita.');
        setAnalyzing(false);
      });

    return () => {
      cancelRef.current = true;
    };
  }, [view, selectedMatchId, onArchiveChanged]);

  // Keyboard navigation in replay view
  useEffect(() => {
    if (view !== 'match' || !activeReport || analyzing) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        setActiveMoveIdx((i) => Math.max(0, i - 1));
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        setActiveMoveIdx((i) => Math.min(activeReport.moves.length - 1, i + 1));
      } else if (e.key === 'Home') {
        e.preventDefault();
        setActiveMoveIdx(0);
      } else if (e.key === 'End') {
        e.preventDefault();
        setActiveMoveIdx(Math.max(0, activeReport.moves.length - 1));
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [view, activeReport, analyzing]);

  const handleOpenMatch = (matchId: string) => {
    setOpenedFromArchive(true);
    setSelectedMatchId(matchId);
    setView('match');
  };

  const handleDeleteEntry = (matchId: string) => {
    const next = deleteSavedMatchReview(matchId);
    setEntries(next);
    onArchiveChanged?.(next.length);
    if (selectedMatchId === matchId) {
      setSelectedMatchId(null);
      setActiveReport(null);
      setView('archive');
    }
  };

  const handleBackButton = () => {
    if (view === 'match' && openedFromArchive) {
      cancelRef.current = true;
      setAnalyzing(false);
      setView('archive');
      return;
    }
    cancelRef.current = true;
    onExit();
  };

  const backLabel = view === 'match' && openedFromArchive ? 'Archivio' : returnLabel;

  const groupedMoves = useMemo(() => {
    if (!activeReport) return [];
    const groups = new Map<number, ReviewedMove[]>();
    for (const m of activeReport.moves) {
      const arr = groups.get(m.handNumber);
      if (arr) arr.push(m);
      else groups.set(m.handNumber, [m]);
    }
    return activeReport.hands.map((hand) => ({
      hand,
      moves: groups.get(hand.handNumber) ?? [],
    }));
  }, [activeReport]);

  const activeMove =
    activeReport && activeReport.moves.length > 0
      ? activeReport.moves[Math.min(activeMoveIdx, activeReport.moves.length - 1)]
      : null;

  const evalBarPct = activeMove ? Math.max(5, Math.min(95, 50 + activeMove.evalAfter * 0.45)) : 50;
  const accent = activeReport ? ACCENT_STYLES[activeReport.accentTone] : ACCENT_STYLES.gold;

  return (
    <div
      data-testid="match-review-screen"
      className="fixed inset-0 z-[70] overflow-y-auto bg-[#0f0b08] text-[#f5ecd8] flex flex-col"
    >
      {/* Sticky header */}
      <header className="sticky top-0 z-30 border-b border-[#d4a74a]/25 bg-[#120d09]/95 backdrop-blur-md">
        <div className="max-w-6xl mx-auto px-3 sm:px-6 h-14 flex items-center justify-between gap-2">
          <button
            type="button"
            data-testid="match-review-back-btn"
            onClick={handleBackButton}
            className="inline-flex items-center gap-1.5 px-2.5 sm:px-3 py-1.5 rounded-lg border border-white/15 bg-[#19120d] text-xs font-semibold text-[#e6dac3] hover:text-white hover:border-[#d4a74a]/50 transition-colors cursor-pointer shrink-0 whitespace-nowrap"
          >
            <ArrowLeft className="w-3.5 h-3.5 shrink-0" />
            <span>{backLabel}</span>
          </button>

          <div className="min-w-0 flex-1 text-center">
            <div className="font-display text-sm sm:text-base font-bold text-[#f5d078] truncate">
              {view === 'archive'
                ? 'Revisione Partite'
                : selectedEntry
                  ? GAME_LABELS[selectedEntry.meta.gameType]
                  : 'Revisione Partita'}
            </div>
            {view === 'match' && selectedEntry && (
              <div className="text-[10px] uppercase tracking-wider text-[#9e8d73] truncate">
                {selectedEntry.meta.isOnline ? 'Online' : 'Offline'} ·{' '}
                {selectedEntry.meta.humanResultLabel}
              </div>
            )}
          </div>

          <div className="shrink-0 flex items-center justify-end min-w-[74px] sm:min-w-[96px]">
            {view === 'match' && openedDirectlyFromMatch && entries.length > 1 ? (
              <button
                type="button"
                onClick={() => {
                  cancelRef.current = true;
                  setAnalyzing(false);
                  setView('archive');
                }}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-[#d4a74a]/40 bg-[#1c140e] text-xs font-semibold text-[#f5d078] hover:bg-[#2a1d13] transition-colors cursor-pointer whitespace-nowrap"
              >
                <History className="w-3.5 h-3.5 shrink-0" />
                <span className="hidden sm:inline">Archivio</span>
              </button>
            ) : (
              <span className="inline-flex items-center gap-1 text-[10px] font-mono-num uppercase tracking-wider text-[#9e8d73]">
                <Sparkles className="w-3 h-3 text-[#d4a74a]" />
                <span className="hidden sm:inline">Maestro</span>
              </span>
            )}
          </div>
        </div>
      </header>

      {/* Main body */}
      <main className="flex-1 max-w-6xl w-full mx-auto px-3 sm:px-6 py-4 sm:py-6">
        {view === 'archive' && (
          <div className="max-w-3xl mx-auto space-y-4">
            <div className="flex items-end justify-between gap-2">
              <div>
                <h1 className="font-display text-xl sm:text-2xl font-bold text-[#fdf8ec]">
                  Ultime Partite Salvate
                </h1>
                <p className="text-xs text-[#9e8d73] mt-0.5">
                  Fino a 5 partite salvate in locale sul dispositivo · Analisi 100% offline con Maestro
                </p>
              </div>
              <span className="font-mono-num text-xs text-[#d4a74a] shrink-0">
                {entries.length}/5
              </span>
            </div>

            {entries.length === 0 ? (
              <div className="rounded-xl bg-[#16100b] border border-white/10 p-8 text-center space-y-2.5">
                <Sparkles className="w-8 h-8 text-[#d4a74a]/70 mx-auto" />
                <div className="font-display text-base font-semibold text-[#f5ecd8]">
                  Nessuna partita da revisionare
                </div>
                <p className="text-xs text-[#9e8d73] max-w-sm mx-auto leading-relaxed">
                  Completa una partita di Bisca, Tressette a perdere o Briscola a 5 (online o
                  offline): verrà salvata automaticamente qui per rivederla mossa per mossa.
                </p>
              </div>
            ) : (
              <div className="space-y-2.5">
                {entries.map((entry) => {
                  const hasReport = Boolean(entry.report);
                  const entryAccent = entry.report
                    ? ACCENT_STYLES[entry.report.accentTone]
                    : null;
                  return (
                    <div
                      key={entry.id}
                      data-testid={`review-archive-item-${entry.id}`}
                      className="rounded-xl bg-[#16100b] border border-[#d4a74a]/25 hover:border-[#d4a74a]/55 transition-colors p-3.5 sm:p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                    >
                      <div className="min-w-0 space-y-1.5">
                        <div className="flex items-center flex-wrap gap-1.5">
                          <span className="font-display text-sm sm:text-base font-bold text-[#fdf8ec]">
                            {GAME_LABELS[entry.meta.gameType]}
                          </span>
                          <span
                            className={`px-1.5 py-0.5 rounded border text-[10px] font-semibold uppercase tracking-wider ${
                              entry.meta.isOnline
                                ? 'bg-[#0f2520] border-[#34d399]/40 text-[#6ee7b7]'
                                : 'bg-[#201811] border-[#d4a74a]/35 text-[#e7c97f]'
                            }`}
                          >
                            {entry.meta.isOnline ? 'Online' : 'Offline'}
                          </span>
                          <span className="text-[11px] text-[#9e8d73] font-mono-num">
                            {formatPlayedDate(entry.meta.playedAt)}
                          </span>
                        </div>
                        <div className="flex items-center flex-wrap gap-x-2.5 gap-y-1 text-xs text-[#cbbba0]">
                          <span
                            className={`font-semibold ${
                              entry.meta.humanWon ? 'text-[#6ee7b7]' : 'text-[#f5d078]'
                            }`}
                          >
                            {entry.meta.humanResultLabel}
                          </span>
                          <span className="text-[#6f604c]">·</span>
                          <span>{entry.meta.totalHands} mani</span>
                          <span className="text-[#6f604c]">·</span>
                          <span>{entry.meta.totalDecisions} decisioni</span>
                        </div>
                        {hasReport && entry.report && entryAccent && (
                          <div className="flex items-center flex-wrap gap-2 pt-0.5">
                            <span
                              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded border text-[11px] font-mono-num font-bold ${entryAccent.badge}`}
                            >
                              Rating {entry.report.estimatedRating}
                            </span>
                            <span className={`text-[11px] font-mono-num font-semibold ${entryAccent.text}`}>
                              {entry.report.accuracyPct}% precisione
                            </span>
                          </div>
                        )}
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={() => handleOpenMatch(entry.id)}
                          className="flex-1 sm:flex-initial inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg bg-[#d4a74a] text-[#140e09] text-xs font-bold hover:bg-[#e5b95f] transition-colors cursor-pointer whitespace-nowrap"
                        >
                          <Sparkles className="w-3.5 h-3.5" />
                          {hasReport ? 'Riapri' : 'Revisiona'}
                        </button>
                        <button
                          type="button"
                          aria-label="Elimina revisione partita"
                          onClick={() => handleDeleteEntry(entry.id)}
                          className="p-2 rounded-lg border border-white/12 text-[#9e8d73] hover:text-[#fca5a5] hover:border-[#f87171]/40 hover:bg-[#2a1212] transition-colors cursor-pointer"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {view === 'match' && analyzing && (
          <div
            data-testid="match-review-loading"
            className="min-h-[60dvh] flex flex-col items-center justify-center text-center px-4"
          >
            <div className="w-full max-w-sm rounded-2xl bg-[#16100b] border border-[#d4a74a]/40 p-6 sm:p-8 space-y-5 shadow-2xl">
              <div className="relative w-16 h-16 mx-auto flex items-center justify-center">
                <div className="absolute inset-0 rounded-full bg-[#d4a74a]/15 blur-xl" />
                <PirateCompassIcon className="relative w-14 h-14 animate-spin text-[#f5d078]" />
              </div>
              <div className="space-y-1.5">
                <h2 className="font-display text-lg sm:text-xl font-bold text-[#fdf8ec]">
                  Analisi Maestro in corso...
                </h2>
                <p className="text-xs font-mono-num text-[#cbbba0]">
                  Decisione {progress.done} / {progress.total} · Mano {progress.handNumber}
                </p>
              </div>
              <div className="w-full h-2 rounded-full bg-white/10 overflow-hidden">
                <div
                  className="h-full rounded-full bg-gradient-to-r from-[#d4a74a] to-[#34d399] transition-all duration-150"
                  style={{
                    width: `${
                      progress.total > 0
                        ? Math.max(4, Math.round((progress.done / progress.total) * 100))
                        : 8
                    }%`,
                  }}
                />
              </div>
              <button
                type="button"
                onClick={handleBackButton}
                className="inline-flex items-center justify-center px-4 py-2 rounded-lg border border-white/15 text-xs font-semibold text-[#cbbba0] hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
              >
                Annulla
              </button>
            </div>
          </div>
        )}

        {view === 'match' && !analyzing && analysisError && (
          <div className="max-w-md mx-auto rounded-xl bg-[#2a1212] border border-[#f87171]/45 p-5 text-center space-y-3">
            <div className="text-sm font-semibold text-[#fca5a5]">{analysisError}</div>
            <button
              type="button"
              onClick={handleBackButton}
              className="px-4 py-2 rounded-lg bg-[#d4a74a] text-[#140e09] text-xs font-bold hover:bg-[#e5b95f] cursor-pointer"
            >
              {backLabel}
            </button>
          </div>
        )}

        {view === 'match' && !analyzing && activeReport && activeMove && (
          <div className="space-y-4 sm:space-y-5">
            {/* Hero summary */}
            <section className="rounded-xl bg-[#16100b] border border-[#d4a74a]/35 p-3.5 sm:p-4 space-y-3.5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="space-y-1 min-w-0">
                  <div className="text-[10px] uppercase tracking-wider text-[#9e8d73] font-semibold">
                    Rating Maestro
                  </div>
                  <div className="flex items-center flex-wrap gap-2">
                    <span
                      data-testid="review-estimated-rating"
                      className={`font-mono-num text-2xl sm:text-3xl font-bold leading-none ${accent.text}`}
                    >
                      {activeReport.estimatedRating}
                    </span>
                    <span
                      className={`inline-flex items-center px-2 py-0.5 rounded border text-[11px] font-semibold leading-none ${accent.badge}`}
                    >
                      {activeReport.tierLabel}
                    </span>
                  </div>
                </div>

                <div className="text-right shrink-0 space-y-0.5">
                  <div className="text-[10px] uppercase tracking-wider text-[#9e8d73] font-semibold">
                    Precisione
                  </div>
                  <div
                    data-testid="review-accuracy-pct"
                    className={`font-mono-num text-2xl sm:text-3xl font-bold leading-none ${accent.text}`}
                  >
                    {activeReport.accuracyPct}%
                  </div>
                  <div className="text-[10px] text-[#a6957a]">
                    {activeReport.moves.length} decisioni
                  </div>
                </div>
              </div>

              <div className="w-full h-1.5 rounded-full bg-white/10 overflow-hidden">
                <div
                  className={`h-full rounded-full transition-all ${accent.bar}`}
                  style={{ width: `${activeReport.accuracyPct}%` }}
                />
              </div>

              {/* 5 classification pills */}
              <div className="grid grid-cols-5 gap-1.5">
                {MOVE_CLASSIFICATION_ORDER.map((cls: MoveClassification) => {
                  const meta = MOVE_CLASSIFICATION_META[cls];
                  const count = activeReport.counts[cls];
                  return (
                    <div
                      key={cls}
                      className={`rounded-lg border px-1 py-1.5 text-center ${meta.bgClass} ${meta.borderClass}`}
                    >
                      <div className={`text-sm sm:text-base font-bold font-mono-num leading-none ${meta.textClass}`}>
                        {count}
                      </div>
                      <div className={`text-[9px] sm:text-[10px] font-semibold mt-1 leading-tight truncate ${meta.textClass}`}>
                        {meta.symbol} {meta.pluralLabel}
                      </div>
                    </div>
                  );
                })}
              </div>

              <EvaluationChart
                moves={activeReport.moves}
                activeIndex={activeMoveIdx}
                onSelectMove={setActiveMoveIdx}
              />
            </section>

            {/* Replay grid */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
              {/* Left: Mini-table + Eval bar + Banner + Controls */}
              <section className="lg:col-span-7 space-y-3">
                {/* Mobile horizontal eval bar */}
                <div className="lg:hidden flex items-center gap-2">
                  <span className="text-[10px] font-mono-num font-bold text-[#f5d078] w-9 shrink-0">
                    {formatEvalSigned(activeMove.evalAfter)}
                  </span>
                  <div className="flex-1 h-2.5 rounded-full bg-[#3a1616] border border-white/10 overflow-hidden">
                    <div
                      className="h-full bg-gradient-to-r from-[#22a06b] to-[#6ee7b7] transition-all duration-300"
                      style={{ width: `${evalBarPct}%` }}
                    />
                  </div>
                </div>

                <div className="flex items-stretch gap-2.5">
                  {/* Desktop vertical eval bar */}
                  <div className="hidden lg:flex flex-col items-center gap-1.5 w-8 shrink-0">
                    <span className="text-[10px] font-mono-num font-bold text-[#f5d078]">
                      {formatEvalSigned(activeMove.evalAfter)}
                    </span>
                    <div className="relative flex-1 w-4 rounded-full bg-[#3a1616] border border-white/15 overflow-hidden">
                      <div
                        className="absolute bottom-0 inset-x-0 bg-gradient-to-t from-[#1f8b5d] to-[#6ee7b7] transition-all duration-300"
                        style={{ height: `${evalBarPct}%` }}
                      />
                      <div className="absolute inset-x-0 top-1/2 h-[1px] bg-[#d4a74a]/60" />
                    </div>
                  </div>

                  {/* Felt mini-table */}
                  <div
                    className="flex-1 min-w-0 rounded-2xl border border-[#d4a74a]/45 p-3 sm:p-4 space-y-3 shadow-2xl"
                    style={{
                      background:
                        'radial-gradient(circle at 50% 42%, #13472e 0%, #0d2b1d 60%, #091b12 100%)',
                    }}
                  >
                    {/* Context header */}
                    <div className="flex flex-wrap items-center justify-between gap-1.5">
                      <span className="inline-flex items-center px-2 py-0.5 rounded-md bg-black/45 border border-[#d4a74a]/40 text-[11px] font-bold text-[#f5d078]">
                        Mano {activeMove.handNumber} · {activeMove.stepLabel}
                      </span>
                      <div className="flex flex-wrap items-center gap-1">
                        {activeMove.snapshot.contextBadges.map((b, i) => (
                          <span
                            key={`ctx-${i}`}
                            className="px-2 py-0.5 rounded-md bg-black/35 border border-white/12 text-[10px] font-semibold text-[#e6dac3]"
                          >
                            {b}
                          </span>
                        ))}
                      </div>
                    </div>

                    {/* Opponents strip */}
                    <div className="flex flex-wrap justify-center gap-1.5 sm:gap-2">
                      {activeMove.snapshot.players
                        .filter((p) => p.id !== activeMove.snapshot.humanId)
                        .map((p) => {
                          const visCard = activeMove.snapshot.opponentVisibleCards?.[p.id];
                          return (
                            <div
                              key={p.id}
                              className="flex flex-col items-center gap-1 rounded-lg bg-black/40 border border-white/12 px-2 py-1 min-w-[68px] max-w-[104px]"
                            >
                              {visCard && (
                                <PirateCard suit={visCard.suit} rank={visCard.rank} size="xs" />
                              )}
                              <div className="flex items-center gap-1 max-w-full">
                                {p.roleTag && (
                                  <span className="px-1 rounded bg-[#d4a74a]/25 border border-[#d4a74a]/50 text-[9px] font-bold text-[#f5d078] shrink-0">
                                    {p.roleTag}
                                  </span>
                                )}
                                <span className="text-[10px] font-semibold text-[#fdf8ec] truncate">
                                  {p.name}
                                </span>
                              </div>
                              <div className="text-[9px] font-mono-num text-[#cbbba0] whitespace-nowrap">
                                {p.scoreLabel}
                                {p.subLabel ? ` · ${p.subLabel}` : ''}
                              </div>
                            </div>
                          );
                        })}
                    </div>

                    {/* Center trick / decision stage */}
                    <div className="min-h-[96px] sm:min-h-[116px] rounded-xl bg-black/25 border border-white/10 p-2.5 flex flex-col items-center justify-center gap-2">
                      {activeMove.snapshot.calledCardPreview ? (
                        <div className="flex items-center justify-center gap-4 sm:gap-6">
                          <div className="flex flex-col items-center gap-1">
                            <span className="text-[10px] font-semibold uppercase tracking-wider text-[#e6dac3]">
                              Tu{activeMove.snapshot.calledCardPreview.userIsSolo ? ' (1v4)' : ''}
                            </span>
                            <PirateCard
                              suit={activeMove.snapshot.calledCardPreview.userCard.suit}
                              rank={activeMove.snapshot.calledCardPreview.userCard.rank}
                              size="xs"
                              highlight={
                                activeMove.classification === 'best' ? 'winner' : 'selected'
                              }
                            />
                          </div>
                          <div className="text-xs font-bold text-[#d4a74a]">vs</div>
                          <div className="flex flex-col items-center gap-1">
                            <span className="text-[10px] font-semibold uppercase tracking-wider text-[#6ee7b7]">
                              ★ Maestro
                              {activeMove.snapshot.calledCardPreview.maestroIsSolo ? ' (1v4)' : ''}
                            </span>
                            <PirateCard
                              suit={activeMove.snapshot.calledCardPreview.maestroCard.suit}
                              rank={activeMove.snapshot.calledCardPreview.maestroCard.rank}
                              size="xs"
                              goldenBorder
                              highlight="winner"
                            />
                          </div>
                        </div>
                      ) : activeMove.snapshot.tableTrick.length > 0 ? (
                        <div className="flex flex-wrap items-end justify-center gap-2 sm:gap-3">
                          {activeMove.snapshot.tableTrick.map((t, idx) => (
                            <div
                              key={`${t.playerId}-${idx}`}
                              className="flex flex-col items-center gap-1"
                            >
                              <PirateCard
                                suit={t.card.suit}
                                rank={t.card.rank}
                                size="xs"
                                badgeText={
                                  t.aceChoice
                                    ? t.aceChoice === 'max'
                                      ? 'MAX'
                                      : 'MIN'
                                    : undefined
                                }
                              />
                              <span className="text-[9px] font-semibold text-[#e6dac3] max-w-[60px] truncate">
                                {t.playerName}
                              </span>
                            </div>
                          ))}
                        </div>
                      ) : (
                        <div className="text-xs font-semibold text-[#e7c97f]/85 text-center px-3">
                          {activeMove.kind === 'bisca_bid'
                            ? 'Fase Dichiarazioni'
                            : activeMove.kind === 'briscola_auction'
                              ? 'Fase Asta'
                              : 'Apri la presa'}
                        </div>
                      )}
                    </div>

                    {/* Human hand */}
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between px-1">
                        <span className="text-[10px] uppercase tracking-wider font-semibold text-[#cbbba0]">
                          La tua mano
                        </span>
                        {activeMove.snapshot.players
                          .filter((p) => p.id === activeMove.snapshot.humanId)
                          .map((me) => (
                            <span
                              key={me.id}
                              className="text-[10px] font-mono-num text-[#f5d078] font-semibold"
                            >
                              {me.roleTag ? `[${me.roleTag}] ` : ''}
                              {me.scoreLabel}
                              {me.subLabel ? ` · ${me.subLabel}` : ''}
                            </span>
                          ))}
                      </div>

                      <div className="overflow-x-auto pb-1 pt-5 px-1">
                        <div className="mx-auto w-max flex items-end gap-1 sm:gap-1.5">
                        {activeMove.snapshot.humanHand.map((card) => {
                          const isMaskedSelf = card.id.startsWith('h-self-');
                          const isUserCard =
                            !isMaskedSelf &&
                            activeMove.userCard !== null &&
                            activeMove.userCard.id === card.id;
                          const isBestCard =
                            !isMaskedSelf &&
                            activeMove.bestCard !== null &&
                            activeMove.bestCard.id === card.id &&
                            activeMove.kind !== 'briscola_call';
                          const showMaestroDiff = isBestCard && !isUserCard;
                          const clsMeta = MOVE_CLASSIFICATION_META[activeMove.classification];

                          return (
                            <div
                              key={card.id}
                              className={`relative shrink-0 transition-transform ${
                                isUserCard || showMaestroDiff ? '-translate-y-1.5 z-10' : ''
                              }`}
                            >
                              {isUserCard && (
                                <span
                                  className={`absolute -top-5 left-1/2 -translate-x-1/2 px-1.5 py-0.5 rounded border text-[9px] font-bold whitespace-nowrap shadow ${clsMeta.bgClass} ${clsMeta.borderClass} ${clsMeta.textClass}`}
                                >
                                  {clsMeta.symbol} {isBestCard ? 'Ottima' : 'Tu'}
                                </span>
                              )}
                              {showMaestroDiff && (
                                <span className="absolute -top-5 left-1/2 -translate-x-1/2 px-1.5 py-0.5 rounded border border-[#34d399]/70 bg-[#0f2b1e] text-[9px] font-bold text-[#34d399] whitespace-nowrap shadow">
                                  ★ Maestro
                                </span>
                              )}
                              <div
                                className={`rounded-lg ${
                                  isUserCard
                                    ? `ring-2 ring-offset-1 ring-offset-[#0b2317] ${
                                        activeMove.classification === 'best'
                                          ? 'ring-[#34d399]'
                                          : activeMove.classification === 'good'
                                            ? 'ring-[#6ee7b7]'
                                            : activeMove.classification === 'inaccuracy'
                                              ? 'ring-[#fbbf24]'
                                              : activeMove.classification === 'mistake'
                                                ? 'ring-[#fb923c]'
                                                : 'ring-[#f87171]'
                                      }`
                                    : showMaestroDiff
                                      ? 'ring-2 ring-offset-1 ring-offset-[#0b2317] ring-[#34d399]'
                                      : ''
                                }`}
                              >
                                <PirateCard
                                  suit={card.suit}
                                  rank={card.rank}
                                  size="xs"
                                  faceDown={isMaskedSelf}
                                  goldenBorder={showMaestroDiff}
                                  badgeText={
                                    isUserCard && activeMove.userAceChoice
                                      ? activeMove.userAceChoice === 'max'
                                        ? 'MAX'
                                        : 'MIN'
                                      : showMaestroDiff && activeMove.bestAceChoice
                                        ? activeMove.bestAceChoice === 'max'
                                          ? 'MAX'
                                          : 'MIN'
                                        : undefined
                                  }
                                />
                              </div>
                            </div>
                          );
                        })}
                        </div>
                      </div>
                    </div>
                  </div>
                </div>

                {/* Move Outcome Banner (no coach avatar) */}
                {(() => {
                  const meta = MOVE_CLASSIFICATION_META[activeMove.classification];
                  return (
                    <div
                      data-testid="review-move-banner"
                      className={`rounded-xl border px-3.5 py-3 space-y-1.5 ${meta.bgClass} ${meta.borderClass}`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className={`inline-flex items-center gap-1.5 text-sm font-bold ${meta.textClass}`}>
                          <span className="font-mono-num">{meta.symbol}</span>
                          <span>{meta.label}</span>
                        </span>
                        <span className="text-[11px] font-mono-num text-[#cbbba0]">
                          {activeMove.userActionLabel === activeMove.bestActionLabel
                            ? activeMove.userActionLabel
                            : `Tu: ${activeMove.userActionLabel} · Maestro: ${activeMove.bestActionLabel}`}
                        </span>
                      </div>
                      <p className="text-xs text-[#e6dac3] leading-snug">
                        {activeMove.shortReason}
                      </p>
                    </div>
                  );
                })()}

                {/* Navigation Controls (|< < > >| — no "Next mistake" button) */}
                <div className="rounded-xl bg-[#16100b] border border-white/10 p-2 flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      aria-label="Prima mossa"
                      disabled={activeMoveIdx <= 0}
                      onClick={() => setActiveMoveIdx(0)}
                      className="p-2 rounded-lg border border-white/12 text-[#e6dac3] hover:bg-white/10 disabled:opacity-35 cursor-pointer disabled:cursor-not-allowed"
                    >
                      <ChevronsLeft className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      aria-label="Mossa precedente"
                      disabled={activeMoveIdx <= 0}
                      onClick={() => setActiveMoveIdx((i) => Math.max(0, i - 1))}
                      className="p-2 rounded-lg border border-white/12 text-[#e6dac3] hover:bg-white/10 disabled:opacity-35 cursor-pointer disabled:cursor-not-allowed"
                    >
                      <ChevronLeft className="w-4 h-4" />
                    </button>
                  </div>

                  <div className="text-center min-w-0">
                    <div
                      data-testid="review-move-counter"
                      className="text-xs font-mono-num font-bold text-[#f5d078] whitespace-nowrap"
                    >
                      Mossa {activeMoveIdx + 1} / {activeReport.moves.length}
                    </div>
                    <div className="text-[10px] text-[#9e8d73] truncate">
                      Mano {activeMove.handNumber} · {activeMove.stepLabel}
                    </div>
                  </div>

                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      aria-label="Mossa successiva"
                      disabled={activeMoveIdx >= activeReport.moves.length - 1}
                      onClick={() =>
                        setActiveMoveIdx((i) => Math.min(activeReport.moves.length - 1, i + 1))
                      }
                      className="p-2 rounded-lg border border-white/12 text-[#e6dac3] hover:bg-white/10 disabled:opacity-35 cursor-pointer disabled:cursor-not-allowed"
                    >
                      <ChevronRight className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      aria-label="Ultima mossa"
                      disabled={activeMoveIdx >= activeReport.moves.length - 1}
                      onClick={() => setActiveMoveIdx(activeReport.moves.length - 1)}
                      className="p-2 rounded-lg border border-white/12 text-[#e6dac3] hover:bg-white/10 disabled:opacity-35 cursor-pointer disabled:cursor-not-allowed"
                    >
                      <ChevronsRight className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              </section>

              {/* Right: Move list grouped by hand */}
              <aside className="lg:col-span-5 rounded-xl bg-[#16100b] border border-white/10 p-3 sm:p-4 space-y-3 lg:max-h-[620px] lg:overflow-y-auto">
                <div className="text-xs font-semibold uppercase tracking-wider text-[#d4a74a]">
                  Cronologia Mosse
                </div>
                <div className="space-y-3">
                  {groupedMoves.map(({ hand, moves }) => (
                    <div key={hand.handNumber} className="space-y-1.5">
                      <div className="flex items-center justify-between gap-2 px-1">
                        <span className="text-xs font-bold text-[#fdf8ec]">
                          Mano {hand.handNumber}
                          {hand.summaryLabel && (
                            <span className="ml-1.5 text-[11px] font-normal text-[#9e8d73]">
                              · {hand.summaryLabel}
                            </span>
                          )}
                        </span>
                        <span className="text-[11px] font-mono-num font-semibold text-[#e7c97f]">
                          {hand.accuracyPct}%
                        </span>
                      </div>
                      <div className="space-y-1">
                        {moves.map((m) => {
                          const meta = MOVE_CLASSIFICATION_META[m.classification];
                          const isSelected = m.index === activeMoveIdx;
                          return (
                            <button
                              key={m.index}
                              type="button"
                              onClick={() => setActiveMoveIdx(m.index)}
                              className={`w-full text-left rounded-lg border px-2.5 py-2 transition-colors cursor-pointer flex items-center justify-between gap-2 ${
                                isSelected
                                  ? 'bg-[#281d12] border-[#f5d078]/70'
                                  : 'bg-[#110c09] border-white/8 hover:border-white/20 hover:bg-[#1a130d]'
                              }`}
                            >
                              <div className="min-w-0 flex-1">
                                <div className="flex items-center gap-1.5 min-w-0">
                                  <span className="text-[11px] font-bold text-[#e7c97f] shrink-0">
                                    {m.stepLabel}
                                  </span>
                                  <span className="text-[11px] text-[#fdf8ec] truncate">
                                    {m.userActionLabel}
                                  </span>
                                </div>
                                {m.userActionLabel !== m.bestActionLabel && (
                                  <div className="text-[10px] text-[#9e8d73] truncate mt-0.5">
                                    Maestro: <span className="text-[#6ee7b7]">{m.bestActionLabel}</span>
                                  </div>
                                )}
                              </div>
                              <span
                                className={`inline-flex items-center justify-center min-w-[2.1rem] px-1.5 py-0.5 rounded border text-[10px] font-mono-num font-bold shrink-0 ${meta.bgClass} ${meta.borderClass} ${meta.textClass}`}
                              >
                                {meta.symbol}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                </div>
              </aside>
            </div>
          </div>
        )}
      </main>
    </div>
  );
};

export default MatchReviewScreen;
