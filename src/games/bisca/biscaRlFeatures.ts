import type { CardInstance, EngineSuit } from './biscaEngine';

export const BID_FEATURE_DIM = 26;
export const PLAY_FEATURE_DIM = 18;
export const PLAY_Q_FEATURE_DIM = 24;

export interface MlpWeights {
  inputDim: number;
  hidden1: number;
  hidden2: number;
  outputDim: number;
  w1: number[];
  b1: number[];
  w2: number[];
  b2: number[];
  w3: number[];
  b3: number[];
}

const SUIT_WEIGHTS: Record<EngineSuit, number> = {
  denari: 4,
  coppe: 3,
  spade: 2,
  bastoni: 1,
};

export function isAceDenariCard(card: CardInstance): boolean {
  return card.suit === 'denari' && card.rank === 1;
}

export function rawCardScore(card: CardInstance): number {
  if (isAceDenariCard(card)) return 10000;
  return SUIT_WEIGHTS[card.suit] * 100 + card.rank;
}

export function forwardMlp(weights: MlpWeights, features: number[]): number[] {
  const { inputDim, hidden1, hidden2, outputDim, w1, b1, w2, b2, w3, b3 } = weights;

  const h1 = new Array<number>(hidden1);
  for (let j = 0; j < hidden1; j++) {
    let sum = b1[j];
    const rowOffset = j * inputDim;
    for (let i = 0; i < inputDim; i++) {
      sum += w1[rowOffset + i] * features[i];
    }
    h1[j] = Math.tanh(sum);
  }

  const h2 = new Array<number>(hidden2);
  for (let j = 0; j < hidden2; j++) {
    let sum = b2[j];
    const rowOffset = j * hidden1;
    for (let i = 0; i < hidden1; i++) {
      sum += w2[rowOffset + i] * h1[i];
    }
    h2[j] = Math.tanh(sum);
  }

  const out = new Array<number>(outputDim);
  for (let j = 0; j < outputDim; j++) {
    let sum = b3[j];
    const rowOffset = j * hidden2;
    for (let i = 0; i < hidden2; i++) {
      sum += w3[rowOffset + i] * h2[i];
    }
    out[j] = sum;
  }

  return out;
}

export interface BidFeatureInput {
  hand: CardInstance[];
  cardsCount: number;
  activePlayers: number;
  seatOffsetFromLeader: number;
  isDealer: boolean;
  othersDeclared: number;
  declaredOpponentsCount: number;
  zeroBiddersCount: number;
  candidateBid: number;
  unseenPool: CardInstance[];
}

export function extractBidFeatures(input: BidFeatureInput): number[] {
  const {
    hand,
    cardsCount,
    activePlayers,
    seatOffsetFromLeader,
    isDealer,
    othersDeclared,
    declaredOpponentsCount,
    zeroBiddersCount,
    candidateBid,
    unseenPool,
  } = input;

  const safeCards = Math.max(1, cardsCount);
  const numOpponents = Math.max(1, activePlayers - 1);
  const cardsInPlay = activePlayers * safeCards;

  let hasAceDenari = 0;
  let denariHigh = 0;
  let denariMidLow = 0;
  let coppeHigh = 0;
  let coppeMidLow = 0;
  let spadeHigh = 0;
  let spadeLow = 0;
  let bastoniCount = 0;
  let safeEscapes = 0;
  let dangerousTraps = 0;
  let expectedTrickSum = 0;
  let topCardWinProb = 0;

  for (const card of hand) {
    if (isAceDenariCard(card)) {
      hasAceDenari = 1;
      safeEscapes += 1;
      expectedTrickSum += 0.96;
      topCardWinProb = 1;
      continue;
    }

    const s = rawCardScore(card);
    let weaker = 0;
    for (const u of unseenPool) {
      if (s > rawCardScore(u)) weaker++;
    }
    const p = unseenPool.length > 0 ? Math.pow(weaker / unseenPool.length, numOpponents) : 1;
    expectedTrickSum += p;
    if (p > topCardWinProb) topCardWinProb = p;

    if (card.suit === 'denari') {
      if (card.rank >= 8) {
        denariHigh += 1;
        if (card.rank <= 9) dangerousTraps += 0.6;
        else dangerousTraps += 1.0;
      } else {
        denariMidLow += 1;
        if (card.rank >= 5) dangerousTraps += 0.7;
      }
    } else if (card.suit === 'coppe') {
      if (card.rank >= 8) {
        coppeHigh += 1;
        dangerousTraps += 0.9;
      } else {
        coppeMidLow += 1;
        if (card.rank >= 5) dangerousTraps += 0.45;
      }
    } else if (card.suit === 'spade') {
      if (card.rank >= 7) {
        spadeHigh += 1;
        dangerousTraps += 0.3;
      } else {
        spadeLow += 1;
        if (card.rank <= 5) safeEscapes += 0.75;
      }
    } else {
      bastoniCount += 1;
      safeEscapes += 1;
    }
  }

  const unclaimedRatio = Math.max(-1, Math.min(1, (safeCards - othersDeclared) / safeCards));
  const trapExposure =
    candidateBid === 0
      ? Math.min(1.5, dangerousTraps / Math.max(0.75, safeEscapes + 0.5)) / 1.5
      : 0;

  return [
    safeCards / 8,
    cardsInPlay / 40,
    (40 - cardsInPlay) / 40,
    activePlayers / 6,
    seatOffsetFromLeader / numOpponents,
    isDealer ? 1 : 0,
    declaredOpponentsCount / numOpponents,
    Math.min(1.5, othersDeclared / safeCards) / 1.5,
    unclaimedRatio,
    zeroBiddersCount / numOpponents,
    hasAceDenari,
    denariHigh / safeCards,
    denariMidLow / safeCards,
    coppeHigh / safeCards,
    coppeMidLow / safeCards,
    spadeHigh / safeCards,
    spadeLow / safeCards,
    bastoniCount / safeCards,
    safeEscapes / safeCards,
    Math.min(1, dangerousTraps / safeCards),
    Math.min(1, expectedTrickSum / safeCards),
    topCardWinProb,
    candidateBid / safeCards,
    Math.max(-1, Math.min(1, (candidateBid - expectedTrickSum) / safeCards)),
    Math.max(-1, Math.min(1, (othersDeclared + candidateBid - safeCards) / safeCards)),
    trapExposure,
  ];
}

