import fs from 'node:fs';
import path from 'node:path';
import {
  advanceAfterTrick,
  createMatch,
  DEFAULT_BISCA_RULES,
  playCard,
  submitDeclaration,
  type BiscaMatchState,
  type CardInstance,
} from '../src/games/bisca/biscaEngine';
import {
  CARD_ID_TO_DECK_IDX,
  buildSimBaseContext,
  buildUnseenWinProbTable,
  cardScore,
  chooseSmartBotDeclaration,
  chooseSmartBotPlay,
  estimateImplicitDeclarationsFast,
  getCardsForCurrentRound,
  getForbiddenBid,
  getNextAliveIdx,
  getSeatOffsetFromLeader,
  getUnseenCards,
  isAceDenari,
  listCandidateActions,
  maxUnseenOpponentScore,
  pickPlayoutMoveAvanzato,
  sampleOpponentHandsAvanzato,
  scoreMatchAwareOutcome,
  simulateRestOfRound,
  sortHandAscInPlace,
  type SimCandidate,
} from '../src/games/bisca/biscaAi';
import {
  buildBiscaBayesianProfile,
  chooseBiscaMaestroDeclaration,
  chooseBiscaMaestroPlay,
  computeBiscaBayesianWorldWeight,
  finishCurrentTrickAvanzato,
  solveBiscaExact2Card,
  type BiscaMaestroNets,
} from '../src/games/bisca/biscaMaestroAi';
import {
  MAESTRO_BID_V4_DIM,
  MAESTRO_BISCA_TARGET_SCALE,
  MAESTRO_PLAY_Q_V4_DIM,
  MAESTRO_WORLD_VALUE_V4_DIM,
  extractAllMaestroPlayQFeatureVectorsV4,
  extractBiscaWorldValueFeatures,
  extractMaestroBidFeaturesV4,
  scoreBiscaWorldValue,
  scoreMaestroBidsWithNet,
  scoreMaestroPlayCandidatesWithQNetV4,
} from '../src/games/bisca/biscaMaestroRlFeatures';
import {
  decodeQuantizedMlp,
  type DecodedMlp,
  type QuantizedMlpWeights,
} from '../src/games/rlMlp';
import {
  createSmokeQuantizedResMlp,
  defaultWorkers,
  isShardValid,
  loadJson,
  parseArgs,
  runPool,
  saveJsonAtomic,
  spawnPython,
  spawnTsxWorker,
  writeGroupsBinary,
  writeScalarSamplesBinary,
  type DecisionGroup,
} from './lib/trainRuntime';

const SCRIPT_REL = 'scripts/trainBiscaMaestroRl.ts';
const TORCH_TRAINER = 'scripts/train/train_mlp_torch.py';

const BID_H1 = 256;
const BID_H2 = 256;
const BID_H3 = 128;
const PLAY_H1 = 256;
const PLAY_H2 = 256;
const PLAY_H3 = 128;
const WVAL_H1 = 128;
const WVAL_H2 = 128;
const WVAL_H3 = 64;

interface BiscaV4CandidateFile {
  game: 'bisca';
  version: 4;
  gen: number;
  swa?: boolean;
  bid: QuantizedMlpWeights;
  play: QuantizedMlpWeights;
  worldValue: QuantizedMlpWeights;
}

interface BiscaV4TrainState {
  version: 4;
  game: 'bisca';
  completedGen: number;
  partial?: { gen: number; wvalDone?: boolean; playDone?: boolean };
}

function createSeededRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function createRandomBiscaRoundState(rng: () => number): BiscaMatchState {
  const rP = rng();
  const playerCount =
    rP < 0.42 ? 4 : rP < 0.54 ? 3 : rP < 0.66 ? 5 : rP < 0.88 ? 6 : rP < 0.93 ? 2 : rP < 0.97 ? 7 : 8;
  const maxCards = Math.min(8, Math.floor(40 / playerCount));
  const rC = rng();
  let cardsCount =
    rC < 0.20 ? 2 : rC < 0.44 ? 3 : rC < 0.66 ? 4 : rC < 0.86 ? 5 : rC < 0.93 ? 6 : rC < 0.97 ? 7 : 8;
  cardsCount = Math.max(2, Math.min(maxCards, cardsCount));

  const rLives = rng();
  const initialLives = rLives < 0.55 ? 3 : rLives < 0.80 ? 5 : 2;
  const players = Array.from({ length: playerCount }, (_, idx) => ({
    id: `p${idx + 1}`,
    name: `Bot${idx + 1}`,
    isBot: true,
  }));

  const state = createMatch(
    players,
    {
      ...DEFAULT_BISCA_RULES,
      botDifficulty: 'maestro',
      initialCards: Math.max(cardsCount, 3),
      initialLives,
      bonusLifeOnBlindWin: rng() < 0.25,
      botPersonalities: false,
    },
    rng,
    { randomizeDealer: true }
  );

  const seq: number[] = [];
  for (let c = Math.max(cardsCount, 3); c >= 1; c--) seq.push(c);
  const roundIdx = Math.max(0, seq.indexOf(cardsCount));
  const ivanUsed = initialLives <= 1 || rng() < 0.30;

  const suits = ['denari', 'coppe', 'spade', 'bastoni'] as const;
  const ranks = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] as const;
  const deck: CardInstance[] = [];
  for (const s of suits) {
    for (const r of ranks) deck.push({ id: `${s}-${r}`, suit: s, rank: r });
  }
  for (let i = deck.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  let ptr = 0;
  const dealtPlayers = state.players.map((pl) => {
    const rL = rng();
    const lives = rL < 0.22 ? 1 : rL < 0.50 ? Math.min(2, initialLives) : Math.max(1, Math.ceil(rng() * initialLives));
    const h = deck.slice(ptr, ptr + cardsCount);
    ptr += cardsCount;
    sortHandAscInPlace(h);
    return { ...pl, lives, hand: h, declaration: null, tricksWon: 0 };
  });

  return {
    ...state,
    roundSequence: seq,
    roundIndex: roundIdx,
    leggeIvanUsed: ivanUsed,
    players: dealtPlayers,
    phase: 'BIDDING',
    playedInRound: [],
    roundTrickHistory: [],
    tableTrick: [],
  };
}

function loadCandidateNets(filePath: string | undefined): BiscaMaestroNets | null {
  if (!filePath || !fs.existsSync(filePath)) return null;
  const raw = loadJson<BiscaV4CandidateFile>(filePath);
  if (!raw?.bid || !raw?.play) return null;
  return {
    bid: decodeQuantizedMlp(raw.bid),
    play: decodeQuantizedMlp(raw.play),
    worldValue: raw.worldValue ? decodeQuantizedMlp(raw.worldValue) : undefined,
  };
}

