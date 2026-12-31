import {
  buildSimBaseContext,
  getUnseenCards,
  sampleOpponentHandsAvanzato,
  type SimCandidate,
} from './bisca/biscaAi';
import {
  getCardHierarchyIndex,
  isAceOfDenari,
  type AceDenariChoice,
  type BiscaMatchState,
  type CardInstance,
  type EngineSuit,
} from './bisca/biscaEngine';
import {
  chooseBiscaMaestroDeclaration,
  chooseBiscaMaestroPlay,
  simulateRestOfRoundExact2,
} from './bisca/biscaMaestroAi';
import { buildBriscolaPublicKnowledge } from './briscola/briscolaAi';
import {
  getBriscolaCardPoints,
  type BriscolaMatchState,
} from './briscola/briscolaEngine';
import {
  buildBriscolaBayesianProfile,
  cardToCode,
  chooseBriscolaMaestroPlay,
  computeBriscolaWorldWeight,
  evaluateBriscolaMoveInWorld,
  sampleFastConsistentBriscolaWorld,
  simulateBriscolaFullHandFast,
  type BriscolaMaestroTuneParams,
} from './briscola/briscolaMaestroAi';
import {
  analyzeBriscolaHandWithMaestro,
  type BriscolaInitialHandSnapshot,
  type BriscolaMaestroHandAnalysis,
} from './briscola/briscolaMaestroAnalysis';
import {
  computeMaestroRatingFromAccuracy,
  createDeterministicAnalysisRng,
  formatItalianCardLabel,
} from './maestroAnalysis';
import {
  areBiscaCardsEquivalent,
  areBriscolaCardsEquivalent,
  areTressetteCardsEquivalent,
} from './cardEquivalence';
import {
  getBiscaRoundCardCount,
  isBiscaBlindRoundState,
  sortReviewHandForGame,
  type MatchReviewHandSummary,
  type MatchReviewReport,
  type MoveClassification,
  type RecordedMatchDecision,
  type RecordedMatchForReview,
  type ReviewedMove,
  type ReviewTableSnapshot,
} from './matchReview';
import {
  buildPublicKnowledge,
  toFastCard,
} from './tressette/tressetteAi';
import {
  getTressetteIntegerPoints,
  type TressetteMatchState,
} from './tressette/tressetteEngine';
import {
  buildTressetteBayesianProfile,
  chooseTressetteMaestroPlay,
  sampleGuidedDeterminizedHands,
  simulateMaestroHandRollout,
  type TressetteMaestroTuneParams,
} from './tressette/tressetteMaestroAi';

const SUIT_LABEL_IT: Readonly<Record<EngineSuit, string>> = {
  bastoni: 'Bastoni',
  spade: 'Spade',
  coppe: 'Coppe',
  denari: 'Denari',
};

const FAST_TRESSETTE_REVIEW_TUNE: TressetteMaestroTuneParams = {
  forceBudgetMs: 14,
  maxRollouts: 24,
};

const FAST_BRISCOLA_REVIEW_TUNE: BriscolaMaestroTuneParams = {
  worldsEarly: 12,
  worldsMid: 14,
  worlds3Trick: 12,
  worlds2Trick: 18,
  ab3NodeLimit: 320,
  auctionRollouts: 14,
  callRollouts: 16,
};

const PAIRED_EVAL_WORLDS = 12;
const LIVE_EVAL_WORLDS = 8;

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

function yieldToEventLoop(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
}

