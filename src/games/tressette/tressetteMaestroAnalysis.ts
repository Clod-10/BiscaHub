import type { CardInstance } from '../bisca/biscaEngine';
import type { TressetteMatchState } from './tressetteEngine';
import {
  chooseTressetteMaestroPlay,
  type TressetteMaestroTuneParams,
} from './tressetteMaestroAi';
import { areTressetteCardsEquivalent } from '../cardEquivalence';
import {
  buildMaestroVerdictSummary,
  computeMaestroRatingFromAccuracy,
  createDeterministicAnalysisRng,
  formatItalianCardLabel,
  gradeFromAdherence,
  type MaestroHandReviewSummary,
  type MaestroMoveComparison,
} from '../maestroAnalysis';

export interface TressetteRecordedPlay {
  trickNumber: number; // 1-based within hand
  stateBefore: TressetteMatchState;
  chosenCard: CardInstance;
}

export interface TressetteHandDecisionsRecord {
  roundIndex: number;
  handNumber: number; // 1-based
  humanId: string;
  plays: TressetteRecordedPlay[];
}

const FAST_TRESSETTE_ANALYSIS_TUNE: TressetteMaestroTuneParams = {
  forceBudgetMs: 12,
  maxRollouts: 24,
};

function hashTressetteSeed(record: TressetteHandDecisionsRecord): number {
  let h = (record.roundIndex + 1) * 2654435761;
  for (const p of record.plays) {
    for (let i = 0; i < p.chosenCard.id.length; i++) {
      h = Math.imul(h ^ p.chosenCard.id.charCodeAt(i), 16777619) >>> 0;
    }
  }
  return h >>> 0;
}

function isLiscioZeroPoint(card: Pick<CardInstance, 'rank'>): boolean {
  return card.rank >= 4 && card.rank <= 7;
}

function isFigureCard(card: Pick<CardInstance, 'rank'>): boolean {
  return card.rank >= 8 && card.rank <= 10;
}

/**
 * Evaluates a player's non-forced offline Tressette a perdere plays against
 * the real Maestro AI using strictly the recorded public/own-hand states.
 */
export function analyzeTressetteHandWithMaestro(
  record: TressetteHandDecisionsRecord
): MaestroHandReviewSummary {
  const baseSeed = hashTressetteSeed(record);
  let adherenceSum = 0;
  let matchedCount = 0;
  const divergences: MaestroMoveComparison[] = [];

  for (const play of record.plays) {
    const rng = createDeterministicAnalysisRng(baseSeed ^ (play.trickNumber * 977));
    const maestroCard = chooseTressetteMaestroPlay(
      play.stateBefore,
      record.humanId,
      rng,
      FAST_TRESSETTE_ANALYSIS_TUNE
    );
    const matched = areTressetteCardsEquivalent(
      play.stateBefore,
      record.humanId,
      play.chosenCard,
      maestroCard
    );

    let adherence = 0.0;
    if (matched) {
      adherence = 1.0;
      matchedCount += 1;
    } else if (play.chosenCard.suit === maestroCard.suit) {
      if (isLiscioZeroPoint(play.chosenCard) && isLiscioZeroPoint(maestroCard)) {
        adherence = 0.55;
      } else if (isFigureCard(play.chosenCard) && isFigureCard(maestroCard)) {
        adherence = 0.4;
      } else {
        adherence = 0.2;
      }
    }

    adherenceSum += adherence;

    if (!matched) {
      divergences.push({
        label: `Presa ${play.trickNumber}`,
        userAction: formatItalianCardLabel(play.chosenCard),
        maestroAction: formatItalianCardLabel(maestroCard),
        matched: false,
        adherence,
        grade: gradeFromAdherence(adherence, false),
      });
    }
  }

  const total = record.plays.length;
  const rawAccuracy = total > 0 ? (adherenceSum / total) * 100 : 100;
  const ratingInfo = computeMaestroRatingFromAccuracy(rawAccuracy);
  const keyDivergences = [...divergences]
    .sort((a, b) => a.adherence - b.adherence)
    .slice(0, 3);

  return {
    handNumber: record.handNumber,
    accuracyPct: ratingInfo.accuracyPct,
    estimatedRating: ratingInfo.estimatedRating,
    tierLabel: ratingInfo.tierLabel,
    accentTone: ratingInfo.accentTone,
    bestMovesCount: matchedCount,
    totalDecisionsCount: total,
    keyDivergences,
    highlights: [
      {
        title: 'Aderenza prese',
        value: `${matchedCount}/${total} best moves`,
        subtext: 'Escluse giocate obbligate',
        grade: gradeFromAdherence(rawAccuracy / 100, matchedCount === total),
      },
    ],
    verdictSummary: buildMaestroVerdictSummary(ratingInfo.accuracyPct, matchedCount, total),
  };
}
