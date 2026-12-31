import type { AceDenariChoice, CardInstance, EngineSuit } from './bisca/biscaEngine';

export type MaestroAccentTone = 'emerald' | 'gold' | 'amber' | 'rose';
export type MaestroMoveGrade =
  | 'best'
  | 'excellent'
  | 'good'
  | 'inaccuracy'
  | 'mistake'
  | 'blunder';

export function gradeFromAdherence(adherence: number, matched: boolean): MaestroMoveGrade {
  if (matched || adherence >= 0.98) return 'best';
  if (adherence >= 0.8) return 'excellent';
  if (adherence >= 0.55) return 'good';
  if (adherence >= 0.38) return 'inaccuracy';
  if (adherence >= 0.18) return 'mistake';
  return 'blunder';
}

export interface MaestroMoveComparison {
  label: string;
  userAction: string;
  maestroAction: string;
  matched: boolean;
  adherence: number; // 0..1
  grade?: MaestroMoveGrade;
}

export interface MaestroHighlightTile {
  title: string;
  value: string;
  subtext?: string;
  badge?: string;
  grade?: MaestroMoveGrade;
}

export interface MaestroHandReviewSummary {
  handNumber: number;
  accuracyPct: number; // 0..100 integer
  estimatedRating: number; // 800..2400 unit precision
  tierLabel: string;
  accentTone: MaestroAccentTone;
  bestMovesCount: number;
  totalDecisionsCount: number;
  keyDivergences: MaestroMoveComparison[];
  highlights?: MaestroHighlightTile[];
  verdictSummary: string;
}

const SUIT_NAME_IT: Readonly<Record<EngineSuit, string>> = {
  denari: 'Denari',
  coppe: 'Coppe',
  spade: 'Spade',
  bastoni: 'Bastoni',
};

export function formatItalianCardLabel(
  card: Pick<CardInstance, 'suit' | 'rank'>,
  aceChoice?: AceDenariChoice
): string {
  const rankName =
    card.rank === 1
      ? 'Asso'
      : card.rank === 8
        ? 'Fante'
        : card.rank === 9
          ? 'Cavallo'
          : card.rank === 10
            ? 'Re'
            : String(card.rank);
  const base = `${rankName} di ${SUIT_NAME_IT[card.suit]}`;
  if (aceChoice) {
    return `${base} (${aceChoice === 'max' ? 'MAX' : 'MIN'})`;
  }
  return base;
}

export function createDeterministicAnalysisRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function computeMaestroRatingFromAccuracy(accuracyPct: number): {
  accuracyPct: number;
  estimatedRating: number;
  tierLabel: string;
  accentTone: MaestroAccentTone;
} {
  const raw = Number.isFinite(accuracyPct)
    ? Math.max(0, Math.min(100, accuracyPct))
    : 0;

  if (raw >= 99.999) {
    return {
      accuracyPct: 100,
      estimatedRating: 2400,
      tierLabel: 'Maestro',
      accentTone: 'emerald',
    };
  }

  const displayAcc = Math.min(99, Math.round(raw));

  if (raw >= 90) {
    return {
      accuracyPct: displayAcc,
      estimatedRating: Math.min(2399, 2150 + Math.round(((raw - 90) / 10) * 250)),
      tierLabel: 'Livello Maestro',
      accentTone: 'emerald',
    };
  }
  if (raw >= 75) {
    return {
      accuracyPct: displayAcc,
      estimatedRating: 1850 + Math.round(((raw - 75) / 15) * 300),
      tierLabel: 'Avanzato',
      accentTone: 'gold',
    };
  }
  if (raw >= 55) {
    return {
      accuracyPct: displayAcc,
      estimatedRating: 1400 + Math.round(((raw - 55) / 20) * 450),
      tierLabel: 'Intermedio',
      accentTone: 'amber',
    };
  }
  return {
    accuracyPct: displayAcc,
    estimatedRating: 800 + Math.round((raw / 55) * 600),
    tierLabel: 'Mozzo',
    accentTone: 'rose',
  };
}

export function buildMaestroVerdictSummary(
  accuracyPct: number,
  matched: number,
  total: number
): string {
  const safeTotal = Math.max(0, total);
  const ratioLabel = safeTotal > 0 ? ` (${matched}/${safeTotal} best moves)` : '';
  if (accuracyPct >= 95) {
    return `Mano impeccabile: aderenza altissima alle best moves di Maestro${ratioLabel}.`;
  }
  if (accuracyPct >= 80) {
    return `Ottima condotta: quasi tutte le decisioni in linea con Maestro${ratioLabel}.`;
  }
  if (accuracyPct >= 60) {
    return `Buona mano con qualche margine: controlla gli scostamenti chiave${ratioLabel}.`;
  }
  return `Mano complicata: diverse scelte lontane dalle best moves consigliate${ratioLabel}.`;
}
