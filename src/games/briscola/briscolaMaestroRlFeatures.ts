import type { CardInstance, EngineRank, EngineSuit } from '../bisca/biscaEngine';
import {
  decodeQuantizedMlp,
  forwardLeakyMlpScalar,
  type DecodedMlp,
  type QuantizedMlpWeights,
} from '../rlMlp';
import {
  BRISCOLA_MAX_BID,
  BRISCOLA_MIN_BID,
  BRISCOLA_PLAYER_COUNT,
  BRISCOLA_TOTAL_HAND_POINTS,
  BRISCOLA_TRICKS_PER_HAND,
  getBriscolaCardPoints,
  getBriscolaRankPower,
  getBriscolaTrickPoints,
  getNextBriscolaPlayerIndex,
  isBriscolaCarico,
  resolveBriscolaTrickWinner,
  type BriscolaMatchState,
} from './briscolaEngine';
import type { BriscolaPublicKnowledge } from './briscolaAi';

export type { DecodedMlp, QuantizedMlpWeights };
export { decodeQuantizedMlp };

/**
 * Strictly non-clairvoyant feature dimensions for Briscola a 5 Maestro ResMLPs:
 * - AUCTION / CALL value network: predicts expected team points / 120 for `(hand, suit, callCard, isSolo)`
 * - PLAY Q-network: predicts expected match utility `/ BRISCOLA_PLAY_TARGET_SCALE` for each candidate card
 */
export const BRISCOLA_AUCTION_FEATURE_DIM = 52;
export const BRISCOLA_PLAY_Q_FEATURE_DIM = 68;
export const BRISCOLA_AUCTION_TARGET_SCALE = 120.0;
export const BRISCOLA_PLAY_TARGET_SCALE = 1.5;

const ALL_SUITS: readonly EngineSuit[] = ['bastoni', 'spade', 'coppe', 'denari'];

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/**
 * Extracts 52 strictly non-clairvoyant features evaluating a candidate `(suit, callCard, isSolo)`
 * from the viewer's own hand and public match state ONLY.
 * NEVER reads any opponent's hand.
 */
