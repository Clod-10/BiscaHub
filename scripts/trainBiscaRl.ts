/**
 * Offline Self-Play Reinforcement Learning Trainer for BiscaHub AI.
 * Trains two 2-hidden-layer neural value networks via Counterfactual Self-Play (TD/MC):
 *   1) BID_VALUE_WEIGHTS: evaluates E[survival reward | hand, cardsInPlay, oppBids, seat, bid]
 *   2) PLAY_VALUE_WEIGHTS: evaluates E[survival reward | post-move hand, unseen cards, opp needs]
 *
 * Run: npx --yes tsx scripts/trainBiscaRl.ts
 */

import fs from 'node:fs';
import path from 'node:path';
import type { AceDenariChoice, CardInstance, EngineRank, EngineSuit } from '../src/games/bisca/biscaEngine';
import {
  BID_FEATURE_DIM,
  PLAY_FEATURE_DIM,
  PLAY_Q_FEATURE_DIM,
  extractBidFeatures,
  extractPlayActionFeatures,
  extractPlayFeatures,
  forwardMlp,
  isAceDenariCard,
  rawCardScore,
  type MlpWeights,
} from '../src/games/bisca/biscaRlFeatures';

const FULL_DECK: CardInstance[] = (() => {
  const suits: EngineSuit[] = ['denari', 'coppe', 'spade', 'bastoni'];
  const ranks: EngineRank[] = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
  const out: CardInstance[] = [];
  for (const suit of suits) {
    for (const rank of ranks) {
      out.push({ id: `${suit}-${rank}`, suit, rank });
    }
  }
  return out;
})();

function makeRng(seed: number): () => number {
  let t = seed >>> 0;
  return () => {
    t += 0x6d2b79f5;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r ^= r + Math.imul(r ^ (r >>> 7), 61 | r);
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffle<T>(arr: T[], rng: () => number): T[] {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = copy[i];
    copy[i] = copy[j];
    copy[j] = tmp;
  }
  return copy;
}

function initMlp(
  inputDim: number,
  hidden1: number,
  hidden2: number,
  outputDim: number,
  rng: () => number
): MlpWeights {
  const randn = (scale: number) => {
    const u1 = Math.max(1e-7, rng());
    const u2 = rng();
    return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2) * scale;
  };
  const s1 = Math.sqrt(1 / inputDim);
  const s2 = Math.sqrt(1 / hidden1);
  const s3 = Math.sqrt(1 / hidden2);

  return {
    inputDim,
    hidden1,
    hidden2,
    outputDim,
    w1: Array.from({ length: hidden1 * inputDim }, () => randn(s1)),
    b1: new Array<number>(hidden1).fill(0),
    w2: Array.from({ length: hidden2 * hidden1 }, () => randn(s2)),
    b2: new Array<number>(hidden2).fill(0),
    w3: Array.from({ length: outputDim * hidden2 }, () => randn(s3)),
    b3: new Array<number>(outputDim).fill(0),
  };
}

interface Sample {
  x: number[];
  y: number;
}

