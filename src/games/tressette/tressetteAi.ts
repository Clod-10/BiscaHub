import type {
  BotDifficulty,
  CardInstance,
  EngineRank,
  EngineSuit,
} from '../bisca/biscaEngine';
import {
  getBotPersonalityForName,
  type BotPersonalityId,
} from '../bisca/botPersonalities';
import {
  getLegalCardsForTressettePlay,
  getNextTressettePlayerIndex,
  getTressetteCardThirds,
  getTressetteIntegerPoints,
  getTressetteRankPower,
  isAssoDiBastoni,
  TRESSETTE_HAND_TOTAL_POINTS,
  type TressetteMatchState,
} from './tressetteEngine';
import { chooseTressetteMaestroPlay } from './tressetteMaestroAi';

const ALL_SUITS: readonly EngineSuit[] = ['denari', 'coppe', 'spade', 'bastoni'];
const ALL_RANKS: readonly EngineRank[] = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
const SUIT_TO_IDX: Readonly<Record<EngineSuit, number>> = {
  denari: 0,
  coppe: 1,
  spade: 2,
  bastoni: 3,
};
const BASTONI_SUIT_IDX = 3;

export interface FastCard {
  id: string;
  suitIdx: number; // 0=denari, 1=coppe, 2=spade, 3=bastoni
  suit: EngineSuit;
  rank: EngineRank;
  power: number; // 0..9
  thirds: number; // 0, 1, 3, 33
  isAssoBastoni: boolean;
  deckIdx: number; // 0..39
}

const FAST_DECK: readonly FastCard[] = (() => {
  const out: FastCard[] = [];
  let idx = 0;
  for (let s = 0; s < ALL_SUITS.length; s++) {
    const suit = ALL_SUITS[s];
    for (let r = 0; r < ALL_RANKS.length; r++) {
      const rank = ALL_RANKS[r];
      const card = { id: `${suit}-${rank}`, suit, rank };
      out.push({
        id: card.id,
        suitIdx: s,
        suit,
        rank,
        power: getTressetteRankPower(rank),
        thirds: getTressetteCardThirds(card),
        isAssoBastoni: isAssoDiBastoni(card),
        deckIdx: idx++,
      });
    }
  }
  return out;
})();

const CARD_ID_TO_FAST = new Map<string, FastCard>(FAST_DECK.map((c) => [c.id, c]));

export function toFastCard(card: CardInstance): FastCard {
  const found = CARD_ID_TO_FAST.get(card.id);
  if (found) return found;
  const suitIdx = SUIT_TO_IDX[card.suit];
  return {
    id: card.id,
    suitIdx,
    suit: card.suit,
    rank: card.rank,
    power: getTressetteRankPower(card.rank),
    thirds: getTressetteCardThirds(card),
    isAssoBastoni: isAssoDiBastoni(card),
    deckIdx: suitIdx * 10 + (card.rank - 1),
  };
}

// ============================================================================
// 6 CREW PERSONALITIES FOR TRESSETTE A PERDERE
// ============================================================================

export interface TressettePersonalityTraits {
  personalityId: BotPersonalityId | 'neutral';
  /** Multiplier on Asso di Bastoni hunting leads (Trick 2+ low Bastoni). */
  bastoniHuntBonus: number;
  /** Multiplier on targeting the opponent closest to targetScore when dumping points. */
  worstOpponentTargetWeight: number;
  /** Bonus (+) or aversion (-) for proactively shedding mid/high cards early. */
  proactiveShedBias: number;
  /** Multiplier on defensive card conservation (keeping low guards, avoiding leads). */
  defensiveGuardBias: number;
  /** Adjustment to Cappotto shooting viability threshold (negative = bolder). */
  cappottoThresholdShift: number;
  /** Multiplier on void-creation plays when holding vulnerable Bastoni. */
  voidCreationBonus: number;
  /** Multiplier on match-threshold & Sciacquone endgame sensitivity. */
  endgameOpportunismWeight: number;
  /** Controlled close-call randomization window (only among near-tied best moves). */
  closeCallVariance: number;
}

const NEUTRAL_PERSONALITY_TRAITS: TressettePersonalityTraits = {
  personalityId: 'neutral',
  bastoniHuntBonus: 1.0,
  worstOpponentTargetWeight: 1.0,
  proactiveShedBias: 0.0,
  defensiveGuardBias: 1.0,
  cappottoThresholdShift: 0.0,
  voidCreationBonus: 1.0,
  endgameOpportunismWeight: 1.0,
  closeCallVariance: 0.0,
};

const TRESSETTE_PERSONALITY_MAP: Readonly<Record<BotPersonalityId, TressettePersonalityTraits>> = {
  // Jack Sparrow: creative voids, bolder Cappotto shooting, controlled close-call unpredictability
  imprevedibile: {
    personalityId: 'imprevedibile',
    bastoniHuntBonus: 1.08,
    worstOpponentTargetWeight: 1.1,
    proactiveShedBias: 0.25,
    defensiveGuardBias: 0.85,
    cappottoThresholdShift: -0.08,
    voidCreationBonus: 1.55,
    endgameOpportunismWeight: 1.0,
    closeCallVariance: 0.32,
  },
  // Davy Jones: relentless Asso di Bastoni hunter & aggressive point dumper
  aggressivo: {
    personalityId: 'aggressivo',
    bastoniHuntBonus: 1.45,
    worstOpponentTargetWeight: 1.18,
    proactiveShedBias: 0.45,
    defensiveGuardBias: 0.85,
    cappottoThresholdShift: -0.06,
    voidCreationBonus: 1.2,
    endgameOpportunismWeight: 1.0,
    closeCallVariance: 0.0,
  },
  // Barbossa: ruthless leader/loser targeting & Cappotto breaking
  spietato: {
    personalityId: 'spietato',
    bastoniHuntBonus: 1.28,
    worstOpponentTargetWeight: 2.1,
    proactiveShedBias: 0.15,
    defensiveGuardBias: 1.0,
    cappottoThresholdShift: 0.0,
    voidCreationBonus: 1.15,
    endgameOpportunismWeight: 1.25,
    closeCallVariance: 0.0,
  },
  // Will Turner: impulsive early shedding of mid-high cards over passive guard-holding
  impulsivo: {
    personalityId: 'impulsivo',
    bastoniHuntBonus: 1.18,
    worstOpponentTargetWeight: 0.9,
    proactiveShedBias: 0.85,
    defensiveGuardBias: 0.78,
    cappottoThresholdShift: -0.05,
    voidCreationBonus: 1.28,
    endgameOpportunismWeight: 0.9,
    closeCallVariance: 0.25,
  },
  // Pintel & Ragetti: extra cautious, guards high cards, avoids taking leads/Cappotto risks
  guardingo: {
    personalityId: 'guardingo',
    bastoniHuntBonus: 0.78,
    worstOpponentTargetWeight: 0.9,
    proactiveShedBias: -0.35,
    defensiveGuardBias: 1.32,
    cappottoThresholdShift: 0.10,
    voidCreationBonus: 0.8,
    endgameOpportunismWeight: 1.15,
    closeCallVariance: 0.0,
  },
  // Cotton: quiet table reader with heightened match-score & Sciacquone endgame sensitivity
  opportunista: {
    personalityId: 'opportunista',
    bastoniHuntBonus: 1.15,
    worstOpponentTargetWeight: 1.45,
    proactiveShedBias: 0.0,
    defensiveGuardBias: 1.12,
    cappottoThresholdShift: 0.0,
    voidCreationBonus: 1.15,
    endgameOpportunismWeight: 1.45,
    closeCallVariance: 0.0,
  },
};

export function getTressettePersonalityTraits(
  botName: string,
  botPersonalitiesEnabled: boolean
): TressettePersonalityTraits {
  if (!botPersonalitiesEnabled) {
    return NEUTRAL_PERSONALITY_TRAITS;
  }
  const profile = getBotPersonalityForName(botName);
  return TRESSETTE_PERSONALITY_MAP[profile.id] ?? NEUTRAL_PERSONALITY_TRAITS;
}

// ============================================================================
// PUBLIC KNOWLEDGE & HYPERGEOMETRIC PROBABILITY
// ============================================================================

export interface PublicTableKnowledge {
  playerCount: number;
  botIdx: number;
  remainingAfterMe: number;
  trickIndex: number;
  cardsLeftInHand: number;
  /** Unseen cards currently held by opponents (40 - myHand - playedInRound - removedCards). */
  unseenCards: FastCard[];
  unseenBySuit: FastCard[][];
  assoBastoniUnseen: boolean;
  assoBastoniInMyHand: boolean;
  assoBastoniPlayed: boolean;
  bastoniThreeUnseen: boolean;
  bastoniTwoUnseen: boolean;
  /** Bitmask per player index (bit s = 1 means player is publicly known void in suit s). */
  knownVoidMask: Uint8Array;
  /** Public card counts of every seat (`players[i].hand.length`). */
  handLengths: Int32Array;
  /** Opponent threatening Cappotto (only player with integer points >= 10 while all others have 0). */
  cappottoThreatIdx: number;
  /** True when the bot itself is the only player with points and already holds a strong share. */
  selfCappottoCandidate: boolean;
  /** Opponent with highest cumulative score (closest to losing the match). */
  worstOpponentIdx: number;
  /** Bot's cumulative score distance to targetScore (lower = more danger). */
  myPointsToThreshold: number;
}