export function extractBriscolaAuctionFeatures(params: {
  hand: readonly CardInstance[];
  suit: EngineSuit;
  callCard: CardInstance;
  isSolo: boolean;
  targetScore: number;
  myScore: number;
  maxOppScore: number;
  currentHighestBid: number | null;
  passedCount: number;
  isOpener: boolean;
  out?: Float32Array;
}): Float32Array {
  const {
    hand,
    suit,
    callCard,
    isSolo,
    targetScore,
    myScore,
    maxOppScore,
    currentHighestBid,
    passedCount,
    isOpener,
  } = params;
  const f = params.out ?? new Float32Array(BRISCOLA_AUCTION_FEATURE_DIM);
  f.fill(0);

  let trumpCount = 0;
  let trumpPoints = 0;
  let trumpPowerSum = 0;
  const trumpRankMask = new Uint8Array(10); // indexed by power 0..9

  let sideAces = 0;
  let sideThrees = 0;
  let sideKings = 0;
  let sideCavalli = 0;
  let sideFanti = 0;
  let sidePoints = 0;
  let totalPoints = 0;

  // Per side-suit summary sorted by count descending (suit-symmetry invariant!)
  const sideCounts: number[] = [];
  const sidePtsArr: number[] = [];
  const sideHasAceArr: number[] = [];
  const sideHasThreeArr: number[] = [];
  let voidSuits = 0;
  let singletonSuits = 0;
  let singletonLowSuits = 0;
  let vulnerableThrees = 0;
  let protectedThrees = 0;

  for (const s of ALL_SUITS) {
    const cards = hand.filter((c) => c.suit === s);
    if (s === suit) {
      trumpCount = cards.length;
      for (const c of cards) {
        const pwr = getBriscolaRankPower(c.rank);
        const pts = getBriscolaCardPoints(c);
        trumpRankMask[pwr] = 1;
        trumpPoints += pts;
        trumpPowerSum += pwr;
        totalPoints += pts;
      }
      continue;
    }

    const len = cards.length;
    let sPts = 0;
    let hasA = 0;
    let has3 = 0;
    for (const c of cards) {
      const pts = getBriscolaCardPoints(c);
      sPts += pts;
      sidePoints += pts;
      totalPoints += pts;
      if (c.rank === 1) {
        sideAces += 1;
        hasA = 1;
      } else if (c.rank === 3) {
        sideThrees += 1;
        has3 = 1;
      } else if (c.rank === 10) {
        sideKings += 1;
      } else if (c.rank === 9) {
        sideCavalli += 1;
      } else if (c.rank === 8) {
        sideFanti += 1;
      }
    }
    if (len === 0) voidSuits += 1;
    if (len === 1) {
      singletonSuits += 1;
      if (sPts === 0) singletonLowSuits += 1;
    }
    if (has3 && !hasA && len >= 2) vulnerableThrees += 1;
    if (has3 && hasA) protectedThrees += 1;

    sideCounts.push(len);
    sidePtsArr.push(sPts);
    sideHasAceArr.push(hasA);
    sideHasThreeArr.push(has3);
  }

  // Sort the 3 side suits canonically by (count desc, points desc)
  const order = [0, 1, 2].sort((a, b) =>
    sideCounts[b] !== sideCounts[a] ? sideCounts[b] - sideCounts[a] : sidePtsArr[b] - sidePtsArr[a]
  );

  // Top-trump sequence count (A, 3, Re, Cav, Fante contiguous from top)
  let topSeq = 0;
  for (let p = 9; p >= 5; p--) {
    if (trumpRankMask[p]) topSeq += 1;
    else break;
  }
  let topWithCallSeq = 0;
  const callPwr = getBriscolaRankPower(callCard.rank);
  for (let p = 9; p >= 5; p--) {
    if (trumpRankMask[p] || (!isSolo && p === callPwr)) topWithCallSeq += 1;
    else break;
  }

  // Missing top trumps (excluding called card if partner call)
  let enemyHigherThanCall = 0;
  for (let p = callPwr + 1; p <= 9; p++) {
    if (!trumpRankMask[p]) enemyHigherThanCall += 1;
  }

  let k = 0;
  // [0..9] Exact 10-bit presence vector of own cards in trump suit (weakest 2 -> strongest Asso)
  for (let p = 0; p < 10; p++) {
    f[k++] = trumpRankMask[p];
  }
  // [10..15] Trump aggregate stats
  f[k++] = trumpCount / 8;
  f[k++] = trumpPoints / 30;
  f[k++] = trumpCount > 0 ? trumpPowerSum / (trumpCount * 9) : 0;
  f[k++] = topSeq / 5;
  f[k++] = topWithCallSeq / 5;
  f[k++] = trumpCount >= 4 ? 1 : 0;

  // [16..24] Called card & solo encoding
  f[k++] = isSolo ? 1 : 0;
  f[k++] = callPwr / 9;
  f[k++] = getBriscolaCardPoints(callCard) / 11;
  f[k++] = callCard.rank === 1 ? 1 : 0;
  f[k++] = callCard.rank === 3 ? 1 : 0;
  f[k++] = callCard.rank === 10 ? 1 : 0;
  f[k++] = callCard.rank === 9 || callCard.rank === 8 ? 1 : 0;
  f[k++] = callCard.rank === 2 ? 1 : 0;
  f[k++] = enemyHigherThanCall / 5;

  // [25..36] Side-suit shape & honors
  f[k++] = voidSuits / 3;
  f[k++] = singletonSuits / 3;
  f[k++] = singletonLowSuits / 3;
  f[k++] = sideAces / 3;
  f[k++] = sideThrees / 3;
  f[k++] = sideKings / 3;
  f[k++] = sideCavalli / 3;
  f[k++] = sideFanti / 3;
  f[k++] = sidePoints / 60;
  f[k++] = totalPoints / 60;
  f[k++] = vulnerableThrees / 3;
  f[k++] = protectedThrees / 3;

  // [37..45] 3 canonical sorted side suits (3 features each: length, pts, ace/3)
  for (let i = 0; i < 3; i++) {
    const idx = order[i];
    f[k++] = sideCounts[idx] / 6;
    f[k++] = sidePtsArr[idx] / 25;
    f[k++] = sideHasAceArr[idx] * 0.65 + sideHasThreeArr[idx] * 0.35;
  }

  // [46..51] Interaction & public auction/scoreboard context
  f[k++] = Math.min(trumpCount, voidSuits + singletonLowSuits * 0.5) / 4;
  f[k++] =
    currentHighestBid !== null
      ? (currentHighestBid - BRISCOLA_MIN_BID) / (BRISCOLA_MAX_BID - BRISCOLA_MIN_BID)
      : 0;
  f[k++] = passedCount / 4;
  f[k++] = isOpener ? 1 : 0;
  f[k++] = clamp((targetScore - myScore) / 6, -1, 1.5);
  f[k++] = clamp((maxOppScore - myScore) / 6, -1.5, 1.5);

  return f;
}