function trainMlpAdam(
  weights: MlpWeights,
  trainSamples: Sample[],
  valSamples: Sample[],
  epochs: number,
  batchSize: number,
  lrStart: number,
  rng: () => number,
  label: string
): MlpWeights {
  const { inputDim, hidden1, hidden2, outputDim } = weights;
  const paramArrays = [weights.w1, weights.b1, weights.w2, weights.b2, weights.w3, weights.b3];
  const m = paramArrays.map((arr) => new Float64Array(arr.length));
  const v = paramArrays.map((arr) => new Float64Array(arr.length));
  const beta1 = 0.9;
  const beta2 = 0.999;
  const eps = 1e-8;
  const l2 = 1e-4;
  let step = 0;

  const evalMse = (samples: Sample[]) => {
    let loss = 0;
    for (const s of samples) {
      const pred = forwardMlp(weights, s.x)[0];
      const err = pred - s.y;
      loss += err * err;
    }
    return loss / Math.max(1, samples.length);
  };

  for (let epoch = 1; epoch <= epochs; epoch++) {
    const order = shuffle(
      Array.from({ length: trainSamples.length }, (_, i) => i),
      rng
    );
    const lr = lrStart * (0.25 + 0.75 * (1 - (epoch - 1) / epochs));

    for (let start = 0; start < order.length; start += batchSize) {
      const end = Math.min(order.length, start + batchSize);
      const count = end - start;

      const gw1 = new Float64Array(weights.w1.length);
      const gb1 = new Float64Array(weights.b1.length);
      const gw2 = new Float64Array(weights.w2.length);
      const gb2 = new Float64Array(weights.b2.length);
      const gw3 = new Float64Array(weights.w3.length);
      const gb3 = new Float64Array(weights.b3.length);

      for (let b = start; b < end; b++) {
        const s = trainSamples[order[b]];
        const x = s.x;

        // Forward pass storing activations
        const h1 = new Float64Array(hidden1);
        for (let j = 0; j < hidden1; j++) {
          let sum = weights.b1[j];
          const off = j * inputDim;
          for (let i = 0; i < inputDim; i++) sum += weights.w1[off + i] * x[i];
          h1[j] = Math.tanh(sum);
        }

        const h2 = new Float64Array(hidden2);
        for (let j = 0; j < hidden2; j++) {
          let sum = weights.b2[j];
          const off = j * hidden1;
          for (let i = 0; i < hidden1; i++) sum += weights.w2[off + i] * h1[i];
          h2[j] = Math.tanh(sum);
        }

        let pred = weights.b3[0];
        for (let i = 0; i < hidden2; i++) pred += weights.w3[i] * h2[i];

        // Smooth Huber-like MSE gradient
        const diff = pred - s.y;
        const dOut = Math.max(-1.5, Math.min(1.5, 2 * diff)) / count;

        gb3[0] += dOut;
        const dh2 = new Float64Array(hidden2);
        for (let i = 0; i < hidden2; i++) {
          gw3[i] += dOut * h2[i];
          dh2[i] = dOut * weights.w3[i] * (1 - h2[i] * h2[i]);
        }

        const dh1 = new Float64Array(hidden1);
        for (let j = 0; j < hidden2; j++) {
          gb2[j] += dh2[j];
          const off = j * hidden1;
          for (let i = 0; i < hidden1; i++) {
            gw2[off + i] += dh2[j] * h1[i];
            dh1[i] += dh2[j] * weights.w2[off + i];
          }
        }

        for (let j = 0; j < hidden1; j++) {
          const dPre = dh1[j] * (1 - h1[j] * h1[j]);
          gb1[j] += dPre;
          const off = j * inputDim;
          for (let i = 0; i < inputDim; i++) {
            gw1[off + i] += dPre * x[i];
          }
        }
      }

      step++;
      const grads = [gw1, gb1, gw2, gb2, gw3, gb3];
      const b1Corr = 1 - Math.pow(beta1, step);
      const b2Corr = 1 - Math.pow(beta2, step);

      for (let p = 0; p < paramArrays.length; p++) {
        const arr = paramArrays[p];
        const g = grads[p];
        const mp = m[p];
        const vp = v[p];
        const isWeight = p % 2 === 0;
        for (let idx = 0; idx < arr.length; idx++) {
          const grad = g[idx] + (isWeight ? l2 * arr[idx] : 0);
          mp[idx] = beta1 * mp[idx] + (1 - beta1) * grad;
          vp[idx] = beta2 * vp[idx] + (1 - beta2) * grad * grad;
          const mHat = mp[idx] / b1Corr;
          const vHat = vp[idx] / b2Corr;
          arr[idx] -= (lr * mHat) / (Math.sqrt(vHat) + eps);
        }
      }
    }

    if (epoch === 1 || epoch % 10 === 0 || epoch === epochs) {
      const tr = evalMse(trainSamples.slice(0, Math.min(3000, trainSamples.length)));
      const va = evalMse(valSamples);
      console.log(`[${label}] epoch ${epoch}/${epochs} | trainMSE=${tr.toFixed(4)} | valMSE=${va.toFixed(4)}`);
    }
  }

  return weights;
}