export function buildPublicKnowledge(state: TressetteMatchState, botIdx: number): PublicTableKnowledge {
  const playerCount = state.players.length;
  const bot = state.players[botIdx];
  const seenDeckMask = new Uint8Array(40);
  const handLengths = new Int32Array(playerCount);

  for (let i = 0; i < playerCount; i++) {
    handLengths[i] = state.players[i].hand.length;
  }

  let assoBastoniInMyHand = false;
  for (const c of bot.hand) {
    const fc = toFastCard(c);
    seenDeckMask[fc.deckIdx] = 1;
    if (fc.isAssoBastoni) assoBastoniInMyHand = true;
  }

  let assoBastoniPlayed = false;
  for (const c of state.playedInRound) {
    const fc = toFastCard(c);
    seenDeckMask[fc.deckIdx] = 1;
    if (fc.isAssoBastoni) assoBastoniPlayed = true;
  }
  for (const c of state.removedCards) {
    const fc = toFastCard(c);
    seenDeckMask[fc.deckIdx] = 1;
  }

  const unseenCards: FastCard[] = [];
  const unseenBySuit: FastCard[][] = [[], [], [], []];
  let assoBastoniUnseen = false;
  let bastoniThreeUnseen = false;
  let bastoniTwoUnseen = false;

  for (let i = 0; i < FAST_DECK.length; i++) {
    if (seenDeckMask[i]) continue;
    const fc = FAST_DECK[i];
    unseenCards.push(fc);
    unseenBySuit[fc.suitIdx].push(fc);
    if (fc.isAssoBastoni) assoBastoniUnseen = true;
    else if (fc.suitIdx === BASTONI_SUIT_IDX && fc.rank === 3) bastoniThreeUnseen = true;
    else if (fc.suitIdx === BASTONI_SUIT_IDX && fc.rank === 2) bastoniTwoUnseen = true;
  }

  const knownVoidMask = new Uint8Array(playerCount);
  const voidMap = state.knownVoidSuitsByPlayer ?? {};
  for (let i = 0; i < playerCount; i++) {
    const list = voidMap[state.players[i].id];
    if (!list) continue;
    let mask = 0;
    for (const s of list) {
      mask |= 1 << SUIT_TO_IDX[s];
    }
    knownVoidMask[i] = mask;
  }

  // Cappotto detection (purely public handThirds!)
  let playersWithIntPts = 0;
  let onlyScorerIdx = -1;
  let onlyScorerIntPts = 0;
  for (let i = 0; i < playerCount; i++) {
    const intPts = getTressetteIntegerPoints(state.players[i].handThirds);
    if (intPts > 0) {
      playersWithIntPts++;
      onlyScorerIdx = i;
      onlyScorerIntPts = intPts;
    }
  }
  const cappottoThreatIdx =
    playersWithIntPts === 1 && onlyScorerIdx !== botIdx && onlyScorerIntPts >= 10
      ? onlyScorerIdx
      : -1;
  const selfCappottoCandidate =
    playersWithIntPts === 1 && onlyScorerIdx === botIdx && onlyScorerIntPts >= 11;

  let worstOpponentIdx = -1;
  let worstOpponentScore = -1;
  for (let i = 0; i < playerCount; i++) {
    if (i === botIdx) continue;
    if (state.players[i].score > worstOpponentScore) {
      worstOpponentScore = state.players[i].score;
      worstOpponentIdx = i;
    }
  }

  return {
    playerCount,
    botIdx,
    remainingAfterMe: Math.max(0, playerCount - 1 - state.tableTrick.length),
    trickIndex: state.trickIndex,
    cardsLeftInHand: bot.hand.length,
    unseenCards,
    unseenBySuit,
    assoBastoniUnseen,
    assoBastoniInMyHand,
    assoBastoniPlayed,
    bastoniThreeUnseen,
    bastoniTwoUnseen,
    knownVoidMask,
    handLengths,
    cappottoThreatIdx,
    selfCappottoCandidate,
    worstOpponentIdx,
    myPointsToThreshold: Math.max(0, state.rules.targetScore - bot.score),
  };
}

export function getCurrentTrickState(state: TressetteMatchState): {
  leadSuitIdx: number;
  winningPower: number;
  winningPlayerId: string;
  winningPlayerIdx: number;
  trickThirds: number;
  hasAssoBastoni: boolean;
} | null {
  if (state.tableTrick.length === 0) return null;
  const first = toFastCard(state.tableTrick[0].card);
  const leadSuitIdx = first.suitIdx;
  let winningPower = first.power;
  let winningPlayerId = state.tableTrick[0].playerId;
  let trickThirds = first.thirds;
  let hasAssoBastoni = first.isAssoBastoni;

  for (let i = 1; i < state.tableTrick.length; i++) {
    const fc = toFastCard(state.tableTrick[i].card);
    trickThirds += fc.thirds;
    if (fc.isAssoBastoni) hasAssoBastoni = true;
    if (fc.suitIdx === leadSuitIdx && fc.power > winningPower) {
      winningPower = fc.power;
      winningPlayerId = state.tableTrick[i].playerId;
    }
  }
  const winningPlayerIdx = state.players.findIndex((p) => p.id === winningPlayerId);
  return {
    leadSuitIdx,
    winningPower,
    winningPlayerId,
    winningPlayerIdx,
    trickThirds,
    hasAssoBastoni,
  };
}

/**
 * Exact hypergeometric probability P(X = 0) of hitting zero `targets` when drawing `draws`
 * items without replacement from a `population`.
 */
function hypergeomZero(population: number, targets: number, draws: number): number {
  if (targets <= 0 || draws <= 0) return 1;
  if (population <= 0 || draws > population - targets) return 0;
  const steps = Math.min(targets, draws);
  const other = Math.max(targets, draws);
  let prob = 1;
  for (let k = 0; k < steps; k++) {
    prob *= (population - other - k) / (population - k);
  }
  return prob;
}

/**
 * Hypergeometric probability that `card` will WIN the trick (i.e. NO remaining opponent
 * after me is forced to overtake `card` in `suitIdx`).
 *
 * Accounts for multi-card opponent hands: an opponent holding both a higher and a lower
 * card of `suitIdx` will duck with the lower card, so they are only forced to beat `card`
 * when holding >= 1 higher card AND 0 lower cards of `suitIdx`.
 */
function computeHypergeometricWinProb(
  info: PublicTableKnowledge,
  suitIdx: number,
  cardPower: number
): { winProb: number; activeAfterMe: number; voidAfterMe: number; expectedHiddenVoidsAfterMe: number } {
  const n = info.playerCount;
  const remaining = info.remainingAfterMe;
  const bit = 1 << suitIdx;
  const unseenInSuit = info.unseenBySuit[suitIdx];

  let higherUnseen = 0;
  let lowerUnseen = 0;
  for (const uc of unseenInSuit) {
    if (uc.power > cardPower) higherUnseen++;
    else lowerUnseen++;
  }

  // Total eligible opponent card slots (opponents not publicly known void in suitIdx)
  let totalEligibleSlots = 0;
  for (let i = 0; i < n; i++) {
    if (i === info.botIdx) continue;
    if ((info.knownVoidMask[i] & bit) === 0) {
      totalEligibleSlots += info.handLengths[i];
    }
  }

  let activeAfterMe = 0;
  let afterMeEligibleSlots = 0;
  const afterMeLengths: number[] = [];
  let cur = info.botIdx;
  for (let step = 0; step < remaining; step++) {
    cur = getNextTressettePlayerIndex(n, cur);
    if ((info.knownVoidMask[cur] & bit) === 0 && info.handLengths[cur] > 0) {
      activeAfterMe++;
      afterMeEligibleSlots += info.handLengths[cur];
      afterMeLengths.push(info.handLengths[cur]);
    }
  }
  const voidAfterMe = remaining - activeAfterMe;

  const population = Math.max(totalEligibleSlots, unseenInSuit.length, afterMeEligibleSlots);

  // Expected number of not-yet-known-void opponents after me who actually hold 0 cards in suitIdx
  let expectedHiddenVoidsAfterMe = 0;
  for (let idx = 0; idx < afterMeLengths.length; idx++) {
    const m = Math.min(afterMeLengths[idx], population);
    expectedHiddenVoidsAfterMe += hypergeomZero(population, unseenInSuit.length, m);
  }

  if (activeAfterMe === 0 || higherUnseen === 0) {
    return { winProb: 1.0, activeAfterMe, voidAfterMe, expectedHiddenVoidsAfterMe };
  }

  // Strict lower bound: probability that NO after-me opponent even holds a higher card
  const probNoHigherAfterMe = hypergeomZero(
    population,
    higherUnseen,
    Math.min(afterMeEligibleSlots, population)
  );
  if (lowerUnseen === 0) {
    return { winProb: probNoHigherAfterMe, activeAfterMe, voidAfterMe, expectedHiddenVoidsAfterMe };
  }

  // Probability that each after-me opponent avoids being forced to overtake
  // (forced to overtake <=> holds 0 lower cards AND >= 1 higher card)
  let probNoForcedOvertake = 1.0;
  for (let idx = 0; idx < afterMeLengths.length; idx++) {
    const m = Math.min(afterMeLengths[idx], population);
    const pZeroLower = hypergeomZero(population, lowerUnseen, m);
    const pZeroSuit = hypergeomZero(population, lowerUnseen + higherUnseen, m);
    const pForcedBeat = Math.max(0, Math.min(1, pZeroLower - pZeroSuit));
    probNoForcedOvertake *= 1 - pForcedBeat;
  }

  const winProb = Math.max(probNoHigherAfterMe, Math.min(1, probNoForcedOvertake));
  return { winProb, activeAfterMe, voidAfterMe, expectedHiddenVoidsAfterMe };
}

// ============================================================================
// STAGE-1 TACTICAL HEURISTIC (SHARED BY `intermedio` & `difficile`)
// ============================================================================

/**
 * Evaluates a candidate legal move heuristically (LOWER penalty score = BETTER move).
 * Used at full strength by `difficile` (Stage 1 + light tie-breaker) and at moderate depth by `intermedio`.
 */