function chooseRolloutPlayMove(
  state: BiscaMatchState,
  pIdx: number,
  playNet: DecodedMlp | null,
  rng: () => number,
  eps: number
): SimCandidate {
  const bot = state.players[pIdx];
  const candidates = listCandidateActions(bot.hand);
  if (candidates.length <= 1) return candidates[0];
  if (rng() < eps) return candidates[Math.floor(rng() * candidates.length)];
  if (playNet && playNet.inputDim === MAESTRO_PLAY_Q_V4_DIM) {
    const unseenSorted = getUnseenCards(state, bot.hand);
    const activeCount = Math.max(2, state.players.filter((p) => !p.eliminated).length);
    const winProbTable = buildUnseenWinProbTable(unseenSorted, Math.max(1, activeCount - 1));
    const profile = buildBiscaBayesianProfile(state, pIdx);
    const qVals = scoreMaestroPlayCandidatesWithQNetV4(
      playNet,
      state,
      pIdx,
      candidates,
      unseenSorted,
      winProbTable,
      profile.upperBounds,
      profile
    );
    let bestIdx = 0;
    for (let k = 1; k < qVals.length; k++) if (qVals[k] > qVals[bestIdx]) bestIdx = k;
    return candidates[bestIdx];
  }

  const eliminated = state.players.map((p) => p.eliminated);
  const activeTotal = eliminated.filter((e) => !e).length;
  const seenMask = new Uint8Array(40);
  for (const c of state.playedInRound ?? []) {
    const idx = CARD_ID_TO_DECK_IDX.get(c.id);
    if (idx !== undefined) seenMask[idx] = 1;
  }
  const trickScores: { playerIdx: number; score: number }[] = [];
  for (const t of state.tableTrick) {
    const idx = CARD_ID_TO_DECK_IDX.get(t.card.id);
    if (idx !== undefined) seenMask[idx] = 1;
    trickScores.push({
      playerIdx: state.players.findIndex((p) => p.id === t.playerId),
      score: cardScore(t.card, t.aceChoice ?? 'max'),
    });
  }
  const remOpps = activeTotal - trickScores.length - 1;
  let behindNeeds = false;
  let cursor = pIdx;
  for (let step = 0; step < remOpps; step++) {
    cursor = getNextAliveIdx(eliminated, cursor);
    if (state.players[cursor].tricksWon < (state.players[cursor].declaration ?? 0)) behindNeeds = true;
  }
  let totalRemNeed = 0;
  let anyOppNeeds = false;
  for (let i = 0; i < state.players.length; i++) {
    if (!eliminated[i]) {
      const need = Math.max(0, (state.players[i].declaration ?? 0) - state.players[i].tricksWon);
      totalRemNeed += need;
      if (i !== pIdx && need > 0) anyOppNeeds = true;
    }
  }
  const maxUnseen = maxUnseenOpponentScore(seenMask, bot.hand);
  return pickPlayoutMoveAvanzato(
    bot.hand,
    bot.declaration ?? 0,
    bot.tricksWon,
    trickScores,
    maxUnseen,
    behindNeeds,
    anyOppNeeds,
    remOpps,
    Math.max(1, activeTotal - 1),
    totalRemNeed
  );
}

function chooseBidPolicy(
  state: BiscaMatchState,
  pIdx: number,
  nets: BiscaMaestroNets | null,
  useSearch: boolean,
  vsAvanzato: boolean,
  rng: () => number,
  eps: number
): number {
  const bot = state.players[pIdx];
  const cardsCount = getCardsForCurrentRound(state);
  const forbidden = getForbiddenBid(state, pIdx);
  const disallowZeroForAce = bot.hand.some(isAceDenari) && forbidden !== 1;
  const legalBids: number[] = [];
  for (let b = 0; b <= cardsCount; b++) {
    if (forbidden !== null && b === forbidden) continue;
    if (disallowZeroForAce && b === 0) continue;
    legalBids.push(b);
  }
  if (legalBids.length <= 1) return legalBids[0] ?? 0;
  if (vsAvanzato) return chooseSmartBotDeclaration(state, bot.id, rng);
  if (useSearch) {
    // At Gen 1 (nets === null), undefined uses installed R2 Maestro as strong teacher!
    return chooseBiscaMaestroDeclaration(
      state,
      bot.id,
      rng,
      nets
        ? {
            ...nets,
            tune: { forceBudgetMs: 6, maxRollouts: 32, bidRolloutScale: 0.5, playRolloutScale: 0.5 },
          }
        : { tune: { forceBudgetMs: 6, maxRollouts: 32, bidRolloutScale: 0.5, playRolloutScale: 0.5 } }
    );
  }
  if (rng() < eps) return legalBids[Math.floor(rng() * legalBids.length)];
  if (nets?.bid && nets.bid.inputDim === MAESTRO_BID_V4_DIM) {
    const eliminated = state.players.map((p) => p.eliminated);
    const actualLeadIdx = eliminated[state.leadPlayerIndex]
      ? getNextAliveIdx(eliminated, state.dealerIndex)
      : state.leadPlayerIndex;
    const seatOffsetFromLeader = getSeatOffsetFromLeader(state.players, actualLeadIdx, pIdx);
    const activeCount = eliminated.filter((e) => !e).length;
    const unseen = getUnseenCards(state, bot.hand);
    const winProbTable = buildUnseenWinProbTable(unseen, Math.max(1, activeCount - 1));
    const scores = scoreMaestroBidsWithNet(
      nets.bid,
      {
        state,
        botIdx: pIdx,
        cardsCount,
        seatOffsetFromLeader,
        isDealer: pIdx === state.dealerIndex,
        forbidden,
        unseenPool: unseen,
        winProbTable,
      },
      legalBids
    );
    let bestIdx = 0;
    for (let i = 1; i < scores.length; i++) if (scores[i] > scores[bestIdx]) bestIdx = i;
    return legalBids[bestIdx];
  }
  return chooseBiscaMaestroDeclaration(state, bot.id, rng);
}