// Fast exact-unseen-aware Bisca tactical policy used to roll out self-play games
function cardEffectiveScore(card: CardInstance, aceChoice: AceDenariChoice = 'max'): number {
  if (isAceDenariCard(card)) return aceChoice === 'max' ? 10000 : -10000;
  return rawCardScore(card);
}

function chooseSelfPlayAction(
  hand: CardInstance[],
  declaration: number,
  tricksWon: number,
  tableTrick: { playerIdx: number; score: number }[],
  unseen: CardInstance[],
  behindNeedsTricks: boolean,
  anyOppNeedsTricks: boolean,
  remainingOpps: number
): { card: CardInstance; aceChoice?: AceDenariChoice } {
  if (hand.length === 1) {
    const only = hand[0];
    return isAceDenariCard(only)
      ? { card: only, aceChoice: tricksWon < declaration ? 'max' : 'min' }
      : { card: only };
  }

  const needed = declaration - tricksWon;
  const needs = needed > 0;
  const rem = hand.length;
  const sorted = [...hand].sort((a, b) => cardEffectiveScore(a, 'max') - cardEffectiveScore(b, 'max'));
  const nonAce = sorted.filter((c) => !isAceDenariCard(c));
  const ace = sorted.find(isAceDenariCard);

  const isMaster = (c: CardInstance) => {
    if (isAceDenariCard(c)) return true;
    const sc = rawCardScore(c);
    return !unseen.some((u) => rawCardScore(u) > sc);
  };

  if (tableTrick.length === 0) {
    if (!needs) {
      if (nonAce.length > 0 && rawCardScore(nonAce[0]) <= 205) {
        return { card: nonAce[0] };
      }
      if (ace) return { card: ace, aceChoice: 'min' };
      return { card: sorted[0] };
    }
    if (needed >= rem) {
      const top = sorted[sorted.length - 1];
      return { card: top, aceChoice: isAceDenariCard(top) ? 'max' : undefined };
    }
    if (!anyOppNeedsTricks) {
      if (needed === 1 && rem === 2) {
        const master = nonAce.find(isMaster) ?? ace;
        if (master) {
          return { card: master, aceChoice: isAceDenariCard(master) ? 'max' : undefined };
        }
      }
      if (nonAce.length > 1) {
        return { card: nonAce[Math.floor(nonAce.length / 2)] };
      }
    }
    const masters = nonAce.filter(isMaster);
    if (needed === 1 && rem >= 3 && (ace || masters.length > 0 || rawCardScore(nonAce[nonAce.length - 1]) >= 406) && nonAce.length >= 2) {
      return { card: nonAce[0] };
    }
    if (masters.length >= needed && !(needed === 1 && rem === 2)) {
      return { card: nonAce[0] ?? sorted[0] };
    }
    if (nonAce.length >= 2 && rawCardScore(nonAce[nonAce.length - 1]) >= 408) {
      return { card: nonAce[Math.floor(nonAce.length / 2)] };
    }
    const lead = nonAce[nonAce.length - 1] ?? sorted[sorted.length - 1];
    return { card: lead, aceChoice: isAceDenariCard(lead) ? 'max' : undefined };
  }

  let bestOnTable = -20000;
  for (const t of tableTrick) if (t.score > bestOnTable) bestOnTable = t.score;

  const winningNonAce = nonAce.filter((c) => rawCardScore(c) > bestOnTable);
  const losingNonAce = nonAce.filter((c) => rawCardScore(c) < bestOnTable);

  if (!needs) {
    if (losingNonAce.length > 0) return { card: losingNonAce[losingNonAce.length - 1] };
    if (ace) return { card: ace, aceChoice: 'min' };
    return remainingOpps === 0 ? { card: sorted[sorted.length - 1] } : { card: sorted[0] };
  }

  if (winningNonAce.length > 0) {
    if (remainingOpps === 0 || !behindNeedsTricks) {
      // If we only need 1 MORE trick and hold a guaranteed master card alongside a vulnerable card, ditch the master cleanly
      if (needed === 1 && rem >= 2) {
        const masterWin = winningNonAce.find(isMaster);
        if (masterWin) return { card: masterWin };
      }
      return { card: winningNonAce[0] };
    }
    const masterWin = winningNonAce.find(isMaster);
    if (masterWin && (needed === 1 || winningNonAce.length >= 2)) {
      return { card: needed >= 2 ? winningNonAce[0] : masterWin };
    }
    const strongWin = winningNonAce.find((c) => rawCardScore(c) >= 308);
    if (strongWin) return { card: strongWin };
    if (
      rawCardScore(winningNonAce[winningNonAce.length - 1]) < 306 &&
      losingNonAce.length > 0 &&
      rawCardScore(losingNonAce[0]) <= 204 &&
      rem >= 3
    ) {
      return { card: losingNonAce[0] };
    }
    return { card: winningNonAce[0] };
  }

  if (ace) {
    if (remainingOpps === 0 || needed >= rem || bestOnTable >= 404) {
      return { card: ace, aceChoice: 'max' };
    }
    if (nonAce.length >= 2 && rawCardScore(nonAce[0]) <= 204) {
      return { card: nonAce[0] };
    }
    return { card: ace, aceChoice: 'max' };
  }

  return { card: nonAce[0] ?? sorted[0] };
}