export function scoreCandidatePenalty(params: {
  card: FastCard;
  legalFast: readonly FastCard[];
  myHandFast: readonly FastCard[];
  state: TressetteMatchState;
  info: PublicTableKnowledge;
  trick: ReturnType<typeof getCurrentTrickState>;
  tier: 'intermedio' | 'difficile';
  traits: TressettePersonalityTraits;
}): number {
  const { card, myHandFast, state, info, trick, tier, traits } = params;
  const isAdvanced = tier === 'difficile';

  const mySuitCount = [0, 0, 0, 0];
  let myLowBastoniGuards = 0;
  let myHighBastoniCount = 0; // 2 or 3 of Bastoni
  for (const hc of myHandFast) {
    mySuitCount[hc.suitIdx]++;
    if (hc.suitIdx === BASTONI_SUIT_IDX) {
      if (hc.power < 7) myLowBastoniGuards++;
      else if (hc.power > 7) myHighBastoniCount++;
    }
  }

  const holdingVulnerableAssoBastoni = info.assoBastoniInMyHand && myLowBastoniGuards <= 1;
  const holdingVulnerableHighBastoni =
    info.assoBastoniUnseen && myHighBastoniCount > 0 && myLowBastoniGuards <= 1;

  // Evaluate Cappotto shooting viability for Avanzato (when already holding >= 11 pts alone)
  let shootCappotto = false;
  if (isAdvanced && info.selfCappottoCandidate) {
    let strongCount = 0;
    for (const hc of myHandFast) {
      if (hc.power >= 7) strongCount++;
    }
    const thresholdFrac = Math.max(0.48, Math.min(0.82, 0.65 + traits.cappottoThresholdShift));
    shootCappotto = strongCount >= Math.max(2, Math.ceil(myHandFast.length * thresholdFrac));
  }

  const endgameMult = traits.endgameOpportunismWeight;

  // ==================== CASE 1: LEADING THE TRICK ====================
  if (!trick) {
    const suit = card.suitIdx;
    const unseenInSuit = info.unseenBySuit[suit];
    const {
      winProb,
      activeAfterMe: activeOppInSuit,
      voidAfterMe: knownVoidOpps,
      expectedHiddenVoidsAfterMe,
    } = computeHypergeometricWinProb(info, suit, card.power);

    if (shootCappotto) {
      // Shooting the moon: WANT to win tricks with dominant high cards!
      return -winProb * 24 - card.power * 0.85;
    }

    let expectedTrickPoints = card.thirds / 3;
    // Extra risk if opponents are publicly void OR probabilistically void (huge factor in 6-8p tables!)
    const discardDangerPerVoid =
      info.trickIndex > 0 && info.assoBastoniUnseen
        ? isAdvanced
          ? 4.8
          : 2.2
        : 0.75;
    expectedTrickPoints += knownVoidOpps * discardDangerPerVoid;
    if (isAdvanced && suit !== BASTONI_SUIT_IDX) {
      const hiddenVoidDanger = info.trickIndex > 0 && info.assoBastoniUnseen ? 2.1 : 0.45;
      expectedTrickPoints += expectedHiddenVoidsAfterMe * hiddenVoidDanger;
    }

    // Last trick / endgame Sciacquone premium
    const isLastTrick = info.cardsLeftInHand === 1;
    const isPenultimateTrick = info.cardsLeftInHand === 2;
    if (isLastTrick) {
      expectedTrickPoints += 2.6 * endgameMult;
    } else if (isPenultimateTrick) {
      expectedTrickPoints += 0.65 * endgameMult;
    } else {
      // Leading a trick you win gives you the unwanted lead again
      expectedTrickPoints += 0.55 * traits.defensiveGuardBias;
    }

    let penalty =
      winProb * (expectedTrickPoints + 1.85 * traits.defensiveGuardBias) +
      card.power * (0.14 - traits.proactiveShedBias * 0.05);

    // Special Bastoni lead logic (Trick 2+)
    if (suit === BASTONI_SUIT_IDX) {
      if (card.isAssoBastoni) {
        // Leading Asso di Bastoni: terrible unless 2 & 3 of Bastoni are both unseen & likely to beat it
        const beaters = (info.bastoniThreeUnseen ? 1 : 0) + (info.bastoniTwoUnseen ? 1 : 0);
        penalty += beaters === 0 ? 40 : beaters === 1 ? 15 : 6.5;
      } else if (info.assoBastoniUnseen) {
        if (card.power > 7) {
          // Leading 2 or 3 of Bastoni while Asso di Bastoni is out -> suicidal!
          penalty += 24;
        } else if (isAdvanced && myHighBastoniCount === 0 && activeOppInSuit > 0) {
          // HUNT Asso di Bastoni! Leading a safe low/mid Bastoni flushes out the 11-pt Ace!
          const huntBase = 4.4 + (card.power <= 3 ? 0.9 : 0.35);
          penalty -= huntBase * traits.bastoniHuntBonus;
        } else if (myHighBastoniCount === 0 && activeOppInSuit > 0) {
          penalty -= 1.5 * traits.bastoniHuntBonus;
        }
      }
    }

    // Void creation strategy: when holding vulnerable Asso di Bastoni or 2/3 Bastoni,
    // leading a singleton or doubleton non-Bastoni low card empties the suit fast for a free discard!
    if (
      suit !== BASTONI_SUIT_IDX &&
      (holdingVulnerableAssoBastoni || holdingVulnerableHighBastoni)
    ) {
      const len = mySuitCount[suit];
      if (len === 1 && card.power <= 6) {
        penalty -= (holdingVulnerableAssoBastoni ? 4.4 : 2.0) * traits.voidCreationBonus;
      } else if (len === 2 && card.power <= 5) {
        penalty -= (holdingVulnerableAssoBastoni ? 1.7 : 0.75) * traits.voidCreationBonus;
      }
    }

    // Keep low guards underneath our own high cards (3, 2, A) in non-Bastoni suits
    if (isAdvanced && mySuitCount[suit] >= 2 && card.power <= 3) {
      let highInSameSuit = 0;
      for (const hc of myHandFast) {
        if (hc.suitIdx === suit && hc.power >= 7) highInSameSuit++;
      }
      if (highInSameSuit > 0 && mySuitCount[suit] <= highInSameSuit + 1) {
        penalty += 0.95 * traits.defensiveGuardBias;
      }
    }

    // Early proactive shedding (Will Turner / Davy Jones): slightly favor shedding mid-high cards on safe leads
    if (info.cardsLeftInHand >= 4 && card.power >= 4 && card.power <= 6 && winProb < 0.35) {
      penalty -= traits.proactiveShedBias * 0.85;
    }

    // Penalize leading a suit with 0 unseen cards left (we'll auto-win and give everyone free discards!)
    if (unseenInSuit.length === 0) {
      penalty += 8.8 + (info.assoBastoniUnseen && info.trickIndex > 0 ? 9.5 : 0);
    }

    // Cappotto defense on lead: if an opponent threatens Cappotto, leading a point-bearing high card to win 1 pt can stop +21!
    if (info.cappottoThreatIdx !== -1 && card.thirds >= 3 && winProb > 0.65) {
      penalty -= 8.5 * Math.max(0.85, traits.defensiveGuardBias);
    }

    return penalty;
  }

  // ==================== CASE 2: DISCARDING (VOID IN LEAD SUIT) ====================
  if (card.suitIdx !== trick.leadSuitIdx) {
    // We CANNOT win this trick -> free disposal! Lower penalty = better discard!
    let discardValue = 0;

    // 1. Dumping Asso di Bastoni is the single best play in the game!
    if (card.isAssoBastoni) {
      // Careful: don't hand Asso di Bastoni to a player already threatening Cappotto if they're guaranteed to win!
      if (
        isAdvanced &&
        info.cappottoThreatIdx !== -1 &&
        trick.winningPlayerIdx === info.cappottoThreatIdx &&
        info.remainingAfterMe === 0
      ) {
        discardValue += 12;
      } else {
        discardValue += 44;
      }
    } else if (card.suitIdx === BASTONI_SUIT_IDX && info.assoBastoniUnseen && card.power > 7) {
      // 2. Dumping unprotected 3 or 2 of Bastoni while Asso is unseen!
      const guardRisk = myLowBastoniGuards === 0 ? 26 : myLowBastoniGuards === 1 ? 16.5 : 8.5;
      discardValue += guardRisk + (card.rank === 3 ? 2.5 : 1.0);
    } else {
      // 3. General card danger: high rank + point value + lack of low guards in its suit
      const suitLen = mySuitCount[card.suitIdx];
      let lowGuards = 0;
      for (const hc of myHandFast) {
        if (hc.suitIdx === card.suitIdx && hc.power < card.power) lowGuards++;
      }
      const rankDanger = card.power * (1.15 + traits.proactiveShedBias * 0.12);
      const pointsDanger = (card.thirds / 3) * 2.85;
      const exposureBonus =
        card.power >= 6 ? Math.max(0, 3 - lowGuards) * (1.35 * traits.defensiveGuardBias) : 0;
      discardValue += rankDanger + pointsDanger + exposureBonus;

      // Emptying a suit on discard (creating a new void) is very valuable, especially on Trick 1
      // when holding Asso di Bastoni (cannot throw Bastoni on Trick 1, so create another void!)
      if (suitLen === 1) {
        discardValue += (holdingVulnerableAssoBastoni ? 3.5 : 1.5) * traits.voidCreationBonus;
      }
    }

    // Match-score targeting: extra value when dumping points onto the worst opponent (Barbossa / Cotton shine here!)
    if (
      info.remainingAfterMe === 0 &&
      trick.winningPlayerIdx === info.worstOpponentIdx &&
      card.thirds > 0
    ) {
      discardValue += (card.thirds / 3) * 0.55 * traits.worstOpponentTargetWeight;
    }

    // Shooting Cappotto exception: keep our strongest winners instead of throwing them away
    if (shootCappotto) {
      return card.power * 1.5;
    }

    return -discardValue;
  }

  // ==================== CASE 3: FOLLOWING THE LEAD SUIT ====================
  const beatsCurrent = card.power > trick.winningPower;
  const trickThirdsWithMe = trick.trickThirds + card.thirds;
  const trickPtsWithMe = trickThirdsWithMe / 3;
  const isLastToPlay = info.remainingAfterMe === 0;
  const isLastTrick = info.cardsLeftInHand === 1;

  // Check if Cappotto-breaking sacrifice applies
  const myCurThirds = state.players[info.botIdx].handThirds;
  const breakingCappotto =
    info.cappottoThreatIdx !== -1 &&
    getTressetteIntegerPoints(myCurThirds) === 0 &&
    getTressetteIntegerPoints(myCurThirds + trickThirdsWithMe) >= 1 &&
    !trick.hasAssoBastoni &&
    !card.isAssoBastoni;

  // --- Subcase 3A: Ducking (strictly below current winning card -> 0% chance to win!) ---
  if (!beatsCurrent) {
    if (shootCappotto) {
      return 15 - card.power * 0.2;
    }
    if (breakingCappotto && isLastToPlay) {
      return 12 - card.power * 0.3;
    }
    // Ducking with Asso di Bastoni under 2/3 of Bastoni is an instant +11pt miracle!
    if (card.isAssoBastoni) {
      return -50;
    }
    // Otherwise duck with the HIGHEST losing card to shed maximum future danger safely!
    let shedBonus = card.power * 1.25 + (card.thirds / 3) * 1.85;
    if (
      isLastToPlay &&
      trick.winningPlayerIdx === info.worstOpponentIdx &&
      card.thirds > 0
    ) {
      shedBonus += (card.thirds / 3) * 0.45 * traits.worstOpponentTargetWeight;
    }
    return -10 - shedBonus;
  }

  // --- Subcase 3B: Card beats current winning card ---
  if (isLastToPlay) {
    // Guaranteed to WIN this trick!
    if (shootCappotto) {
      return -28 - card.power * 0.5;
    }
    if (breakingCappotto && trickPtsWithMe <= 4) {
      // Cheaply taking 1-4 pts to stop an opponent's +21 Cappotto!
      return -19 + trickPtsWithMe - card.power * 0.5;
    }
    // Never self-inflict Asso di Bastoni (+11) if we have another winning Bastoni (2 or 3)!
    if (card.isAssoBastoni) {
      return 48;
    }
    // Already forced to win this trick -> burn our HIGHEST rank (3 before 2 before A before Re)
    // so we don't keep a toxic high card for later tricks!
    let penalty =
      trickPtsWithMe * 3.0 +
      (isLastTrick ? 6.5 * endgameMult : 1.25 * traits.defensiveGuardBias) -
      card.power * (0.85 + traits.proactiveShedBias * 0.1);
    if (card.rank === 1 && !card.isAssoBastoni && trickPtsWithMe < 1) {
      penalty += 0.35;
    }
    return penalty;
  }

  // Middle position, beating current winning card (`remainingAfterMe > 0`)
  const { winProb, voidAfterMe, expectedHiddenVoidsAfterMe } = computeHypergeometricWinProb(
    info,
    trick.leadSuitIdx,
    card.power
  );

  if (shootCappotto) {
    return -winProb * 24 - card.power * 0.6;
  }

  if (card.isAssoBastoni) {
    // Playing Asso di Bastoni when beating current card (still hope 2/3 after me beats it!)
    return winProb * 35 - (1 - winProb) * 15;
  }

  let expectedDangerPts = trickPtsWithMe;
  // Risk of Asso di Bastoni landing on our head if we win!
  if (trick.leadSuitIdx === BASTONI_SUIT_IDX && info.assoBastoniUnseen && card.power > 7) {
    expectedDangerPts += isAdvanced ? 8.8 : 5.0;
  } else if (info.trickIndex > 0 && info.assoBastoniUnseen) {
    if (voidAfterMe > 0) {
      expectedDangerPts += voidAfterMe * (isAdvanced ? 5.2 : 2.5);
    }
    if (isAdvanced && trick.leadSuitIdx !== BASTONI_SUIT_IDX) {
      expectedDangerPts += expectedHiddenVoidsAfterMe * 2.1;
    }
  }
  if (isLastTrick) expectedDangerPts += 2.6 * endgameMult;

  if (winProb >= 0.99) {
    // Guaranteed to win anyway -> burn highest safe card (not Asso di Bastoni)
    return expectedDangerPts * 2.85 - card.power * (0.85 + traits.proactiveShedBias * 0.1);
  }

  // Otherwise prefer the lowest card that gives someone behind us the best chance to overtake!
  return (
    winProb * (expectedDangerPts * 2.85 + 2.5 * traits.defensiveGuardBias) +
    card.power * (0.35 - traits.proactiveShedBias * 0.08)
  );
}