function hashStringSeed(input: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

function dropForClassification(classification: MoveClassification): number {
  switch (classification) {
    case 'best':
      return 0;
    case 'good':
      return 4;
    case 'inaccuracy':
      return 12;
    case 'mistake':
      return 24;
    case 'blunder':
      return 42;
  }
}

function buildBiscaMatchBase(state: BiscaMatchState, humanId: string): number {
  const alive = state.players.filter((p) => !p.eliminated);
  const human = state.players.find((p) => p.id === humanId);
  if (!human || alive.length === 0) return 0;
  const avgLives = alive.reduce((acc, p) => acc + p.lives, 0) / alive.length;
  return clamp((human.lives - avgLives) * 16, -40, 40);
}

function mapBiscaRoundEvToEval(ev: number): number {
  return clamp(((clamp(ev, -30, 18) - 2) / 22) * 55, -55, 55);
}

function buildBiscaBidHandStrengthEval(state: BiscaMatchState, humanId: string): number {
  const human = state.players.find((p) => p.id === humanId);
  if (!human || human.hand.length === 0) return 0;
  if (isBiscaBlindRoundState(state)) {
    const oppScores = state.players
      .filter((p) => p.id !== humanId && !p.eliminated && p.hand.length > 0 && !p.hand[0].id.startsWith('h-'))
      .map((p) => getCardHierarchyIndex({ playerId: p.id, card: p.hand[0] }));
    if (oppScores.length === 0) return 0;
    const avgOpp = oppScores.reduce((a, b) => a + b, 0) / oppScores.length;
    return clamp(((20 - avgOpp) / 20) * 20, -18, 22);
  }
  const avgIdx =
    human.hand.reduce(
      (acc, card) => acc + getCardHierarchyIndex({ playerId: humanId, card }),
      0
    ) / human.hand.length;
  return clamp(((avgIdx - 20) / 20) * 20, -18, 22);
}

function buildTressetteMatchBase(state: TressetteMatchState, humanId: string): number {
  const human = state.players.find((p) => p.id === humanId);
  if (!human) return 0;
  const avgScore =
    state.players.reduce((acc, p) => acc + p.score, 0) / Math.max(1, state.players.length);
  const target = Math.max(1, state.rules.targetScore);
  return clamp(((avgScore - human.score) / (target * 0.5)) * 42, -42, 42);
}

function mapTressettePenaltyToEval(penalty: number, playerCount: number): number {
  const fairPts = 21 / Math.max(1, playerCount);
  return clamp((fairPts - penalty) * 9.0, -58, 58);
}

function buildBriscolaMatchBase(state: BriscolaMatchState, humanId: string): number {
  const human = state.players.find((p) => p.id === humanId);
  if (!human) return 0;
  const avgScore =
    state.players.reduce((acc, p) => acc + p.score, 0) / Math.max(1, state.players.length);
  const target = Math.max(1, state.rules.targetScore);
  return clamp(((human.score - avgScore) / target) * 35, -38, 38);
}

function mapBriscolaValToEval(val: number): number {
  return clamp((val - 0.5) * 105, -60, 60);
}

function buildBiscaSnapshot(
  state: BiscaMatchState,
  humanId: string,
  extraBadges: string[] = []
): ReviewTableSnapshot {
  const human = state.players.find((p) => p.id === humanId);
  const isBlind = isBiscaBlindRoundState(state);
  const nameById = new Map(state.players.map((p) => [p.id, p.name]));

  const opponentVisibleCards: Record<string, CardInstance> = {};
  if (isBlind) {
    for (const p of state.players) {
      if (p.id !== humanId && p.hand.length > 0 && !p.hand[0].id.startsWith('h-')) {
        opponentVisibleCards[p.id] = p.hand[0];
      }
    }
  }

  const cardsCount = getBiscaRoundCardCount(state);
  const contextBadges = [
    isBlind ? 'Round cieco · 1 carta' : `${cardsCount} carte`,
    ...(human && human.declaration !== null
      ? [`Dichiarato: ${human.declaration} · Prese: ${human.tricksWon}`]
      : []),
    ...extraBadges,
  ];

  return {
    players: state.players.map((p) => ({
      id: p.id,
      name: p.name,
      isBot: p.isBot,
      scoreLabel: `${p.lives} ${p.lives === 1 ? 'vita' : 'vite'}`,
      subLabel:
        p.declaration !== null ? `D:${p.declaration} P:${p.tricksWon}` : p.eliminated ? 'Fuori' : undefined,
    })),
    humanId,
    humanHand: human ? sortReviewHandForGame('bisca', human.hand) : [],
    isBlindRound: isBlind,
    ...(Object.keys(opponentVisibleCards).length > 0 ? { opponentVisibleCards } : {}),
    tableTrick: state.tableTrick.map((t) => ({
      playerId: t.playerId,
      playerName: nameById.get(t.playerId) ?? 'Pirata',
      card: t.card,
      ...(t.aceChoice ? { aceChoice: t.aceChoice } : {}),
    })),
    contextBadges,
  };
}

function buildTressetteSnapshot(
  state: TressetteMatchState,
  humanId: string
): ReviewTableSnapshot {
  const human = state.players.find((p) => p.id === humanId);
  const nameById = new Map(state.players.map((p) => [p.id, p.name]));
  const contextBadges = [
    `Obiettivo: < ${state.rules.targetScore} pt`,
    ...(state.exposedRemovedCard
      ? [`Scartata: ${formatItalianCardLabel(state.exposedRemovedCard)}`]
      : []),
    ...(state.trickIndex === 0 ? ['1ª presa: no Bastoni se possibile'] : []),
  ];

  return {
    players: state.players.map((p) => ({
      id: p.id,
      name: p.name,
      isBot: p.isBot,
      scoreLabel: `${p.score} pt`,
      subLabel: `${getTressetteIntegerPoints(p.handThirds)} pt mano`,
    })),
    humanId,
    humanHand: human ? sortReviewHandForGame('tressette_perdere', human.hand) : [],
    tableTrick: state.tableTrick.map((t) => ({
      playerId: t.playerId,
      playerName: nameById.get(t.playerId) ?? 'Pirata',
      card: t.card,
    })),
    contextBadges,
  };
}

function getBriscolaRoleTagForViewer(
  state: BriscolaMatchState,
  playerId: string,
  viewerId: string
): 'C' | 'S' | '1v4' | null {
  const canSeeRole =
    state.partnerRevealed || state.callerId === viewerId || state.partnerId === viewerId;
  if (!state.callerId) return null;
  if (state.isSoloCall && state.callerId === playerId && canSeeRole) {
    return '1v4';
  }
  if (state.callerId === playerId) return 'C';
  if (state.partnerId === playerId && canSeeRole) return 'S';
  return null;
}

function buildBriscolaSnapshotFromState(
  state: BriscolaMatchState,
  humanId: string
): ReviewTableSnapshot {
  const human = state.players.find((p) => p.id === humanId);
  const nameById = new Map(state.players.map((p) => [p.id, p.name]));
  const contextBadges: string[] = [];
  if (state.briscolaSuit) {
    contextBadges.push(`Briscola: ${SUIT_LABEL_IT[state.briscolaSuit]}`);
  }
  if (state.calledCard && state.auctionBid) {
    contextBadges.push(`${formatItalianCardLabel(state.calledCard)} · ${state.auctionBid}`);
  }

  return {
    players: state.players.map((p) => ({
      id: p.id,
      name: p.name,
      isBot: p.isBot,
      scoreLabel: `${p.score > 0 ? '+' : ''}${p.score} pt`,
      roleTag: getBriscolaRoleTagForViewer(state, p.id, humanId),
    })),
    humanId,
    humanHand: human ? sortReviewHandForGame('briscola_chiamata', human.hand) : [],
    tableTrick: state.tableTrick.map((t) => ({
      playerId: t.playerId,
      playerName: nameById.get(t.playerId) ?? 'Pirata',
      card: t.card,
    })),
    contextBadges,
  };
}

function buildBriscolaSnapshotFromHandStart(
  snapshot: BriscolaInitialHandSnapshot,
  extraBadges: string[] = [],
  calledCardPreview?: ReviewTableSnapshot['calledCardPreview']
): ReviewTableSnapshot {
  return {
    players: snapshot.playersAtHandStart.map((p) => ({
      id: p.id,
      name: p.name,
      isBot: p.isBot,
      scoreLabel: `${p.score > 0 ? '+' : ''}${p.score} pt`,
      roleTag: snapshot.winningCallerId === p.id ? 'C' : null,
    })),
    humanId: snapshot.humanId,
    humanHand: sortReviewHandForGame('briscola_chiamata', snapshot.humanInitialHand),
    tableTrick: [],
    contextBadges: extraBadges,
    ...(calledCardPreview ? { calledCardPreview } : {}),
  };
}

function classifyBiscaBid(diff: number, cardsInRound: number): {
  classification: MoveClassification;
  accuracyScore: number;
  evLoss: number;
} {
  if (diff === 0) return { classification: 'best', accuracyScore: 100, evLoss: 0 };
  if (diff === 1) {
    return cardsInRound >= 3
      ? { classification: 'inaccuracy', accuracyScore: 64, evLoss: 0.35 }
      : { classification: 'mistake', accuracyScore: 38, evLoss: 0.65 };
  }
  if (diff === 2) return { classification: 'mistake', accuracyScore: 26, evLoss: 0.85 };
  return { classification: 'blunder', accuracyScore: 6, evLoss: 1.3 };
}

function buildBiscaPlayReason(params: {
  classification: MoveClassification;
  userCard: CardInstance;
  bestCard: CardInstance;
  userAce?: AceDenariChoice;
  bestAce?: AceDenariChoice;
  humanDeclaration: number | null;
  humanTricksWon: number;
}): string {
  const { classification, userCard, bestCard, userAce, bestAce, humanDeclaration, humanTricksWon } =
    params;
  if (classification === 'best') {
    return userCard.id === bestCard.id && userAce === bestAce
      ? 'Mossa perfetta in linea con Maestro.'
      : 'Carta praticamente equivalente alla migliore di Maestro.';
  }
  if (userCard.id === bestCard.id && isAceOfDenari(userCard) && userAce !== bestAce) {
    return `Sull’Asso di Denari conveniva scegliere ${bestAce === 'max' ? 'MAX' : 'MIN'}.`;
  }
  if (humanDeclaration !== null && humanTricksWon >= humanDeclaration) {
    return `Sei già sazio (${humanTricksWon}/${humanDeclaration}): conveniva evitare rischi di presa.`;
  }
  if (humanDeclaration !== null && humanTricksWon < humanDeclaration) {
    return `Ti mancano ancora prese (${humanTricksWon}/${humanDeclaration}): Maestro preferiva una carta più efficace.`;
  }
  return `Maestro preferiva ${formatItalianCardLabel(bestCard, bestAce)} per preservare le vite.`;
}

function buildTressettePlayReason(params: {
  classification: MoveClassification;
  userCard: CardInstance;
  bestCard: CardInstance;
  tableTrickPts: number;
}): string {
  const { classification, userCard, bestCard, tableTrickPts } = params;
  if (classification === 'best') {
    return userCard.id === bestCard.id
      ? 'Giocata ottimale in linea con Maestro.'
      : 'Scelta equivalente: rischio penalità quasi identico.';
  }
  if (bestCard.suit === 'bastoni' && bestCard.rank === 1 && userCard.id !== bestCard.id) {
    return 'Occasione persa per scaricare l’Asso di Bastoni.';
  }
  if (tableTrickPts >= 1) {
    return 'C’erano punti a terra: Maestro evitava il rischio di prendere la mano.';
  }
  if (userCard.rank === 1 || userCard.rank === 2 || userCard.rank === 3) {
    return 'Carta rischiosa: meglio tenere sotto controllo i punti del seme.';
  }
  return `Maestro preferiva ${formatItalianCardLabel(bestCard)} per ridurre la penalità attesa.`;
}

function buildBriscolaPlayReason(params: {
  classification: MoveClassification;
  userCard: CardInstance;
  bestCard: CardInstance;
  briscolaSuit: EngineSuit | null;
  trickPoints: number;
  partnerRevealed: boolean;
}): string {
  const { classification, userCard, bestCard, briscolaSuit, trickPoints, partnerRevealed } = params;
  if (classification === 'best') {
    return userCard.id === bestCard.id
      ? 'Ottima lettura in linea con Maestro.'
      : 'Carta con valore atteso praticamente identico a Maestro.';
  }
  const userPts = getBriscolaCardPoints(userCard);
  const bestPts = getBriscolaCardPoints(bestCard);
  if (userPts >= 10 && bestPts <= 4) {
    return 'Rischio carico alto: Maestro preferiva una carta più sicura.';
  }
  if (partnerRevealed && bestPts >= 10 && userPts < 10) {
    return 'Conveniva caricare punti per spingere la squadra.';
  }
  if (
    briscolaSuit &&
    userCard.suit === briscolaSuit &&
    bestCard.suit !== briscolaSuit &&
    trickPoints < 10
  ) {
    return 'Taglio anticipato su pochi punti: meglio risparmiare briscole.';
  }
  return `Maestro preferiva ${formatItalianCardLabel(bestCard)} per massimizzare il margine atteso.`;
}

function evaluateBiscaPlayMove(params: {
  stateBefore: BiscaMatchState;
  humanId: string;
  chosenCard: CardInstance;
  chosenAceChoice?: AceDenariChoice;
  rng: () => number;
}): {
  bestCard: CardInstance;
  bestAce?: AceDenariChoice;
  classification: MoveClassification;
  accuracyScore: number;
  evLoss: number;
  evalBefore: number;
  evalAfter: number;
  shortReason: string;
} {
  const { stateBefore, humanId, chosenCard, chosenAceChoice, rng } = params;
  const actorIdx = stateBefore.players.findIndex((p) => p.id === humanId);
  const actor = stateBefore.players[actorIdx];
  const bestMove = chooseBiscaMaestroPlay(stateBefore, humanId, undefined, rng);
  const bestCard = actor?.hand.find((c) => c.id === bestMove.cardId) ?? chosenCard;
  const userAce = isAceOfDenari(chosenCard) ? (chosenAceChoice ?? 'max') : undefined;
  const bestAce = isAceOfDenari(bestCard) ? (bestMove.aceChoice ?? 'max') : undefined;
  const isEquivalent = areBiscaCardsEquivalent(
    stateBefore,
    humanId,
    chosenCard,
    bestCard,
    userAce,
    bestAce
  );
  const matchBase = buildBiscaMatchBase(stateBefore, humanId);

  let evLoss = isEquivalent ? 0 : 0.25;
  let evalBefore = clamp(Math.round(matchBase), -95, 95);
  let evalAfter = evalBefore;

  if (actor && actorIdx >= 0) {
    try {
      const unseenSorted = getUnseenCards(stateBefore, actor.hand);
      const baseCtx = buildSimBaseContext(stateBefore);
      const decls = stateBefore.players.map((p) => p.declaration ?? 0);
      const bestCand: SimCandidate = { card: bestCard, aceChoice: bestAce };
      const userCand: SimCandidate = { card: chosenCard, aceChoice: userAce };

      if (isBiscaBlindRoundState(stateBefore)) {
        const publicHands = stateBefore.players.map((p) => [...p.hand]);
        const bestEv = simulateRestOfRoundExact2(
          stateBefore,
          actorIdx,
          actorIdx,
          publicHands,
          decls,
          bestCand,
          false,
          baseCtx
        );
        const userEv = isEquivalent
          ? bestEv
          : simulateRestOfRoundExact2(
              stateBefore,
              actorIdx,
              actorIdx,
              publicHands,
              decls,
              userCand,
              false,
              baseCtx
            );
        evalBefore = clamp(Math.round(matchBase + mapBiscaRoundEvToEval(bestEv)), -95, 95);
        evalAfter = isEquivalent
          ? evalBefore
          : clamp(Math.round(matchBase + mapBiscaRoundEvToEval(userEv)), -95, 95);
        evLoss = isEquivalent ? 0 : Math.max(0, bestEv - userEv) / 27.5;
      } else {
        const worldCount = isEquivalent ? LIVE_EVAL_WORLDS : PAIRED_EVAL_WORLDS;
        let bestSum = 0;
        let userSum = 0;
        let validWorlds = 0;
        for (let w = 0; w < worldCount; w++) {
          const sampled = sampleOpponentHandsAvanzato(stateBefore, actorIdx, unseenSorted, rng);
          const bEv = simulateRestOfRoundExact2(
            stateBefore,
            actorIdx,
            actorIdx,
            sampled.hands,
            decls,
            bestCand,
            false,
            baseCtx
          );
          bestSum += bEv;
          userSum += isEquivalent
            ? bEv
            : simulateRestOfRoundExact2(
                stateBefore,
                actorIdx,
                actorIdx,
                sampled.hands,
                decls,
                userCand,
                false,
                baseCtx
              );
          validWorlds += 1;
        }
        if (validWorlds > 0) {
          const avgBest = bestSum / validWorlds;
          const avgUser = userSum / validWorlds;
          evalBefore = clamp(Math.round(matchBase + mapBiscaRoundEvToEval(avgBest)), -95, 95);
          evalAfter = isEquivalent
            ? evalBefore
            : clamp(Math.round(matchBase + mapBiscaRoundEvToEval(avgUser)), -95, 95);
          evLoss = isEquivalent ? 0 : Math.max(0, avgBest - avgUser) / 27.5;
        }
      }
    } catch {
      evLoss = isEquivalent ? 0 : 0.35;
    }
  }

  if (isEquivalent) {
    return {
      bestCard: chosenCard,
      bestAce: userAce,
      classification: 'best',
      accuracyScore: 100,
      evLoss: 0,
      evalBefore,
      evalAfter,
      shortReason: 'Mossa perfetta in linea con Maestro.',
    };
  }

  let classification: MoveClassification;
  let accuracyScore: number;
  if (evLoss <= 0.04) {
    classification = 'best';
    accuracyScore = 98;
  } else if (evLoss <= 0.14) {
    classification = 'good';
    accuracyScore = 86;
  } else if (evLoss <= 0.3) {
    classification = 'inaccuracy';
    accuracyScore = 62;
  } else if (evLoss <= 0.55) {
    classification = 'mistake';
    accuracyScore = 32;
  } else {
    classification = 'blunder';
    accuracyScore = 6;
  }

  return {
    bestCard,
    bestAce,
    classification,
    accuracyScore,
    evLoss,
    evalBefore,
    evalAfter,
    shortReason: buildBiscaPlayReason({
      classification,
      userCard: chosenCard,
      bestCard,
      userAce,
      bestAce,
      humanDeclaration: actor?.declaration ?? null,
      humanTricksWon: actor?.tricksWon ?? 0,
    }),
  };
}

function evaluateTressettePlayMove(params: {
  stateBefore: TressetteMatchState;
  humanId: string;
  chosenCard: CardInstance;
  rng: () => number;
}): {
  bestCard: CardInstance;
  classification: MoveClassification;
  accuracyScore: number;
  evLoss: number;
  evalBefore: number;
  evalAfter: number;
  shortReason: string;
} {
  const { stateBefore, humanId, chosenCard, rng } = params;
  const actorIdx = stateBefore.players.findIndex((p) => p.id === humanId);
  const bestCard = chooseTressetteMaestroPlay(
    stateBefore,
    humanId,
    rng,
    FAST_TRESSETTE_REVIEW_TUNE
  );
  const tableTrickPts = getTressetteIntegerPoints(
    stateBefore.tableTrick.reduce((acc, t) => acc + toFastCard(t.card).thirds, 0)
  );
  const isEquivalent = areTressetteCardsEquivalent(stateBefore, humanId, chosenCard, bestCard);
  const matchBase = buildTressetteMatchBase(stateBefore, humanId);

  let evLoss = isEquivalent ? 0 : 1.0;
  let evalBefore = clamp(Math.round(matchBase), -95, 95);
  let evalAfter = evalBefore;

  if (actorIdx >= 0) {
    try {
      const info = buildPublicKnowledge(stateBefore, actorIdx);
      const profile = buildTressetteBayesianProfile(stateBefore, info);
      const bestFast = toFastCard(bestCard);
      const userFast = toFastCard(chosenCard);
      const exactEndgame = stateBefore.players[actorIdx].hand.length <= 2;
      const worldCount = isEquivalent ? LIVE_EVAL_WORLDS : PAIRED_EVAL_WORLDS;

      let bestWeightedSum = 0;
      let userWeightedSum = 0;
      let weightTotal = 0;
      for (let w = 0; w < worldCount; w++) {
        const sampled = sampleGuidedDeterminizedHands(stateBefore, info, profile, rng);
        const weight = Math.max(0.05, sampled.weight);
        // Lower penalty is better in Tressette a perdere!
        const bestPenalty = simulateMaestroHandRollout(
          stateBefore,
          info,
          sampled.hands,
          bestFast,
          exactEndgame
        );
        const userPenalty = isEquivalent
          ? bestPenalty
          : simulateMaestroHandRollout(
              stateBefore,
              info,
              sampled.hands,
              userFast,
              exactEndgame
            );
        bestWeightedSum += bestPenalty * weight;
        userWeightedSum += userPenalty * weight;
        weightTotal += weight;
      }
      if (weightTotal > 0) {
        const avgBestPen = bestWeightedSum / weightTotal;
        const avgUserPen = userWeightedSum / weightTotal;
        evalBefore = clamp(
          Math.round(matchBase + mapTressettePenaltyToEval(avgBestPen, stateBefore.players.length)),
          -95,
          95
        );
        evalAfter = isEquivalent
          ? evalBefore
          : clamp(
              Math.round(
                matchBase + mapTressettePenaltyToEval(avgUserPen, stateBefore.players.length)
              ),
              -95,
              95
            );
        evLoss = isEquivalent ? 0 : Math.max(0, avgUserPen - avgBestPen);
      }
    } catch {
      evLoss = isEquivalent ? 0 : 1.0;
    }
  }

  if (isEquivalent) {
    return {
      bestCard: chosenCard,
      classification: 'best',
      accuracyScore: 100,
      evLoss: 0,
      evalBefore,
      evalAfter,
      shortReason: 'Giocata ottimale in linea con Maestro.',
    };
  }

  let classification: MoveClassification;
  let accuracyScore: number;
  if (evLoss <= 0.18) {
    classification = 'best';
    accuracyScore = 98;
  } else if (evLoss <= 0.6) {
    classification = 'good';
    accuracyScore = 86;
  } else if (evLoss <= 1.5) {
    classification = 'inaccuracy';
    accuracyScore = 62;
  } else if (evLoss <= 3.2) {
    classification = 'mistake';
    accuracyScore = 32;
  } else {
    classification = 'blunder';
    accuracyScore = 6;
  }

  return {
    bestCard,
    classification,
    accuracyScore,
    evLoss,
    evalBefore,
    evalAfter,
    shortReason: buildTressettePlayReason({
      classification,
      userCard: chosenCard,
      bestCard,
      tableTrickPts,
    }),
  };
}

function evaluateBriscolaAuctionDecision(
  snapshot: BriscolaInitialHandSnapshot,
  analysis: BriscolaMaestroHandAnalysis
): {
  classification: MoveClassification;
  accuracyScore: number;
  evLoss: number;
  userActionLabel: string;
  bestActionLabel: string;
  shortReason: string;
} {
  const userMax = snapshot.humanMaxBid;
  const maestroMax = analysis.maestroMaxBid;
  const userActionLabel =
    userMax !== null ? `Fino a ${userMax}${snapshot.humanWonAuction ? ' (vinta)' : ''}` : 'Folda';
  const bestActionLabel =
    maestroMax !== null
      ? analysis.maestroWouldOpenOnly
        ? `Apre a ${maestroMax} poi folda`
        : `Fino a ${maestroMax}`
      : 'Folda';

  if (maestroMax === null) {
    if (userMax === null) {
      return {
        classification: 'best',
        accuracyScore: 100,
        evLoss: 0,
        userActionLabel,
        bestActionLabel,
        shortReason: 'Fold corretto: mano troppo debole per forzare l’asta.',
      };
    }
    const over = userMax - 61;
    const cls: MoveClassification =
      over <= 3 ? 'inaccuracy' : over <= 9 ? 'mistake' : 'blunder';
    const acc = cls === 'inaccuracy' ? 62 : cls === 'mistake' ? 32 : 6;
    return {
      classification: cls,
      accuracyScore: acc,
      evLoss: over <= 3 ? 0.14 : over <= 9 ? 0.28 : 0.5,
      userActionLabel,
      bestActionLabel,
      shortReason: 'Asta troppo ottimistica rispetto alla forza della mano iniziale.',
    };
  }

  if (userMax === null) {
    const gap = maestroMax - 61;
    const cls: MoveClassification =
      gap <= 3 ? 'good' : gap <= 8 ? 'inaccuracy' : gap <= 15 ? 'mistake' : 'blunder';
    const acc = cls === 'good' ? 86 : cls === 'inaccuracy' ? 64 : cls === 'mistake' ? 34 : 10;
    return {
      classification: cls,
      accuracyScore: acc,
      evLoss: cls === 'good' ? 0.06 : cls === 'inaccuracy' ? 0.15 : cls === 'mistake' ? 0.28 : 0.45,
      userActionLabel,
      bestActionLabel,
      shortReason: `Fold prudente: con questa mano Maestro arrivava fino a ${maestroMax}.`,
    };
  }

  const diff = Math.abs(userMax - maestroMax);
  if (diff <= 2) {
    return {
      classification: 'best',
      accuracyScore: 100,
      evLoss: 0,
      userActionLabel,
      bestActionLabel,
      shortReason: 'Valutazione d’asta perfettamente allineata a Maestro.',
    };
  }
  if (diff <= 5) {
    return {
      classification: 'good',
      accuracyScore: 86,
      evLoss: 0.06,
      userActionLabel,
      bestActionLabel,
      shortReason: 'Rilancio sensato, molto vicino alla stima di Maestro.',
    };
  }
  if (diff <= 10) {
    return {
      classification: 'inaccuracy',
      accuracyScore: 62,
      evLoss: 0.15,
      userActionLabel,
      bestActionLabel,
      shortReason:
        userMax > maestroMax
          ? `Rilancio leggermente alto rispetto al limite di Maestro (${maestroMax}).`
          : `Ti sei fermato presto: Maestro spingeva fino a ${maestroMax}.`,
    };
  }
  if (diff <= 18) {
    return {
      classification: 'mistake',
      accuracyScore: 32,
      evLoss: 0.28,
      userActionLabel,
      bestActionLabel,
      shortReason:
        userMax > maestroMax
          ? `Sovrastima della mano: Maestro si fermava a ${maestroMax}.`
          : `Sottostima della mano: Maestro valutava almeno ${maestroMax}.`,
    };
  }
  return {
    classification: 'blunder',
    accuracyScore: 6,
    evLoss: 0.48,
    userActionLabel,
    bestActionLabel,
    shortReason:
      userMax > maestroMax
        ? `Rilancio eccessivo (${userMax} vs ${maestroMax} stimati da Maestro).`
        : `Occasione mancata con una mano fortissima (${maestroMax} per Maestro).`,
  };
}

function evaluateBriscolaCallDecision(params: {
  snapshot: BriscolaInitialHandSnapshot;
  analysis: BriscolaMaestroHandAnalysis;
  chosenCard: CardInstance;
  isSolo: boolean;
  rng: () => number;
}): {
  classification: MoveClassification;
  accuracyScore: number;
  evLoss: number;
  evalBefore: number;
  evalAfter: number;
  shortReason: string;
} {
  const { snapshot, analysis, chosenCard, isSolo, rng } = params;
  const maestroCard = analysis.maestroCalledCard;
  const bid = snapshot.winningAuctionBid ?? analysis.evaluatedBid;
  const isSame = chosenCard.id === maestroCard.id;

  const avgScore =
    snapshot.playersAtHandStart.reduce((acc, p) => acc + p.score, 0) /
    Math.max(1, snapshot.playersAtHandStart.length);
  const humanStart = snapshot.playersAtHandStart.find((p) => p.id === snapshot.humanId);
  const matchBase = clamp(
    (((humanStart?.score ?? 0) - avgScore) / Math.max(1, snapshot.rules.targetScore)) * 35,
    -38,
    38
  );

  let evLoss = isSame ? 0 : 0.14;
  let evalBefore = clamp(Math.round(matchBase), -95, 95);
  let evalAfter = evalBefore;
  try {
    let userWins = 0;
    let maestroWins = 0;
    const rollouts = isSame ? 10 : 14;
    for (let i = 0; i < rollouts; i++) {
      const seed = Math.floor(rng() * 1e9);
      const rUser = createDeterministicAnalysisRng(seed);
      const rMaestro = createDeterministicAnalysisRng(seed);
      const maestroWon =
        simulateBriscolaFullHandFast(
          snapshot.humanInitialHand,
          maestroCard,
          analysis.maestroIsSolo,
          bid,
          rMaestro
        ) >= bid;
      if (maestroWon) maestroWins += 1;
      if (isSame) {
        if (maestroWon) userWins += 1;
      } else if (
        simulateBriscolaFullHandFast(snapshot.humanInitialHand, chosenCard, isSolo, bid, rUser) >=
        bid
      ) {
        userWins += 1;
      }
    }
    const maestroWr = maestroWins / rollouts;
    const userWr = userWins / rollouts;
    evalBefore = clamp(Math.round(matchBase + clamp((maestroWr - 0.5) * 115, -58, 58)), -95, 95);
    evalAfter = isSame
      ? evalBefore
      : clamp(Math.round(matchBase + clamp((userWr - 0.5) * 115, -58, 58)), -95, 95);
    evLoss = isSame ? 0 : Math.max(0, maestroWr - userWr);
  } catch {
    evLoss = isSame ? 0 : 0.16;
  }

  if (isSame) {
    return {
      classification: 'best',
      accuracyScore: 100,
      evLoss: 0,
      evalBefore,
      evalAfter,
      shortReason: isSolo
        ? 'Chiamata 1vs4 perfetta in linea con Maestro.'
        : 'Carta chiamata ottimale in linea con Maestro.',
    };
  }

  let classification: MoveClassification;
  let accuracyScore: number;
  if (evLoss <= 0.03) {
    classification = 'best';
    accuracyScore = 98;
  } else if (evLoss <= 0.09) {
    classification = 'good';
    accuracyScore = 86;
  } else if (evLoss <= 0.18) {
    classification = 'inaccuracy';
    accuracyScore = 62;
  } else if (evLoss <= 0.32) {
    classification = 'mistake';
    accuracyScore = 32;
  } else {
    classification = 'blunder';
    accuracyScore = 6;
  }

  const shortReason =
    classification === 'best'
      ? 'Chiamata altrettanto efficace rispetto alla prima scelta di Maestro.'
      : isSolo !== analysis.maestroIsSolo
        ? analysis.maestroIsSolo
          ? 'Con questa mano Maestro avrebbe osato la chiamata 1vs4.'
          : 'La chiamata 1vs4 era rischiosa: Maestro preferiva cercare un socio.'
        : `Maestro preferiva chiamare ${formatItalianCardLabel(maestroCard)} per un margine più solido.`;

  return { classification, accuracyScore, evLoss, evalBefore, evalAfter, shortReason };
}

function evaluateBriscolaPlayMove(params: {
  stateBefore: BriscolaMatchState;
  humanId: string;
  chosenCard: CardInstance;
  rng: () => number;
}): {
  bestCard: CardInstance;
  classification: MoveClassification;
  accuracyScore: number;
  evLoss: number;
  evalBefore: number;
  evalAfter: number;
  shortReason: string;
} {
  const { stateBefore, humanId, chosenCard, rng } = params;
  const bestCard = chooseBriscolaMaestroPlay(
    stateBefore,
    humanId,
    rng,
    undefined,
    FAST_BRISCOLA_REVIEW_TUNE
  );
  const trickPoints = stateBefore.tableTrick.reduce(
    (acc, t) => acc + getBriscolaCardPoints(t.card),
    0
  );
  const isEquivalent = areBriscolaCardsEquivalent(stateBefore, humanId, chosenCard, bestCard);
  const matchBase = buildBriscolaMatchBase(stateBefore, humanId);

  let evLoss = isEquivalent ? 0 : 0.16;
  let evalBefore = clamp(Math.round(matchBase), -95, 95);
  let evalAfter = evalBefore;
  try {
    const knowledge = buildBriscolaPublicKnowledge(stateBefore, humanId);
    const profile = buildBriscolaBayesianProfile(stateBefore, knowledge);
    const unseenCodes = new Int8Array(knowledge.unseenCards.map((c) => cardToCode(c)));
    const calledCardCode = cardToCode(stateBefore.calledCard!);
    const trumpSuitIdx = Math.floor(calledCardCode / 10);
    const auctionBid = stateBefore.auctionBid ?? 61;
    const bestCode = cardToCode(bestCard);
    const userCode = cardToCode(chosenCard);
    const worldCount = isEquivalent ? LIVE_EVAL_WORLDS : PAIRED_EVAL_WORLDS;

    let bestWeightedSum = 0;
    let userWeightedSum = 0;
    let weightTotal = 0;
    for (let w = 0; w < worldCount; w++) {
      const world = sampleFastConsistentBriscolaWorld(
        stateBefore,
        knowledge,
        unseenCodes,
        calledCardCode,
        rng
      );
      const weight = Math.max(
        0.05,
        computeBriscolaWorldWeight(world, profile, knowledge.viewerIdx, trumpSuitIdx)
      );
      // Higher value is better in Briscola!
      const bestVal = evaluateBriscolaMoveInWorld({
        state: stateBefore,
        world,
        viewerIdx: knowledge.viewerIdx,
        callerIdx: knowledge.callerIdx,
        trumpSuit: trumpSuitIdx,
        calledCardCode,
        auctionBid,
        firstCardCode: bestCode,
        ab3NodeLimit: 320,
      });
      const userVal = isEquivalent
        ? bestVal
        : evaluateBriscolaMoveInWorld({
            state: stateBefore,
            world,
            viewerIdx: knowledge.viewerIdx,
            callerIdx: knowledge.callerIdx,
            trumpSuit: trumpSuitIdx,
            calledCardCode,
            auctionBid,
            firstCardCode: userCode,
            ab3NodeLimit: 320,
          });
      bestWeightedSum += bestVal * weight;
      userWeightedSum += userVal * weight;
      weightTotal += weight;
    }
    if (weightTotal > 0) {
      const avgBestVal = bestWeightedSum / weightTotal;
      const avgUserVal = userWeightedSum / weightTotal;
      evalBefore = clamp(Math.round(matchBase + mapBriscolaValToEval(avgBestVal)), -95, 95);
      evalAfter = isEquivalent
        ? evalBefore
        : clamp(Math.round(matchBase + mapBriscolaValToEval(avgUserVal)), -95, 95);
      evLoss = isEquivalent ? 0 : Math.max(0, avgBestVal - avgUserVal);
    }
  } catch {
    evLoss = isEquivalent ? 0 : 0.16;
  }

  if (isEquivalent) {
    return {
      bestCard: chosenCard,
      classification: 'best',
      accuracyScore: 100,
      evLoss: 0,
      evalBefore,
      evalAfter,
      shortReason: 'Ottima lettura in linea con Maestro.',
    };
  }

  let classification: MoveClassification;
  let accuracyScore: number;
  if (evLoss <= 0.03) {
    classification = 'best';
    accuracyScore = 98;
  } else if (evLoss <= 0.09) {
    classification = 'good';
    accuracyScore = 86;
  } else if (evLoss <= 0.2) {
    classification = 'inaccuracy';
    accuracyScore = 62;
  } else if (evLoss <= 0.38) {
    classification = 'mistake';
    accuracyScore = 32;
  } else {
    classification = 'blunder';
    accuracyScore = 6;
  }

  return {
    bestCard,
    classification,
    accuracyScore,
    evLoss,
    evalBefore,
    evalAfter,
    shortReason: buildBriscolaPlayReason({
      classification,
      userCard: chosenCard,
      bestCard,
      briscolaSuit: stateBefore.briscolaSuit,
      trickPoints,
      partnerRevealed: stateBefore.partnerRevealed,
    }),
  };
}

export interface EvaluateMatchReviewOptions {
  onProgress?: (done: number, total: number, handNumber: number) => void;
  isCancelled?: () => boolean;
}

/**
 * Evaluates a full recorded match asynchronously on the client using the real Maestro AI.
 * Yields between decisions so the UI stays responsive at 60fps during the loading screen.
 */
export async function evaluateMatchReviewAsync(
  record: RecordedMatchForReview,
  options?: EvaluateMatchReviewOptions
): Promise<MatchReviewReport | null> {
  const { meta, decisions } = record;
  const total = decisions.length;
  const baseSeed = hashStringSeed(meta.id);
  const briscolaAnalysisCache = new Map<number, BriscolaMaestroHandAnalysis>();

  const counts: Record<MoveClassification, number> = {
    best: 0,
    good: 0,
    inaccuracy: 0,
    mistake: 0,
    blunder: 0,
  };

  const moves: ReviewedMove[] = [];
  let weightedAccSum = 0;
  let weightTotal = 0;

  for (let i = 0; i < total; i++) {
    if (options?.isCancelled?.()) return null;

    const decision = decisions[i];
    const rng = createDeterministicAnalysisRng((baseSeed ^ ((i + 1) * 2654435761)) >>> 0);
    let reviewed: ReviewedMove;
    let weight = 1.0;

    if (decision.kind === 'bisca_bid') {
      weight = 1.5;
      const bestBid = chooseBiscaMaestroDeclaration(decision.stateBefore, meta.humanId, rng);
      const diff = Math.abs(decision.chosenBid - bestBid);
      const cls = classifyBiscaBid(diff, decision.cardsInRound);
      const matchBase = buildBiscaMatchBase(decision.stateBefore, meta.humanId);
      const handStrengthEval = buildBiscaBidHandStrengthEval(decision.stateBefore, meta.humanId);
      const evalBefore = clamp(Math.round(matchBase + handStrengthEval), -90, 90);
      const evalAfter = clamp(
        Math.round(evalBefore - diff * (decision.cardsInRound <= 2 ? 26 : 18)),
        -95,
        95
      );
      const shortReason =
        diff === 0
          ? 'Dichiarazione perfetta in linea con Maestro.'
          : decision.chosenBid > bestBid
            ? 'Dichiarazione troppo ottimistica: rischi di perdere vite.'
            : 'Dichiarazione prudente rispetto alla forza della mano.';
      reviewed = {
        index: i,
        handNumber: decision.handNumber,
        stepLabel: 'Dichiarazione',
        kind: decision.kind,
        classification: cls.classification,
        accuracyScore: cls.accuracyScore,
        evalBefore,
        evalAfter,
        evLoss: cls.evLoss,
        userActionLabel: `${decision.chosenBid} ${decision.chosenBid === 1 ? 'presa' : 'prese'}`,
        bestActionLabel: `${bestBid} ${bestBid === 1 ? 'presa' : 'prese'}`,
        userCard: null,
        bestCard: null,
        shortReason,
        snapshot: buildBiscaSnapshot(decision.stateBefore, meta.humanId, ['Fase Dichiarazioni']),
      };
    } else if (decision.kind === 'bisca_play') {
      const ev = evaluateBiscaPlayMove({
        stateBefore: decision.stateBefore,
        humanId: meta.humanId,
        chosenCard: decision.chosenCard,
        chosenAceChoice: decision.chosenAceChoice,
        rng,
      });
      reviewed = {
        index: i,
        handNumber: decision.handNumber,
        stepLabel: `Presa ${decision.trickNumber}`,
        kind: decision.kind,
        classification: ev.classification,
        accuracyScore: ev.accuracyScore,
        evalBefore: ev.evalBefore,
        evalAfter: ev.evalAfter,
        evLoss: ev.evLoss,
        userActionLabel: formatItalianCardLabel(decision.chosenCard, decision.chosenAceChoice),
        bestActionLabel: formatItalianCardLabel(ev.bestCard, ev.bestAce),
        userCard: decision.chosenCard,
        ...(decision.chosenAceChoice ? { userAceChoice: decision.chosenAceChoice } : {}),
        bestCard: ev.bestCard,
        ...(ev.bestAce ? { bestAceChoice: ev.bestAce } : {}),
        shortReason: ev.shortReason,
        snapshot: buildBiscaSnapshot(decision.stateBefore, meta.humanId),
      };
    } else if (decision.kind === 'tressette_play') {
      const ev = evaluateTressettePlayMove({
        stateBefore: decision.stateBefore,
        humanId: meta.humanId,
        chosenCard: decision.chosenCard,
        rng,
      });
      reviewed = {
        index: i,
        handNumber: decision.handNumber,
        stepLabel: `Presa ${decision.trickNumber}`,
        kind: decision.kind,
        classification: ev.classification,
        accuracyScore: ev.accuracyScore,
        evalBefore: ev.evalBefore,
        evalAfter: ev.evalAfter,
        evLoss: ev.evLoss,
        userActionLabel: formatItalianCardLabel(decision.chosenCard),
        bestActionLabel: formatItalianCardLabel(ev.bestCard),
        userCard: decision.chosenCard,
        bestCard: ev.bestCard,
        shortReason: ev.shortReason,
        snapshot: buildTressetteSnapshot(decision.stateBefore, meta.humanId),
      };
    } else if (decision.kind === 'briscola_auction') {
      weight = 1.5;
      let cached = briscolaAnalysisCache.get(decision.roundIndex);
      if (!cached) {
        cached = analyzeBriscolaHandWithMaestro(decision.snapshot);
        briscolaAnalysisCache.set(decision.roundIndex, cached);
      }
      const ev = evaluateBriscolaAuctionDecision(decision.snapshot, cached);
      const avgScore =
        decision.snapshot.playersAtHandStart.reduce((acc, p) => acc + p.score, 0) /
        Math.max(1, decision.snapshot.playersAtHandStart.length);
      const humanStart = decision.snapshot.playersAtHandStart.find(
        (p) => p.id === meta.humanId
      );
      const matchBase = clamp(
        (((humanStart?.score ?? 0) - avgScore) / Math.max(1, decision.snapshot.rules.targetScore)) *
          35,
        -38,
        38
      );
      const handPotential =
        cached.maestroMaxBid === null ? -8 : clamp((cached.maestroMaxBid - 63) * 1.4, 2, 32);
      const evalBefore = clamp(Math.round(matchBase + handPotential), -90, 90);
      const evalAfter = clamp(evalBefore - dropForClassification(ev.classification), -95, 95);
      reviewed = {
        index: i,
        handNumber: decision.handNumber,
        stepLabel: 'Asta',
        kind: decision.kind,
        classification: ev.classification,
        accuracyScore: ev.accuracyScore,
        evalBefore,
        evalAfter,
        evLoss: ev.evLoss,
        userActionLabel: ev.userActionLabel,
        bestActionLabel: ev.bestActionLabel,
        userCard: null,
        bestCard: null,
        shortReason: ev.shortReason,
        snapshot: buildBriscolaSnapshotFromHandStart(decision.snapshot, [
          'Fase Asta',
          ...(decision.snapshot.winningAuctionBid
            ? [`Asta vinta: ${decision.snapshot.winningAuctionBid}`]
            : []),
        ]),
      };
    } else if (decision.kind === 'briscola_call') {
      weight = 1.5;
      let cached = briscolaAnalysisCache.get(decision.roundIndex);
      if (!cached) {
        cached = analyzeBriscolaHandWithMaestro(decision.snapshot);
        briscolaAnalysisCache.set(decision.roundIndex, cached);
      }
      const ev = evaluateBriscolaCallDecision({
        snapshot: decision.snapshot,
        analysis: cached,
        chosenCard: decision.chosenCard,
        isSolo: decision.isSolo,
        rng,
      });
      reviewed = {
        index: i,
        handNumber: decision.handNumber,
        stepLabel: 'Carta chiamata',
        kind: decision.kind,
        classification: ev.classification,
        accuracyScore: ev.accuracyScore,
        evalBefore: ev.evalBefore,
        evalAfter: ev.evalAfter,
        evLoss: ev.evLoss,
        userActionLabel: `${formatItalianCardLabel(decision.chosenCard)}${decision.isSolo ? ' (1vs4)' : ''}`,
        bestActionLabel: `${formatItalianCardLabel(cached.maestroCalledCard)}${cached.maestroIsSolo ? ' (1vs4)' : ''}`,
        userCard: decision.chosenCard,
        bestCard: cached.maestroCalledCard,
        shortReason: ev.shortReason,
        snapshot: buildBriscolaSnapshotFromHandStart(
          decision.snapshot,
          [
            'Scelta Carta Chiamata',
            `Asta: ${decision.snapshot.winningAuctionBid ?? cached.evaluatedBid}`,
          ],
          {
            userCard: decision.chosenCard,
            maestroCard: cached.maestroCalledCard,
            userIsSolo: decision.isSolo,
            maestroIsSolo: cached.maestroIsSolo,
          }
        ),
      };
    } else {
      const ev = evaluateBriscolaPlayMove({
        stateBefore: decision.stateBefore,
        humanId: meta.humanId,
        chosenCard: decision.chosenCard,
        rng,
      });
      reviewed = {
        index: i,
        handNumber: decision.handNumber,
        stepLabel: `Presa ${decision.trickNumber}`,
        kind: decision.kind,
        classification: ev.classification,
        accuracyScore: ev.accuracyScore,
        evalBefore: ev.evalBefore,
        evalAfter: ev.evalAfter,
        evLoss: ev.evLoss,
        userActionLabel: formatItalianCardLabel(decision.chosenCard),
        bestActionLabel: formatItalianCardLabel(ev.bestCard),
        userCard: decision.chosenCard,
        bestCard: ev.bestCard,
        shortReason: ev.shortReason,
        snapshot: buildBriscolaSnapshotFromState(decision.stateBefore, meta.humanId),
      };
    }

    counts[reviewed.classification] += 1;
    weightedAccSum += reviewed.accuracyScore * weight;
    weightTotal += weight;
    moves.push(reviewed);

    options?.onProgress?.(i + 1, total, decision.handNumber);
    if (i < total - 1) {
      await yieldToEventLoop();
    }
  }

  const accuracyPct = weightTotal > 0 ? Math.round(weightedAccSum / weightTotal) : 100;
  const ratingInfo = computeMaestroRatingFromAccuracy(accuracyPct);

  const outcomeByHand = new Map<number, string>();
  for (const h of meta.handOutcomes) {
    outcomeByHand.set(h.handNumber, h.summaryLabel);
  }
  const byHand = new Map<number, ReviewedMove[]>();
  for (const m of moves) {
    const arr = byHand.get(m.handNumber);
    if (arr) arr.push(m);
    else byHand.set(m.handNumber, [m]);
  }
  const hands: MatchReviewHandSummary[] = Array.from(byHand.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([handNumber, handMoves]) => {
      const avg =
        handMoves.reduce((acc, m) => acc + m.accuracyScore, 0) / Math.max(1, handMoves.length);
      return {
        handNumber,
        accuracyPct: Math.round(avg),
        movesCount: handMoves.length,
        summaryLabel: outcomeByHand.get(handNumber) ?? '',
      };
    });

  return {
    version: 1,
    analyzedAt: Date.now(),
    accuracyPct: ratingInfo.accuracyPct,
    estimatedRating: ratingInfo.estimatedRating,
    tierLabel: ratingInfo.tierLabel,
    accentTone: ratingInfo.accentTone,
    counts,
    hands,
    moves,
  };
}