function heuristicBid(
  hand: CardInstance[],
  cardsCount: number,
  activePlayers: number,
  othersDeclared: number,
  declaredCount: number,
  unseenPool: CardInstance[],
  forbidden: number | null
): number {
  const numOpps = Math.max(1, activePlayers - 1);
  let exp = 0;
  for (const c of hand) {
    if (isAceDenariCard(c)) {
      exp += 0.95;
    } else {
      const s = rawCardScore(c);
      let weaker = 0;
      for (const u of unseenPool) if (s > rawCardScore(u)) weaker++;
      exp += unseenPool.length > 0 ? Math.pow(weaker / unseenPool.length, numOpps) * 0.92 : 1;
    }
  }
  if (othersDeclared >= cardsCount && exp > 0.35) exp -= 0.18;
  else if (declaredCount >= Math.ceil(numOpps / 2) && othersDeclared < cardsCount * 0.65) exp += 0.18;

  let bid = Math.max(0, Math.min(cardsCount, Math.round(exp)));
  if (forbidden !== null && bid === forbidden) {
    bid = bid > 0 ? bid - 1 : Math.min(cardsCount, bid + 1);
  }
  return bid;
}

function rlModelBid(
  weights: MlpWeights,
  hand: CardInstance[],
  cardsCount: number,
  activePlayers: number,
  seatOffsetFromLeader: number,
  isDealer: boolean,
  othersDeclared: number,
  declaredCount: number,
  zeroBidders: number,
  unseenPool: CardInstance[],
  forbidden: number | null
): number {
  let bestBid = 0;
  let bestVal = -Infinity;
  for (let b = 0; b <= cardsCount; b++) {
    if (forbidden !== null && b === forbidden) continue;
    const feats = extractBidFeatures({
      hand,
      cardsCount,
      activePlayers,
      seatOffsetFromLeader,
      isDealer,
      othersDeclared,
      declaredOpponentsCount: declaredCount,
      zeroBiddersCount: zeroBidders,
      candidateBid: b,
      unseenPool,
    });
    const val = forwardMlp(weights, feats)[0];
    if (val > bestVal) {
      bestVal = val;
      bestBid = b;
    }
  }
  return bestBid;
}