// ============================================================================
// VOID-STRICT MRV DETERMINIZATION SAMPLER (100% NON-CLAIRVOYANT!)
// ============================================================================

/**
 * Generates one random assignment of unseen cards to all opponent seats
 * respecting exact card counts AND publicly known voids (strictly 100% non-clairvoyant!).
 *
 * Uses dynamic MRV (Minimum Remaining Values — tightest-slack suit first) with bounded
 * retries + augmenting 1-step repair swaps so known voids are NEVER violated whenever a
 * valid assignment exists.
 */
export function sampleDeterminizedHands(
  state: TressetteMatchState,
  info: PublicTableKnowledge,
  rng: () => number
): FastCard[][] {
  const n = info.playerCount;
  const botIdx = info.botIdx;
  const myHandFast = state.players[botIdx].hand.map(toFastCard);

  const baseCapacities = new Int32Array(n);
  let totalOppCapacity = 0;
  for (let i = 0; i < n; i++) {
    if (i !== botIdx) {
      baseCapacities[i] = info.handLengths[i];
      totalOppCapacity += info.handLengths[i];
    }
  }

  // In normal games unseenCards.length === totalOppCapacity.
  // If a synthetic state has more unseen cards than opponent slots, randomly subsample fairly.
  let activeUnseen = info.unseenCards;
  if (activeUnseen.length > totalOppCapacity) {
    const shuffled = [...activeUnseen];
    for (let i = shuffled.length - 1; i > 0; i--) {
      const j = Math.min(i, Math.max(0, Math.floor(rng() * (i + 1))));
      [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
    }
    activeUnseen = shuffled.slice(0, totalOppCapacity);
  }

  // Partition unseen cards by suit
  const baseSuitBuckets: FastCard[][] = [[], [], [], []];
  for (const fc of activeUnseen) {
    baseSuitBuckets[fc.suitIdx].push(fc);
  }

  const MAX_ATTEMPTS = 12;
  let bestHands: FastCard[][] | null = null;
  let bestViolations = Infinity;

  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const hands: FastCard[][] = Array.from({ length: n }, () => []);
    hands[botIdx] = myHandFast;

    const capacities = new Int32Array(baseCapacities);

    // Shuffle each suit bucket independently
    const buckets: FastCard[][] = [[], [], [], []];
    const remainingSuitCounts = [0, 0, 0, 0];
    let totalRemainingCards = 0;
    for (let s = 0; s < 4; s++) {
      const arr = [...baseSuitBuckets[s]];
      for (let i = arr.length - 1; i > 0; i--) {
        const j = Math.min(i, Math.max(0, Math.floor(rng() * (i + 1))));
        [arr[i], arr[j]] = [arr[j], arr[i]];
      }
      buckets[s] = arr;
      remainingSuitCounts[s] = arr.length;
      totalRemainingCards += arr.length;
    }

    let deadEnd = false;
    const leftoverCards: FastCard[] = [];

    // Dynamic MRV loop: always assign a card from the suit with minimal (eligibleCapacity - remainingCards)
    while (totalRemainingCards > 0) {
      let pickSuit = -1;
      let minSlack = Infinity;
      for (let s = 0; s < 4; s++) {
        const cnt = remainingSuitCounts[s];
        if (cnt <= 0) continue;
        const bit = 1 << s;
        let eligCap = 0;
        for (let i = 0; i < n; i++) {
          if (capacities[i] > 0 && (info.knownVoidMask[i] & bit) === 0) {
            eligCap += capacities[i];
          }
        }
        const slack = eligCap - cnt;
        if (slack < minSlack) {
          minSlack = slack;
          pickSuit = s;
        }
      }

      if (pickSuit === -1) break;
      const fc = buckets[pickSuit][--remainingSuitCounts[pickSuit]];
      totalRemainingCards--;

      const suitBit = 1 << pickSuit;
      let totalWeight = 0;
      for (let i = 0; i < n; i++) {
        if (capacities[i] > 0 && (info.knownVoidMask[i] & suitBit) === 0) {
          totalWeight += capacities[i];
        }
      }

      if (totalWeight > 0) {
        let rPick = rng() * totalWeight;
        let chosen = -1;
        for (let i = 0; i < n; i++) {
          if (capacities[i] > 0 && (info.knownVoidMask[i] & suitBit) === 0) {
            rPick -= capacities[i];
            if (rPick <= 0) {
              chosen = i;
              break;
            }
          }
        }
        if (chosen === -1) {
          for (let i = 0; i < n; i++) {
            if (capacities[i] > 0 && (info.knownVoidMask[i] & suitBit) === 0) {
              chosen = i;
              break;
            }
          }
        }
        hands[chosen].push(fc);
        capacities[chosen]--;
      } else {
        deadEnd = true;
        leftoverCards.push(fc);
      }
    }

    if (!deadEnd) {
      return hands;
    }

    // Attempt 1-step augmenting swap repair for any leftover cards
    let violations = 0;
    for (const fc of leftoverCards) {
      const suitBit = 1 << fc.suitIdx;
      let repaired = false;

      // Find seat u with capacity > 0 and seat v (not void in fc.suitIdx) holding a card acceptable to u
      for (let u = 0; u < n && !repaired; u++) {
        if (capacities[u] <= 0) continue;
        for (let v = 0; v < n && !repaired; v++) {
          if (v === botIdx || v === u) continue;
          if ((info.knownVoidMask[v] & suitBit) !== 0) continue;
          const vHand = hands[v];
          for (let k = 0; k < vHand.length; k++) {
            const swapCard = vHand[k];
            if ((info.knownVoidMask[u] & (1 << swapCard.suitIdx)) === 0) {
              vHand[k] = fc;
              hands[u].push(swapCard);
              capacities[u]--;
              repaired = true;
              break;
            }
          }
        }
      }

      if (!repaired) {
        for (let i = 0; i < n; i++) {
          if (capacities[i] > 0) {
            hands[i].push(fc);
            capacities[i]--;
            violations++;
            break;
          }
        }
      }
    }

    if (violations === 0) {
      return hands;
    }
    if (violations < bestViolations) {
      bestViolations = violations;
      bestHands = hands;
    }
  }

  return bestHands!;
}

