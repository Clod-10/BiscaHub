import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  List,
  Pause,
  Play,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import type { GameType } from '../games/gameTypes';
import type { MaestroAccentTone } from '../games/maestroAnalysis';
import {
  MOVE_CLASSIFICATION_META,
  MOVE_CLASSIFICATION_ORDER,
  type MatchReviewReport,
  type MoveClassification,
  type RecordedMatchForReview,
  type ReviewedMove,
} from '../games/matchReview';
import { evaluateMatchReviewAsync } from '../games/matchReviewEvaluator';
import {
  cacheMatchReviewReport,
  deleteSavedMatchReview,
  loadSavedMatchReviews,
  MAX_SAVED_MATCH_REVIEWS,
  type SavedMatchReviewEntry,
} from '../services/matchReviewStorage';
import { PirateCard } from './PirateCard';
import { PirateCompassIcon } from './PirateCompassIcon';

export interface MatchReviewScreenProps {
  initialMode: 'archive' | 'match';
  ephemeralMatch?: RecordedMatchForReview;
  returnLabel: string; // 'Home' | 'Torna in Lobby'
  onExit: () => void;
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

const CLASSIFICATION_CIRCLE_STYLE: Readonly<Record<MoveClassification, string>> = {
  best: 'bg-[#10b981] text-[#071f17] border-[#6ee7b7]',
  good: 'bg-[#059669] text-[#ecfdf5] border-[#6ee7b7]/80',
  inaccuracy: 'bg-[#eab308] text-[#1f1603] border-[#fde047]',
  mistake: 'bg-[#f97316] text-[#1f0c03] border-[#fdba74]',
  blunder: 'bg-[#ef4444] text-white border-[#fca5a5]',
};

const CLASSIFICATION_ROW_LABEL: Readonly<Record<MoveClassification, string>> = {
  best: 'Ottime',
  good: 'Buone',
  inaccuracy: 'Imprecisioni',
  mistake: 'Errori',
  blunder: 'Errori gravi',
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

function buildMoveHeadline(move: ReviewedMove): string {
  const action = move.userActionLabel;
  switch (move.classification) {
    case 'best':
      return `${action} è Ottima`;
    case 'good':
      return `${action} è Buona`;
    case 'inaccuracy':
      return `${action} è un’Imprecisione`;
    case 'mistake':
      return `${action} è un Errore`;
    case 'blunder':
      return `${action} è un Errore grave`;
  }
}

function detectIsNativeApp(): boolean {
  try {
    return Boolean(
      typeof window !== 'undefined' &&
        (
          window as unknown as {
            Capacitor?: { isNativePlatform?: () => boolean };
          }
        ).Capacitor?.isNativePlatform?.()
    );
  } catch {
    return false;
  }
}

function formatCleanResultLabel(meta: RecordedMatchForReview['meta']): string {
  if (meta.gameType === 'bisca') {
    return meta.humanWon ? 'Vittoria' : `#${meta.humanRank} posto`;
  }
  return meta.humanResultLabel.replace(/\s*·\s*\d+\s*vit[ae]\b/i, '');
}

function formatReviewScoreLabel(scoreLabel: string): string {
  return scoreLabel.replace(/(\d+)\s*vit[ae]\b/i, '$1 ♥');
}

function formatReviewSubLabel(subLabel?: string): string | undefined {
  if (!subLabel) return undefined;
  const trimmed = subLabel.trim();
  const legacyMatch = trimmed.match(/^D:(\d+)\s+P:(\d+)$/i);
  if (legacyMatch) {
    return `Prese ${legacyMatch[2]}/${legacyMatch[1]}`;
  }
  if (/^fuori$/i.test(trimmed)) {
    return 'Affondato';
  }
  return trimmed;
}

function renderScoreWithHeart(scoreLabel: string): React.ReactNode {
  const formatted = formatReviewScoreLabel(scoreLabel);
  const heartIdx = formatted.indexOf('♥');
  if (heartIdx === -1) return formatted;
  return (
    <>
      {formatted.slice(0, heartIdx)}
      <span className="text-[#f87171]">♥</span>
      {formatted.slice(heartIdx + 1)}
    </>
  );
}

function getEvalMoodLabel(val: number): string {
  if (val >= 12) return 'Vantaggio';
  if (val <= -12) return 'Svantaggio';
  return 'Parità';
}

interface EvaluationChartProps {
  moves: readonly ReviewedMove[];
  activeIndex?: number;
  onSelectMove: (index: number) => void;
}

const EvaluationChart: React.FC<EvaluationChartProps> = ({
  moves,
  activeIndex,
  onSelectMove,
}) => {
  const width = 560;
  const height = 112;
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

  return (
    <div className="rounded-xl bg-[#110c09] border border-white/10 p-2.5 sm:p-3">
      <div className="flex items-center justify-between text-[10px] uppercase tracking-wider text-[#9e8d73] font-semibold mb-1.5 px-1">
        <span>Andamento partita</span>
        <span className="text-[#cbbba0] normal-case tracking-normal font-normal">
          Tocca un punto per aprire la mossa
        </span>
      </div>
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="w-full h-[96px] sm:h-[112px] block select-none"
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
          stroke="rgba(212,167,74,0.4)"
          strokeDasharray="4 4"
          strokeWidth="1"
        />

        <path d={areaPath} fill="rgba(52,211,153,0.22)" clipPath="url(#review-eval-above)" />
        <path d={areaPath} fill="rgba(248,113,113,0.22)" clipPath="url(#review-eval-below)" />
        <path d={linePath} fill="none" stroke="#e7c97f" strokeWidth="2.2" strokeLinejoin="round" />

        {points.map((p, idx) => {
          const isError =
            p.move.classification === 'mistake' || p.move.classification === 'blunder';
          const isActive = activeIndex === idx;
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
                  r={isActive ? 5.5 : 3.8}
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

interface MoveListContentProps {
  groupedMoves: Array<{
    hand: { handNumber: number; accuracyPct: number; summaryLabel: string };
    moves: ReviewedMove[];
  }>;
  activeMoveIdx: number;
  onSelect: (idx: number) => void;
}

const MoveListContent: React.FC<MoveListContentProps> = ({
  groupedMoves,
  activeMoveIdx,
  onSelect,
}) => (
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
                onClick={() => onSelect(m.index)}
                className={`w-full text-left rounded-lg border px-2.5 py-2 transition-colors cursor-pointer flex items-center justify-between gap-2 ${
                  isSelected
                    ? 'bg-[#281d12] border-[#f5d078]/75'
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
                      Maestro: <span className="text-[#f5d078]">{m.bestActionLabel}</span>
                    </div>
                  )}
                </div>
                <span
                  className={`inline-flex items-center justify-center w-6 h-6 rounded-full border text-[10px] font-mono-num font-extrabold shrink-0 ${CLASSIFICATION_CIRCLE_STYLE[m.classification]}`}
                  title={meta.label}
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
);

export const MatchReviewScreen: React.FC<MatchReviewScreenProps> = ({
  initialMode,
  ephemeralMatch,
  returnLabel,
  onExit,
}) => {
  const [entries, setEntries] = useState<SavedMatchReviewEntry[]>(() =>
    loadSavedMatchReviews()
  );
  const [view, setView] = useState<'archive' | 'summary' | 'replay'>(() =>
    initialMode === 'match' && ephemeralMatch ? 'summary' : 'archive'
  );
  const [openedFromArchive, setOpenedFromArchive] = useState(initialMode === 'archive');
  const [selectedArchiveId, setSelectedArchiveId] = useState<string | null>(null);
  const [activeMeta, setActiveMeta] = useState<RecordedMatchForReview['meta'] | null>(
    initialMode === 'match' && ephemeralMatch ? ephemeralMatch.meta : null
  );
  const [activeReport, setActiveReport] = useState<MatchReviewReport | null>(null);
  const [analyzing, setAnalyzing] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number; handNumber: number }>({
    done: 0,
    total: 0,
    handNumber: 1,
  });
  const [activeMoveIdx, setActiveMoveIdx] = useState(0);
  const [isAutoPlaying, setIsAutoPlaying] = useState(false);
  const [mobileMovesOpen, setMobileMovesOpen] = useState(false);
  const [analysisError, setAnalysisError] = useState<string | null>(null);

  const cancelRef = useRef(false);
  const isNativeApp = useMemo(() => detectIsNativeApp(), []);

  const runAnalysisForRecord = (
    record: RecordedMatchForReview,
    cacheArchiveId: string | null
  ) => {
    cancelRef.current = false;
    setAnalysisError(null);
    setActiveReport(null);
    setActiveMeta(record.meta);
    setAnalyzing(true);
    setProgress({
      done: 0,
      total: record.decisions.length,
      handNumber: record.decisions[0]?.handNumber ?? 1,
    });

    void evaluateMatchReviewAsync(record, {
      isCancelled: () => cancelRef.current,
      onProgress: (done, total, handNumber) => {
        if (!cancelRef.current) {
          setProgress({ done, total, handNumber });
        }
      },
    })
      .then((report) => {
        if (cancelRef.current || !report) return;
        if (cacheArchiveId) {
          cacheMatchReviewReport(cacheArchiveId, report);
          setEntries(loadSavedMatchReviews());
        }
        setActiveReport(report);
        setActiveMoveIdx(0);
        setAnalyzing(false);
        setView('summary');
      })
      .catch(() => {
        if (cancelRef.current) return;
        setAnalysisError('Impossibile completare l’analisi di questa partita.');
        setAnalyzing(false);
      });
  };

  // Start ephemeral offline match analysis immediately on mount
  useEffect(() => {
    if (initialMode === 'match' && ephemeralMatch) {
      runAnalysisForRecord(ephemeralMatch, null);
    }
    return () => {
      cancelRef.current = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Keyboard navigation in replay view
  useEffect(() => {
    if (view !== 'replay' || !activeReport || analyzing) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && mobileMovesOpen) {
        setMobileMovesOpen(false);
        return;
      }
      if (mobileMovesOpen) return;
      if (e.key === ' ') {
        const target = e.target as HTMLElement | null;
        const tag = target?.tagName;
        if (tag === 'BUTTON' || tag === 'INPUT' || tag === 'TEXTAREA' || target?.isContentEditable) {
          return;
        }
        e.preventDefault();
        setIsAutoPlaying((playing) => {
          if (playing) return false;
          if (activeMoveIdx >= activeReport.moves.length - 1) {
            setActiveMoveIdx(0);
          }
          return true;
        });
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        setIsAutoPlaying(false);
        setActiveMoveIdx((i) => Math.max(0, i - 1));
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        setIsAutoPlaying(false);
        setActiveMoveIdx((i) => Math.min(activeReport.moves.length - 1, i + 1));
      } else if (e.key === 'Home') {
        e.preventDefault();
        setIsAutoPlaying(false);
        setActiveMoveIdx(0);
      } else if (e.key === 'End') {
        e.preventDefault();
        setIsAutoPlaying(false);
        setActiveMoveIdx(Math.max(0, activeReport.moves.length - 1));
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [view, activeReport, analyzing, mobileMovesOpen, activeMoveIdx]);

  // Auto-play: advance one move every 2 seconds in replay view
  useEffect(() => {
    if (!isAutoPlaying || view !== 'replay' || analyzing || !activeReport || mobileMovesOpen) {
      return;
    }
    const lastIdx = activeReport.moves.length - 1;
    if (lastIdx <= 0 || activeMoveIdx >= lastIdx) {
      setIsAutoPlaying(false);
      return;
    }
    const timer = window.setTimeout(() => {
      setActiveMoveIdx((i) => {
        const next = Math.min(lastIdx, i + 1);
        if (next >= lastIdx) {
          setIsAutoPlaying(false);
        }
        return next;
      });
    }, 2000);
    return () => window.clearTimeout(timer);
  }, [isAutoPlaying, view, analyzing, activeReport, activeMoveIdx, mobileMovesOpen]);

  const handleToggleAutoPlay = () => {
    if (!activeReport || activeReport.moves.length <= 1) return;
    if (isAutoPlaying) {
      setIsAutoPlaying(false);
      return;
    }
    if (activeMoveIdx >= activeReport.moves.length - 1) {
      setActiveMoveIdx(0);
    }
    setIsAutoPlaying(true);
  };

  const handleOpenArchiveEntry = (entry: SavedMatchReviewEntry) => {
    setIsAutoPlaying(false);
    setOpenedFromArchive(true);
    setSelectedArchiveId(entry.id);
    setActiveMeta(entry.meta);
    setAnalysisError(null);
    setMobileMovesOpen(false);

    if (entry.report) {
      setAnalyzing(false);
      setActiveReport(entry.report);
      setActiveMoveIdx(0);
      setView('summary');
      return;
    }

    if (!entry.rawMatch) {
      setAnalyzing(false);
      setActiveReport(null);
      setAnalysisError('Dati di analisi non disponibili per questa partita.');
      setView('summary');
      return;
    }

    setView('summary');
    runAnalysisForRecord(entry.rawMatch, entry.id);
  };

  const handleDeleteEntry = (matchId: string) => {
    const next = deleteSavedMatchReview(matchId);
    setEntries(next);
    if (selectedArchiveId === matchId) {
      setSelectedArchiveId(null);
      setActiveReport(null);
      setView('archive');
    }
  };

  const handleBack = () => {
    setIsAutoPlaying(false);
    if (view === 'replay') {
      setMobileMovesOpen(false);
      setView('summary');
      return;
    }
    if (view === 'summary' && openedFromArchive) {
      cancelRef.current = true;
      setAnalyzing(false);
      setView('archive');
      return;
    }
    cancelRef.current = true;
    onExit();
  };

  const backLabel =
    view === 'replay'
      ? 'Riepilogo'
      : view === 'summary' && openedFromArchive
        ? 'Game Log'
        : returnLabel;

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
      {/* Sticky top header */}
      <header className="sticky top-0 z-30 border-b border-[#d4a74a]/25 bg-[#120d09]/95 backdrop-blur-md shrink-0">
        <div className="max-w-6xl mx-auto px-3 sm:px-6 h-14 flex items-center justify-between gap-2">
          <button
            type="button"
            data-testid="match-review-back-btn"
            aria-label={backLabel}
            title={backLabel}
            onClick={handleBack}
            className="inline-flex items-center justify-center gap-1.5 px-2.5 sm:px-3 py-1.5 rounded-lg border border-white/15 bg-[#19120d] text-xs font-semibold text-[#e6dac3] hover:text-white hover:border-[#d4a74a]/50 transition-colors cursor-pointer shrink-0 whitespace-nowrap"
          >
            <ArrowLeft className="w-3.5 h-3.5 shrink-0" />
            <span className={isNativeApp ? 'hidden' : 'hidden sm:inline'}>{backLabel}</span>
          </button>

          <div className="min-w-0 flex-1 text-center">
            {view === 'archive' ? (
              <div className="font-display text-sm sm:text-base font-bold text-[#f5d078] truncate">
                Game Log
              </div>
            ) : view === 'replay' && activeMove ? (
              <div className="font-display text-sm sm:text-base font-bold text-[#f5d078] truncate">
                Mano {activeMove.handNumber} · {activeMove.stepLabel}
              </div>
            ) : (
              <>
                <div className="font-display text-sm sm:text-base font-bold text-[#f5d078] truncate">
                  {activeMeta ? GAME_LABELS[activeMeta.gameType] : 'Revisione Partita'}
                </div>
                {activeMeta && (
                  <div className="text-[10px] uppercase tracking-wider text-[#9e8d73] truncate">
                    {formatCleanResultLabel(activeMeta)}
                  </div>
                )}
              </>
            )}
          </div>

          <div className="shrink-0 flex items-center justify-end min-w-[36px] sm:min-w-[84px]">
            {view === 'replay' && activeReport ? (
              <button
                type="button"
                data-testid="review-open-moves-btn"
                onClick={() => setMobileMovesOpen(true)}
                className="lg:hidden inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-[#d4a74a]/45 bg-[#1c140e] text-xs font-semibold text-[#f5d078] hover:bg-[#2a1d13] transition-colors cursor-pointer whitespace-nowrap"
              >
                <List className="w-3.5 h-3.5 shrink-0" />
                <span>Mosse</span>
              </button>
            ) : (
              <span aria-hidden="true" className="w-6" />
            )}
          </div>
        </div>
      </header>

      {/* Main body */}
      <main className="flex-1 max-w-6xl w-full mx-auto px-3 sm:px-6 py-4 sm:py-6 flex flex-col">
        {/* 1. ARCHIVE: Game Log */}
        {view === 'archive' && (
          <div className="max-w-3xl w-full mx-auto space-y-4">
            <div>
              <h1 className="font-display text-xl sm:text-2xl font-bold text-[#fdf8ec]">
                Game Log
              </h1>
              <p className="text-xs text-[#9e8d73] mt-0.5">
                Fino a {MAX_SAVED_MATCH_REVIEWS} partite salvate. Analisi con Master Engine v3.
              </p>
            </div>

            {entries.length === 0 ? (
              <div className="rounded-xl bg-[#16100b] border border-white/10 p-8 text-center space-y-2.5">
                <Sparkles className="w-8 h-8 text-[#d4a74a]/70 mx-auto" />
                <div className="font-display text-base font-semibold text-[#f5ecd8]">
                  Nessuna partita classificata nel Game Log
                </div>
                <p className="text-xs text-[#9e8d73] max-w-sm mx-auto leading-relaxed">
                  Solo le partite classificate vengono salvate automaticamente qui per rivederle
                  mossa per mossa con Master Engine v3.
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
                            {formatCleanResultLabel(entry.meta)}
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
                          onClick={() => handleOpenArchiveEntry(entry)}
                          className="flex-1 sm:flex-initial inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg bg-[#d4a74a] text-[#140e09] text-xs font-bold hover:bg-[#e5b95f] transition-colors cursor-pointer whitespace-nowrap"
                        >
                          <Sparkles className="w-3.5 h-3.5" />
                          {hasReport ? 'Riapri' : 'Revisiona'}
                        </button>
                        <button
                          type="button"
                          aria-label="Elimina partita dal Game Log"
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

        {/* 2. ANALYZING LOADING */}
        {view !== 'archive' && analyzing && (
          <div
            data-testid="match-review-loading"
            className="flex-1 min-h-[60dvh] flex flex-col items-center justify-center text-center px-4"
          >
            <div className="w-full max-w-sm rounded-2xl bg-[#16100b] border border-[#d4a74a]/40 p-6 sm:p-8 space-y-5 shadow-2xl">
              <div className="relative w-16 h-16 mx-auto flex items-center justify-center">
                <div className="absolute inset-0 rounded-full bg-[#d4a74a]/15 blur-xl" />
                <PirateCompassIcon className="relative w-14 h-14 animate-spin text-[#f5d078]" />
              </div>
              <div className="space-y-1.5">
                <h2 className="font-display text-lg sm:text-xl font-bold text-[#fdf8ec]">
                  Analisi con Master Engine v3...
                </h2>
                <p className="text-xs font-mono-num text-[#cbbba0]">
                  Decisione {progress.done} / {progress.total} · Mano {progress.handNumber}
                </p>
              </div>
              <div className="w-full h-2 rounded-full bg-white/10 overflow-hidden">
                <div
                  className="h-full rounded-full bg-gradient-to-r from-[#b88b32] to-[#f5d078] transition-all duration-150"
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
                onClick={handleBack}
                className="inline-flex items-center justify-center px-4 py-2 rounded-lg border border-white/15 text-xs font-semibold text-[#cbbba0] hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
              >
                Annulla
              </button>
            </div>
          </div>
        )}

        {/* ERROR */}
        {view !== 'archive' && !analyzing && analysisError && (
          <div className="max-w-md w-full mx-auto rounded-xl bg-[#2a1212] border border-[#f87171]/45 p-5 text-center space-y-3">
            <div className="text-sm font-semibold text-[#fca5a5]">{analysisError}</div>
            <button
              type="button"
              onClick={handleBack}
              className="px-4 py-2 rounded-lg bg-[#d4a74a] text-[#140e09] text-xs font-bold hover:bg-[#e5b95f] cursor-pointer"
            >
              {backLabel}
            </button>
          </div>
        )}

        {/* 3. SUMMARY: Chess.com-style report landing card */}
        {view === 'summary' && !analyzing && !analysisError && activeReport && (
          <div
            data-testid="review-summary-view"
            className="max-w-xl w-full mx-auto space-y-4 my-auto py-1"
          >
            <div className="rounded-2xl bg-[#16100b] border border-[#d4a74a]/40 p-4 sm:p-6 space-y-4 shadow-2xl">
              <div className="text-center space-y-1">
                <div className="text-[10px] uppercase tracking-[0.18em] text-[#d4a74a] font-semibold">
                  Revisione Partita
                </div>
                <h1 className="font-display text-xl sm:text-2xl font-bold text-[#fdf8ec]">
                  {activeMeta?.humanWon
                    ? 'Ottima prestazione!'
                    : 'Analisi completata'}
                </h1>
              </div>

              <EvaluationChart
                moves={activeReport.moves}
                onSelectMove={(idx) => {
                  setActiveMoveIdx(idx);
                  setView('replay');
                }}
              />

              {/* Two big KPI cards: Precisione + Rating Maestro */}
              <div className="grid grid-cols-2 gap-3">
                <div className="rounded-xl bg-[#110c09] border border-white/10 p-3.5 text-center space-y-2">
                  <div className="text-[10px] uppercase tracking-wider text-[#9e8d73] font-semibold">
                    Precisione
                  </div>
                  <div
                    data-testid="review-accuracy-pct"
                    className={`font-mono-num text-3xl sm:text-4xl font-bold leading-none ${accent.text}`}
                  >
                    {activeReport.accuracyPct}%
                  </div>
                  <div className="w-full h-1.5 rounded-full bg-white/10 overflow-hidden">
                    <div
                      className={`h-full rounded-full ${accent.bar}`}
                      style={{ width: `${activeReport.accuracyPct}%` }}
                    />
                  </div>
                </div>

                <div className="rounded-xl bg-[#110c09] border border-white/10 p-3.5 text-center space-y-2">
                  <div className="text-[10px] uppercase tracking-wider text-[#9e8d73] font-semibold">
                    Rating Maestro
                  </div>
                  <div
                    data-testid="review-estimated-rating"
                    className={`font-mono-num text-3xl sm:text-4xl font-bold leading-none ${accent.text}`}
                  >
                    {activeReport.estimatedRating}
                  </div>
                  <span
                    className={`inline-flex items-center px-2 py-0.5 rounded border text-[10px] font-semibold leading-none ${accent.badge}`}
                  >
                    {activeReport.tierLabel}
                  </span>
                </div>
              </div>

              {/* Clean vertical Chess.com classification table */}
              <div className="rounded-xl bg-[#110c09] border border-white/10 divide-y divide-white/8 overflow-hidden">
                {MOVE_CLASSIFICATION_ORDER.map((cls: MoveClassification) => {
                  const meta = MOVE_CLASSIFICATION_META[cls];
                  const count = activeReport.counts[cls];
                  return (
                    <div
                      key={cls}
                      className="flex items-center justify-between px-3.5 py-2.5"
                    >
                      <div className="flex items-center gap-2.5">
                        <span
                          className={`inline-flex items-center justify-center w-6 h-6 rounded-full border text-[11px] font-mono-num font-extrabold shrink-0 ${CLASSIFICATION_CIRCLE_STYLE[cls]}`}
                        >
                          {meta.symbol}
                        </span>
                        <span className="text-sm font-medium text-[#e6dac3]">
                          {CLASSIFICATION_ROW_LABEL[cls]}
                        </span>
                      </div>
                      <span
                        className={`font-mono-num text-base font-bold ${
                          count > 0 ? meta.textClass : 'text-[#6f604c]'
                        }`}
                      >
                        {count}
                      </span>
                    </div>
                  );
                })}
              </div>

              <button
                type="button"
                data-testid="start-review-btn"
                onClick={() => {
                  setActiveMoveIdx(0);
                  setView('replay');
                }}
                className="w-full py-3.5 px-4 rounded-xl bg-[#d4a74a] hover:bg-[#e5b95f] text-[#140e09] font-bold text-sm sm:text-base transition-colors cursor-pointer shadow-lg flex items-center justify-center gap-2"
              >
                <Sparkles className="w-4 h-4 shrink-0" />
                <span>Inizia Revisione</span>
              </button>
            </div>
          </div>
        )}

        {/* 4. REPLAY: Clean single-screen move-by-move view */}
        {view === 'replay' && !analyzing && activeReport && activeMove && (
          <div className="flex-1 grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
            {/* Left / primary column */}
            <section className="lg:col-span-8 flex flex-col gap-3">
              {/* Chess.com-style verdict banner ABOVE the board (no coach avatar) */}
              {(() => {
                const meta = MOVE_CLASSIFICATION_META[activeMove.classification];
                return (
                  <div
                    data-testid="review-move-banner"
                    className={`rounded-xl border px-3.5 py-2.5 sm:py-3 flex items-start gap-3 ${meta.bgClass} ${meta.borderClass}`}
                  >
                    <span
                      className={`inline-flex items-center justify-center w-9 h-9 rounded-full border-2 text-sm font-mono-num font-extrabold shrink-0 mt-0.5 ${CLASSIFICATION_CIRCLE_STYLE[activeMove.classification]}`}
                    >
                      {meta.symbol}
                    </span>
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="text-sm sm:text-base font-bold text-[#fdf8ec] leading-snug">
                        {buildMoveHeadline(activeMove)}
                      </div>
                      <div className="text-xs text-[#e6dac3]/90 leading-snug">
                        {activeMove.userActionLabel !== activeMove.bestActionLabel && (
                          <span className="font-semibold text-[#f5d078] mr-1.5">
                            Maestro: {activeMove.bestActionLabel}.
                          </span>
                        )}
                        <span>{activeMove.shortReason}</span>
                      </div>
                    </div>
                  </div>
                );
              })()}

              {/* Unified Mahogany + Felt Tavolo Analisi */}
              {(() => {
                const opponents = activeMove.snapshot.players.filter(
                  (p) => p.id !== activeMove.snapshot.humanId,
                );
                const humanPlayer = activeMove.snapshot.players.find(
                  (p) => p.id === activeMove.snapshot.humanId,
                );
                const hasVisibleOpponentCards = Boolean(
                  activeMove.snapshot.opponentVisibleCards &&
                    opponents.some((p) => activeMove.snapshot.opponentVisibleCards?.[p.id]),
                );
                const isCardPlayMove =
                  activeMove.kind === 'bisca_play' ||
                  activeMove.kind === 'tressette_play' ||
                  activeMove.kind === 'briscola_play';
                const isAuctionOrBid =
                  activeMove.kind === 'bisca_bid' ||
                  activeMove.kind === 'briscola_auction';
                const showFeltStage = !isAuctionOrBid || hasVisibleOpponentCards;
                const clsMeta = MOVE_CLASSIFICATION_META[activeMove.classification];
                const userCard = activeMove.userCard;
                const bestCard = activeMove.bestCard;
                const hasDiffAceChoice = Boolean(
                  userCard &&
                    bestCard &&
                    userCard.id === bestCard.id &&
                    activeMove.userAceChoice &&
                    activeMove.bestAceChoice &&
                    activeMove.userAceChoice !== activeMove.bestAceChoice,
                );
                const showMaestroDiffOnFelt = Boolean(
                  bestCard &&
                    userCard &&
                    (bestCard.id !== userCard.id || hasDiffAceChoice),
                );
                const userRingColor =
                  activeMove.classification === 'best'
                    ? 'ring-[#34d399]'
                    : activeMove.classification === 'good'
                      ? 'ring-[#6ee7b7]'
                      : activeMove.classification === 'inaccuracy'
                        ? 'ring-[#fbbf24]'
                        : activeMove.classification === 'mistake'
                          ? 'ring-[#fb923c]'
                          : 'ring-[#f87171]';
                const calledPreview = activeMove.snapshot.calledCardPreview;
                const isSameCalledCard = Boolean(
                  calledPreview &&
                    calledPreview.userCard.id === calledPreview.maestroCard.id &&
                    Boolean(calledPreview.userIsSolo) === Boolean(calledPreview.maestroIsSolo),
                );
                const isDenseHand = activeMove.snapshot.humanHand.length >= 6;
                const trick = activeMove.snapshot.tableTrick;

                return (
                  <div className="rounded-2xl bg-[#16100b] border border-[#d4a74a]/40 shadow-2xl overflow-hidden">
                    {/* Integrated top mahogany bar */}
                    <div className="bg-[#140e0a] border-b border-white/8 px-3.5 py-2.5 space-y-2">
                      {/* Row 1: eval mood + signed score + slim animated horizontal eval bar */}
                      <div className="flex items-center gap-2.5">
                        <span className="text-[11px] font-semibold text-[#fdf8ec] whitespace-nowrap">
                          {getEvalMoodLabel(activeMove.evalAfter)}
                        </span>
                        <span className="text-[11px] font-mono-num font-bold text-[#f5d078] whitespace-nowrap">
                          {formatEvalSigned(activeMove.evalAfter)}
                        </span>
                        <div className="relative flex-1 h-2 rounded-full bg-[#3a1616] border border-white/10 overflow-hidden">
                          <div
                            className="h-full bg-gradient-to-r from-[#1f8b5d] to-[#6ee7b7] transition-all duration-300"
                            style={{ width: `${evalBarPct}%` }}
                          />
                          <div className="absolute inset-y-0 left-1/2 w-[2px] -translate-x-1/2 bg-[#d4a74a]/80" />
                        </div>
                      </div>

                      {/* Row 2: essential context tags + compact inline opponents strip */}
                      {(activeMove.snapshot.contextBadges.length > 0 || opponents.length > 0) && (
                        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 text-[10px]">
                          {activeMove.snapshot.contextBadges.length > 0 && (
                            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[#f5d078]/90 font-semibold">
                              {activeMove.snapshot.contextBadges.map((b, i) => (
                                <span key={`ctx-${i}`} className="inline-flex items-center gap-1.5">
                                  {i > 0 && <span className="text-[#d4a74a]/40">·</span>}
                                  <span>{b}</span>
                                </span>
                              ))}
                            </div>
                          )}

                          {opponents.length > 0 && (
                            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5 text-[#cbbba0]">
                              {opponents.map((p) => {
                                const sub = formatReviewSubLabel(p.subLabel);
                                return (
                                  <span
                                    key={p.id}
                                    className="inline-flex items-center gap-1 whitespace-nowrap rounded-md bg-white/[0.04] border border-white/[0.07] px-1.5 py-0.5"
                                  >
                                    {p.roleTag && (
                                      <span className="px-1 rounded bg-[#d4a74a]/20 border border-[#d4a74a]/45 text-[9px] font-bold text-[#f5d078] leading-tight">
                                        {p.roleTag}
                                      </span>
                                    )}
                                    <span className="font-semibold text-[#ede3cf] max-w-[78px] truncate">
                                      {p.name}
                                    </span>
                                    <span className="font-mono-num text-[#e6dac3]/90">
                                      {renderScoreWithHeart(p.scoreLabel)}
                                    </span>
                                    {sub && (
                                      <>
                                        <span className="text-[#d4a74a]/40">·</span>
                                        <span className="font-mono-num text-[#f5d078]/90">
                                          {sub}
                                        </span>
                                      </>
                                    )}
                                  </span>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      )}
                    </div>

                    {/* Open emerald felt area (hidden on Dichiarazione/Asta unless blind opponent cards are visible) */}
                    {showFeltStage && (
                      <div
                        className={`ring-1 ring-inset ring-[#d4a74a]/20 px-3 sm:px-5 flex flex-col items-center justify-center gap-4 ${
                          isAuctionOrBid
                            ? 'py-4 min-h-[116px]'
                            : 'py-5 sm:py-6 min-h-[152px] sm:min-h-[176px]'
                        }`}
                        style={{
                          background:
                            'radial-gradient(ellipse at 50% 45%, #165236 0%, #0e3322 62%, #092016 100%)',
                        }}
                      >
                        {/* Bisca 1-card blind round: visible opponent cards directly on felt */}
                        {hasVisibleOpponentCards && (
                          <div className="flex flex-wrap items-end justify-center gap-3 sm:gap-4">
                            {opponents.map((p) => {
                              const visCard = activeMove.snapshot.opponentVisibleCards?.[p.id];
                              if (!visCard) return null;
                              return (
                                <div
                                  key={`vis-${p.id}`}
                                  className="flex flex-col items-center gap-1"
                                >
                                  <PirateCard suit={visCard.suit} rank={visCard.rank} size="xs" />
                                  <span className="text-[10px] font-semibold text-[#fdf8ec]/90 max-w-[68px] truncate drop-shadow">
                                    {p.name}
                                  </span>
                                </div>
                              );
                            })}
                          </div>
                        )}

                        {/* Stage content (skipped for Dichiarazione/Asta to avoid repeating top verdict banner) */}
                        {!isAuctionOrBid && (calledPreview ? (
                        isSameCalledCard ? (
                          <div className="flex flex-col items-center gap-2">
                            <span className="text-[10px] font-semibold uppercase tracking-wider text-[#6ee7b7] drop-shadow">
                              Carta chiamata{calledPreview.userIsSolo ? ' (1v4)' : ''}
                            </span>
                            <div className="relative">
                              <PirateCard
                                suit={calledPreview.userCard.suit}
                                rank={calledPreview.userCard.rank}
                                size="sm"
                                goldenBorder
                                highlight="winner"
                              />
                              <span className="absolute -top-2 -right-2 inline-flex items-center justify-center w-6 h-6 rounded-full border-2 text-[11px] font-mono-num font-extrabold shadow-md bg-[#10b981] text-[#071f17] border-[#6ee7b7]">
                                ★
                              </span>
                            </div>
                            <span className="text-[11px] font-semibold text-[#fdf8ec]/90 drop-shadow">
                              In linea con Maestro
                            </span>
                          </div>
                        ) : (
                          <div className="flex items-start justify-center gap-6 sm:gap-10">
                            <div className="flex flex-col items-center gap-1.5">
                              <span className="text-[10px] font-semibold uppercase tracking-wider text-[#e6dac3] drop-shadow">
                                La tua scelta{calledPreview.userIsSolo ? ' (1v4)' : ''}
                              </span>
                              <div className="relative">
                                <PirateCard
                                  suit={calledPreview.userCard.suit}
                                  rank={calledPreview.userCard.rank}
                                  size="sm"
                                  highlight="selected"
                                />
                                <span
                                  className={`absolute -top-2 -right-2 inline-flex items-center justify-center w-6 h-6 rounded-full border-2 text-[10px] font-mono-num font-extrabold shadow-md ${CLASSIFICATION_CIRCLE_STYLE[activeMove.classification]}`}
                                >
                                  {clsMeta.symbol}
                                </span>
                              </div>
                            </div>
                            <div className="flex flex-col items-center gap-1.5">
                              <span className="text-[10px] font-semibold uppercase tracking-wider text-[#f5d078] drop-shadow">
                                Maestro{calledPreview.maestroIsSolo ? ' (1v4)' : ''}
                              </span>
                              <div className="relative">
                                <PirateCard
                                  suit={calledPreview.maestroCard.suit}
                                  rank={calledPreview.maestroCard.rank}
                                  size="sm"
                                  goldenBorder
                                  highlight="winner"
                                />
                                <span className="absolute -top-2 -right-2 inline-flex items-center justify-center w-6 h-6 rounded-full border-2 text-[11px] font-mono-num font-extrabold shadow-md bg-[#10b981] text-[#071f17] border-[#6ee7b7]">
                                  ★
                                </span>
                              </div>
                            </div>
                          </div>
                        )
                      ) : isCardPlayMove && trick.length > 0 ? (
                        <div className="flex flex-wrap items-end justify-center gap-x-2 gap-y-3 sm:gap-x-3 w-full">
                          <div
                            className={`flex items-end justify-center ${
                              trick.length >= 3 ? '-space-x-2 sm:space-x-0 sm:gap-3' : 'gap-2 sm:gap-3'
                            }`}
                          >
                            {trick.map((t, idx) => (
                              <div
                                key={`${t.playerId}-${idx}`}
                                className="flex flex-col items-center gap-1 relative"
                              >
                                <PirateCard
                                  suit={t.card.suit}
                                  rank={t.card.rank}
                                  size="sm"
                                  badgeText={
                                    t.aceChoice
                                      ? t.aceChoice === 'max'
                                        ? 'MAX'
                                        : 'MIN'
                                      : undefined
                                  }
                                />
                                <span className="text-[10px] font-semibold text-[#fdf8ec]/90 max-w-[64px] truncate drop-shadow">
                                  {t.playerName}
                                </span>
                              </div>
                            ))}
                          </div>

                          {userCard && (
                            <>
                              <div className="h-20 w-px bg-[#d4a74a]/40 shrink-0 mx-0.5 sm:mx-1 self-center mb-4" />
                              <div className="flex flex-col items-center gap-1 relative">
                                <div className="relative">
                                  <PirateCard
                                    suit={userCard.suit}
                                    rank={userCard.rank}
                                    size="sm"
                                    highlight={activeMove.classification === 'best' ? 'winner' : 'selected'}
                                    badgeText={
                                      activeMove.userAceChoice
                                        ? activeMove.userAceChoice === 'max'
                                          ? 'MAX'
                                          : 'MIN'
                                        : undefined
                                    }
                                  />
                                  <span
                                    title={clsMeta.label}
                                    className={`absolute -top-2 -right-2 inline-flex items-center justify-center w-6 h-6 rounded-full border-2 text-[10px] font-mono-num font-extrabold shadow-md z-10 ${CLASSIFICATION_CIRCLE_STYLE[activeMove.classification]}`}
                                  >
                                    {clsMeta.symbol}
                                  </span>
                                </div>
                                <span className={`text-[10px] font-bold drop-shadow ${clsMeta.textClass}`}>
                                  Tu
                                </span>
                              </div>
                            </>
                          )}
                        </div>
                      ) : isCardPlayMove && userCard ? (
                        <div className="flex items-start justify-center gap-6 sm:gap-10">
                          <div className="flex flex-col items-center gap-1.5">
                            <div className="relative">
                              <PirateCard
                                suit={userCard.suit}
                                rank={userCard.rank}
                                size="sm"
                                highlight={showMaestroDiffOnFelt ? 'selected' : 'winner'}
                                goldenBorder={!showMaestroDiffOnFelt}
                                badgeText={
                                  activeMove.userAceChoice
                                    ? activeMove.userAceChoice === 'max'
                                      ? 'MAX'
                                      : 'MIN'
                                    : undefined
                                }
                              />
                              <span
                                title={clsMeta.label}
                                className={`absolute -top-2 -right-2 inline-flex items-center justify-center w-6 h-6 rounded-full border-2 text-[10px] font-mono-num font-extrabold shadow-md z-10 ${CLASSIFICATION_CIRCLE_STYLE[activeMove.classification]}`}
                              >
                                {clsMeta.symbol}
                              </span>
                            </div>
                            <span className={`text-[11px] font-bold drop-shadow ${clsMeta.textClass}`}>
                              Tu
                            </span>
                          </div>

                          {showMaestroDiffOnFelt && bestCard && (
                            <div className="flex flex-col items-center gap-1.5">
                              <div className="relative">
                                <PirateCard
                                  suit={bestCard.suit}
                                  rank={bestCard.rank}
                                  size="sm"
                                  goldenBorder
                                  highlight="winner"
                                  badgeText={
                                    activeMove.bestAceChoice
                                      ? activeMove.bestAceChoice === 'max'
                                        ? 'MAX'
                                        : 'MIN'
                                      : undefined
                                  }
                                />
                                <span
                                  title="Consigliata da Maestro"
                                  className="absolute -top-2 -right-2 inline-flex items-center justify-center w-6 h-6 rounded-full border-2 text-[11px] font-mono-num font-extrabold shadow-md z-10 bg-[#10b981] text-[#071f17] border-[#6ee7b7]"
                                >
                                  ★
                                </span>
                              </div>
                              <span className="text-[11px] font-bold text-[#f5d078] drop-shadow">
                                Maestro
                              </span>
                            </div>
                          )}
                        </div>
                      ) : (
                        <div className="text-xs font-semibold text-[#e7c97f]/85 text-center px-3 drop-shadow">
                          Apri la presa
                        </div>
                      ))}
                      </div>
                    )}

                    {/* Bottom mahogany human hand tray */}
                    <div className="bg-[#120d09] border-t border-[#d4a74a]/25 px-3 sm:px-4 pt-2.5 pb-3 space-y-1">
                      <div className="flex items-center justify-between px-0.5">
                        <span className="text-[10px] uppercase tracking-wider font-semibold text-[#cbbba0]">
                          La tua mano
                        </span>
                        {humanPlayer && (() => {
                          const humanSub = formatReviewSubLabel(humanPlayer.subLabel);
                          return (
                            <span className="text-[10px] font-mono-num text-[#f5d078] font-semibold">
                              {humanPlayer.roleTag ? `[${humanPlayer.roleTag}] ` : ''}
                              {renderScoreWithHeart(humanPlayer.scoreLabel)}
                              {humanSub ? ` · ${humanSub}` : ''}
                            </span>
                          );
                        })()}
                      </div>

                      <div className="overflow-x-auto pt-3 pb-1 px-1">
                        <div
                          className={`mx-auto w-max flex items-start ${
                            isDenseHand ? '' : 'gap-1.5 sm:gap-2'
                          }`}
                        >
                          {activeMove.snapshot.humanHand.map((card, idx) => {
                            const isMaskedSelf = card.id.startsWith('h-self-');
                            const isUserCard =
                              isCardPlayMove &&
                              !isMaskedSelf &&
                              userCard !== null &&
                              userCard.id === card.id;
                            const isBestCard =
                              isCardPlayMove &&
                              !isMaskedSelf &&
                              bestCard !== null &&
                              bestCard.id === card.id;
                            const showMaestroDiff = isBestCard && !isUserCard;
                            const isLifted = isUserCard || showMaestroDiff;
                            const dimCard = isCardPlayMove && !isLifted;

                            return (
                              <div
                                key={card.id}
                                className={`flex flex-col items-center gap-1 shrink-0 transition-transform ${
                                  isDenseHand && idx > 0 ? '-ml-3.5 sm:-ml-2' : ''
                                } ${
                                  isLifted ? '-translate-y-2 z-20 relative' : 'relative z-0'
                                } ${dimCard ? 'opacity-75' : ''}`}
                              >
                                <div className="relative">
                                  <div
                                    className={`rounded-lg ${
                                      isUserCard
                                        ? `ring-2 ring-offset-1 ring-offset-[#120d09] ${userRingColor}`
                                        : showMaestroDiff
                                          ? 'ring-2 ring-offset-1 ring-offset-[#120d09] ring-[#d4a74a]'
                                          : ''
                                    }`}
                                  >
                                    <PirateCard
                                      suit={card.suit}
                                      rank={card.rank}
                                      size="sm"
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
                                  {isUserCard && (
                                    <span
                                      title={clsMeta.label}
                                      className={`absolute -top-2 -right-1.5 inline-flex items-center justify-center w-5 h-5 rounded-full border text-[9px] font-mono-num font-extrabold shadow-md z-10 ${CLASSIFICATION_CIRCLE_STYLE[activeMove.classification]}`}
                                    >
                                      {clsMeta.symbol}
                                    </span>
                                  )}
                                  {showMaestroDiff && (
                                    <span
                                      title="Consigliata da Maestro"
                                      className="absolute -top-2 -right-1.5 inline-flex items-center justify-center w-5 h-5 rounded-full border text-[9px] font-mono-num font-extrabold shadow-md z-10 bg-[#10b981] text-[#071f17] border-[#6ee7b7]"
                                    >
                                      ★
                                    </span>
                                  )}
                                </div>
                                <span
                                  className={`text-[9px] font-bold leading-none ${
                                    isUserCard
                                      ? clsMeta.textClass
                                      : showMaestroDiff
                                        ? 'text-[#f5d078]'
                                        : 'text-transparent select-none'
                                  }`}
                                >
                                  {isUserCard ? 'Tu' : showMaestroDiff ? 'Maestro' : '.'}
                                </span>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    </div>
                  </div>
                );
              })()}

              {/* Sticky bottom navigation bar with Play/Pause auto-advance */}
              <div className="sticky bottom-2 z-20 rounded-xl bg-[#16100b]/95 backdrop-blur-md border border-[#d4a74a]/30 p-1.5 sm:p-2 flex items-center justify-between gap-1.5 sm:gap-2 shadow-2xl">
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    aria-label="Prima mossa"
                    disabled={activeMoveIdx <= 0}
                    onClick={() => {
                      setIsAutoPlaying(false);
                      setActiveMoveIdx(0);
                    }}
                    className="p-2 rounded-lg border border-white/12 text-[#e6dac3] hover:bg-white/10 disabled:opacity-35 cursor-pointer disabled:cursor-not-allowed"
                  >
                    <ChevronsLeft className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    aria-label="Mossa precedente"
                    disabled={activeMoveIdx <= 0}
                    onClick={() => {
                      setIsAutoPlaying(false);
                      setActiveMoveIdx((i) => Math.max(0, i - 1));
                    }}
                    className="p-2 rounded-lg border border-white/12 text-[#e6dac3] hover:bg-white/10 disabled:opacity-35 cursor-pointer disabled:cursor-not-allowed"
                  >
                    <ChevronLeft className="w-4 h-4" />
                  </button>
                </div>

                <div className="flex items-center gap-1.5 sm:gap-2 min-w-0">
                  <button
                    type="button"
                    data-testid="review-autoplay-btn"
                    aria-label={isAutoPlaying ? 'Pausa scorrimento automatico' : 'Riproduci ogni 2 secondi'}
                    aria-pressed={isAutoPlaying}
                    disabled={activeReport.moves.length <= 1}
                    onClick={handleToggleAutoPlay}
                    className={`p-2 rounded-lg border transition-colors cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed shrink-0 ${
                      isAutoPlaying
                        ? 'bg-[#d4a74a] border-[#f5d078] text-[#140e09]'
                        : 'border-[#d4a74a]/45 bg-[#22180e] text-[#f5d078] hover:bg-[#2f2114]'
                    }`}
                  >
                    {isAutoPlaying ? (
                      <Pause className="w-3.5 h-3.5 fill-current" />
                    ) : (
                      <Play className="w-3.5 h-3.5 fill-current" />
                    )}
                  </button>
                  <div
                    data-testid="review-move-counter"
                    className="text-xs font-mono-num font-bold text-[#f5d078] whitespace-nowrap"
                  >
                    {activeMoveIdx + 1} / {activeReport.moves.length}
                  </div>
                </div>

                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    aria-label="Mossa successiva"
                    disabled={activeMoveIdx >= activeReport.moves.length - 1}
                    onClick={() => {
                      setIsAutoPlaying(false);
                      setActiveMoveIdx((i) => Math.min(activeReport.moves.length - 1, i + 1));
                    }}
                    className="inline-flex items-center gap-1 px-2.5 sm:px-3 py-2 rounded-lg bg-[#d4a74a] hover:bg-[#e5b95f] text-[#140e09] text-xs font-bold disabled:bg-[#2a2016] disabled:text-[#7c6d56] cursor-pointer disabled:cursor-not-allowed transition-colors"
                  >
                    <span className="hidden sm:inline">Avanti</span>
                    <ChevronRight className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    aria-label="Ultima mossa"
                    disabled={activeMoveIdx >= activeReport.moves.length - 1}
                    onClick={() => {
                      setIsAutoPlaying(false);
                      setActiveMoveIdx(activeReport.moves.length - 1);
                    }}
                    className="p-2 rounded-lg border border-white/12 text-[#e6dac3] hover:bg-white/10 disabled:opacity-35 cursor-pointer disabled:cursor-not-allowed"
                  >
                    <ChevronsRight className="w-4 h-4" />
                  </button>
                </div>
              </div>
            </section>

            {/* Desktop side move list */}
            <aside className="hidden lg:block lg:col-span-4 rounded-xl bg-[#16100b] border border-white/10 p-4 space-y-3 max-h-[calc(100dvh-6.5rem)] overflow-y-auto sticky top-18">
              <div className="text-xs font-semibold uppercase tracking-wider text-[#d4a74a]">
                Cronologia Mosse
              </div>
              <MoveListContent
                groupedMoves={groupedMoves}
                activeMoveIdx={activeMoveIdx}
                onSelect={(idx) => {
                  setIsAutoPlaying(false);
                  setActiveMoveIdx(idx);
                }}
              />
            </aside>
          </div>
        )}
      </main>

      {/* Mobile moves drawer */}
      {view === 'replay' && mobileMovesOpen && activeReport && (
        <div
          className="lg:hidden fixed inset-0 z-50 bg-black/75 flex items-end sm:items-center justify-center p-0 sm:p-4"
          role="dialog"
          aria-modal="true"
          onClick={() => setMobileMovesOpen(false)}
        >
          <div
            className="w-full sm:max-w-md max-h-[82dvh] rounded-t-2xl sm:rounded-2xl bg-[#16100b] border border-[#d4a74a]/40 flex flex-col overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between px-4 py-3 border-b border-white/10">
              <span className="text-xs font-semibold uppercase tracking-wider text-[#f5d078]">
                Cronologia Mosse
              </span>
              <button
                type="button"
                aria-label="Chiudi elenco mosse"
                onClick={() => setMobileMovesOpen(false)}
                className="p-1.5 rounded-lg text-[#cbbba0] hover:text-white hover:bg-white/10 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="overflow-y-auto p-3.5">
              <MoveListContent
                groupedMoves={groupedMoves}
                activeMoveIdx={activeMoveIdx}
                onSelect={(idx) => {
                  setIsAutoPlaying(false);
                  setActiveMoveIdx(idx);
                  setMobileMovesOpen(false);
                }}
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default MatchReviewScreen;