function simulateRoundFromBids(
  handsInput: CardInstance[][],
  declarations: number[],
  leadStartIdx: number,
  collectPlaySamplesForIdx?: number,
  playSamplesOut?: { features: number[]; playerIdx: number }[],
  playQSamplesOut?: { features: number[]; playerIdx: number }[],
  exploreRng?: () => number
): number[] {
  const n = handsInput.length;
  const hands = handsInput.map((h) => [...h]);
  const won = new Array<number>(n).fill(0);
  const played: CardInstance[] = [];
  let leader = leadStartIdx;

  const cardsCount = hands[0].length;
  for (let t = 0; t < cardsCount; t++) {
    const trick: { playerIdx: number; score: number }[] = [];
    for (let step = 0; step < n; step++) {
      const pIdx = (leader - step + n) % n;
      const pHand = hands[pIdx];
      const remOpps = n - 1 - step;
      let behindNeeds = false;
      for (let s = step + 1; s < n; s++) {
        const opp = (leader - s + n) % n;
        if (won[opp] < declarations[opp]) behindNeeds = true;
      }
      let anyOppNeeds = false;
      for (let i = 0; i < n; i++) {
        if (i !== pIdx && won[i] < declarations[i]) anyOppNeeds = true;
      }

      const seenIds = new Set<string>([...pHand.map((c) => c.id), ...played.map((c) => c.id)]);
      const unseen = FULL_DECK.filter((c) => !seenIds.has(c.id));

      let currentBestTable = -20000;
      for (const tr of trick) {
        if (tr.score > currentBestTable) currentBestTable = tr.score;
      }

      let move: { card: CardInstance; aceChoice?: AceDenariChoice };
      if (
        pIdx === collectPlaySamplesForIdx &&
        exploreRng &&
        pHand.length > 1 &&
        exploreRng() < 0.25
      ) {
        const picked = pHand[Math.floor(exploreRng() * pHand.length)];
        move = isAceDenariCard(picked)
          ? { card: picked, aceChoice: exploreRng() < 0.5 ? 'max' : 'min' }
          : { card: picked };
      } else {
        move = chooseSelfPlayAction(
          pHand,
          declarations[pIdx],
          won[pIdx],
          trick,
          unseen,
          behindNeeds,
          anyOppNeeds,
          remOpps
        );
      }

      const rmIdx = pHand.findIndex((c) => c.id === move.card.id);
      if (rmIdx >= 0) pHand.splice(rmIdx, 1);
      played.push(move.card);
      const effScore = cardEffectiveScore(move.card, move.aceChoice ?? 'max');
      trick.push({
        playerIdx: pIdx,
        score: effScore,
      });

      if (pIdx === collectPlaySamplesForIdx && playQSamplesOut && pHand.length >= 1) {
        const seenAfterIds = new Set<string>([
          ...pHand.map((c) => c.id),
          ...played.map((c) => c.id),
        ]);
        const unseenAfterPlay = FULL_DECK.filter((c) => !seenAfterIds.has(c.id));
        let oppsWantingNow = 0;
        let oppDeficitNow = 0;
        for (let i = 0; i < n; i++) {
          if (i !== pIdx) {
            const d = Math.max(0, declarations[i] - won[i]);
            if (d > 0) oppsWantingNow++;
            oppDeficitNow += d;
          }
        }
        const willWinCurrentTrickSoFar = trick.every((tr) => effScore >= tr.score);
        playQSamplesOut.push({
          playerIdx: pIdx,
          features: extractPlayActionFeatures({
            handAfterMove: pHand,
            tricksNeededAfterMove: declarations[pIdx] - won[pIdx] - (remOpps === 0 && willWinCurrentTrickSoFar ? 1 : 0),
            totalCardsRemainingAfterMove: pHand.length,
            activeOpponents: n - 1,
            opponentsStillWanting: oppsWantingNow,
            totalOppDeficit: oppDeficitNow,
            unseenPool: unseenAfterPlay,
            isLeadingNextLikely: willWinCurrentTrickSoFar,
            playedCard: move.card,
            playedEffectiveScore: effScore,
            isLeadingNow: trick.length === 1,
            remainingOpponentsToAct: remOpps,
            currentBestTableScore: currentBestTable,
          }),
        });
      }
    }

    let win = trick[0];
    for (let i = 1; i < trick.length; i++) {
      if (trick[i].score > win.score) win = trick[i];
    }
    won[win.playerIdx] += 1;
    leader = win.playerIdx;

    if (
      collectPlaySamplesForIdx !== undefined &&
      playSamplesOut &&
      hands[collectPlaySamplesForIdx].length > 0
    ) {
      const fIdx = collectPlaySamplesForIdx;
      const seenIds = new Set<string>([
        ...hands[fIdx].map((c) => c.id),
        ...played.map((c) => c.id),
      ]);
      const unseenAfter = FULL_DECK.filter((c) => !seenIds.has(c.id));
      let oppsWanting = 0;
      let oppDeficit = 0;
      for (let i = 0; i < n; i++) {
        if (i !== fIdx) {
          const d = Math.max(0, declarations[i] - won[i]);
          if (d > 0) oppsWanting++;
          oppDeficit += d;
        }
      }
      playSamplesOut.push({
        playerIdx: fIdx,
        features: extractPlayFeatures({
          handAfterMove: hands[fIdx],
          tricksNeededAfterMove: declarations[fIdx] - won[fIdx],
          totalCardsRemainingAfterMove: hands[fIdx].length,
          activeOpponents: n - 1,
          opponentsStillWanting: oppsWanting,
          totalOppDeficit: oppDeficit,
          unseenPool: unseenAfter,
          isLeadingNextLikely: leader === fIdx,
        }),
      });
    }
  }

  return won;
}