export function predictBriscolaAuctionPointsWithNet(
  net: DecodedMlp,
  params: Parameters<typeof extractBriscolaAuctionFeatures>[0]
): number {
  const feats = extractBriscolaAuctionFeatures(params);
  const raw = forwardLeakyMlpScalar(net, feats);
  return clamp(raw * BRISCOLA_AUCTION_TARGET_SCALE, 0, BRISCOLA_TOTAL_HAND_POINTS);
}

/**
 * Extracts 68 strictly non-clairvoyant features for playing `card` during `PLAYING`.
 * Inspects ONLY `knowledge` (own hand + public history + Bayesian belief) and public match fields.
 * NEVER reads any other seat's hand or hidden `partnerId`/`isSoloCall`.
 */
export function extractBriscolaPlayQFeatures(params: {
  state: BriscolaMatchState;
  knowledge: BriscolaPublicKnowledge;
  card: CardInstance;
  heuristicScore: number;
  out?: Float32Array;
}): Float32Array {
  const { state, knowledge, card, heuristicScore } = params;
  const f = params.out ?? new Float32Array(BRISCOLA_PLAY_Q_FEATURE_DIM);
  f.fill(0);

  const {
    viewerId,
    viewerIdx,
    callerId,
    callerIdx,
    briscolaSuit,
    calledCard,
    auctionBid,
    myHand,
    unseenCards,
    unseenTrumps,
    unseenPoints,
    belief,
  } = knowledge;

  const trick = state.tableTrick;
  const trickLen = trick.length;
  const remainingAfter = BRISCOLA_PLAYER_COUNT - 1 - trickLen;
  const cardPts = getBriscolaCardPoints(card);
  const cardPower = getBriscolaRankPower(card.rank);
  const isTrump = card.suit === briscolaSuit;
  const isCarico = isBriscolaCarico(card);
  const isCalledCard = card.id === calledCard.id;

  const isCaller = belief.selfRole === 'caller';
  const isPartner = belief.selfRole === 'partner';
  const isDefender = belief.selfRole === 'defender';
  const isCallerTeam = !isDefender;

  // Own hand stats
  let myTrumpCount = 0;
  let myTrumpPoints = 0;
  let myHighestTrumpPwr = -1;
  let myLowestTrumpPwr = 10;
  let mySameSuitCount = 0;
  let myTotalCarichi = 0;
  let myTotalPoints = 0;
  let myNonTrumpZeroCount = 0;

  for (const c of myHand) {
    const pts = getBriscolaCardPoints(c);
    const pwr = getBriscolaRankPower(c.rank);
    myTotalPoints += pts;
    if (isBriscolaCarico(c)) myTotalCarichi += 1;
    if (c.suit === briscolaSuit) {
      myTrumpCount += 1;
      myTrumpPoints += pts;
      if (pwr > myHighestTrumpPwr) myHighestTrumpPwr = pwr;
      if (pwr < myLowestTrumpPwr) myLowestTrumpPwr = pwr;
    } else if (pts === 0) {
      myNonTrumpZeroCount += 1;
    }
    if (c.suit === card.suit) mySameSuitCount += 1;
  }

  // Unseen stats relative to `card`
  let unseenStrongerSameSuit = 0;
  let unseenPointsSameSuit = 0;
  let unseenCarichiTotal = 0;
  let unseenHigherTrumps = 0;
  for (const c of unseenCards) {
    const pts = getBriscolaCardPoints(c);
    const pwr = getBriscolaRankPower(c.rank);
    if (isBriscolaCarico(c)) unseenCarichiTotal += 1;
    if (c.suit === card.suit) {
      unseenPointsSameSuit += pts;
      if (pwr > cardPower) unseenStrongerSameSuit += 1;
    }
    if (c.suit === briscolaSuit && (!isTrump || pwr > cardPower)) {
      unseenHigherTrumps += 1;
    }
  }

  // Public point estimates (strictly from public handPoints + Bayesian partner belief!)
  const callerPublicPts = state.players[callerIdx]?.handPoints ?? 0;
  let expectedCallerTeamPts = callerPublicPts;
  let expectedDefenderPts = 0;
  for (let i = 0; i < BRISCOLA_PLAYER_COUNT; i++) {
    if (i === callerIdx) continue;
    const pl = state.players[i];
    const pPartner = belief.partnerProbByPlayerId[pl.id] ?? 0;
    expectedCallerTeamPts += pl.handPoints * pPartner;
    expectedDefenderPts += pl.handPoints * (1 - pPartner);
  }
  const ptsNeededByCallerTeam = Math.max(0, auctionBid - expectedCallerTeamPts);
  const ptsNeededByDefenders = Math.max(0, BRISCOLA_TOTAL_HAND_POINTS - auctionBid + 1 - expectedDefenderPts);

  // Actors after me in this trick
  let enemyProbAfter = 0;
  let teammateProbAfter = 0;
  let callerActsAfter = 0;
  let maxPartnerProbAfter = 0;
  let cursor = viewerIdx;
  for (let step = 0; step < remainingAfter; step++) {
    cursor = getNextBriscolaPlayerIndex(BRISCOLA_PLAYER_COUNT, cursor);
    const pid = state.players[cursor].id;
    const tmProb = belief.teammateProbByPlayerId[pid] ?? 0;
    teammateProbAfter += tmProb;
    enemyProbAfter += 1 - tmProb;
    if (pid === callerId) callerActsAfter = 1;
    const pp = belief.partnerProbByPlayerId[pid] ?? 0;
    if (pp > maxPartnerProbAfter) maxPartnerProbAfter = pp;
  }

  // Trick resolution before & after playing `card`
  const ptsOnTable = getBriscolaTrickPoints(trick);
  const totalTrickPts = ptsOnTable + cardPts;
  const isLeading = trickLen === 0;
  let leadSuitMatchesCard = 0;
  let winnerBeforeIsTrump = 0;
  let winnerBeforePower = 0;
  let winnerBeforeTeammateProb = 0;
  let winnerBeforeIsCaller = 0;
  let iTakeLead = 1;
  let marginOverWinnerPower = 0;
  let trickHasCarico = 0;
  let trickHasTrump = 0;

  if (!isLeading) {
    const leadSuit = trick[0].card.suit;
    leadSuitMatchesCard = card.suit === leadSuit ? 1 : 0;
    for (const pl of trick) {
      if (isBriscolaCarico(pl.card)) trickHasCarico = 1;
      if (pl.card.suit === briscolaSuit) trickHasTrump = 1;
    }
    const winBefore = resolveBriscolaTrickWinner(trick, briscolaSuit);
    const winAfter = resolveBriscolaTrickWinner([...trick, { playerId: viewerId, card }], briscolaSuit);
    winnerBeforeIsTrump = winBefore.card.suit === briscolaSuit ? 1 : 0;
    winnerBeforePower = getBriscolaRankPower(winBefore.card.rank);
    winnerBeforeTeammateProb = belief.teammateProbByPlayerId[winBefore.playerId] ?? 0;
    winnerBeforeIsCaller = winBefore.playerId === callerId ? 1 : 0;
    iTakeLead = winAfter.playerId === viewerId ? 1 : 0;
    if (iTakeLead && isTrump === Boolean(winnerBeforeIsTrump)) {
      marginOverWinnerPower = (cardPower - winnerBeforePower) / 9;
    } else if (iTakeLead && isTrump && !winnerBeforeIsTrump) {
      marginOverWinnerPower = 1.0;
    }
  }

  // Threat of being beaten after I take lead
  let enemyBeatProb = 0;
  if (iTakeLead && remainingAfter > 0) {
    const leadAfter = isLeading ? card.suit : trick[0].card.suit;
    let higherLeadUnseen = 0;
    if (!isTrump) {
      for (const c of unseenCards) {
        if (c.suit === leadAfter && getBriscolaRankPower(c.rank) > cardPower) {
          higherLeadUnseen += 1;
        }
      }
    }
    enemyBeatProb = clamp(
      enemyProbAfter * (0.16 * unseenHigherTrumps + 0.09 * higherLeadUnseen),
      0,
      0.98
    );
  }
  const myHoldProb = iTakeLead ? 1 - enemyBeatProb : 0;

  // Match scoreboard context
  const myScore = state.players[viewerIdx]?.score ?? 0;
  const maxOppScore = Math.max(
    ...state.players.filter((_, i) => i !== viewerIdx).map((p) => p.score)
  );
  const targetScore = state.rules.targetScore;
  const bidNorm = (auctionBid - BRISCOLA_MIN_BID) / (BRISCOLA_MAX_BID - BRISCOLA_MIN_BID);

  // Max posterior uncertainty (entropy proxy)
  let maxPartnerBelief = 0;
  for (const p of state.players) {
    const pp = belief.partnerProbByPlayerId[p.id] ?? 0;
    if (pp > maxPartnerBelief) maxPartnerBelief = pp;
  }

  let k = 0;
  // [0..11] Candidate card features
  f[k++] = cardPower / 9;
  f[k++] = cardPts / 11;
  f[k++] = isTrump ? 1 : 0;
  f[k++] = isCarico ? 1 : 0;
  f[k++] = card.rank === 1 ? 1 : 0;
  f[k++] = card.rank === 3 ? 1 : 0;
  f[k++] = cardPts === 0 ? 1 : 0;
  f[k++] = isCalledCard ? 1 : 0;
  f[k++] = isTrump && cardPower === myLowestTrumpPwr ? 1 : 0;
  f[k++] = isTrump && cardPower === myHighestTrumpPwr ? 1 : 0;
  f[k++] = mySameSuitCount / 6;
  f[k++] = mySameSuitCount === 1 && !isTrump ? 1 : 0;

  // [12..25] Trick & seat interaction
  f[k++] = isLeading ? 1 : 0;
  f[k++] = trickLen / 4;
  f[k++] = remainingAfter / 4;
  f[k++] = remainingAfter === 0 ? 1 : 0;
  f[k++] = leadSuitMatchesCard;
  f[k++] = ptsOnTable / 30;
  f[k++] = totalTrickPts / 35;
  f[k++] = trickHasCarico;
  f[k++] = trickHasTrump;
  f[k++] = iTakeLead;
  f[k++] = myHoldProb;
  f[k++] = marginOverWinnerPower;
  f[k++] = winnerBeforeIsTrump;
  f[k++] = winnerBeforePower / 9;

  // [26..38] Team, partner belief & feeding/cutting dynamics
  f[k++] = isCaller ? 1 : 0;
  f[k++] = isPartner ? 1 : 0;
  f[k++] = isDefender ? 1 : 0;
  f[k++] = state.partnerRevealed ? 1 : 0;
  f[k++] = belief.knownSolo === true ? 1 : belief.soloProb;
  f[k++] = maxPartnerBelief;
  f[k++] = winnerBeforeTeammateProb;
  f[k++] = winnerBeforeIsCaller;
  f[k++] = teammateProbAfter / 2;
  f[k++] = enemyProbAfter / 3;
  f[k++] = callerActsAfter;
  f[k++] = maxPartnerProbAfter;
  f[k++] = !isLeading && !iTakeLead ? (winnerBeforeTeammateProb * 2 - 1) * (cardPts / 11) : 0;

  // [39..51] Cutting, overtrumping & unseen deck tracking
  f[k++] = !isLeading && iTakeLead && isTrump && !winnerBeforeIsTrump ? 1 : 0; // trump cut
  f[k++] = !isLeading && iTakeLead && isTrump && winnerBeforeIsTrump ? 1 : 0; // overtrump
  f[k++] = !isLeading && iTakeLead && winnerBeforeTeammateProb > 0.65 ? 1 : 0; // overtaking teammate
  f[k++] = !isLeading && !iTakeLead && winnerBeforeTeammateProb > 0.65 && cardPts >= 10 ? 1 : 0; // feeding carico
  f[k++] = unseenTrumps.length / 10;
  f[k++] = unseenHigherTrumps / 10;
  f[k++] = unseenStrongerSameSuit / 9;
  f[k++] = unseenPointsSameSuit / 30;
  f[k++] = unseenPoints / 120;
  f[k++] = unseenCarichiTotal / 8;
  f[k++] = unseenTrumps.length === 0 ? 1 : 0;
  f[k++] = unseenStrongerSameSuit === 0 ? 1 : 0;
  f[k++] = myHand.length / 8;

  // [52..67] Hand resources, hand progress, auction & scoreboard pressure
  f[k++] = state.trickIndex / (BRISCOLA_TRICKS_PER_HAND - 1);
  f[k++] = myTrumpCount / 6;
  f[k++] = myTrumpPoints / 30;
  f[k++] = myTotalCarichi / 5;
  f[k++] = myTotalPoints / 50;
  f[k++] = myNonTrumpZeroCount / 6;
  f[k++] = bidNorm;
  f[k++] = expectedCallerTeamPts / 120;
  f[k++] = expectedDefenderPts / 120;
  f[k++] = clamp(ptsNeededByCallerTeam / Math.max(1, unseenPoints + ptsOnTable), 0, 1.5);
  f[k++] = clamp(ptsNeededByDefenders / Math.max(1, unseenPoints + ptsOnTable), 0, 1.5);
  f[k++] = isCallerTeam ? (ptsNeededByCallerTeam <= 0 ? 1 : 0) : (ptsNeededByDefenders <= 0 ? 1 : 0);
  f[k++] = clamp((targetScore - myScore) / 6, -1, 1.5);
  f[k++] = clamp((maxOppScore - myScore) / 6, -1.5, 1.5);
  f[k++] = Math.tanh(heuristicScore / 18);
  f[k++] = clamp(
    ((iTakeLead ? totalTrickPts * (2 * myHoldProb - 1) : ptsOnTable * (2 * winnerBeforeTeammateProb - 1) + cardPts * (2 * winnerBeforeTeammateProb - 1))) / 35,
    -1.5,
    1.5
  );

  return f;
}

export function scoreBriscolaPlayCandidatesWithQNet(params: {
  net: DecodedMlp;
  state: BriscolaMatchState;
  knowledge: BriscolaPublicKnowledge;
  candidates: readonly { card: CardInstance; heuristicScore: number }[];
}): number[] {
  const { net, state, knowledge, candidates } = params;
  const buf = new Float32Array(BRISCOLA_PLAY_Q_FEATURE_DIM);
  const scores: number[] = new Array(candidates.length);
  for (let i = 0; i < candidates.length; i++) {
    extractBriscolaPlayQFeatures({
      state,
      knowledge,
      card: candidates[i].card,
      heuristicScore: candidates[i].heuristicScore,
      out: buf,
    });
    scores[i] = forwardLeakyMlpScalar(net, buf) * BRISCOLA_PLAY_TARGET_SCALE;
  }
  return scores;
}