function evalBiscaPlayWorld(
  state: BiscaMatchState,
  botIdx: number,
  hands: CardInstance[][],
  decls: number[],
  baseWon: number[],
  simBaseCtx: ReturnType<typeof buildSimBaseContext>,
  act: SimCandidate,
  worldValueNet: DecodedMlp | null,
  vWeight: number
): number {
  const eliminatedFlags = simBaseCtx.eliminated;
  const activeCount = simBaseCtx.activeTotal;
  const cardsLeft = hands[botIdx].length;
  const botLives = state.players[botIdx].lives;
  const ivanUnavailable = state.leggeIvanUsed || state.rules.initialLives <= 1;
  const nextAfterBot = getNextAliveIdx(eliminatedFlags, botIdx);

  if (cardsLeft <= 2 && activeCount <= 6) {
    const cHands = hands.map((h) => [...h]);
    const rm = cHands[botIdx].findIndex((c) => c.id === act.card.id);
    if (rm >= 0) cHands[botIdx].splice(rm, 1);
    const tScores = simBaseCtx.baseTrickScores.slice();
    tScores.push({ playerIdx: botIdx, score: cardScore(act.card, act.aceChoice ?? 'max') });
    return solveBiscaExact2Card(state, botIdx, cHands, decls, baseWon, tScores, nextAfterBot, false);
  }

  if (cardsLeft === 3 && activeCount <= 6) {
    const cHands = hands.map((h) => [...h]);
    const rm = cHands[botIdx].findIndex((c) => c.id === act.card.id);
    if (rm >= 0) cHands[botIdx].splice(rm, 1);
    const tScores = simBaseCtx.baseTrickScores.slice();
    tScores.push({ playerIdx: botIdx, score: cardScore(act.card, act.aceChoice ?? 'max') });
    const afterT1 = finishCurrentTrickAvanzato(
      state,
      cHands,
      decls,
      baseWon,
      tScores,
      nextAfterBot,
      simBaseCtx.baseSeenMask
    );
    return solveBiscaExact2Card(
      state,
      botIdx,
      afterT1.hands,
      decls,
      afterT1.won,
      [],
      afterT1.winnerIdx,
      false
    );
  }

  const outcome = simulateRestOfRound(
    state,
    botIdx,
    botIdx,
    hands,
    decls,
    act,
    false,
    false,
    simBaseCtx
  );
  const rVal = scoreMatchAwareOutcome(
    outcome.botWon,
    outcome.botDecl,
    botLives,
    ivanUnavailable,
    outcome.oppLossSum,
    outcome.oppEliminations,
    outcome.oppDroppedToOne,
    false
  );

  if (worldValueNet && vWeight > 0) {
    const cHands = hands.map((h) => [...h]);
    const rm = cHands[botIdx].findIndex((c) => c.id === act.card.id);
    if (rm >= 0) cHands[botIdx].splice(rm, 1);
    const tScores = simBaseCtx.baseTrickScores.slice();
    tScores.push({ playerIdx: botIdx, score: cardScore(act.card, act.aceChoice ?? 'max') });
    const afterT1 = finishCurrentTrickAvanzato(
      state,
      cHands,
      decls,
      baseWon,
      tScores,
      nextAfterBot,
      simBaseCtx.baseSeenMask
    );
    const vVal = scoreBiscaWorldValue(
      worldValueNet,
      state,
      botIdx,
      afterT1.hands,
      decls,
      afterT1.won,
      afterT1.winnerIdx
    );
    return vWeight * vVal + (1 - vWeight) * rVal;
  }

  return rVal;
}

function evalBiscaBidWorld(
  state: BiscaMatchState,
  botIdx: number,
  actualLeadIdx: number,
  hands: CardInstance[][],
  baseDecls: number[],
  candidateBid: number,
  cardsCount: number,
  simBaseCtx: ReturnType<typeof buildSimBaseContext>,
  worldValueNet: DecodedMlp | null,
  vWeight: number,
  dealerRawEst: number,
  dealerNeedsForbiddenCheck: boolean
): number {
  const decls = [...baseDecls];
  decls[botIdx] = candidateBid;
  if (dealerNeedsForbiddenCheck) {
    let sumWithoutDealer = 0;
    for (let idx = 0; idx < decls.length; idx++) {
      if (!state.players[idx].eliminated && idx !== state.dealerIndex) {
        sumWithoutDealer += decls[idx];
      }
    }
    const dealerForbidden = cardsCount - sumWithoutDealer;
    if (decls[state.dealerIndex] === dealerForbidden) {
      if (dealerForbidden <= 0) {
        decls[state.dealerIndex] = 1;
      } else if (dealerForbidden >= cardsCount) {
        decls[state.dealerIndex] = Math.max(0, cardsCount - 1);
      } else {
        decls[state.dealerIndex] =
          dealerRawEst >= dealerForbidden ? dealerForbidden + 1 : dealerForbidden - 1;
      }
    }
  }

  const zeroWon = new Array<number>(state.players.length).fill(0);
  if (cardsCount === 2 && simBaseCtx.activeTotal <= 6) {
    return solveBiscaExact2Card(state, botIdx, hands, decls, zeroWon, [], actualLeadIdx, true);
  }

  const leaderHand = hands[actualLeadIdx];
  if (!leaderHand || leaderHand.length === 0) return 0;

  let totalRemNeed = 0;
  let anyOppNeeds = false;
  for (let i = 0; i < state.players.length; i++) {
    if (!simBaseCtx.eliminated[i]) {
      const needI = Math.max(0, decls[i]);
      totalRemNeed += needI;
      if (i !== actualLeadIdx && needI > 0) anyOppNeeds = true;
    }
  }
  let maxUnseen = -1;
  for (let p = 0; p < hands.length; p++) {
    if (p === actualLeadIdx || simBaseCtx.eliminated[p]) continue;
    const oh = hands[p];
    if (oh.length > 0) {
      const sc = cardScore(oh[oh.length - 1], 'max');
      if (sc > maxUnseen) maxUnseen = sc;
    }
  }
  const leadMove = pickPlayoutMoveAvanzato(
    leaderHand,
    decls[actualLeadIdx] ?? 0,
    0,
    [],
    maxUnseen,
    true,
    anyOppNeeds,
    Math.max(0, simBaseCtx.activeTotal - 1),
    Math.max(1, simBaseCtx.activeTotal - 1),
    totalRemNeed,
    true
  );

  const outcome = simulateRestOfRound(
    state,
    actualLeadIdx,
    botIdx,
    hands,
    decls,
    leadMove,
    false,
    true,
    simBaseCtx
  );
  const ivanUnavailable = state.leggeIvanUsed || state.rules.initialLives <= 1;
  const rVal = scoreMatchAwareOutcome(
    outcome.botWon,
    candidateBid,
    state.players[botIdx].lives,
    ivanUnavailable,
    outcome.oppLossSum,
    outcome.oppEliminations,
    outcome.oppDroppedToOne,
    true
  );

  if (worldValueNet && vWeight > 0) {
    const vVal = scoreBiscaWorldValue(
      worldValueNet,
      state,
      botIdx,
      hands,
      decls,
      zeroWon,
      actualLeadIdx
    );
    return vWeight * vVal + (1 - vWeight) * rVal;
  }

  return rVal;
}