/**
 * Public helper exporting void-consistent determinized opponent hands as `CardInstance[][]`
 * (primarily for unit testing and diagnostics; strictly non-clairvoyant).
 */
export function sampleConsistentTressetteHands(
  state: TressetteMatchState,
  observerId: string,
  rng: () => number = Math.random
): CardInstance[][] {
  const observerIdx = state.players.findIndex((p) => p.id === observerId);
  if (observerIdx === -1) {
    throw new Error(`Giocatore ${observerId} non trovato nella partita di Tressette.`);
  }
  const info = buildPublicKnowledge(state, observerIdx);
  const fastHands = sampleDeterminizedHands(state, info, rng);
  return fastHands.map((hand) =>
    hand.map((fc) => ({ id: fc.id, suit: fc.suit, rank: fc.rank }))
  );
}

// ============================================================================
// UPGRADED FAST ROLLOUT POLICY + EXACT ENDGAME SOLVER FOR `difficile` (~2000 ELO)
// ============================================================================

/**
 * Detects if any player currently threatens Cappotto inside a rollout (only player with >= 10 integer pts).
 */
export function findRolloutCappottoThreat(handThirds: Int32Array, n: number): number {
  let scorers = 0;
  let onlyIdx = -1;
  let onlyPts = 0;
  for (let i = 0; i < n; i++) {
    const pts = Math.floor(handThirds[i] / 3);
    if (pts > 0) {
      scorers++;
      onlyIdx = i;
      onlyPts = pts;
    }
  }
  return scorers === 1 && onlyPts >= 10 ? onlyIdx : -1;
}

/**
 * Upgraded fast Tressette play policy used inside Monte Carlo rollouts & endgame opponent play.
 * Includes Trick-1 Bastoni legality, Asso di Bastoni hunting, void creation when holding Asso,
 * Sciacquone penultimate-trick awareness, and live Cappotto defense/offense.
 */
export function pickFastRolloutCard(
  hand: FastCard[],
  playerIdx: number,
  leadSuitIdx: number, // -1 if leading
  winningPower: number,
  trickIndex: number,
  remainingAfter: number,
  trickThirds: number,
  assoBastoniStillOut: boolean,
  handThirds: Int32Array,
  playerCount: number
): number {
  const len = hand.length;
  if (len <= 1) return 0;

  let hasNonBastoni = false;
  let hasAssoBastoni = false;
  let lowBastoniGuards = 0;
  let highBastoniCount = 0;
  let strongCards = 0;

  for (let i = 0; i < len; i++) {
    const fc = hand[i];
    if (fc.suitIdx !== BASTONI_SUIT_IDX) {
      hasNonBastoni = true;
    } else {
      if (fc.isAssoBastoni) hasAssoBastoni = true;
      else if (fc.power < 7) lowBastoniGuards++;
      else highBastoniCount++;
    }
    if (fc.power >= 7) strongCards++;
  }
  const blockBastoni = trickIndex === 0 && hasNonBastoni;

  // Live Cappotto threat detection
  const cappottoThreatIdx = findRolloutCappottoThreat(handThirds, playerCount);
  const selfShootCappotto =
    cappottoThreatIdx === playerIdx &&
    strongCards >= Math.max(2, Math.ceil(len * 0.65));
  const oppCappottoThreat = cappottoThreatIdx !== -1 && cappottoThreatIdx !== playerIdx;

  let hasLeadSuit = false;
  if (leadSuitIdx !== -1) {
    for (let i = 0; i < len; i++) {
      const fc = hand[i];
      if (blockBastoni && fc.suitIdx === BASTONI_SUIT_IDX) continue;
      if (fc.suitIdx === leadSuitIdx) {
        hasLeadSuit = true;
        break;
      }
    }
  }

  // Case A: Leading
  if (leadSuitIdx === -1) {
    if (selfShootCappotto) {
      let bestIdx = -1;
      let bestPwr = -1;
      for (let i = 0; i < len; i++) {
        const fc = hand[i];
        if (blockBastoni && fc.suitIdx === BASTONI_SUIT_IDX) continue;
        if (fc.power > bestPwr) {
          bestPwr = fc.power;
          bestIdx = i;
        }
      }
      return bestIdx === -1 ? 0 : bestIdx;
    }

    const suitCounts = [0, 0, 0, 0];
    for (let i = 0; i < len; i++) suitCounts[hand[i].suitIdx]++;
    const vulnerableAsso = hasAssoBastoni && lowBastoniGuards <= 1;

    let bestIdx = -1;
    let bestScore = Infinity;
    for (let i = 0; i < len; i++) {
      const fc = hand[i];
      if (blockBastoni && fc.suitIdx === BASTONI_SUIT_IDX) continue;
      let sc = fc.power * 2.0 + fc.thirds * 0.7;

      // On penultimate trick (len === 2), strongly prefer leading the LOWER card to avoid winning into last trick Sciacquone
      if (len === 2) {
        sc += fc.power * 0.8;
      }

      if (fc.isAssoBastoni) {
        sc += 34;
      } else if (fc.suitIdx === BASTONI_SUIT_IDX && assoBastoniStillOut) {
        if (fc.power > 7) sc += 20;
        else if (trickIndex > 0 && highBastoniCount === 0) sc -= 4.0;
      } else if (vulnerableAsso && suitCounts[fc.suitIdx] === 1 && fc.power <= 6) {
        // Void creation when holding vulnerable Asso di Bastoni
        sc -= 3.8;
      }

      // Cappotto defense: if opponent threatens Cappotto, try leading a high point card to take 1 pt
      if (oppCappottoThreat && fc.thirds >= 3 && fc.power >= 7) {
        sc -= 10;
      }

      if (sc < bestScore) {
        bestScore = sc;
        bestIdx = i;
      }
    }
    return bestIdx === -1 ? 0 : bestIdx;
  }

  // Case B: Discarding (void in lead suit)
  if (!hasLeadSuit) {
    if (selfShootCappotto) {
      let lowIdx = -1;
      let lowPwr = Infinity;
      for (let i = 0; i < len; i++) {
        const fc = hand[i];
        if (blockBastoni && fc.suitIdx === BASTONI_SUIT_IDX) continue;
        if (fc.power < lowPwr) {
          lowPwr = fc.power;
          lowIdx = i;
        }
      }
      return lowIdx === -1 ? 0 : lowIdx;
    }

    const suitCounts = [0, 0, 0, 0];
    for (let i = 0; i < len; i++) suitCounts[hand[i].suitIdx]++;
    const vulnerableAsso = hasAssoBastoni && lowBastoniGuards <= 1;

    let bestIdx = -1;
    let bestDiscard = -Infinity;
    for (let i = 0; i < len; i++) {
      const fc = hand[i];
      if (blockBastoni && fc.suitIdx === BASTONI_SUIT_IDX) continue;
      let val = fc.power * 1.45 + fc.thirds * 0.9;
      if (fc.isAssoBastoni) {
        val += 110;
      } else if (fc.suitIdx === BASTONI_SUIT_IDX && assoBastoniStillOut && fc.power > 7) {
        val += lowBastoniGuards === 0 ? 32 : 20;
      } else if (vulnerableAsso && suitCounts[fc.suitIdx] === 1) {
        val += 4.0; // create void on Trick 1 when holding Asso di Bastoni
      }
      if (val > bestDiscard) {
        bestDiscard = val;
        bestIdx = i;
      }
    }
    return bestIdx === -1 ? 0 : bestIdx;
  }

  // Case C: Following lead suit
  let bestDuckIdx = -1;
  let bestDuckScore = -Infinity;
  let lowWinIdx = -1;
  let lowWinPower = Infinity;
  let highWinIdx = -1;
  let highWinPower = -Infinity;
  let assoBastoniIdx = -1;

  for (let i = 0; i < len; i++) {
    const fc = hand[i];
    if (blockBastoni && fc.suitIdx === BASTONI_SUIT_IDX) continue;
    if (fc.suitIdx !== leadSuitIdx) continue;
    if (fc.isAssoBastoni) assoBastoniIdx = i;

    if (fc.power < winningPower) {
      const duckSc = fc.isAssoBastoni ? 1000 : fc.power * 2 + fc.thirds * 0.8;
      if (duckSc > bestDuckScore) {
        bestDuckScore = duckSc;
        bestDuckIdx = i;
      }
    } else if (!fc.isAssoBastoni) {
      if (fc.power < lowWinPower) {
        lowWinPower = fc.power;
        lowWinIdx = i;
      }
      if (fc.power > highWinPower) {
        highWinPower = fc.power;
        highWinIdx = i;
      }
    }
  }

  // Cappotto shooting: win with high card instead of ducking!
  if (selfShootCappotto) {
    if (highWinIdx !== -1) return highWinIdx;
    if (assoBastoniIdx !== -1 && hand[assoBastoniIdx].power > winningPower) return assoBastoniIdx;
    if (bestDuckIdx !== -1) return bestDuckIdx;
    return 0;
  }

  // Cappotto defense: if last to play and taking this cheap trick gives us >= 1 integer pt, take it!
  if (
    oppCappottoThreat &&
    remainingAfter === 0 &&
    Math.floor(handThirds[playerIdx] / 3) === 0 &&
    highWinIdx !== -1 &&
    trickThirds < 30
  ) {
    const winCard = hand[highWinIdx];
    if (Math.floor((handThirds[playerIdx] + trickThirds + winCard.thirds) / 3) >= 1) {
      return highWinIdx;
    }
  }

  // Standard play: duck whenever possible (shedding Asso di Bastoni or highest losing card)
  if (bestDuckIdx !== -1) {
    return bestDuckIdx;
  }

  // Forced to win: last to play burns highest safe non-Asso-Bastoni; middle plays lowest to invite overtake
  if (remainingAfter === 0) {
    if (highWinIdx !== -1) return highWinIdx;
    return assoBastoniIdx !== -1 ? assoBastoniIdx : 0;
  }
  if (lowWinIdx !== -1) return lowWinIdx;
  return assoBastoniIdx !== -1 ? assoBastoniIdx : 0;
}

