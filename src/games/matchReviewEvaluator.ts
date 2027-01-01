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
  refineWorlds: 0,
  maxCandidatesEarly: 6,
  maxTimeMs: 0,
};

const PAIRED_EVAL_WORLDS = 12;
const LIVE_EVAL_WORLDS = 8;

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

function interpolateAccuracy(
  evLoss: number,
  loLoss: number,
  hiLoss: number,
  hiScore: number,
  loScore: number
): number {
  if (hiLoss <= loLoss) return hiScore;
  const t = clamp((evLoss - loLoss) / (hiLoss - loLoss), 0, 1);
  return Math.round((hiScore - t * (hiScore - loScore)) * 10) / 10;
}

function getTressetteRankStrength(rank: number): number {
  switch (rank) {
    case 3:
      return 9;
    case 2:
      return 8;
    case 1:
      return 7;
    case 10:
      return 6;
    case 9:
      return 5;
    case 8:
      return 4;
    case 7:
      return 3;
    case 6:
      return 2;
    case 5:
      return 1;
    default:
      return 0;
  }
}

function getBriscolaRankStrength(rank: number): number {
  switch (rank) {
    case 1:
      return 9;
    case 3:
      return 8;
    case 10:
      return 7;
    case 9:
      return 6;
    case 8:
      return 5;
    case 7:
      return 4;
    case 6:
      return 3;
    case 5:
      return 2;
    case 4:
      return 1;
    default:
      return 0;
  }
}