function runWorkerShard(args: Record<string, string>): void {
  const phase = args.phase as 'play' | 'bid';
  const gen = Number(args.gen ?? '1');
  const totalGens = Math.max(gen, Number(args.totalGens ?? String(gen)));
  const shard = Number(args.shard ?? '0');
  const rounds = Number(args.rounds ?? '100');
  const worldsK = Math.max(1, Number(args.worlds ?? '2'));
  const outPath = args.out;
  const wvalOutPath = args.wvalOut;
  if (!outPath) throw new Error('--out is required for --worker');

  const curNets: BiscaMaestroNets | null = loadCandidateNets(args.curCandidate) ?? (
    args.playJson || args.wvalJson ? {} : null
  );
  if (curNets && args.playJson && fs.existsSync(args.playJson)) {
    const pRaw = loadJson<QuantizedMlpWeights>(args.playJson);
    if (pRaw) curNets.play = decodeQuantizedMlp(pRaw);
  }
  if (curNets && args.wvalJson && fs.existsSync(args.wvalJson)) {
    const wRaw = loadJson<QuantizedMlpWeights>(args.wvalJson);
    if (wRaw) curNets.worldValue = decodeQuantizedMlp(wRaw);
  }
  const vWeight = curNets?.worldValue
    ? 0.40 + 0.25 * Math.min(1, Math.max(0, gen - 1) / Math.max(1, totalGens - 1))
    : 0;
  const searchTune = {
    forceBudgetMs: 6,
    maxRollouts: 32,
    bidRolloutScale: 0.5,
    playRolloutScale: 0.5,
  };
  const leagueList: BiscaMaestroNets[] = [];
  if (args.leagueFiles) {
    for (const fp of args.leagueFiles.split(',')) {
      const n = loadCandidateNets(fp.trim());
      if (n) leagueList.push(n);
    }
  }

  const eps =
    totalGens <= 1 ? 0.08 : 0.08 - (0.06 * Math.min(gen - 1, totalGens - 1)) / (totalGens - 1);
  const rng = createSeededRng((phase === 'play' ? 2000003 : 3000017) * gen + 9973 * (shard + 1));

  const groups: DecisionGroup[] = [];
  const wvalFeats: Float32Array[] = [];
  const wvalTargets: number[] = [];

  for (let r = 0; r < rounds; r++) {
    let state = createRandomBiscaRoundState(rng);
    const n = state.players.length;
    const modeRoll = rng();
    const useSearchSelf = modeRoll < 0.45;
    const useLeague = !useSearchSelf && modeRoll < 0.70 && leagueList.length > 0;
    const vsAvanzato = !useSearchSelf && !useLeague;
    const leagueNets = useLeague ? leagueList[Math.floor(rng() * leagueList.length)] : null;
    const heroIdx = Math.floor(rng() * n);
    const cardsCount = getCardsForCurrentRound(state);

    // 1. BIDDING phase
    let bidGuard = 24;
    while (bidGuard-- > 0 && state.phase === 'BIDDING') {
      const pIdx = state.turnIndex;
      const bot = state.players[pIdx];
      const forbidden = getForbiddenBid(state, pIdx);
      const disallowZero = bot.hand.some(isAceDenari) && forbidden !== 1;
      const legalBids: number[] = [];
      for (let b = 0; b <= cardsCount; b++) {
        if (forbidden !== null && b === forbidden) continue;
        if (disallowZero && b === 0) continue;
        legalBids.push(b);
      }

      if (phase === 'bid' && pIdx === heroIdx && legalBids.length >= 2) {
        const eliminated = state.players.map((p) => p.eliminated);
        const actualLeadIdx = eliminated[state.leadPlayerIndex]
          ? getNextAliveIdx(eliminated, state.dealerIndex)
          : state.leadPlayerIndex;
        const seatOffset = getSeatOffsetFromLeader(state.players, actualLeadIdx, pIdx);
        const unseenSorted = getUnseenCards(state, bot.hand);
        const activeCount = eliminated.filter((e) => !e).length;
        const winProbTable = buildUnseenWinProbTable(unseenSorted, Math.max(1, activeCount - 1));
        const profile = buildBiscaBayesianProfile(state, pIdx);

        const simBaseCtx = buildSimBaseContext(state);
        const trueHands = state.players.map((pl) => pl.hand);
        const trueBaseDecls = estimateImplicitDeclarationsFast(state, trueHands, unseenSorted, winProbTable);
        const dealerNeedsForbiddenCheck =
          cardsCount > 1 &&
          state.dealerIndex >= 0 &&
          state.dealerIndex < state.players.length &&
          !state.players[state.dealerIndex].eliminated &&
          state.players[state.dealerIndex].declaration === null &&
          state.dealerIndex !== pIdx;
        const calcDealerRawEst = (handsArr: CardInstance[][]): number => {
          if (!dealerNeedsForbiddenCheck) return 0;
          const dHand = handsArr[state.dealerIndex];
          let est = 0;
          for (let d = 0; d < dHand.length; d++) {
            const c = dHand[d];
            if (isAceDenari(c)) est += dHand.length >= 2 ? 0.72 : 0.95;
            else {
              const dIdx = CARD_ID_TO_DECK_IDX.get(c.id);
              if (dIdx !== undefined) est += winProbTable[dIdx];
            }
          }
          return est;
        };
        const trueDealerRawEst = calcDealerRawEst(trueHands);

        const flatFeats = new Float32Array(legalBids.length * MAESTRO_BID_V4_DIM);
        const targets = new Float32Array(legalBids.length);
        const worlds: { hands: CardInstance[][]; baseDecls: number[]; dealerRawEst: number; weight: number }[] = [];
        for (let w = 0; w < worldsK - 1; w++) {
          const sampled = sampleOpponentHandsAvanzato(state, pIdx, unseenSorted, rng, profile.upperBounds);
          const ww = computeBiscaBayesianWorldWeight(
            state,
            pIdx,
            sampled.hands,
            unseenSorted,
            winProbTable,
            sampled.usedPureUniform,
            profile
          );
          const baseDecls = estimateImplicitDeclarationsFast(state, sampled.hands, unseenSorted, winProbTable);
          worlds.push({
            hands: sampled.hands,
            baseDecls,
            dealerRawEst: calcDealerRawEst(sampled.hands),
            weight: ww,
          });
        }

        for (let k = 0; k < legalBids.length; k++) {
          const b = legalBids[k];
          const fVec = extractMaestroBidFeaturesV4({
            state,
            botIdx: pIdx,
            cardsCount,
            seatOffsetFromLeader: seatOffset,
            isDealer: pIdx === state.dealerIndex,
            forbidden,
            candidateBid: b,
            unseenPool: unseenSorted,
            winProbTable,
          });
          flatFeats.set(fVec, k * MAESTRO_BID_V4_DIM);

          const trueVal = evalBiscaBidWorld(
            state,
            pIdx,
            actualLeadIdx,
            trueHands,
            trueBaseDecls,
            b,
            cardsCount,
            simBaseCtx,
            curNets?.worldValue ?? null,
            vWeight,
            trueDealerRawEst,
            dealerNeedsForbiddenCheck
          );
          let wSum = 1.0;
          let vSum = trueVal;
          for (const dw of worlds) {
            vSum +=
              evalBiscaBidWorld(
                state,
                pIdx,
                actualLeadIdx,
                dw.hands,
                dw.baseDecls,
                b,
                cardsCount,
                simBaseCtx,
                curNets?.worldValue ?? null,
                vWeight,
                dw.dealerRawEst,
                dealerNeedsForbiddenCheck
              ) * dw.weight;
            wSum += dw.weight;
          }
          targets[k] = vSum / wSum / MAESTRO_BISCA_TARGET_SCALE;
        }
        groups.push({ m: legalBids.length, features: flatFeats, targets });
      }

      const oppUseAv = vsAvanzato && pIdx !== heroIdx;
      const oppUseLeague = useLeague && pIdx !== heroIdx && leagueNets !== null;
      const chosenBid = chooseBidPolicy(
        state,
        pIdx,
        oppUseLeague ? { ...leagueNets, tune: searchTune } : curNets,
        useSearchSelf && pIdx === heroIdx,
        oppUseAv,
        rng,
        pIdx === heroIdx ? eps : 0
      );
      state = submitDeclaration(state, bot.id, chosenBid);
    }

    // 2. PLAYING phase (+ collect V_world snapshots during play phase)
    const pendingSnapshots: { pIdx: number; feat: Float32Array }[] = [];
    let lastTrickCompleted = -1;
    let playGuard = 80;
    while (playGuard-- > 0 && state.phase === 'PLAYING') {
      if (wvalOutPath && state.tableTrick.length === 0) {
        const tricksDone = state.roundTrickHistory?.length ?? 0;
        if (tricksDone !== lastTrickCompleted && state.players[state.turnIndex].hand.length >= 2) {
          lastTrickCompleted = tricksDone;
          const handsNow = state.players.map((p) => p.hand);
          const declsNow = state.players.map((p) => (p.eliminated ? 0 : p.declaration ?? 0));
          const wonNow = state.players.map((p) => p.tricksWon);
          for (let i = 0; i < n; i++) {
            if (state.players[i].eliminated) continue;
            pendingSnapshots.push({
              pIdx: i,
              feat: extractBiscaWorldValueFeatures(state, i, handsNow, declsNow, wonNow, state.turnIndex),
            });
          }
        }
      }

      const pIdx = state.turnIndex;
      const bot = state.players[pIdx];
      const candidates = listCandidateActions(bot.hand);
      if (candidates.length <= 1) {
        const only = candidates[0];
        state = playCard(state, bot.id, only.card.id, only.aceChoice);
        if (state.phase === 'TRICK_COMPLETE') state = advanceAfterTrick(state);
        continue;
      }

      const shouldSamplePlay =
        phase === 'play' && (pIdx === heroIdx || (useSearchSelf && rng() < 0.25));

      if (shouldSamplePlay) {
        const unseenSorted = getUnseenCards(state, bot.hand);
        const activeCount = Math.max(2, state.players.filter((p) => !p.eliminated).length);
        const winProbTable = buildUnseenWinProbTable(unseenSorted, Math.max(1, activeCount - 1));
        const profile = buildBiscaBayesianProfile(state, pIdx);
        const featVecs = extractAllMaestroPlayQFeatureVectorsV4(
          state,
          pIdx,
          candidates,
          unseenSorted,
          winProbTable,
          profile.upperBounds,
          profile
        );

        const simBaseCtx = buildSimBaseContext(state);
        const trueHands = state.players.map((pl) => pl.hand);
        const baseWon = state.players.map((pl) => pl.tricksWon);
        const knownDecls = state.players.map((pl) => (pl.eliminated ? 0 : pl.declaration ?? 0));

        const flatFeats = new Float32Array(candidates.length * MAESTRO_PLAY_Q_V4_DIM);
        const targets = new Float32Array(candidates.length);
        const worlds: { hands: CardInstance[][]; weight: number }[] = [];
        for (let w = 0; w < worldsK - 1; w++) {
          const sampled = sampleOpponentHandsAvanzato(state, pIdx, unseenSorted, rng, profile.upperBounds);
          const ww = computeBiscaBayesianWorldWeight(
            state,
            pIdx,
            sampled.hands,
            unseenSorted,
            winProbTable,
            sampled.usedPureUniform,
            profile
          );
          worlds.push({ hands: sampled.hands, weight: ww });
        }

        for (let k = 0; k < candidates.length; k++) {
          flatFeats.set(featVecs[k], k * MAESTRO_PLAY_Q_V4_DIM);
          const cand = candidates[k];
          const trueVal = evalBiscaPlayWorld(
            state,
            pIdx,
            trueHands,
            knownDecls,
            baseWon,
            simBaseCtx,
            cand,
            curNets?.worldValue ?? null,
            vWeight
          );
          let wSum = 1.0;
          let vSum = trueVal;
          for (const dw of worlds) {
            vSum +=
              evalBiscaPlayWorld(
                state,
                pIdx,
                dw.hands,
                knownDecls,
                baseWon,
                simBaseCtx,
                cand,
                curNets?.worldValue ?? null,
                vWeight
              ) * dw.weight;
            wSum += dw.weight;
          }
          targets[k] = vSum / wSum / MAESTRO_BISCA_TARGET_SCALE;
        }
        groups.push({ m: candidates.length, features: flatFeats, targets });
      }

      let chosen: { cardId: string; aceChoice?: 'max' | 'min' };
      if (vsAvanzato && pIdx !== heroIdx) {
        chosen = chooseSmartBotPlay(state, bot.id);
      } else if (useLeague && pIdx !== heroIdx && leagueNets) {
        chosen = chooseBiscaMaestroPlay(state, bot.id, { ...leagueNets, tune: searchTune }, rng);
      } else if (useSearchSelf && pIdx === heroIdx) {
        chosen = chooseBiscaMaestroPlay(
          state,
          bot.id,
          curNets
            ? {
                ...curNets,
                tune: searchTune,
              }
            : { tune: searchTune },
          rng
        );
      } else {
        const mv = chooseRolloutPlayMove(state, pIdx, curNets?.play ?? null, rng, pIdx === heroIdx ? eps : 0);
        chosen = { cardId: mv.card.id, aceChoice: mv.aceChoice };
      }
      state = playCard(state, bot.id, chosen.cardId, chosen.aceChoice);
      if (state.phase === 'TRICK_COMPLETE') state = advanceAfterTrick(state);
    }

    // Label all collected V_world snapshots using exact terminal round outcome
    if (wvalOutPath && pendingSnapshots.length > 0) {
      const lastHist = state.history[state.history.length - 1];
      if (lastHist) {
        const ivanUnavail = state.leggeIvanUsed || state.rules.initialLives <= 1;
        const resultById = new Map(lastHist.results.map((res) => [res.playerId, res]));
        for (const snap of pendingSnapshots) {
          const pl = state.players[snap.pIdx];
          const myRes = resultById.get(pl.id);
          if (!myRes) continue;
          let oppLossSum = 0;
          let oppElims = 0;
          let oppDrop1 = 0;
          for (const rr of lastHist.results) {
            if (rr.playerId === pl.id) continue;
            oppLossSum += Math.abs(rr.declared - rr.won);
            if (rr.eliminatedNow) oppElims++;
            else if (rr.livesAfter === 1 && rr.livesDelta < 0) oppDrop1++;
          }
          const score = scoreMatchAwareOutcome(
            myRes.won,
            myRes.declared,
            myRes.livesAfter - myRes.livesDelta,
            ivanUnavail,
            oppLossSum,
            oppElims,
            oppDrop1,
            false
          );
          wvalFeats.push(snap.feat);
          wvalTargets.push(score / MAESTRO_BISCA_TARGET_SCALE);
        }
      }
    }
  }

  // Silence unused import warning cleanly
  void buildSimBaseContext;
  void estimateImplicitDeclarationsFast;
  void simulateRestOfRound;

  writeGroupsBinary(outPath, phase === 'play' ? MAESTRO_PLAY_Q_V4_DIM : MAESTRO_BID_V4_DIM, groups);
  if (wvalOutPath) {
    const cnt = wvalFeats.length;
    const flatW = new Float32Array(cnt * MAESTRO_WORLD_VALUE_V4_DIM);
    const flatT = new Float32Array(cnt);
    for (let i = 0; i < cnt; i++) {
      flatW.set(wvalFeats[i], i * MAESTRO_WORLD_VALUE_V4_DIM);
      flatT[i] = wvalTargets[i];
    }
    writeScalarSamplesBinary(wvalOutPath, MAESTRO_WORLD_VALUE_V4_DIM, flatW, flatT, cnt);
  }
}