function generateSelfPlayData(
  numEpisodes: number,
  rng: () => number,
  gen1Weights: MlpWeights | null
): { bidSamples: Sample[]; playSamples: Sample[]; playQSamples: Sample[] } {
  const bidSamples: Sample[] = [];
  const playSamples: Sample[] = [];
  const playQSamples: Sample[] = [];

  for (let ep = 0; ep < numEpisodes; ep++) {
    const activePlayers = 2 + Math.floor(rng() * 5); // 2..6 players
    const maxCards = Math.min(8, Math.floor(40 / activePlayers));
    const cardsCount = 2 + Math.floor(rng() * Math.max(1, maxCards - 1)); // 2..maxCards

    const deck = shuffle(FULL_DECK, rng);
    const hands: CardInstance[][] = [];
    for (let i = 0; i < activePlayers; i++) {
      hands.push(deck.slice(i * cardsCount, (i + 1) * cardsCount));
    }

    const dealerIdx = 0;
    const leadIdx = (dealerIdx - 1 + activePlayers) % activePlayers;
    // Choose a focal speaking position (0..activePlayers-1)
    const focalSpeakPos = Math.floor(rng() * activePlayers);
    const focalSeat = (leadIdx - focalSpeakPos + activePlayers) % activePlayers;

    const baseDecls = new Array<number>(activePlayers).fill(0);
    let othersDeclared = 0;
    let zeroBidders = 0;

    // Opponents speaking BEFORE focalSeat declare realistically
    for (let pos = 0; pos < focalSpeakPos; pos++) {
      const seat = (leadIdx - pos + activePlayers) % activePlayers;
      const myIds = new Set(hands[seat].map((c) => c.id));
      const unseen = FULL_DECK.filter((c) => !myIds.has(c.id));
      const b = gen1Weights
        ? rlModelBid(
            gen1Weights,
            hands[seat],
            cardsCount,
            activePlayers,
            pos,
            seat === dealerIdx,
            othersDeclared,
            pos,
            zeroBidders,
            unseen,
            null
          )
        : heuristicBid(hands[seat], cardsCount, activePlayers, othersDeclared, pos, unseen, null);
      baseDecls[seat] = b;
      othersDeclared += b;
      if (b === 0) zeroBidders++;
    }

    // Also let opponents speaking AFTER focalSeat pick realistic baseline bids (for counterfactual evaluation)
    // Re-shuffle unseen cards across post-focal seats once per rollout for counterfactual evaluation!
    const focalIds = new Set(hands[focalSeat].map((c) => c.id));
    const focalUnseen = FULL_DECK.filter((c) => !focalIds.has(c.id));

    const forbidden =
      focalSpeakPos === activePlayers - 1
        ? cardsCount - othersDeclared >= 0 && cardsCount - othersDeclared <= cardsCount
          ? cardsCount - othersDeclared
          : null
        : null;

    // Counterfactual evaluation over ALL legal bids b for focalSeat across 3 opponent-hand worlds
    const crnWorlds = 3;
    const bidRewards = new Array<number>(cardsCount + 1).fill(0);
    const worldPool = FULL_DECK.filter((c) => !focalIds.has(c.id));

    for (let w = 0; w < crnWorlds; w++) {
      const shuffledPool = shuffle(worldPool, rng);
      const simHands = hands.map((h) => [...h]);
      let cursor = 0;
      for (let s = 0; s < activePlayers; s++) {
        if (s === focalSeat) continue;
        // Keep real pre-focal hands conditioned roughly or fresh deal for post-focal
        if (w > 0) {
          simHands[s] = shuffledPool.slice(cursor, cursor + cardsCount);
          cursor += cardsCount;
        }
      }

      for (let b = 0; b <= cardsCount; b++) {
        if (forbidden !== null && b === forbidden) continue;
        const simDecls = [...baseDecls];
        simDecls[focalSeat] = b;
        let runningSum = othersDeclared + b;
        let runningZeros = zeroBidders + (b === 0 ? 1 : 0);

        for (let pos = focalSpeakPos + 1; pos < activePlayers; pos++) {
          const seat = (leadIdx - pos + activePlayers) % activePlayers;
          const sIds = new Set(simHands[seat].map((c) => c.id));
          const sUnseen = FULL_DECK.filter((c) => !sIds.has(c.id));
          const seatForb =
            pos === activePlayers - 1 &&
            cardsCount - runningSum >= 0 &&
            cardsCount - runningSum <= cardsCount
              ? cardsCount - runningSum
              : null;
          const oppBid = gen1Weights
            ? rlModelBid(
                gen1Weights,
                simHands[seat],
                cardsCount,
                activePlayers,
                pos,
                seat === dealerIdx,
                runningSum,
                pos,
                runningZeros,
                sUnseen,
                seatForb
              )
            : heuristicBid(
                simHands[seat],
                cardsCount,
                activePlayers,
                runningSum,
                pos,
                sUnseen,
                seatForb
              );
          simDecls[seat] = oppBid;
          runningSum += oppBid;
          if (oppBid === 0) runningZeros++;
        }

        const capturedPlayStates: { features: number[]; playerIdx: number }[] = [];
        const capturedPlayQStates: { features: number[]; playerIdx: number }[] = [];
        const won = simulateRoundFromBids(
          simHands,
          simDecls,
          leadIdx,
          w === 0 ? focalSeat : undefined,
          w === 0 ? capturedPlayStates : undefined,
          w === 0 ? capturedPlayQStates : undefined,
          w === 0 ? rng : undefined
        );
        const diff = Math.abs(b - won[focalSeat]);
        const reward = diff === 0 ? 1.0 : -0.78 * diff;
        bidRewards[b] += reward / crnWorlds;

        if (w === 0 && ep % 2 === 0 && capturedPlayStates.length > 0) {
          for (const ps of capturedPlayStates) {
            playSamples.push({ x: ps.features, y: reward });
          }
        }
        if (w === 0 && ep % 2 === 0 && capturedPlayQStates.length > 0) {
          for (const pq of capturedPlayQStates) {
            playQSamples.push({ x: pq.features, y: reward });
          }
        }
      }
    }

    for (let b = 0; b <= cardsCount; b++) {
      if (forbidden !== null && b === forbidden) continue;
      bidSamples.push({
        x: extractBidFeatures({
          hand: hands[focalSeat],
          cardsCount,
          activePlayers,
          seatOffsetFromLeader: focalSpeakPos,
          isDealer: focalSeat === dealerIdx,
          othersDeclared,
          declaredOpponentsCount: focalSpeakPos,
          zeroBiddersCount: zeroBidders,
          candidateBid: b,
          unseenPool: focalUnseen,
        }),
        y: bidRewards[b],
      });
    }
  }

  return { bidSamples, playSamples, playQSamples };
}