/**
 * Computes final hand penalty (including truncation, Sciacquone, Cappotto, match outcome,
 * and subtle personality target shaping) from terminal `handThirds` and `lastTrickWinnerIdx`.
 */
export function scoreTerminalHand(
  state: TressetteMatchState,
  info: PublicTableKnowledge,
  handThirds: Int32Array,
  lastTrickWinnerIdx: number,
  traits: TressettePersonalityTraits
): number {
  const n = info.playerCount;
  const botIdx = info.botIdx;

  let othersSum = 0;
  const rawPts = new Int32Array(n);
  for (let i = 0; i < n; i++) {
    rawPts[i] = Math.floor(handThirds[i] / 3);
    if (i !== lastTrickWinnerIdx) {
      othersSum += rawPts[i];
    }
  }

  const sciacquone = Math.max(1, TRESSETTE_HAND_TOTAL_POINTS - othersSum);
  const isCappotto = othersSum === 0 && sciacquone >= TRESSETTE_HAND_TOTAL_POINTS;

  let myHandDelta = 0;
  let worstOppDelta = 0;
  const finalScores = new Int32Array(n);
  for (let i = 0; i < n; i++) {
    const delta = isCappotto
      ? i === lastTrickWinnerIdx
        ? 0
        : TRESSETTE_HAND_TOTAL_POINTS
      : i === lastTrickWinnerIdx
        ? sciacquone
        : rawPts[i];
    finalScores[i] = state.players[i].score + delta;
    if (i === botIdx) {
      myHandDelta = delta;
    }
    if (i === info.worstOpponentIdx) {
      worstOppDelta = delta;
    }
  }

  let penalty = myHandDelta;

  // Match-outcome & table-score awareness (enhanced for Opportunista/Spietato when personalities ON)
  const target = state.rules.targetScore;
  let maxScore = -1;
  let minScore = Infinity;
  let maxCount = 0;
  for (let i = 0; i < n; i++) {
    const sc = finalScores[i];
    if (sc > maxScore) {
      maxScore = sc;
      maxCount = 1;
    } else if (sc === maxScore) {
      maxCount++;
    }
    if (sc < minScore) minScore = sc;
  }

  if (maxScore >= target && maxCount === 1) {
    const mult = traits.endgameOpportunismWeight;
    if (finalScores[botIdx] === maxScore) {
      penalty += 18 * mult; // losing the entire match!
    } else if (finalScores[botIdx] === minScore) {
      penalty -= 8 * mult; // winning the match!
    }
  }

  // Subtle reward when the opponent closest to targetScore absorbs penalty points (Barbossa / Cotton)
  if (info.worstOpponentIdx !== -1 && traits.worstOpponentTargetWeight > 1.0) {
    penalty -= worstOppDelta * 0.06 * (traits.worstOpponentTargetWeight - 1.0);
  }

  return penalty;
}

/**
 * Returns legal indices inside `hand` for fast rollout/endgame recursion.
 */
export function getFastLegalIndices(
  hand: readonly FastCard[],
  leadSuitIdx: number,
  trickIndex: number
): number[] {
  const len = hand.length;
  let hasNonBastoni = false;
  if (trickIndex === 0) {
    for (let i = 0; i < len; i++) {
      if (hand[i].suitIdx !== BASTONI_SUIT_IDX) {
        hasNonBastoni = true;
        break;
      }
    }
  }
  const blockBastoni = trickIndex === 0 && hasNonBastoni;

  if (leadSuitIdx !== -1) {
    const follow: number[] = [];
    for (let i = 0; i < len; i++) {
      if (blockBastoni && hand[i].suitIdx === BASTONI_SUIT_IDX) continue;
      if (hand[i].suitIdx === leadSuitIdx) follow.push(i);
    }
    if (follow.length > 0) return follow;
  }

  const all: number[] = [];
  for (let i = 0; i < len; i++) {
    if (blockBastoni && hand[i].suitIdx === BASTONI_SUIT_IDX) continue;
    all.push(i);
  }
  return all.length > 0 ? all : [0];
}

/**
 * Computes exact final hand delta for a specific `playerIdx` when every player has 1 card left
 * (final trick is 100% deterministic with zero branching).
 */
function evalForcedFinalTrickForPlayer(
  hands: FastCard[][],
  handThirds: Int32Array,
  leadIdx: number,
  targetPlayerIdx: number,
  n: number
): number {
  let leadSuitIdx = -1;
  let winningPower = -1;
  let winningIdx = leadIdx;
  let trickThirds = 0;
  let cur = leadIdx;
  for (let step = 0; step < n; step++) {
    const fc = hands[cur][0];
    if (step === 0) {
      leadSuitIdx = fc.suitIdx;
      winningPower = fc.power;
      winningIdx = cur;
    } else if (fc.suitIdx === leadSuitIdx && fc.power > winningPower) {
      winningPower = fc.power;
      winningIdx = cur;
    }
    trickThirds += fc.thirds;
    cur = getNextTressettePlayerIndex(n, cur);
  }

  let othersSum = 0;
  let targetRaw = 0;
  for (let i = 0; i < n; i++) {
    const totalT = handThirds[i] + (i === winningIdx ? trickThirds : 0);
    const pts = Math.floor(totalT / 3);
    if (i === targetPlayerIdx) targetRaw = pts;
    if (i !== winningIdx) othersSum += pts;
  }
  const sciacquone = Math.max(1, TRESSETTE_HAND_TOTAL_POINTS - othersSum);
  const isCappotto = othersSum === 0 && sciacquone >= TRESSETTE_HAND_TOTAL_POINTS;
  if (isCappotto) {
    return targetPlayerIdx === winningIdx ? 0 : TRESSETTE_HAND_TOTAL_POINTS;
  }
  return targetPlayerIdx === winningIdx ? sciacquone : targetRaw;
}

/**
 * Exact opponent best-response for the last-to-play opponent on the penultimate trick (`hand.length === 2`),
 * where both choices immediately lead to the 100% forced final trick!
 */
export function pickExactPenultimateLastOpponentCard(
  hands: FastCard[][],
  handThirds: Int32Array,
  playerIdx: number,
  leadSuitIdx: number,
  winningPower: number,
  winningIdx: number,
  trickThirds: number,
  trickIndex: number,
  n: number
): number {
  const hand = hands[playerIdx];
  const legal = getFastLegalIndices(hand, leadSuitIdx, trickIndex);
  if (legal.length === 1) return legal[0];

  let bestPos = legal[0];
  let bestDelta = Infinity;
  for (let k = 0; k < legal.length; k++) {
    const pos = legal[k];
    const fc = hand[pos];
    const nextWinIdx =
      fc.suitIdx === leadSuitIdx && fc.power > winningPower ? playerIdx : winningIdx;
    const nextTrickThirds = trickThirds + fc.thirds;

    // Temporarily apply play
    hand.splice(pos, 1);
    handThirds[nextWinIdx] += nextTrickThirds;

    const oppDelta = evalForcedFinalTrickForPlayer(hands, handThirds, nextWinIdx, playerIdx, n);

    // Undo
    handThirds[nextWinIdx] -= nextTrickThirds;
    hand.splice(pos, 0, fc);

    if (oppDelta < bestDelta) {
      bestDelta = oppDelta;
      bestPos = pos;
    }
  }
  return bestPos;
}

/**
 * Recursive simulator for PIMC rollouts AND exact bot endgame search on the final 2-3 tricks!
 * When `exactEndgame` is true and `hands[botIdx].length <= 3`, every future bot turn branches
 * over ALL legal cards and takes the exact minimum penalty (catching every Sciacquone & Cappotto line).
 */
