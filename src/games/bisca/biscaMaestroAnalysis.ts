import {
  isAceOfDenari,
  type AceDenariChoice,
  type BiscaMatchState,
  type CardInstance,
} from './biscaEngine';
import {
  chooseBiscaMaestroDeclaration,
  chooseBiscaMaestroPlay,
} from './biscaMaestroAi';
import { areBiscaCardsEquivalent } from '../cardEquivalence';
import {
  buildMaestroVerdictSummary,
  computeMaestroRatingFromAccuracy,
  createDeterministicAnalysisRng,
  formatItalianCardLabel,
  gradeFromAdherence,
  type MaestroHandReviewSummary,
  type MaestroHighlightTile,
  type MaestroMoveComparison,
  type MaestroMoveGrade,
} from '../maestroAnalysis';

export interface BiscaRecordedDeclaration {
  stateBefore: BiscaMatchState;
  chosenBid: number;
}

export interface BiscaRecordedPlay {
  trickNumber: number; // 1-based within round
  stateBefore: BiscaMatchState;
  chosenCard: CardInstance;
  chosenAceChoice?: AceDenariChoice;
}

export interface BiscaRoundDecisionsRecord {
  roundIndex: number;
  roundNumber: number; // 1-based
  humanId: string;
  declaration?: BiscaRecordedDeclaration;
  plays: BiscaRecordedPlay[];
}

function hashBiscaSeed(record: BiscaRoundDecisionsRecord): number {
  let h = (record.roundIndex + 1) * 2654435761;
  for (const p of record.plays) {
    for (let i = 0; i < p.chosenCard.id.length; i++) {
      h = Math.imul(h ^ p.chosenCard.id.charCodeAt(i), 16777619) >>> 0;
    }
  }
  return h >>> 0;
}

/**
 * Evaluates a player's offline Bisca round decisions (declaration + non-forced plays)
 * against the real Maestro AI using strictly the recorded public/own-hand states.
 */
export function analyzeBiscaRoundWithMaestro(
  record: BiscaRoundDecisionsRecord
): MaestroHandReviewSummary {
  const baseSeed = hashBiscaSeed(record);
  let weightedSum = 0;
  let totalWeight = 0;
  let matchedCount = 0;
  let totalDecisionsCount = 0;
  const divergences: MaestroMoveComparison[] = [];
  const highlights: MaestroHighlightTile[] = [];

  if (record.declaration) {
    const { stateBefore, chosenBid } = record.declaration;
    const rng = createDeterministicAnalysisRng(baseSeed ^ 0x13579bdf);
    const maestroBid = chooseBiscaMaestroDeclaration(stateBefore, record.humanId, rng);
    const diff = Math.abs(chosenBid - maestroBid);
    const adherence =
      diff === 0 ? 1.0 : diff === 1 ? 0.45 : diff === 2 ? 0.15 : 0.0;
    const matched = diff === 0;
    const weight = record.plays.length > 0 ? 2.0 : 1.0;
    const cardsInRound =
      stateBefore.roundSequence && stateBefore.roundSequence.length > 0
        ? (stateBefore.roundSequence[stateBefore.roundIndex % stateBefore.roundSequence.length] ??
            stateBefore.rules.initialCards)
        : stateBefore.rules.initialCards;
    const declGrade: MaestroMoveGrade =
      diff === 0
        ? 'best'
        : diff === 1
          ? cardsInRound >= 3
            ? 'inaccuracy'
            : 'mistake'
          : diff === 2
            ? 'mistake'
            : 'blunder';

    weightedSum += adherence * weight;
    totalWeight += weight;
    totalDecisionsCount += 1;
    if (matched) matchedCount += 1;

    highlights.push({
      title: 'Dichiarazione Maestro',
      value: `${maestroBid} ${maestroBid === 1 ? 'presa' : 'prese'}`,
      subtext: `Tu: ${chosenBid}`,
      grade: declGrade,
    });

    if (!matched) {
      divergences.push({
        label: 'Dichiarazione',
        userAction: String(chosenBid),
        maestroAction: String(maestroBid),
        matched: false,
        adherence,
        grade: declGrade,
      });
    }
  }

  for (const play of record.plays) {
    const rng = createDeterministicAnalysisRng(baseSeed ^ (play.trickNumber * 977));
    const maestroMove = chooseBiscaMaestroPlay(play.stateBefore, record.humanId, undefined, rng);
    const actor = play.stateBefore.players.find((p) => p.id === record.humanId);
    const maestroCard =
      actor?.hand.find((c) => c.id === maestroMove.cardId) ?? play.chosenCard;

    const chosenAce = isAceOfDenari(play.chosenCard)
      ? (play.chosenAceChoice ?? 'max')
      : undefined;
    const maestroAce = isAceOfDenari(maestroCard)
      ? (maestroMove.aceChoice ?? 'max')
      : undefined;

    const matched = areBiscaCardsEquivalent(
      play.stateBefore,
      record.humanId,
      play.chosenCard,
      maestroCard,
      chosenAce,
      maestroAce
    );
    const sameCard = play.chosenCard.id === maestroCard.id;

    let adherence = 0.0;
    if (matched) {
      adherence = 1.0;
    } else if (sameCard && isAceOfDenari(play.chosenCard)) {
      adherence = 0.2;
    } else if (
      play.chosenCard.suit === maestroCard.suit &&
      Math.abs(play.chosenCard.rank - maestroCard.rank) <= 2
    ) {
      adherence = 0.35;
    }

    weightedSum += adherence;
    totalWeight += 1.0;
    totalDecisionsCount += 1;
    if (matched) matchedCount += 1;

    if (!matched) {
      divergences.push({
        label: `Presa ${play.trickNumber}`,
        userAction: formatItalianCardLabel(play.chosenCard, chosenAce),
        maestroAction: formatItalianCardLabel(maestroCard, maestroAce),
        matched: false,
        adherence,
        grade: gradeFromAdherence(adherence, false),
      });
    }
  }

  const rawAccuracy = totalWeight > 0 ? (weightedSum / totalWeight) * 100 : 100;
  const ratingInfo = computeMaestroRatingFromAccuracy(rawAccuracy);
  const keyDivergences = [...divergences]
    .sort((a, b) => a.adherence - b.adherence)
    .slice(0, 3);

  return {
    handNumber: record.roundNumber,
    accuracyPct: ratingInfo.accuracyPct,
    estimatedRating: ratingInfo.estimatedRating,
    tierLabel: ratingInfo.tierLabel,
    accentTone: ratingInfo.accentTone,
    bestMovesCount: matchedCount,
    totalDecisionsCount,
    keyDivergences,
    highlights,
    verdictSummary: buildMaestroVerdictSummary(
      ratingInfo.accuracyPct,
      matchedCount,
      totalDecisionsCount
    ),
  };
}