function roundWeights(w: MlpWeights): MlpWeights {
  const roundArr = (arr: number[]) => arr.map((v) => Math.round(v * 100000) / 100000);
  return {
    ...w,
    w1: roundArr(w.w1),
    b1: roundArr(w.b1),
    w2: roundArr(w.w2),
    b2: roundArr(w.b2),
    w3: roundArr(w.w3),
    b3: roundArr(w.b3),
  };
}

function main() {
  const rng = makeRng(20261130);
  console.log('=== Generation 1 Self-Play Data Generation ===');
  const gen1Data = generateSelfPlayData(4500, rng, null);
  console.log(`Gen 1 samples: bid=${gen1Data.bidSamples.length}, play=${gen1Data.playSamples.length}, playQ=${gen1Data.playQSamples.length}`);

  const bidShuffled1 = shuffle(gen1Data.bidSamples, rng);
  const bidSplit1 = Math.floor(bidShuffled1.length * 0.85);
  let bidNet = initMlp(BID_FEATURE_DIM, 48, 24, 1, rng);
  bidNet = trainMlpAdam(
    bidNet,
    bidShuffled1.slice(0, bidSplit1),
    bidShuffled1.slice(bidSplit1),
    25,
    64,
    0.0035,
    rng,
    'BidQNet-Gen1'
  );

  console.log('=== Generation 2 Self-Play (RL vs RL Opponents) ===');
  const gen2Data = generateSelfPlayData(5500, rng, bidNet);
  console.log(`Gen 2 samples: bid=${gen2Data.bidSamples.length}, play=${gen2Data.playSamples.length}, playQ=${gen2Data.playQSamples.length}`);

  const allBid = shuffle([...gen2Data.bidSamples, ...gen1Data.bidSamples.slice(0, 4000)], rng);
  const bidSplit2 = Math.floor(allBid.length * 0.85);
  bidNet = trainMlpAdam(
    bidNet,
    allBid.slice(0, bidSplit2),
    allBid.slice(bidSplit2),
    35,
    64,
    0.0025,
    rng,
    'BidQNet-Gen2'
  );

  const allPlay = shuffle([...gen1Data.playSamples, ...gen2Data.playSamples], rng);
  const playSplit = Math.floor(allPlay.length * 0.85);
  let playNet = initMlp(PLAY_FEATURE_DIM, 32, 16, 1, rng);
  playNet = trainMlpAdam(
    playNet,
    allPlay.slice(0, playSplit),
    allPlay.slice(playSplit),
    30,
    64,
    0.003,
    rng,
    'PlayValueNet'
  );

  const allPlayQ = shuffle([...gen1Data.playQSamples, ...gen2Data.playQSamples], rng);
  const playQSplit = Math.floor(allPlayQ.length * 0.85);
  let playQNet = initMlp(PLAY_Q_FEATURE_DIM, 48, 24, 1, rng);
  playQNet = trainMlpAdam(
    playQNet,
    allPlayQ.slice(0, playQSplit),
    allPlayQ.slice(playQSplit),
    32,
    64,
    0.0028,
    rng,
    'PlayQNet-DMC'
  );

  const outPath = path.resolve(process.cwd(), 'src/games/bisca/biscaRlWeights.ts');
  const content = `// Auto-generated by scripts/trainBiscaRl.ts via Self-Play Deep Monte Carlo RL
import type { MlpWeights } from './biscaRlFeatures';

export const BID_VALUE_WEIGHTS: MlpWeights = ${JSON.stringify(roundWeights(bidNet))};

export const PLAY_VALUE_WEIGHTS: MlpWeights = ${JSON.stringify(roundWeights(playNet))};

export const PLAY_Q_WEIGHTS: MlpWeights = ${JSON.stringify(roundWeights(playQNet))};
`;
  fs.writeFileSync(outPath, content, 'utf8');
  console.log(`Saved trained RL weights to ${outPath} (${(content.length / 1024).toFixed(1)} KB)`);
}

main();