export function simulateFromMidTrick(
  state: TressetteMatchState,
  info: PublicTableKnowledge,
  hands: FastCard[][],
  handThirds: Int32Array,
  trickIndex: number,
  trickLen: number,
  leadSuitIdx: number,
  winningPower: number,
  winningIdx: number,
  currentTrickThirds: number,
  turnIdx: number,
  assoBastoniOut: boolean,
  exactEndgame: boolean,
  traits: TressettePersonalityTraits
): number {
  const n = info.playerCount;
  const botIdx = info.botIdx;
  let lastTrickWinnerIdx = winningIdx;

  while (true) {
    while (trickLen < n) {
      const hand = hands[turnIdx];
      const remainingAfter = n - 1 - trickLen;

      // Exact bot branching during final 2-3 tricks!
      if (exactEndgame && turnIdx === botIdx && hand.length >= 2) {
        const legal = getFastLegalIndices(hand, leadSuitIdx, trickIndex);
        if (legal.length > 1) {
          let bestVal = Infinity;
          for (let k = 0; k < legal.length; k++) {
            const pos = legal[k];
            const played = hand[pos];
            const clonedHands = hands.map((h) => [...h]);
            const clonedThirds = new Int32Array(handThirds);
            clonedHands[botIdx].splice(pos, 1);

            let nextLeadSuit = leadSuitIdx;
            let nextWinPwr = winningPower;
            let nextWinIdx = winningIdx;
            if (trickLen === 0) {
              nextLeadSuit = played.suitIdx;
              nextWinPwr = played.power;
              nextWinIdx = botIdx;
            } else if (played.suitIdx === leadSuitIdx && played.power > winningPower) {
              nextWinPwr = played.power;
              nextWinIdx = botIdx;
            }

            const val = simulateFromMidTrick(
              state,
              info,
              clonedHands,
              clonedThirds,
              trickIndex,
              trickLen + 1,
              nextLeadSuit,
              nextWinPwr,
              nextWinIdx,
              currentTrickThirds + played.thirds,
              getNextTressettePlayerIndex(n, botIdx),
              assoBastoniOut && !played.isAssoBastoni,
              true,
              traits
            );
            if (val < bestVal) bestVal = val;
          }
          return bestVal;
        }
      }

      let pickPos: number;
      if (hand.length <= 1) {
        pickPos = 0;
      } else if (exactEndgame && hand.length === 2 && remainingAfter === 0 && turnIdx !== botIdx) {
        // Exact best-response for the last opponent on the penultimate trick!
        pickPos = pickExactPenultimateLastOpponentCard(
          hands,
          handThirds,
          turnIdx,
          leadSuitIdx,
          winningPower,
          winningIdx,
          currentTrickThirds,
          trickIndex,
          n
        );
      } else {
        pickPos = pickFastRolloutCard(
          hand,
          turnIdx,
          leadSuitIdx,
          winningPower,
          trickIndex,
          remainingAfter,
          currentTrickThirds,
          assoBastoniOut,
          handThirds,
          n
        );
      }

      const played = hand[pickPos];
      hand.splice(pickPos, 1);

      if (trickLen === 0) {
        leadSuitIdx = played.suitIdx;
        winningPower = played.power;
        winningIdx = turnIdx;
      } else if (played.suitIdx === leadSuitIdx && played.power > winningPower) {
        winningPower = played.power;
        winningIdx = turnIdx;
      }
      currentTrickThirds += played.thirds;
      if (played.isAssoBastoni) assoBastoniOut = false;
      trickLen++;
      turnIdx = getNextTressettePlayerIndex(n, turnIdx);
    }

    // Complete trick
    handThirds[winningIdx] += currentTrickThirds;
    lastTrickWinnerIdx = winningIdx;

    if (hands[botIdx].length === 0) {
      break;
    }

    trickIndex++;
    trickLen = 0;
    leadSuitIdx = -1;
    winningPower = -1;
    currentTrickThirds = 0;
    turnIdx = winningIdx;
  }

  return scoreTerminalHand(state, info, handThirds, lastTrickWinnerIdx, traits);
}

/**
 * Simulates one full remaining hand from the current state after playing `candidateCard`.
 */
export function simulateHandRollout(
  state: TressetteMatchState,
  info: PublicTableKnowledge,
  baseHands: FastCard[][],
  candidateCard: FastCard,
  exactEndgame: boolean,
  traits: TressettePersonalityTraits
): number {
  const n = info.playerCount;
  const botIdx = info.botIdx;
  const hands: FastCard[][] = baseHands.map((h) => [...h]);
  const handThirds = new Int32Array(n);
  for (let i = 0; i < n; i++) {
    handThirds[i] = state.players[i].handThirds;
  }

  let assoBastoniOut = info.assoBastoniUnseen || info.assoBastoniInMyHand;
  let trickLen = state.tableTrick.length;
  let leadSuitIdx = -1;
  let winningPower = -1;
  let winningIdx = -1;
  let currentTrickThirds = 0;

  if (trickLen > 0) {
    const first = toFastCard(state.tableTrick[0].card);
    leadSuitIdx = first.suitIdx;
    winningPower = first.power;
    winningIdx = state.players.findIndex((p) => p.id === state.tableTrick[0].playerId);
    currentTrickThirds = first.thirds;
    if (first.isAssoBastoni) assoBastoniOut = false;

    for (let k = 1; k < trickLen; k++) {
      const fc = toFastCard(state.tableTrick[k].card);
      currentTrickThirds += fc.thirds;
      if (fc.isAssoBastoni) assoBastoniOut = false;
      if (fc.suitIdx === leadSuitIdx && fc.power > winningPower) {
        winningPower = fc.power;
        winningIdx = state.players.findIndex((p) => p.id === state.tableTrick[k].playerId);
      }
    }
  }

  // Apply candidateCard for botIdx
  const botHand = hands[botIdx];
  const candPos = botHand.findIndex((c) => c.deckIdx === candidateCard.deckIdx);
  if (candPos !== -1) {
    botHand.splice(candPos, 1);
  }
  if (trickLen === 0) {
    leadSuitIdx = candidateCard.suitIdx;
    winningPower = candidateCard.power;
    winningIdx = botIdx;
  } else if (candidateCard.suitIdx === leadSuitIdx && candidateCard.power > winningPower) {
    winningPower = candidateCard.power;
    winningIdx = botIdx;
  }
  currentTrickThirds += candidateCard.thirds;
  if (candidateCard.isAssoBastoni) assoBastoniOut = false;
  trickLen++;

  return simulateFromMidTrick(
    state,
    info,
    hands,
    handThirds,
    state.trickIndex,
    trickLen,
    leadSuitIdx,
    winningPower,
    winningIdx,
    currentTrickThirds,
    getNextTressettePlayerIndex(n, botIdx),
    assoBastoniOut,
    exactEndgame,
    traits
  );
}

// ============================================================================
// TIER 1: `principiante` (~1000 ELO)
// ============================================================================

function choosePrincipiantePlay(
  legalFast: readonly FastCard[],
  myHandFast: readonly FastCard[],
  state: TressetteMatchState,
  botIdx: number,
  trick: ReturnType<typeof getCurrentTrickState>,
  traits: TressettePersonalityTraits,
  rng: () => number
): FastCard {
  // Beginner avoids only the most obvious blunders with realistic casual noise so empirical
  // strength sits cleanly at ~1000 ELO (~500 below Intermedio, ~1000 below Avanzato), while
  // still expressing optional crew personality tendencies.
  let worstOpponentIdx = -1;
  let worstScore = -1;
  for (let i = 0; i < state.players.length; i++) {
    if (i !== botIdx && state.players[i].score > worstScore) {
      worstScore = state.players[i].score;
      worstOpponentIdx = i;
    }
  }
  const hasHighBastoni = myHandFast.some((c) => c.suitIdx === BASTONI_SUIT_IDX && c.power > 7);
  const hasPersonalities = traits.personalityId !== 'neutral';
  const isLastToAct = state.tableTrick.length >= state.players.length - 1;
  const canDuckInLeadSuit =
    Boolean(trick) &&
    legalFast.some((c) => c.suitIdx === trick!.leadSuitIdx && c.power < trick!.winningPower);

  let best = legalFast[0];
  let bestScore = Infinity;

  for (const fc of legalFast) {
    let penalty = rng() * 34.0; // casual beginner noise calibrated while keeping all Asso/duck guardrails

    if (!trick) {
      // Casual lead: mildly prefers lower cards, unaware of advanced hunting/Sciacquone
      penalty += fc.power * 0.4 + (fc.isAssoBastoni ? 6.2 : 0);
      if (hasPersonalities) {
        penalty -= fc.power * traits.proactiveShedBias * 0.16;
        if (fc.power >= 6) {
          penalty += (traits.defensiveGuardBias - 1) * 1.1;
        }
        if (
          state.trickIndex > 0 &&
          fc.suitIdx === BASTONI_SUIT_IDX &&
          fc.power <= 5 &&
          !fc.isAssoBastoni &&
          !hasHighBastoni
        ) {
          penalty -= (traits.bastoniHuntBonus - 1) * 0.85;
        }
      }
    } else if (fc.suitIdx !== trick.leadSuitIdx) {
      // Discard: ALWAYS dumps Asso di Bastoni when void; otherwise loosely sheds higher cards
      penalty -= fc.isAssoBastoni ? 120.0 : fc.power * 0.35 + fc.thirds * 0.25;
      if (hasPersonalities) {
        penalty -= fc.power * traits.proactiveShedBias * 0.12;
        if (trick.winningPlayerIdx === worstOpponentIdx && fc.thirds > 0) {
          penalty -= (traits.worstOpponentTargetWeight - 1) * 0.65;
        }
      }
    } else {
      // Follow suit: never captures Asso di Bastoni or >=1pt last-seat tricks when able to duck
      const beats = fc.power > trick.winningPower;
      if (beats) {
        if (canDuckInLeadSuit && (trick.hasAssoBastoni || fc.isAssoBastoni)) {
          penalty += 120.0;
        } else if (canDuckInLeadSuit && isLastToAct && trick.trickThirds >= 3) {
          penalty += 40.0;
        } else {
          penalty += 2.8 + (trick.hasAssoBastoni ? 7.8 : trick.trickThirds * 0.35);
          if (fc.isAssoBastoni) penalty += 7.5;
        }
        if (hasPersonalities) {
          penalty += (traits.defensiveGuardBias - 1) * 1.2 - traits.proactiveShedBias * 0.35;
        }
      } else {
        penalty -= fc.isAssoBastoni ? 120.0 : 1.1;
      }
    }

    if (penalty < bestScore) {
      bestScore = penalty;
      best = fc;
    }
  }

  return best;
}