function enrichOptimalReasonForNegativeBar(params: {
  decision: RecordedMatchDecision;
  humanId: string;
  baseReason: string;
  evalAfter: number;
  prevMove: ReviewedMove | null;
}): string {
  const { decision, humanId, baseReason, evalAfter, prevMove } = params;
  const sameHand = prevMove !== null && prevMove.handNumber === decision.handNumber;
  const barDrop = prevMove ? evalAfter - prevMove.evalAfter : 0;
  const isNegative = evalAfter <= -12;
  const isDropping = prevMove !== null && barDrop <= -8;
  if (!isNegative && !isDropping) return baseReason;

  const dropPrefix = isDropping
    ? 'La barra scende nonostante la scelta valida:'
    : 'La barra resta negativa nonostante la scelta valida:';

  if (decision.kind === 'bisca_bid') {
    const state = decision.stateBefore;
    const human = state.players.find((p) => p.id === humanId);
    const base = buildBiscaMatchBase(state, humanId);
    if (isBiscaBlindRoundState(state)) {
      return `${dropPrefix} nel round cieco gli avversari mostrano carte scoperte molto forti${human && base <= -6 ? ` e hai ${human.lives} ♥` : ''}.`;
    }
    if (human && base <= -6) {
      return `${dropPrefix} parti con ${human.lives} ♥ contro una media più alta al tavolo.`;
    }
    if (human && human.hand.length > 0) {
      const avgIdx =
        human.hand.reduce((acc, c) => acc + getCardHierarchyIndex({ playerId: humanId, card: c }), 0) /
        human.hand.length;
      if (avgIdx <= 19) {
        return `${dropPrefix} hai carte medio-basse in mano che offrono poca presa sicura.`;
      }
      return `${dropPrefix} le carte ricevute si trovano nella fascia centrale (né assi sicuri né scarti bassi), rendendo la dichiarazione delicata.`;
    }
    return `${dropPrefix} la posizione di partenza in questo round è in salita.`;
  }

  if (decision.kind === 'bisca_play') {
    const state = decision.stateBefore;
    const human = state.players.find((p) => p.id === humanId);
    const base = buildBiscaMatchBase(state, humanId);
    const cardsCount = getBiscaRoundCardCount(state);
    const sumDecls = state.players.reduce(
      (acc, p) => acc + (!p.eliminated && p.declaration !== null ? p.declaration : 0),
      0
    );
    const tableMax =
      state.tableTrick.length > 0
        ? Math.max(
            ...state.tableTrick.map((t) =>
              getCardHierarchyIndex({ playerId: t.playerId, card: t.card, aceChoice: t.aceChoice })
            )
          )
        : -1;

    if (human && human.declaration !== null) {
      const missing = human.declaration - human.tricksWon;
      const isSatisfied = human.tricksWon === human.declaration;
      const handIdxs = human.hand.map((c) => getCardHierarchyIndex({ playerId: humanId, card: c }));
      const maxHandIdx = handIdxs.length > 0 ? Math.max(...handIdxs) : 0;
      const avgHandIdx =
        handIdxs.length > 0 ? handIdxs.reduce((a, b) => a + b, 0) / handIdxs.length : 20;

      if (human.tricksWon > human.declaration) {
        return `${dropPrefix} hai già superato la dichiarazione (${human.tricksWon}/${human.declaration}), ma questa carta limita ulteriori perdite.`;
      }
      if (human.tricksWon + human.hand.length < human.declaration) {
        return `${dropPrefix} con ${human.hand.length} ${human.hand.length === 1 ? 'carta rimasta' : 'carte rimaste'} non puoi più arrivare a ${human.declaration} prese; stai limitando il danno.`;
      }
      if (missing > 0 && missing === human.hand.length) {
        return `${dropPrefix} devi vincere tutte le ultime ${missing} prese (${human.tricksWon}/${human.declaration}), margine d’errore zero.`;
      }
      if (isSatisfied && maxHandIdx >= 26) {
        return `${dropPrefix} sei già a ${human.tricksWon}/${human.declaration} prese ma hai ancora carte alte in mano che rischiano di farti prendere; questa è la difesa più sicura.`;
      }
      if (missing > 0 && avgHandIdx <= 19) {
        return `${dropPrefix} ti ${missing === 1 ? 'manca 1 presa' : `mancano ${missing} prese`} (${human.tricksWon}/${human.declaration}) con carte medio-basse in mano: la salita è ripida anche giocando al meglio.`;
      }
      if (tableMax >= 30 && missing > 0) {
        return `${dropPrefix} sul tavolo c’è già una carta molto alta mentre ti mancano prese (${human.tricksWon}/${human.declaration}): questa mossa è la migliore per difendere il resto del round.`;
      }
      if (tableMax >= 0 && tableMax <= 14 && isSatisfied) {
        return `${dropPrefix} sul tavolo ci sono carte basse e sei già sazio (${human.tricksWon}/${human.declaration}): il rischio di prendere resta alto, ma questa è la scelta migliore.`;
      }
      if (sumDecls > cardsCount && missing > 0) {
        return `${dropPrefix} c’è pressione al tavolo (${sumDecls} dichiarate su ${cardsCount} carte) e ti ${missing === 1 ? 'manca ancora 1 presa' : `mancano ancora ${missing} prese`} (${human.tricksWon}/${human.declaration}).`;
      }
      if (sumDecls < cardsCount && isSatisfied) {
        return `${dropPrefix} mancano prese dichiarate al tavolo (${sumDecls} su ${cardsCount} carte) e sei già a ${human.tricksWon}/${human.declaration}: qualcuno dovrà prendere di più.`;
      }
      if (base <= -6) {
        return `${dropPrefix} parti con ${human.lives} ♥ contro una media più alta al tavolo, quindi ogni margine conta il doppio.`;
      }
      return `${dropPrefix} obiettivo ancora aperto (${human.tricksWon}/${human.declaration} prese, ${human.hand.length} ${human.hand.length === 1 ? 'carta rimasta' : 'carte rimaste'}): il rischio di perdere una vita resta concreto anche con la giocata migliore.`;
    }
    if (human && base <= -6) {
      return `${dropPrefix} parti con ${human.lives} ♥ contro una media più alta al tavolo.`;
    }
    return baseReason;
  }

  if (decision.kind === 'tressette_play') {
    const state = decision.stateBefore;
    const human = state.players.find((p) => p.id === humanId);
    const base = buildTressetteMatchBase(state, humanId);
    const hasAceBastoni = state.tableTrick.some(
      (t) => t.card.suit === 'bastoni' && t.card.rank === 1
    );
    const tablePts = getTressetteIntegerPoints(
      state.tableTrick.reduce((acc, t) => acc + toFastCard(t.card).thirds, 0)
    );
    const handPts = human ? getTressetteIntegerPoints(human.handThirds) : 0;
    const highCount = human
      ? human.hand.filter((c) => c.rank === 1 || c.rank === 2 || c.rank === 3).length
      : 0;

    if (hasAceBastoni) {
      return `${dropPrefix} c’è l’Asso di Bastoni a terra (+11 punti a chi prende), e stai riducendo al minimo il rischio.`;
    }
    if (tablePts >= 2) {
      return `${dropPrefix} sul tavolo ci sono già ${tablePts} pt in palio che alzano la penalità attesa della presa.`;
    }
    if (isDropping && sameHand && handPts >= 5) {
      return `${dropPrefix} hai già accumulato ${handPts} pt in questa mano; la giocata serve a contenere ulteriori penalità.`;
    }
    if (highCount >= 2) {
      return `${dropPrefix} hai ancora ${highCount} carte alte (Assi/2/3) in mano difficili da evitare fino a fine mano.`;
    }
    if (human && base <= -6) {
      return `${dropPrefix} il tuo punteggio (${human.score} pt) è sopra la media del tavolo, quindi la valutazione parte bassa.`;
    }
    return `${dropPrefix} tra i ${tablePts} pt a terra e i ${handPts} pt già presi nella mano, il margine di sicurezza resta stretto.`;
  }

  if (decision.kind === 'briscola_auction') {
    const snap = decision.snapshot;
    const avgScore =
      snap.playersAtHandStart.reduce((acc, p) => acc + p.score, 0) /
      Math.max(1, snap.playersAtHandStart.length);
    const humanStart = snap.playersAtHandStart.find((p) => p.id === humanId);
    const scoreGap = (humanStart?.score ?? 0) - avgScore;
    if (scoreGap < -4) {
      return `${dropPrefix} parti sotto la media punteggio del tavolo (${humanStart?.score ?? 0} pt).`;
    }
    return `${dropPrefix} la mano iniziale ha pochi punti/briscole e offre poca spinta in asta.`;
  }

  if (decision.kind === 'briscola_call') {
    const bid = decision.snapshot.winningAuctionBid ?? 61;
    if (bid >= 75) {
      return `${dropPrefix} l’asta vinta a ${bid} pt è molto impegnativa per qualsiasi carta chiamata.`;
    }
    return `${dropPrefix} raggiungere ${bid} pt con questa asta resta impegnativo anche con la chiamata migliore.`;
  }

  // briscola_play
  const state = decision.stateBefore;
  const human = state.players.find((p) => p.id === humanId);
  const base = buildBriscolaMatchBase(state, humanId);
  const trickPts = state.tableTrick.reduce((acc, t) => acc + getBriscolaCardPoints(t.card), 0);
  const trumpOnTable = state.briscolaSuit
    ? state.tableTrick.some((t) => t.card.suit === state.briscolaSuit)
    : false;
  const bid = state.auctionBid ?? 61;
  const isAttacker =
    state.callerId === humanId ||
    ((state.partnerRevealed || state.partnerId === humanId) && state.partnerId === humanId);
  const remainingTricks = human ? human.hand.length : 0;

  if (trickPts >= 10) {
    return `${dropPrefix} ci sono ${trickPts} pt a terra e gli avversari hanno ancora il controllo della presa.`;
  }
  if (trumpOnTable) {
    return `${dropPrefix} è già uscita briscola sul tavolo, riducendo le opzioni per questa presa.`;
  }
  if (isDropping && sameHand) {
    return `${dropPrefix} le prese già andate agli avversari rendono più difficile ${isAttacker ? `arrivare a ${bid} pt` : `fermare il chiamante sotto ${bid} pt`} (${remainingTricks} ${remainingTricks === 1 ? 'presa rimasta' : 'prese rimaste'}).`;
  }
  if (base <= -6) {
    return `${dropPrefix} il distacco di punteggio in classifica (${human ? `${human.score > 0 ? '+' : ''}${human.score} pt` : 'sotto media'}) pesa sulla barra.`;
  }
  return `${dropPrefix} con l’asta fissata a ${bid} pt e ${remainingTricks} ${remainingTricks === 1 ? 'presa rimasta' : 'prese rimaste'}, il margine per il tuo schieramento resta stretto.`;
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
    case 'excellent':
      return 2;
    case 'good':
      return 5;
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
    ...extraBadges,
  ];

  return {
    players: state.players.map((p) => ({
      id: p.id,
      name: p.name,
      isBot: p.isBot,
      scoreLabel: `${p.lives} ♥`,
      subLabel: p.eliminated
        ? 'Affondato'
        : p.declaration !== null
          ? state.phase === 'BIDDING'
            ? `Dichiara ${p.declaration}`
            : `Prese ${p.tricksWon}/${p.declaration}`
          : undefined,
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
  stateBefore: BiscaMatchState;
  humanId: string;
  userCard: CardInstance;
  bestCard: CardInstance;
  userAce?: AceDenariChoice;
  bestAce?: AceDenariChoice;
  humanDeclaration: number | null;
  humanTricksWon: number;
}): string {
  const {
    classification,
    stateBefore,
    humanId,
    userCard,
    bestCard,
    userAce,
    bestAce,
    humanDeclaration,
    humanTricksWon,
  } = params;
  if (classification === 'best') {
    return userCard.id === bestCard.id && userAce === bestAce
      ? 'Mossa perfetta in linea con Maestro.'
      : 'Carta praticamente equivalente alla migliore di Maestro.';
  }
  const bestLabel = formatItalianCardLabel(bestCard, bestAce);
  if (classification === 'excellent') {
    return `Scelta quasi perfetta: scarto minimo rispetto a ${bestLabel}.`;
  }
  if (userCard.id === bestCard.id && isAceOfDenari(userCard) && userAce !== bestAce) {
    return `Sull’Asso di Denari conveniva scegliere ${bestAce === 'max' ? 'MAX' : 'MIN'} per gestire meglio il numero di prese.`;
  }
  const tableMax =
    stateBefore.tableTrick.length > 0
      ? Math.max(
          ...stateBefore.tableTrick.map((t) =>
            getCardHierarchyIndex({ playerId: t.playerId, card: t.card, aceChoice: t.aceChoice })
          )
        )
      : -1;
  const userIdx = getCardHierarchyIndex({ playerId: humanId, card: userCard, aceChoice: userAce });
  const bestIdx = getCardHierarchyIndex({ playerId: humanId, card: bestCard, aceChoice: bestAce });

  if (humanDeclaration !== null && humanTricksWon >= humanDeclaration) {
    if (tableMax >= 0 && userIdx > tableMax && bestIdx < tableMax) {
      return `Sei già sazio (${humanTricksWon}/${humanDeclaration}): hai superato il tavolo quando ${bestLabel} ti lasciava perdere la presa.`;
    }
    if (tableMax >= 0 && userIdx < tableMax && bestIdx < tableMax && bestIdx > userIdx) {
      return `Sei già sazio (${humanTricksWon}/${humanDeclaration}): meglio scaricare ${bestLabel} restando sotto per non rischiare prese future.`;
    }
    if (tableMax < 0 && userIdx > bestIdx) {
      return `Sei già sazio (${humanTricksWon}/${humanDeclaration}): aprendo con ${bestLabel} rischiavi molto meno di prendere.`;
    }
    return `Sei già sazio (${humanTricksWon}/${humanDeclaration}): ${bestLabel} ti proteggeva meglio da prese indesiderate.`;
  }
  if (humanDeclaration !== null && humanTricksWon < humanDeclaration) {
    const missing = humanDeclaration - humanTricksWon;
    if (tableMax >= 0 && bestIdx > tableMax && userIdx < tableMax) {
      return `Ti ${missing === 1 ? 'manca 1 presa' : `mancano ${missing} prese`} (${humanTricksWon}/${humanDeclaration}): con ${bestLabel} potevi prendere ora.`;
    }
    if (tableMax >= 0 && userIdx > bestIdx && bestIdx > tableMax) {
      return `Ti ${missing === 1 ? 'manca 1 presa' : `mancano ${missing} prese`}: bastava ${bestLabel} per vincere la presa risparmiando una carta più forte.`;
    }
    return `Ti ${missing === 1 ? 'manca 1 presa' : `mancano ${missing} prese`} (${humanTricksWon}/${humanDeclaration}): Maestro preferiva ${bestLabel} per il controllo del round.`;
  }
  return `Maestro preferiva ${bestLabel} per preservare le vite.`;
}

function buildTressettePlayReason(params: {
  classification: MoveClassification;
  stateBefore: TressetteMatchState;
  userCard: CardInstance;
  bestCard: CardInstance;
  tableTrickPts: number;
}): string {
  const { classification, stateBefore, userCard, bestCard, tableTrickPts } = params;
  if (classification === 'best') {
    return userCard.id === bestCard.id
      ? 'Giocata ottimale in linea con Maestro.'
      : 'Scelta equivalente: rischio penalità quasi identico.';
  }
  const bestLabel = formatItalianCardLabel(bestCard);
  if (classification === 'excellent') {
    return `Scelta quasi perfetta: penalità attesa quasi identica a ${bestLabel}.`;
  }
  const userLabel = formatItalianCardLabel(userCard);
  const hasAceBastoniOnTable = stateBefore.tableTrick.some(
    (t) => t.card.suit === 'bastoni' && t.card.rank === 1
  );
  if (bestCard.suit === 'bastoni' && bestCard.rank === 1 && userCard.id !== bestCard.id) {
    return 'Occasione persa per scaricare subito l’Asso di Bastoni (+11 pt di penalità).';
  }
  if (userCard.suit === 'bastoni' && userCard.rank === 1 && userCard.id !== bestCard.id) {
    return `Giocare l’Asso di Bastoni qui è molto rischioso: Maestro preferiva ${bestLabel}.`;
  }
  const leadSuit = stateBefore.tableTrick[0]?.card.suit ?? null;
  if (leadSuit) {
    const userFollows = userCard.suit === leadSuit;
    const bestFollows = bestCard.suit === leadSuit;
    if (!userFollows && !bestFollows) {
      return `Fuori seme conviene togliere la carta più pericolosa: ${bestLabel} scaricava rischio meglio di ${userLabel}.`;
    }
    const tableLeadCards = stateBefore.tableTrick.filter((t) => t.card.suit === leadSuit);
    const maxTableStrength = Math.max(
      ...tableLeadCards.map((t) => getTressetteRankStrength(t.card.rank))
    );
    const userStr = getTressetteRankStrength(userCard.rank);
    const bestStr = getTressetteRankStrength(bestCard.rank);
    if (userFollows && bestFollows && userStr > maxTableStrength && bestStr < maxTableStrength) {
      if (hasAceBastoniOnTable) {
        return `C’è l’Asso di Bastoni a terra: ${bestLabel} ti faceva stare sotto ed evitare la presa.`;
      }
      return tableTrickPts >= 1
        ? `C’erano ${tableTrickPts} pt a terra: con ${bestLabel} restavi sotto evitando di prendere.`
        : `Hai preso il comando della presa quando ${bestLabel} ti lasciava passare sotto senza rischi.`;
    }
    if (userFollows && bestFollows && userStr < maxTableStrength && bestStr < maxTableStrength && bestStr > userStr) {
      return `Qui eri già coperto: scaricare ${bestLabel} eliminava una carta più alta riducendo il rischio futuro.`;
    }
  } else {
    const userStr = getTressetteRankStrength(userCard.rank);
    const bestStr = getTressetteRankStrength(bestCard.rank);
    if (userStr > bestStr) {
      return `Aprendo con ${userLabel} ti esponi troppo a prendere: meglio partire con ${bestLabel}.`;
    }
    return `Maestro apriva con ${bestLabel} per gestire meglio i semi e limitare i punti presi.`;
  }
  if (tableTrickPts >= 1) {
    return `C’erano ${tableTrickPts} pt a terra: Maestro preferiva ${bestLabel} per contenere la penalità.`;
  }
  return `Maestro preferiva ${bestLabel} per ridurre la penalità attesa nella mano.`;
}

function buildBriscolaPlayReason(params: {
  classification: MoveClassification;
  stateBefore: BriscolaMatchState;
  userCard: CardInstance;
  bestCard: CardInstance;
  briscolaSuit: EngineSuit | null;
  trickPoints: number;
  partnerRevealed: boolean;
}): string {
  const {
    classification,
    stateBefore,
    userCard,
    bestCard,
    briscolaSuit,
    trickPoints,
    partnerRevealed,
  } = params;
  if (classification === 'best') {
    return userCard.id === bestCard.id
      ? 'Ottima lettura in linea con Maestro.'
      : 'Carta con valore atteso praticamente identico a Maestro.';
  }
  const bestLabel = formatItalianCardLabel(bestCard);
  if (classification === 'excellent') {
    return `Scelta quasi perfetta: margine atteso vicinissimo a ${bestLabel}.`;
  }
  const userPts = getBriscolaCardPoints(userCard);
  const bestPts = getBriscolaCardPoints(bestCard);
  const userIsTrump = Boolean(briscolaSuit && userCard.suit === briscolaSuit);
  const bestIsTrump = Boolean(briscolaSuit && bestCard.suit === briscolaSuit);

  if (userPts >= 10 && bestPts <= 4) {
    return `Hai esposto un carico da ${userPts} pt: Maestro preferiva ${bestLabel} per non regalarlo.`;
  }
  if (partnerRevealed && bestPts >= 10 && userPts < 10) {
    return `La squadra aveva margine per incassare: conveniva caricare ${bestLabel} (+${bestPts} pt).`;
  }
  if (bestIsTrump && !userIsTrump && trickPoints >= 10) {
    return `Sul tavolo ci sono già ${trickPoints} pt: tagliare con ${bestLabel} valeva la presa.`;
  }
  if (userIsTrump && !bestIsTrump && trickPoints < 10) {
    return `Taglio anticipato su pochi punti (${trickPoints} pt): meglio risparmiare briscole giocando ${bestLabel}.`;
  }
  if (userIsTrump && bestIsTrump) {
    const userStr = getBriscolaRankStrength(userCard.rank);
    const bestStr = getBriscolaRankStrength(bestCard.rank);
    return userStr > bestStr
      ? `Hai sprecato una briscola troppo alta: bastava ${bestLabel}.`
      : `Tra le briscole, ${bestLabel} assicurava un controllo migliore della presa.`;
  }
  if (stateBefore.tableTrick.length === 0) {
    return `Aprendo la presa, ${bestLabel} protegge meglio i punti e lascia più opzioni al tuo schieramento.`;
  }
  return `Maestro preferiva ${bestLabel} per massimizzare il margine atteso.`;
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
  if (evLoss <= 0.06) {
    classification = 'excellent';
    accuracyScore = interpolateAccuracy(evLoss, 0, 0.06, 98.5, 93);
  } else if (evLoss <= 0.16) {
    classification = 'good';
    accuracyScore = interpolateAccuracy(evLoss, 0.06, 0.16, 89, 78);
  } else if (evLoss <= 0.32) {
    classification = 'inaccuracy';
    accuracyScore = interpolateAccuracy(evLoss, 0.16, 0.32, 70, 52);
  } else if (evLoss <= 0.55) {
    classification = 'mistake';
    accuracyScore = interpolateAccuracy(evLoss, 0.32, 0.55, 44, 22);
  } else {
    classification = 'blunder';
    accuracyScore = Math.round(clamp(16 - (evLoss - 0.55) * 18, 2, 16) * 10) / 10;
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
      stateBefore,
      humanId,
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
  if (evLoss <= 0.28) {
    classification = 'excellent';
    accuracyScore = interpolateAccuracy(evLoss, 0, 0.28, 98.5, 93);
  } else if (evLoss <= 0.7) {
    classification = 'good';
    accuracyScore = interpolateAccuracy(evLoss, 0.28, 0.7, 89, 78);
  } else if (evLoss <= 1.6) {
    classification = 'inaccuracy';
    accuracyScore = interpolateAccuracy(evLoss, 0.7, 1.6, 70, 52);
  } else if (evLoss <= 3.2) {
    classification = 'mistake';
    accuracyScore = interpolateAccuracy(evLoss, 1.6, 3.2, 44, 22);
  } else {
    classification = 'blunder';
    accuracyScore = Math.round(clamp(16 - (evLoss - 3.2) * 3, 2, 16) * 10) / 10;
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
      stateBefore,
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
  if (diff <= 1) {
    return {
      classification: 'best',
      accuracyScore: 100,
      evLoss: 0,
      userActionLabel,
      bestActionLabel,
      shortReason: 'Valutazione d’asta perfettamente allineata a Maestro.',
    };
  }
  if (diff <= 3) {
    return {
      classification: 'excellent',
      accuracyScore: 95,
      evLoss: 0.02,
      userActionLabel,
      bestActionLabel,
      shortReason: `Valutazione d’asta vicinissima al tetto di Maestro (${maestroMax}).`,
    };
  }
  if (diff <= 6) {
    return {
      classification: 'good',
      accuracyScore: 85,
      evLoss: 0.06,
      userActionLabel,
      bestActionLabel,
      shortReason: 'Rilancio sensato, molto vicino alla stima di Maestro.',
    };
  }
  if (diff <= 11) {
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
  if (evLoss <= 0.04) {
    classification = 'excellent';
    accuracyScore = interpolateAccuracy(evLoss, 0, 0.04, 98.5, 93);
  } else if (evLoss <= 0.1) {
    classification = 'good';
    accuracyScore = interpolateAccuracy(evLoss, 0.04, 0.1, 89, 78);
  } else if (evLoss <= 0.19) {
    classification = 'inaccuracy';
    accuracyScore = interpolateAccuracy(evLoss, 0.1, 0.19, 70, 52);
  } else if (evLoss <= 0.32) {
    classification = 'mistake';
    accuracyScore = interpolateAccuracy(evLoss, 0.19, 0.32, 44, 22);
  } else {
    classification = 'blunder';
    accuracyScore = Math.round(clamp(16 - (evLoss - 0.32) * 32, 2, 16) * 10) / 10;
  }

  const shortReason =
    classification === 'excellent'
      ? `Chiamata quasi perfetta: margine vicinissimo a ${formatItalianCardLabel(maestroCard)}.`
      : isSolo !== analysis.maestroIsSolo
        ? analysis.maestroIsSolo
          ? 'Con questa mano Maestro avrebbe osato la chiamata 1vs4 per tenere tutti i punti.'
          : 'La chiamata 1vs4 era rischiosa: Maestro preferiva cercare un socio.'
        : chosenCard.suit !== maestroCard.suit
          ? `Maestro preferiva ${SUIT_LABEL_IT[maestroCard.suit]} chiamando ${formatItalianCardLabel(maestroCard)} per una briscola più solida.`
          : `Stesso seme, ma Maestro preferiva chiamare ${formatItalianCardLabel(maestroCard)} per bilanciare forza e punti del socio.`;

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
  if (evLoss <= 0.05) {
    classification = 'excellent';
    accuracyScore = interpolateAccuracy(evLoss, 0, 0.05, 98.5, 93);
  } else if (evLoss <= 0.11) {
    classification = 'good';
    accuracyScore = interpolateAccuracy(evLoss, 0.05, 0.11, 89, 78);
  } else if (evLoss <= 0.22) {
    classification = 'inaccuracy';
    accuracyScore = interpolateAccuracy(evLoss, 0.11, 0.22, 70, 52);
  } else if (evLoss <= 0.38) {
    classification = 'mistake';
    accuracyScore = interpolateAccuracy(evLoss, 0.22, 0.38, 44, 22);
  } else {
    classification = 'blunder';
    accuracyScore = Math.round(clamp(16 - (evLoss - 0.38) * 26, 2, 16) * 10) / 10;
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
      stateBefore,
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
    excellent: 0,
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
          : isBiscaBlindRoundState(decision.stateBefore)
            ? decision.chosenBid > bestBid
              ? `Nel round cieco dichiarare ${decision.chosenBid} è rischioso viste le carte avversarie scoperte (Maestro: ${bestBid}).`
              : `Con le carte avversarie scoperte, Maestro osava ${bestBid} al posto di ${decision.chosenBid}.`
            : decision.chosenBid > bestBid
              ? `Dichiarazione alta (${decision.chosenBid} vs ${bestBid}): con questa mano rischi di fare meno prese e perdere vite.`
              : `Dichiarazione prudente (${decision.chosenBid} vs ${bestBid}): la mano offre margini solidi per una presa in più.`;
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
        snapshot: buildBiscaSnapshot(decision.stateBefore, meta.humanId),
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
        snapshot: buildBriscolaSnapshotFromHandStart(
          decision.snapshot,
          decision.snapshot.winningAuctionBid
            ? [`Asta vinta: ${decision.snapshot.winningAuctionBid}`]
            : []
        ),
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
          [`Asta: ${decision.snapshot.winningAuctionBid ?? cached.evaluatedBid}`],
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

    if (
      reviewed.classification === 'best' ||
      reviewed.classification === 'excellent' ||
      reviewed.classification === 'good'
    ) {
      const prevMove = moves.length > 0 ? moves[moves.length - 1] : null;
      reviewed.shortReason = enrichOptimalReasonForNegativeBar({
        decision,
        humanId: meta.humanId,
        baseReason: reviewed.shortReason,
        evalAfter: reviewed.evalAfter,
        prevMove,
      });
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

  const rawAccuracy = weightTotal > 0 ? weightedAccSum / weightTotal : 100;
  const ratingInfo = computeMaestroRatingFromAccuracy(rawAccuracy);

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