function buildReplayArg(shardsRoot: string, gen: number, prefix: string): string {
  const replayFracs = [0.35, 0.22, 0.14, 0.10];
  const parts: string[] = [];
  for (let off = 1; off <= replayFracs.length; off++) {
    const rg = gen - off;
    if (rg < 1) break;
    const dir = path.join(shardsRoot, `g${rg}`);
    if (!fs.existsSync(dir)) continue;
    for (const f of fs.readdirSync(dir)) {
      if (f.startsWith(`${prefix}_s`) && f.endsWith('.bin') && isShardValid(path.join(dir, f))) {
        parts.push(`${path.join(dir, f)}:${replayFracs[off - 1]}`);
      }
    }
  }
  return parts.join(',');
}

async function runMaster(args: Record<string, string>): Promise<void> {
  const profile = (args.profile === 'smoke' ? 'smoke' : 'cloud') as 'smoke' | 'cloud';
  const trainer = (args.trainer === 'ts' ? 'ts' : 'torch') as 'torch' | 'ts';
  const isSmoke = profile === 'smoke';
  const workers = Math.max(1, Number(args.workers ?? defaultWorkers()));
  const totalGens = args.generations ? Number(args.generations) : isSmoke ? 1 : 12;
  const worlds = args.worlds ? Number(args.worlds) : isSmoke ? 2 : 18;
  const epochs = args.epochs ? Number(args.epochs) : isSmoke ? 2 : 12;
  const playRounds = args.rounds ? Number(args.rounds) : isSmoke ? 40 : 32000;
  const bidRounds = args.rounds ? Number(args.rounds) : isSmoke ? 40 : 32000;
  const checkpointDir = path.resolve(args.checkpointDir ?? '.train-runs/bisca');

  const weightsDir = path.join(checkpointDir, 'weights');
  const candidatesDir = path.join(checkpointDir, 'candidates');
  const shardsRoot = path.join(checkpointDir, 'shards');
  const statePath = path.join(checkpointDir, 'state.json');
  const donePath = path.join(checkpointDir, 'DONE');
  fs.mkdirSync(weightsDir, { recursive: true });
  fs.mkdirSync(candidatesDir, { recursive: true });
  fs.mkdirSync(shardsRoot, { recursive: true });

  const existing = loadJson<BiscaV4TrainState>(statePath);
  let completedGen = existing?.version === 4 ? existing.completedGen : 0;
  let resumePartial = existing?.version === 4 ? existing.partial : undefined;

  if (completedGen >= totalGens) {
    console.log(`[Bisca v4] Training già completo (${completedGen}/${totalGens} gen).`);
    if (!fs.existsSync(donePath)) fs.writeFileSync(donePath, `${completedGen}\n`, 'utf8');
    return;
  }

  const shardsPerGen = isSmoke ? Math.max(2, workers) : Math.max(1, workers * 2);
  console.log(
    `[Bisca v4] profile=${profile} trainer=${trainer} workers=${workers} shards=${shardsPerGen} worlds=${worlds} gens=${totalGens} rounds=${playRounds}/${bidRounds} epochs=${epochs} dir=${checkpointDir}`
  );

  for (let gen = completedGen + 1; gen <= totalGens; gen++) {
    const frac = totalGens <= 1 ? 0 : Math.min(1, (gen - 1) / Math.max(1, totalGens - 1));
    const lrMax = 1.2e-3 * Math.pow(2.0e-4 / 1.2e-3, frac);
    const lrMin = lrMax / 16;

    const genShardDir = path.join(shardsRoot, `g${gen}`);
    fs.mkdirSync(genShardDir, { recursive: true });
    const prevCand = gen > 1 ? path.join(candidatesDir, `gen${gen - 1}.json`) : undefined;
    const leagueFiles: string[] = [];
    for (let j = Math.max(1, gen - 5); j <= gen - 2; j++) {
      const fp = path.join(candidatesDir, `gen${j}.json`);
      if (fs.existsSync(fp)) leagueFiles.push(fp);
    }

    const skipPlay = resumePartial?.gen === gen && resumePartial?.playDone;
    resumePartial = undefined;

    const wvalShards: string[] = [];
    const playShards: string[] = [];
    const bidShards: string[] = [];

    if (!skipPlay) {
      const t0 = Date.now();
      console.log(
        `\n=== Bisca v4 PLAY Generation ${gen}/${totalGens} (${playRounds} rounds, worlds=${worlds}, ${shardsPerGen} shards @ ${workers} workers) ===`
      );
      const perShard = Math.ceil(playRounds / shardsPerGen);
      const tasks: (() => Promise<void>)[] = [];
      for (let s = 0; s < shardsPerGen; s++) {
        const sp = path.join(genShardDir, `play_s${String(s).padStart(3, '0')}.bin`);
        const wp = path.join(genShardDir, `wval_s${String(s).padStart(3, '0')}.bin`);
        playShards.push(sp);
        wvalShards.push(wp);
        if (isShardValid(sp) && isShardValid(wp)) continue;
        const wArgs = [
          '--worker',
          '--phase=play',
          `--gen=${gen}`,
          `--totalGens=${totalGens}`,
          `--shard=${s}`,
          `--rounds=${perShard}`,
          `--worlds=${worlds}`,
          `--out=${sp}`,
          `--wvalOut=${wp}`,
        ];
        if (prevCand && fs.existsSync(prevCand)) wArgs.push(`--curCandidate=${prevCand}`);
        if (leagueFiles.length > 0) wArgs.push(`--leagueFiles=${leagueFiles.join(',')}`);
        tasks.push(() => spawnTsxWorker(SCRIPT_REL, wArgs));
      }
      if (tasks.length > 0) await runPool(tasks, workers);
      console.log(`  Play + WVal data ready in ${((Date.now() - t0) / 1000).toFixed(1)}s`);

      const wvalPt = path.join(weightsDir, `wval_gen${gen}.pt`);
      const wvalJson = path.join(weightsDir, `wval_gen${gen}.json`);
      const playPt = path.join(weightsDir, `play_gen${gen}.pt`);
      const playJson = path.join(weightsDir, `play_gen${gen}.json`);

      const playTrainT0 = Date.now();
      if (trainer === 'torch') {
        const prevWvalPt = gen > 1 ? path.join(weightsDir, `wval_gen${gen - 1}.pt`) : '';
        const prevPlayPt = gen > 1 ? path.join(weightsDir, `play_gen${gen - 1}.pt`) : '';
        const wReplay = buildReplayArg(shardsRoot, gen, 'wval');
        const pReplay = buildReplayArg(shardsRoot, gen, 'play');
        await spawnPython(TORCH_TRAINER, [
          '--mode=scalar',
          `--shards=${wvalShards.join(',')}`,
          ...(wReplay ? [`--replay=${wReplay}`] : []),
          ...(prevWvalPt && fs.existsSync(prevWvalPt) ? [`--initPt=${prevWvalPt}`] : []),
          `--outPt=${wvalPt}`,
          `--outJson=${wvalJson}`,
          `--inputDim=${MAESTRO_WORLD_VALUE_V4_DIM}`,
          `--h1=${WVAL_H1}`, `--h2=${WVAL_H2}`, `--h3=${WVAL_H3}`,
          `--targetScale=${MAESTRO_BISCA_TARGET_SCALE}`,
          `--epochs=${epochs}`,
          `--lrMax=${lrMax}`, `--lrMin=${lrMin}`,
          `--seed=${8100 + gen}`,
          `--threads=${workers}`,
        ]);
        await spawnPython(TORCH_TRAINER, [
          '--mode=groups',
          '--sense=max',
          `--shards=${playShards.join(',')}`,
          ...(pReplay ? [`--replay=${pReplay}`] : []),
          ...(prevPlayPt && fs.existsSync(prevPlayPt) ? [`--initPt=${prevPlayPt}`] : []),
          `--outPt=${playPt}`,
          `--outJson=${playJson}`,
          `--inputDim=${MAESTRO_PLAY_Q_V4_DIM}`,
          `--h1=${PLAY_H1}`, `--h2=${PLAY_H2}`, `--h3=${PLAY_H3}`,
          `--targetScale=${MAESTRO_BISCA_TARGET_SCALE}`,
          `--epochs=${epochs}`,
          `--lrMax=${lrMax}`, `--lrMin=${lrMin}`,
          `--seed=${3100 + gen}`,
          `--threads=${workers}`,
        ]);
      } else {
        saveJsonAtomic(wvalJson, createSmokeQuantizedResMlp(MAESTRO_WORLD_VALUE_V4_DIM, 32, 32, 16, 8100 + gen));
        saveJsonAtomic(playJson, createSmokeQuantizedResMlp(MAESTRO_PLAY_Q_V4_DIM, 32, 32, 16, 3100 + gen));
      }
      console.log(`  Play training Gen ${gen} completed in ${((Date.now() - playTrainT0) / 1000).toFixed(1)}s`);

      saveJsonAtomic(statePath, {
        version: 4,
        game: 'bisca',
        completedGen,
        partial: { gen, wvalDone: true, playDone: true },
      } satisfies BiscaV4TrainState);
    }

    // BID phase
    {
      const t0 = Date.now();
      console.log(
        `\n=== Bisca v4 BID Generation ${gen}/${totalGens} (${bidRounds} rounds, worlds=${worlds}, ${shardsPerGen} shards @ ${workers} workers) ===`
      );
      const perShard = Math.ceil(bidRounds / shardsPerGen);
      const tasks: (() => Promise<void>)[] = [];
      const genPlayJson = path.join(weightsDir, `play_gen${gen}.json`);
      const genWvalJson = path.join(weightsDir, `wval_gen${gen}.json`);
      for (let s = 0; s < shardsPerGen; s++) {
        const sp = path.join(genShardDir, `bid_s${String(s).padStart(3, '0')}.bin`);
        bidShards.push(sp);
        if (isShardValid(sp)) continue;
        const wArgs = [
          '--worker',
          '--phase=bid',
          `--gen=${gen}`,
          `--totalGens=${totalGens}`,
          `--shard=${s}`,
          `--rounds=${perShard}`,
          `--worlds=${worlds}`,
          `--out=${sp}`,
        ];
        if (prevCand && fs.existsSync(prevCand)) wArgs.push(`--curCandidate=${prevCand}`);
        if (fs.existsSync(genPlayJson)) wArgs.push(`--playJson=${genPlayJson}`);
        if (fs.existsSync(genWvalJson)) wArgs.push(`--wvalJson=${genWvalJson}`);
        if (leagueFiles.length > 0) wArgs.push(`--leagueFiles=${leagueFiles.join(',')}`);
        tasks.push(() => spawnTsxWorker(SCRIPT_REL, wArgs));
      }
      if (tasks.length > 0) await runPool(tasks, workers);
      console.log(`  Bid data ready in ${((Date.now() - t0) / 1000).toFixed(1)}s`);

      const bidPt = path.join(weightsDir, `bid_gen${gen}.pt`);
      const bidJson = path.join(weightsDir, `bid_gen${gen}.json`);
      const bidTrainT0 = Date.now();
      if (trainer === 'torch') {
        const prevBidPt = gen > 1 ? path.join(weightsDir, `bid_gen${gen - 1}.pt`) : '';
        const bReplay = buildReplayArg(shardsRoot, gen, 'bid');
        await spawnPython(TORCH_TRAINER, [
          '--mode=groups',
          '--sense=max',
          `--shards=${bidShards.join(',')}`,
          ...(bReplay ? [`--replay=${bReplay}`] : []),
          ...(prevBidPt && fs.existsSync(prevBidPt) ? [`--initPt=${prevBidPt}`] : []),
          `--outPt=${bidPt}`,
          `--outJson=${bidJson}`,
          `--inputDim=${MAESTRO_BID_V4_DIM}`,
          `--h1=${BID_H1}`, `--h2=${BID_H2}`, `--h3=${BID_H3}`,
          `--targetScale=${MAESTRO_BISCA_TARGET_SCALE}`,
          `--epochs=${epochs}`,
          `--lrMax=${lrMax}`, `--lrMin=${lrMin}`,
          `--seed=${4100 + gen}`,
          `--threads=${workers}`,
        ]);
      } else {
        saveJsonAtomic(bidJson, createSmokeQuantizedResMlp(MAESTRO_BID_V4_DIM, 32, 32, 16, 4100 + gen));
      }
      console.log(`  Bid training Gen ${gen} completed in ${((Date.now() - bidTrainT0) / 1000).toFixed(1)}s`);
    }

    const cand: BiscaV4CandidateFile = {
      game: 'bisca',
      version: 4,
      gen,
      bid: loadJson<QuantizedMlpWeights>(path.join(weightsDir, `bid_gen${gen}.json`))!,
      play: loadJson<QuantizedMlpWeights>(path.join(weightsDir, `play_gen${gen}.json`))!,
      worldValue: loadJson<QuantizedMlpWeights>(path.join(weightsDir, `wval_gen${gen}.json`))!,
    };
    saveJsonAtomic(path.join(candidatesDir, `gen${gen}.json`), cand);

    completedGen = gen;
    saveJsonAtomic(statePath, {
      version: 4,
      game: 'bisca',
      completedGen,
    } satisfies BiscaV4TrainState);

    if (gen >= 6) {
      try {
        fs.rmSync(path.join(shardsRoot, `g${gen - 5}`), { recursive: true, force: true });
      } catch {
        // ignore
      }
    }
  }

  // SWA over last min(4, totalGens)
  let finalGenCount = completedGen;
  if (trainer === 'torch' && totalGens >= 2) {
    const swaStart = Math.max(1, totalGens - 3);
    const swaGen = totalGens + 1;
    const bidPts: string[] = [];
    const playPts: string[] = [];
    const wvalPts: string[] = [];
    for (let g = swaStart; g <= totalGens; g++) {
      bidPts.push(path.join(weightsDir, `bid_gen${g}.pt`));
      playPts.push(path.join(weightsDir, `play_gen${g}.pt`));
      wvalPts.push(path.join(weightsDir, `wval_gen${g}.pt`));
    }
    await spawnPython(TORCH_TRAINER, [
      '--mode=swa',
      `--inputs=${bidPts.join(',')}`,
      `--outPt=${path.join(weightsDir, `bid_gen${swaGen}.pt`)}`,
      `--outJson=${path.join(weightsDir, `bid_gen${swaGen}.json`)}`,
    ]);
    await spawnPython(TORCH_TRAINER, [
      '--mode=swa',
      `--inputs=${playPts.join(',')}`,
      `--outPt=${path.join(weightsDir, `play_gen${swaGen}.pt`)}`,
      `--outJson=${path.join(weightsDir, `play_gen${swaGen}.json`)}`,
    ]);
    await spawnPython(TORCH_TRAINER, [
      '--mode=swa',
      `--inputs=${wvalPts.join(',')}`,
      `--outPt=${path.join(weightsDir, `wval_gen${swaGen}.pt`)}`,
      `--outJson=${path.join(weightsDir, `wval_gen${swaGen}.json`)}`,
    ]);
    saveJsonAtomic(path.join(candidatesDir, `gen${swaGen}.json`), {
      game: 'bisca',
      version: 4,
      gen: swaGen,
      swa: true,
      bid: loadJson<QuantizedMlpWeights>(path.join(weightsDir, `bid_gen${swaGen}.json`))!,
      play: loadJson<QuantizedMlpWeights>(path.join(weightsDir, `play_gen${swaGen}.json`))!,
      worldValue: loadJson<QuantizedMlpWeights>(path.join(weightsDir, `wval_gen${swaGen}.json`))!,
    } satisfies BiscaV4CandidateFile);
    finalGenCount = swaGen;
    console.log(`[Bisca v4] Saved SWA candidate gen${swaGen}`);
  }

  fs.writeFileSync(donePath, `${finalGenCount}\n`, 'utf8');
  console.log(`\n[Bisca v4] Completed ${completedGen}/${totalGens} generations -> ${candidatesDir}`);
}

const args = parseArgs(process.argv.slice(2));
if (args.worker === 'true') {
  runWorkerShard(args);
} else {
  runMaster(args).catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