export interface PlayFeatureInput {
  handAfterMove: CardInstance[];
  tricksNeededAfterMove: number;
  totalCardsRemainingAfterMove: number;
  activeOpponents: number;
  opponentsStillWanting: number;
  totalOppDeficit: number;
  unseenPool: CardInstance[];
  isLeadingNextLikely: boolean;
}

export function extractPlayFeatures(input: PlayFeatureInput): number[] {
  const {
    handAfterMove,
    tricksNeededAfterMove,
    totalCardsRemainingAfterMove,
    activeOpponents,
    opponentsStillWanting,
    totalOppDeficit,
    unseenPool,
    isLeadingNextLikely,
  } = input;

  const rem = Math.max(1, totalCardsRemainingAfterMove);
  const numOpps = Math.max(1, activeOpponents);

  let hasAce = 0;
  let masterCount = 0;
  let highDenari = 0;
  let trapMidHigh = 0;
  let safeDuck = 0;
  let expectedWins = 0;
  let maxScore = 0;
  let minScore = 500;

  for (const c of handAfterMove) {
    if (isAceDenariCard(c)) {
      hasAce = 1;
      masterCount += 1;
      safeDuck += 1;
      expectedWins += 0.96;
      continue;
    }
    const sc = rawCardScore(c);
    if (sc > maxScore) maxScore = sc;
    if (sc < minScore) minScore = sc;

    let higherUnseen = 0;
    let weakerUnseen = 0;
    for (const u of unseenPool) {
      const us = rawCardScore(u);
      if (us > sc) higherUnseen++;
      else weakerUnseen++;
    }
    if (higherUnseen === 0) masterCount += 1;
    const p = unseenPool.length > 0 ? Math.pow(weakerUnseen / unseenPool.length, numOpps) : 1;
    expectedWins += p;

    if (c.suit === 'denari' && c.rank >= 7) highDenari += 1;
    if (sc >= 306) trapMidHigh += 1;
    if (c.suit === 'bastoni' || (c.suit === 'spade' && c.rank <= 5)) safeDuck += 1;
  }

  const clampedNeed = Math.max(-1, tricksNeededAfterMove);
  const needRatio = clampedNeed / rem;
  const bustRisk = tricksNeededAfterMove <= 0 ? trapMidHigh / Math.max(1, safeDuck + 0.5) : 0;

  return [
    rem / 8,
    Math.max(0, tricksNeededAfterMove) / rem,
    tricksNeededAfterMove <= 0 ? 1 : 0,
    Math.max(-1, Math.min(1, needRatio)),
    opponentsStillWanting / numOpps,
    Math.min(1.5, totalOppDeficit / rem) / 1.5,
    isLeadingNextLikely ? 1 : 0,
    hasAce,
    masterCount / rem,
    highDenari / rem,
    trapMidHigh / rem,
    safeDuck / rem,
    Math.min(1, expectedWins / rem),
    Math.max(-1, Math.min(1, (expectedWins - Math.max(0, tricksNeededAfterMove)) / rem)),
    Math.min(1.5, bustRisk) / 1.5,
    maxScore / 410,
    minScore <= 410 ? minScore / 410 : 0,
    unseenPool.length / 40,
  ];
}

export interface PlayActionFeatureInput extends PlayFeatureInput {
  playedCard: CardInstance;
  playedEffectiveScore: number;
  isLeadingNow: boolean;
  remainingOpponentsToAct: number;
  currentBestTableScore: number;
}

export function extractPlayActionFeatures(input: PlayActionFeatureInput): number[] {
  const base = extractPlayFeatures(input);
  const {
    playedCard,
    playedEffectiveScore,
    isLeadingNow,
    remainingOpponentsToAct,
    activeOpponents,
    currentBestTableScore,
    unseenPool,
  } = input;

  const numOpps = Math.max(1, activeOpponents);
  const playedPower =
    playedEffectiveScore >= 5000
      ? 1.15
      : playedEffectiveScore <= -5000
        ? -0.2
        : playedEffectiveScore / 410;

  const beatsTable = isLeadingNow || playedEffectiveScore > currentBestTableScore ? 1 : 0;

  let isPlayedMaster = 0;
  if (isAceDenariCard(playedCard) && playedEffectiveScore > 0) {
    isPlayedMaster = 1;
  } else if (playedEffectiveScore > 0) {
    let anyHigher = false;
    for (let i = 0; i < unseenPool.length; i++) {
      if (rawCardScore(unseenPool[i]) > playedEffectiveScore) {
        anyHigher = true;
        break;
      }
    }
    if (!anyHigher) isPlayedMaster = 1;
  }

  let margin = 0;
  if (!isLeadingNow && currentBestTableScore > -5000) {
    const rawDiff =
      playedEffectiveScore > currentBestTableScore
        ? playedEffectiveScore - currentBestTableScore
        : currentBestTableScore - playedEffectiveScore;
    margin = Math.min(1, rawDiff / 350);
  }

  return [
    ...base,
    isLeadingNow ? 1 : 0,
    remainingOpponentsToAct / numOpps,
    playedPower,
    beatsTable,
    isPlayedMaster,
    margin,
  ];
}