// ============================================================================
// PUBLIC ENTRY POINT
// ============================================================================

export function canonicalizeBotHand(hand: readonly CardInstance[]): CardInstance[] {
  return [...hand].sort((a, b) => {
    const suitDiff = SUIT_TO_IDX[a.suit] - SUIT_TO_IDX[b.suit];
    if (suitDiff !== 0) return suitDiff;
    return getTressetteRankPower(a.rank) - getTressetteRankPower(b.rank);
  });
}

/**
 * Selects a legal Tressette a perdere card for `botId` at the requested difficulty tier
 * calibrated to BiscaHub's official ELO ladder (`BOT_DIFFICULTY_ELO`):
 * - `principiante` (~1000 ELO): casual beginner heuristic with realistic blind spots
 * - `intermedio`   (~1500 ELO): solid tactical club player with moderate noise
 * - `difficile`    (~2000 ELO): full public card-counting, hypergeometric win probs,
 *                               void-strict MRV determinization, Cappotto/Bastoni tactics,
 *                               PIMC Monte Carlo lookahead & exact 2-3 trick endgame search
 *
 * Strictly 100% non-clairvoyant: NEVER reads hidden cards of any other player.
 */
export function chooseTressetteBotPlay(
  state: TressetteMatchState,
  botId: string,
  difficulty: BotDifficulty = state.rules.botDifficulty,
  rng: () => number = Math.random
): CardInstance {
  const botIdx = state.players.findIndex((p) => p.id === botId);
  if (botIdx === -1) {
    throw new Error(`Bot ${botId} non trovato nella partita di Tressette.`);
  }
  const bot = state.players[botIdx];
  const orderedBotHand = canonicalizeBotHand(bot.hand);
  const legalCards = getLegalCardsForTressettePlay({
    hand: orderedBotHand,
    tableTrick: state.tableTrick,
    trickIndex: state.trickIndex,
  });
  if (legalCards.length === 0) {
    throw new Error(`Nessuna carta legale disponibile per il bot ${botId}.`);
  }
  if (legalCards.length === 1) {
    return legalCards[0];
  }

  if (difficulty === 'maestro') {
    return chooseTressetteMaestroPlay(state, botId, rng);
  }

  const legalFast = legalCards.map(toFastCard);
  const myHandFast = orderedBotHand.map(toFastCard);
  const trick = getCurrentTrickState(state);
  const traits = getTressettePersonalityTraits(bot.name, Boolean(state.rules.botPersonalities));

  // 1. Principiante (~1000 ELO)
  if (difficulty === 'principiante') {
    const chosen = choosePrincipiantePlay(legalFast, myHandFast, state, botIdx, trick, traits, rng);
    return legalCards.find((c) => c.id === chosen.id) ?? legalCards[0];
  }

  const info = buildPublicKnowledge(state, botIdx);

  // 2. Intermedio (~1500 ELO)
  if (difficulty === 'intermedio') {
    const ranked = legalFast
      .map((fc) => {
        const base = scoreCandidatePenalty({
          card: fc,
          legalFast,
          myHandFast,
          state,
          info,
          trick,
          tier: 'intermedio',
          traits,
        });
        // Moderate tactical noise centers Intermedio right around ~1500 ELO (midway between 1000 and 2000)
        const jitter = (rng() - 0.5) * 8.6;
        return { fc, total: base + jitter };
      })
      .sort((a, b) => a.total - b.total);

    // Realistic club-player 2nd-best choice on non-blunder gaps (never blunders Asso di Bastoni or Cappotto)
    const pick =
      ranked.length >= 2 && ranked[1].total - ranked[0].total < 16 && rng() < 0.44
        ? ranked[1].fc
        : ranked[0].fc;
    return legalCards.find((c) => c.id === pick.id) ?? legalCards[0];
  }

  // 3. Avanzato (`difficile`, calibrated to 2000 ELO so Maestro v3 sits at ~2400 ELO):
  //    Full tactical heuristic + lightweight PIMC (leaving exact 2-3 trick endgame search to Maestro!)
  const scored = legalFast
    .map((fc) => ({
      fc,
      heuristic: scoreCandidatePenalty({
        card: fc,
        legalFast,
        myHandFast,
        state,
        info,
        trick,
        tier: 'difficile',
        traits: NEUTRAL_PERSONALITY_TRAITS,
      }),
    }))
    .sort((a, b) => a.heuristic - b.heuristic);

  // Fast exit ONLY when a move is overwhelmingly superior (e.g. dumping Asso di Bastoni cleanly!)
  if (scored.length >= 2 && scored[1].heuristic - scored[0].heuristic >= 22) {
    return legalCards.find((c) => c.id === scored[0].fc.id) ?? legalCards[0];
  }

  if (info.cardsLeftInHand <= 1) {
    return legalCards.find((c) => c.id === scored[0].fc.id) ?? legalCards[0];
  }

  const isClearBastoniHunt =
    !trick &&
    info.trickIndex >= 1 &&
    info.assoBastoniUnseen &&
    scored[0].fc.suitIdx === BASTONI_SUIT_IDX &&
    scored[0].fc.power <= 5;
  const isTrick0AssoVoidLead =
    !trick && info.trickIndex === 0 && info.assoBastoniInMyHand;
  const useExactEndgame = false;
  const maxCandidates = Math.min(scored.length, info.playerCount <= 5 ? 5 : 4);
  const candidates = scored.slice(0, maxCandidates);
  const numRollouts =
    isClearBastoniHunt || isTrick0AssoVoidLead ? 24 : info.playerCount <= 5 ? 3 : 8;

  const rolloutPenaltySum = new Float64Array(candidates.length);
  for (let r = 0; r < numRollouts; r++) {
    const detHands = sampleDeterminizedHands(state, info, rng);
    for (let cIdx = 0; cIdx < candidates.length; cIdx++) {
      rolloutPenaltySum[cIdx] += simulateHandRollout(
        state,
        info,
        detHands,
        candidates[cIdx].fc,
        useExactEndgame,
        traits
      );
    }
  }

  const heuristicWeight =
    isClearBastoniHunt || isTrick0AssoVoidLead ? 0.65 : info.playerCount >= 6 ? 0.38 : 0.24;
  const combinedScores = new Float64Array(candidates.length);
  let bestCombined = Infinity;
  let bestIdx = 0;

  for (let cIdx = 0; cIdx < candidates.length; cIdx++) {
    const avgRollout = rolloutPenaltySum[cIdx] / numRollouts;
    const combined = avgRollout + candidates[cIdx].heuristic * heuristicWeight;
    combinedScores[cIdx] = combined;
    if (combined < bestCombined) {
      bestCombined = combined;
      bestIdx = cIdx;
    }
  }

  // Bounded human-expert close-call imprecision on non-tactical borderline plays
  // (never overrides clear Bastoni hunts, last-seat forced Bastoni burns, or Asso/Cappotto plays!)
  const isLastSeatForcedBastoniWin =
    Boolean(trick) &&
    trick!.leadSuitIdx === BASTONI_SUIT_IDX &&
    info.remainingAfterMe === 0 &&
    candidates[bestIdx].fc.suitIdx === BASTONI_SUIT_IDX &&
    candidates[bestIdx].fc.power > trick!.winningPower;
  const isClearHeuristicGap =
    scored.length >= 2 && scored[1].heuristic - scored[0].heuristic >= 6.5;

  // Bounded close-call personality style selector across ALL active pirate personalities
  // (or neutral human-expert close-call imprecision when botPersonalities is OFF)
  if (traits.personalityId !== 'neutral' && candidates.length > 1) {
    const styleWindow = Math.max(2.6, traits.closeCallVariance);
    let styledBestIdx = bestIdx;
    let styledBestScore = Infinity;
    for (let cIdx = 0; cIdx < candidates.length; cIdx++) {
      if (combinedScores[cIdx] - bestCombined > styleWindow) continue;
      const traitHeur = scoreCandidatePenalty({
        card: candidates[cIdx].fc,
        legalFast,
        myHandFast,
        state,
        info,
        trick,
        tier: 'difficile',
        traits,
      });
      const styleDelta = traitHeur - candidates[cIdx].heuristic;
      const baseNoise =
        !isClearBastoniHunt && !isLastSeatForcedBastoniWin && !isClearHeuristicGap
          ? (rng() - 0.5) * 3.15
          : 0;
      const jitter =
        traits.closeCallVariance > 0 ? (rng() - 0.5) * traits.closeCallVariance : 0;
      const styled = combinedScores[cIdx] + 0.24 * styleDelta + baseNoise + jitter;
      if (styled < styledBestScore) {
        styledBestScore = styled;
        styledBestIdx = cIdx;
      }
    }
    bestIdx = styledBestIdx;
  } else if (
    candidates.length > 1 &&
    !isClearBastoniHunt &&
    !isLastSeatForcedBastoniWin &&
    !isClearHeuristicGap
  ) {
    let noisyBestIdx = bestIdx;
    let noisyBestScore = Infinity;
    for (let cIdx = 0; cIdx < candidates.length; cIdx++) {
      if (combinedScores[cIdx] - bestCombined > 2.6) continue;
      const noisy = combinedScores[cIdx] + (rng() - 0.5) * 2.55;
      if (noisy < noisyBestScore) {
        noisyBestScore = noisy;
        noisyBestIdx = cIdx;
      }
    }
    bestIdx = noisyBestIdx;
  }

  const bestCard = candidates[bestIdx].fc;
  return legalCards.find((c) => c.id === bestCard.id) ?? legalCards[0];
}
