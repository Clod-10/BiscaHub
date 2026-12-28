import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import {
  advanceAfterTressetteTrick,
  computeTressetteStandings,
  createTressetteMatch,
  getLegalCardsForTressettePlay,
  getNextTressettePlayerIndex,
  playTressetteCard,
  startNextTressetteHand,
  type TressetteMatchState,
} from '../src/games/tressette/tressetteEngine';
import {
  buildPublicKnowledge,
  canonicalizeBotHand,
  chooseTressetteBotPlay,
  getFastLegalIndices,
  pickExactPenultimateLastOpponentCard,
  pickFastRolloutCard,
  toFastCard,
  type FastCard,
  type PublicTableKnowledge,
} from '../src/games/tressette/tressetteAi';
import {
  chooseTressetteMaestroPlay,
  scoreMaestroTerminalHand,
  type TressetteMaestroTuneParams,
} from '../src/games/tressette/tressetteMaestroAi';
import {
  advanceAfterTrick,
  computeMatchStandings,
  createMatch,
  DEFAULT_BISCA_RULES,
  playCard,
  startNextRound,
  submitDeclaration,
  type BiscaMatchState,
} from '../src/games/bisca/biscaEngine';
import {
  chooseSmartBotDeclaration,
  chooseSmartBotPlay,
} from '../src/games/bisca/biscaAi';
import {
  chooseBiscaMaestroDeclaration,
  chooseBiscaMaestroPlay,
  type BiscaMaestroNets,
  type BiscaMaestroTuneParams,
} from '../src/games/bisca/biscaMaestroAi';
import {
  chooseBiscaMaestroDeclaration as chooseBiscaMaestroPreVmDeclaration,
  chooseBiscaMaestroPlay as chooseBiscaMaestroPreVmPlay,
} from './lib/preVm/biscaMaestroAiPreVm';
import {
  chooseTressetteMaestroPlay as chooseTressetteMaestroPreVmPlay,
} from './lib/preVm/tressetteMaestroAiPreVm';
import {
  decodeQuantizedMlp,
  type DecodedMlp,
  type QuantizedMlpWeights,
} from '../src/games/rlMlp';
import {
  atomicWriteFile,
  defaultWorkers,
  parseArgs,
  runPool,
} from './lib/trainRuntime';

export type BenchGame = 'bisca' | 'tressette';
export type BenchMode = 'h2h' | 'vsAvanzato' | 'oracle';
export type BenchEnv = 'worker' | 'browser';
export type BenchOpponent = 'v3' | 'prevm';

export interface BenchOptions {
  game: BenchGame;
  mode: BenchMode;
  opponent?: BenchOpponent;
  candidate?: string;
  players: number;
  boards: number;
  seed: number;
  env: BenchEnv;
  workers: number;
  tune?: Record<string, unknown>;
}

export interface BenchResult {
  game: BenchGame;
  mode: BenchMode;
  opponent?: BenchOpponent;
  candidate?: string;
  players: number;
  boards: number;
  games: number;
  score: number;
  ci95: number;
  elo?: number;
  firstPct: number;
  latency: {
    avg: number;
    p95: number;
    max: number;
  };
}

interface ChildResult {
  boardScores: number[];
  games: number;
  firstCount: number;
  latencies: number[];
}

interface CandidateFileTressette {
  game: 'tressette';
  version?: number;
  gen?: number;
  q: QuantizedMlpWeights;
  worldValue?: QuantizedMlpWeights;
}

interface CandidateFileBisca {
  game: 'bisca';
  version?: number;
  gen?: number;
  bid: QuantizedMlpWeights;
  play: QuantizedMlpWeights;
  worldValue?: QuantizedMlpWeights;
}

function createRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pwToElo(pw: number, oppElo = 2000): number {
  const clamped = Math.max(0.125, Math.min(0.875, pw));
  const pAdj = (clamped - 0.12) / 0.76;
  return oppElo + 800 * Math.log10(pAdj / (1 - pAdj));
}

function applyNavigatorEnv(env: BenchEnv): void {
  Object.defineProperty(globalThis, 'navigator', {
    value: {
      userAgent: env === 'worker' ? 'Cloudflare-Workers' : 'Mozilla/5.0',
    },
    configurable: true,
  });
}

function computeCi95(boardScores: number[]): number {
  const n = boardScores.length;
  if (n <= 1) return 0;
  const mean = boardScores.reduce((a, b) => a + b, 0) / n;
  let sq = 0;
  for (let i = 0; i < n; i++) {
    const d = boardScores[i] - mean;
    sq += d * d;
  }
  const variance = sq / (n - 1);
  return 1.96 * Math.sqrt(variance / n);
}

function roundMs(ms: number): number {
  return Math.round(ms * 100) / 100;
}

function loadTressetteCandidate(filePath: string): { q: DecodedMlp; worldValue?: DecodedMlp } {
  const raw = JSON.parse(fs.readFileSync(filePath, 'utf8')) as CandidateFileTressette;
  if (raw.game !== 'tressette' || !raw.q) {
    throw new Error(`Invalid Tressette candidate file: ${filePath}`);
  }
  return {
    q: decodeQuantizedMlp(raw.q),
    worldValue: raw.worldValue ? decodeQuantizedMlp(raw.worldValue) : undefined,
  };
}

function loadBiscaCandidate(filePath: string): BiscaMaestroNets {
  const raw = JSON.parse(fs.readFileSync(filePath, 'utf8')) as CandidateFileBisca;
  if (raw.game !== 'bisca' || !raw.bid || !raw.play) {
    throw new Error(`Invalid Bisca candidate file: ${filePath}`);
  }
  return {
    bid: decodeQuantizedMlp(raw.bid),
    play: decodeQuantizedMlp(raw.play),
    worldValue: raw.worldValue ? decodeQuantizedMlp(raw.worldValue) : undefined,
  };
}

function simulateTressetteOracleFromMidTrick(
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
  exactHeroRemaining: number
): number {
  const n = info.playerCount;
  const heroIdx = info.botIdx;
  let lastTrickWinnerIdx = winningIdx;

  while (true) {
    while (trickLen < n) {
      const hand = hands[turnIdx];
      const remAfter = n - 1 - trickLen;

      if (exactHeroRemaining > 0 && turnIdx === heroIdx && hand.length >= 2) {
        const legal = getFastLegalIndices(hand, leadSuitIdx, trickIndex);
        if (legal.length > 1) {
          let bestVal = Infinity;
          for (let k = 0; k < legal.length; k++) {
            const pos = legal[k];
            const played = hand[pos];
            const cHands = hands.map((h) => [...h]);
            const cThirds = new Int32Array(handThirds);
            cHands[heroIdx].splice(pos, 1);

            let nextLead = leadSuitIdx;
            let nextWinPwr = winningPower;
            let nextWinIdx = winningIdx;
            if (trickLen === 0) {
              nextLead = played.suitIdx;
              nextWinPwr = played.power;
              nextWinIdx = heroIdx;
            } else if (played.suitIdx === leadSuitIdx && played.power > winningPower) {
              nextWinPwr = played.power;
              nextWinIdx = heroIdx;
            }
            const val = simulateTressetteOracleFromMidTrick(
              state,
              info,
              cHands,
              cThirds,
              trickIndex,
              trickLen + 1,
              nextLead,
              nextWinPwr,
              nextWinIdx,
              currentTrickThirds + played.thirds,
              getNextTressettePlayerIndex(n, heroIdx),
              assoBastoniOut && !played.isAssoBastoni,
              exactHeroRemaining - 1
            );
            if (val < bestVal) bestVal = val;
          }
          return bestVal;
        }
      }

      let pickPos: number;
      if (hand.length <= 1) {
        pickPos = 0;
      } else if (hand.length === 2 && remAfter === 0 && turnIdx !== heroIdx) {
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
          remAfter,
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

    handThirds[winningIdx] += currentTrickThirds;
    lastTrickWinnerIdx = winningIdx;
    if (hands[heroIdx].length === 0) break;

    trickIndex++;
    trickLen = 0;
    leadSuitIdx = -1;
    winningPower = -1;
    currentTrickThirds = 0;
    turnIdx = winningIdx;
  }

  return scoreMaestroTerminalHand(state, info, handThirds, lastTrickWinnerIdx);
}

/**
 * STRICTLY OFFLINE DIAGNOSTIC ORACLE (never used in gameplay / src/):
 * Sees true full hands of all players to estimate the theoretical ceiling of Tressette a perdere.
 */
function chooseTressetteOraclePlay(state: TressetteMatchState, heroIdx: number): { id: string } {
  const hero = state.players[heroIdx];
  const ordered = canonicalizeBotHand(hero.hand);
  const legal = getLegalCardsForTressettePlay({
    hand: ordered,
    tableTrick: state.tableTrick,
    trickIndex: state.trickIndex,
  });
  if (legal.length <= 1) return legal[0] ?? hero.hand[0];

  const n = state.players.length;
  const info = buildPublicKnowledge(state, heroIdx);
  const trueHands = state.players.map((p) => canonicalizeBotHand(p.hand).map(toFastCard));
  const baseThirds = new Int32Array(n);
  for (let i = 0; i < n; i++) baseThirds[i] = state.players[i].handThirds;

  const exactDepth = ordered.length <= 3 ? ordered.length - 1 : ordered.length <= 5 ? 1 : 0;

  let baseAssoOut = info.assoBastoniUnseen || info.assoBastoniInMyHand;
  let baseTrickLen = state.tableTrick.length;
  let baseLeadSuit = -1;
  let baseWinPwr = -1;
  let baseWinIdx = -1;
  let baseTrickThirds = 0;
  if (baseTrickLen > 0) {
    const first = toFastCard(state.tableTrick[0].card);
    baseLeadSuit = first.suitIdx;
    baseWinPwr = first.power;
    baseWinIdx = state.players.findIndex((p) => p.id === state.tableTrick[0].playerId);
    baseTrickThirds = first.thirds;
    if (first.isAssoBastoni) baseAssoOut = false;
    for (let k = 1; k < baseTrickLen; k++) {
      const fc = toFastCard(state.tableTrick[k].card);
      baseTrickThirds += fc.thirds;
      if (fc.isAssoBastoni) baseAssoOut = false;
      if (fc.suitIdx === baseLeadSuit && fc.power > baseWinPwr) {
        baseWinPwr = fc.power;
        baseWinIdx = state.players.findIndex((p) => p.id === state.tableTrick[k].playerId);
      }
    }
  }

  let bestCard = legal[0];
  let bestPen = Infinity;
  for (let k = 0; k < legal.length; k++) {
    const fc = toFastCard(legal[k]);
    const hands = trueHands.map((h) => [...h]);
    const thirds = new Int32Array(baseThirds);
    const pos = hands[heroIdx].findIndex((c) => c.deckIdx === fc.deckIdx);
    if (pos !== -1) hands[heroIdx].splice(pos, 1);

    let leadSuit = baseLeadSuit;
    let winPwr = baseWinPwr;
    let winIdx = baseWinIdx;
    if (baseTrickLen === 0) {
      leadSuit = fc.suitIdx;
      winPwr = fc.power;
      winIdx = heroIdx;
    } else if (fc.suitIdx === leadSuit && fc.power > winPwr) {
      winPwr = fc.power;
      winIdx = heroIdx;
    }
    const pen = simulateTressetteOracleFromMidTrick(
      state,
      info,
      hands,
      thirds,
      state.trickIndex,
      baseTrickLen + 1,
      leadSuit,
      winPwr,
      winIdx,
      baseTrickThirds + fc.thirds,
      getNextTressettePlayerIndex(n, heroIdx),
      baseAssoOut && !fc.isAssoBastoni,
      exactDepth
    );
    if (pen < bestPen) {
      bestPen = pen;
      bestCard = legal[k];
    }
  }
  return bestCard;
}

function runTressetteChild(params: {
  mode: BenchMode;
  opponent?: BenchOpponent;
  candidate?: string;
  players: number;
  boardStart: number;
  boardEnd: number;
  seed: number;
  env: BenchEnv;
  tuneJson?: string;
}): ChildResult {
  applyNavigatorEnv(params.env);
  const { mode, players: playerCount, boardStart, boardEnd, seed } = params;
  const opponent: BenchOpponent = params.opponent === 'prevm' ? 'prevm' : 'v3';
  const cand = params.candidate ? loadTressetteCandidate(params.candidate) : undefined;
  const tuneParams = params.tuneJson
    ? (JSON.parse(params.tuneJson) as TressetteMaestroTuneParams)
    : undefined;
  const maestroTune =
    cand || tuneParams
      ? {
          ...(tuneParams ?? {}),
          ...(cand ? { qNet: cand.q } : {}),
          ...(cand?.worldValue ? { worldValueNet: cand.worldValue } : {}),
        }
      : undefined;
  if (mode === 'h2h' && !cand && opponent !== 'prevm') {
    throw new Error('h2h mode requires --candidate=<file>');
  }

  const boardScores: number[] = [];
  let games = 0;
  let firstCount = 0;
  const latencies: number[] = [];

  for (let b = boardStart; b < boardEnd; b++) {
    const dealSeed = seed + b * 104729;

    if (mode === 'vsAvanzato' || mode === 'oracle') {
      let boardPwSum = 0;
      for (let heroSeat = 0; heroSeat < playerCount; heroSeat++) {
        const players = Array.from({ length: playerCount }, (_, idx) => ({
          id: `p${idx + 1}`,
          name: idx === heroSeat ? (mode === 'oracle' ? 'Oracle' : 'Maestro') : `Adv${idx + 1}`,
          isBot: true,
        }));
        let state = createTressetteMatch(
          players,
          { targetScore: 71, botDifficulty: 'difficile', botPersonalities: false },
          createRng(dealSeed)
        );
        let handIdx = 0;
        const aiRng = createRng(dealSeed ^ (heroSeat * 7919 + 13));
        let guard = 400;
        while (guard-- > 0 && state.phase !== 'GAME_OVER') {
          if (state.phase === 'PLAYING') {
            const actorIdx = state.turnIndex;
            const actor = state.players[actorIdx];
            let chosen;
            if (actorIdx === heroSeat) {
              const t0 = performance.now();
              chosen =
                mode === 'oracle'
                  ? chooseTressetteOraclePlay(state, actorIdx)
                  : chooseTressetteMaestroPlay(state, actor.id, aiRng, maestroTune);
              latencies.push(roundMs(performance.now() - t0));
            } else {
              chosen = chooseTressetteBotPlay(state, actor.id, 'difficile', aiRng);
            }
            state = playTressetteCard(state, actor.id, chosen.id);
            if (state.phase === 'TRICK_COMPLETE') state = advanceAfterTressetteTrick(state);
          } else if (state.phase === 'ROUND_SUMMARY') {
            handIdx++;
            state = startNextTressetteHand(state, createRng(dealSeed + handIdx * 1013904223));
          }
        }
        const standings = computeTressetteStandings(state);
        const heroId = `p${heroSeat + 1}`;
        const heroRow = standings.find((r) => r.playerId === heroId)!;
        let pts = 0;
        for (const row of standings) {
          if (row.playerId === heroId) continue;
          if (heroRow.rank < row.rank) pts += 1;
          else if (heroRow.rank === row.rank) pts += 0.5;
        }
        boardPwSum += pts / (playerCount - 1);
        games++;
        if (heroRow.isWinner) firstCount++;
      }
      boardScores.push(boardPwSum / playerCount);
    } else {
      // h2h: alternating A,B,A,B... then swapped B,A,B,A...
      let boardASum = 0;
      for (let swap = 0; swap < 2; swap++) {
        const players = Array.from({ length: playerCount }, (_, idx) => {
          const isA = idx % 2 === swap;
          return { id: `p${idx + 1}`, name: isA ? `A${idx + 1}` : `B${idx + 1}`, isBot: true };
        });
        let state = createTressetteMatch(
          players,
          { targetScore: 71, botDifficulty: 'maestro', botPersonalities: false },
          createRng(dealSeed)
        );
        let handIdx = 0;
        const aiRng = createRng(dealSeed ^ (swap * 7919 + 31));
        let guard = 400;
        while (guard-- > 0 && state.phase !== 'GAME_OVER') {
          if (state.phase === 'PLAYING') {
            const actorIdx = state.turnIndex;
            const actor = state.players[actorIdx];
            const isA = actorIdx % 2 === swap;
            const t0 = performance.now();
            const chosen = isA
              ? chooseTressetteMaestroPlay(state, actor.id, aiRng, maestroTune)
              : opponent === 'prevm'
                ? chooseTressetteMaestroPreVmPlay(state, actor.id, aiRng)
                : chooseTressetteMaestroPlay(state, actor.id, aiRng, undefined);
            if (isA) latencies.push(roundMs(performance.now() - t0));
            state = playTressetteCard(state, actor.id, chosen.id);
            if (state.phase === 'TRICK_COMPLETE') state = advanceAfterTressetteTrick(state);
          } else if (state.phase === 'ROUND_SUMMARY') {
            handIdx++;
            state = startNextTressetteHand(state, createRng(dealSeed + handIdx * 1013904223));
          }
        }
        const standings = computeTressetteStandings(state);
        let aPwSum = 0;
        let aCount = 0;
        for (let idx = 0; idx < playerCount; idx++) {
          if (idx % 2 !== swap) continue;
          aCount++;
          const pid = `p${idx + 1}`;
          const rowA = standings.find((r) => r.playerId === pid)!;
          let pts = 0;
          for (const other of standings) {
            if (other.playerId === pid) continue;
            if (rowA.rank < other.rank) pts += 1;
            else if (rowA.rank === other.rank) pts += 0.5;
          }
          aPwSum += pts / (playerCount - 1);
          if (rowA.isWinner) firstCount++;
        }
        boardASum += aPwSum / Math.max(1, aCount);
        games++;
      }
      boardScores.push(boardASum / 2);
    }
  }

  return { boardScores, games, firstCount, latencies };
}

function runBiscaChild(params: {
  mode: BenchMode;
  opponent?: BenchOpponent;
  candidate?: string;
  players: number;
  boardStart: number;
  boardEnd: number;
  seed: number;
  env: BenchEnv;
  tuneJson?: string;
}): ChildResult {
  applyNavigatorEnv(params.env);
  const { mode, players: playerCount, boardStart, boardEnd, seed } = params;
  const opponent: BenchOpponent = params.opponent === 'prevm' ? 'prevm' : 'v3';
  const baseCand = params.candidate ? loadBiscaCandidate(params.candidate) : undefined;
  const tuneParams = params.tuneJson
    ? (JSON.parse(params.tuneJson) as BiscaMaestroTuneParams)
    : undefined;
  const candNets: BiscaMaestroNets | undefined =
    baseCand || tuneParams
      ? { ...(baseCand ?? {}), ...(tuneParams ? { tune: tuneParams } : {}) }
      : undefined;
  if (mode === 'h2h' && !baseCand && opponent !== 'prevm') {
    throw new Error('h2h mode requires --candidate=<file>');
  }

  const boardScores: number[] = [];
  let games = 0;
  let firstCount = 0;
  const latencies: number[] = [];

  for (let b = boardStart; b < boardEnd; b++) {
    const dealSeed = seed + b * 104729;

    if (mode === 'vsAvanzato') {
      let boardPwSum = 0;
      for (let heroSeat = 0; heroSeat < playerCount; heroSeat++) {
        const players = Array.from({ length: playerCount }, (_, idx) => ({
          id: `p${idx + 1}`,
          name: idx === heroSeat ? 'Maestro' : `Adv${idx + 1}`,
          isBot: true,
        }));
        let state: BiscaMatchState = createMatch(
          players,
          {
            ...DEFAULT_BISCA_RULES,
            initialCards: 5,
            initialLives: 3,
            botDifficulty: 'difficile',
            botPersonalities: false,
          },
          createRng(dealSeed)
        );
        let roundIdx = 0;
        const aiRng = createRng(dealSeed ^ (heroSeat * 7919 + 19));
        let guard = 600;
        while (guard-- > 0 && state.phase !== 'GAME_OVER') {
          if (state.phase === 'BIDDING') {
            const pIdx = state.turnIndex;
            const p = state.players[pIdx];
            let bid: number;
            if (pIdx === heroSeat) {
              const t0 = performance.now();
              bid = chooseBiscaMaestroDeclaration(state, p.id, aiRng, candNets);
              latencies.push(roundMs(performance.now() - t0));
            } else {
              bid = chooseSmartBotDeclaration(state, p.id, aiRng);
            }
            state = submitDeclaration(state, p.id, bid);
          } else if (state.phase === 'PLAYING') {
            const pIdx = state.turnIndex;
            const p = state.players[pIdx];
            let play;
            if (pIdx === heroSeat) {
              const t0 = performance.now();
              play = chooseBiscaMaestroPlay(state, p.id, candNets, aiRng);
              latencies.push(roundMs(performance.now() - t0));
            } else {
              play = chooseSmartBotPlay(state, p.id);
            }
            state = playCard(state, p.id, play.cardId, play.aceChoice);
            if (state.phase === 'TRICK_COMPLETE') state = advanceAfterTrick(state);
          } else if (state.phase === 'ROUND_SUMMARY') {
            roundIdx++;
            state = startNextRound(state, createRng(dealSeed + roundIdx * 1013904223));
          }
        }
        const standings = computeMatchStandings(state);
        const heroId = `p${heroSeat + 1}`;
        const heroRow = standings.find((r) => r.playerId === heroId)!;
        let pts = 0;
        for (const row of standings) {
          if (row.playerId === heroId) continue;
          if (heroRow.rank < row.rank) pts += 1;
          else if (heroRow.rank === row.rank) pts += 0.5;
        }
        boardPwSum += pts / (playerCount - 1);
        games++;
        if (heroRow.rank === 1) firstCount++;
      }
      boardScores.push(boardPwSum / playerCount);
    } else {
      let boardASum = 0;
      for (let swap = 0; swap < 2; swap++) {
        const players = Array.from({ length: playerCount }, (_, idx) => {
          const isA = idx % 2 === swap;
          return { id: `p${idx + 1}`, name: isA ? `A${idx + 1}` : `B${idx + 1}`, isBot: true };
        });
        let state: BiscaMatchState = createMatch(
          players,
          {
            ...DEFAULT_BISCA_RULES,
            initialCards: 5,
            initialLives: 3,
            botDifficulty: 'maestro',
            botPersonalities: false,
          },
          createRng(dealSeed)
        );
        let roundIdx = 0;
        const aiRng = createRng(dealSeed ^ (swap * 7919 + 37));
        let guard = 600;
        while (guard-- > 0 && state.phase !== 'GAME_OVER') {
          if (state.phase === 'BIDDING') {
            const pIdx = state.turnIndex;
            const p = state.players[pIdx];
            const isA = pIdx % 2 === swap;
            const t0 = performance.now();
            const bid = isA
              ? chooseBiscaMaestroDeclaration(state, p.id, aiRng, candNets)
              : opponent === 'prevm'
                ? chooseBiscaMaestroPreVmDeclaration(state, p.id, aiRng)
                : chooseBiscaMaestroDeclaration(state, p.id, aiRng, undefined);
            if (isA) latencies.push(roundMs(performance.now() - t0));
            state = submitDeclaration(state, p.id, bid);
          } else if (state.phase === 'PLAYING') {
            const pIdx = state.turnIndex;
            const p = state.players[pIdx];
            const isA = pIdx % 2 === swap;
            const t0 = performance.now();
            const play = isA
              ? chooseBiscaMaestroPlay(state, p.id, candNets, aiRng)
              : opponent === 'prevm'
                ? chooseBiscaMaestroPreVmPlay(state, p.id)
                : chooseBiscaMaestroPlay(state, p.id, undefined, aiRng);
            if (isA) latencies.push(roundMs(performance.now() - t0));
            state = playCard(state, p.id, play.cardId, play.aceChoice);
            if (state.phase === 'TRICK_COMPLETE') state = advanceAfterTrick(state);
          } else if (state.phase === 'ROUND_SUMMARY') {
            roundIdx++;
            state = startNextRound(state, createRng(dealSeed + roundIdx * 1013904223));
          }
        }
        const standings = computeMatchStandings(state);
        let aPwSum = 0;
        let aCount = 0;
        for (let idx = 0; idx < playerCount; idx++) {
          if (idx % 2 !== swap) continue;
          aCount++;
          const pid = `p${idx + 1}`;
          const rowA = standings.find((r) => r.playerId === pid)!;
          let pts = 0;
          for (const other of standings) {
            if (other.playerId === pid) continue;
            if (rowA.rank < other.rank) pts += 1;
            else if (rowA.rank === other.rank) pts += 0.5;
          }
          aPwSum += pts / (playerCount - 1);
          if (rowA.rank === 1) firstCount++;
        }
        boardASum += aPwSum / Math.max(1, aCount);
        games++;
      }
      boardScores.push(boardASum / 2);
    }
  }

  return { boardScores, games, firstCount, latencies };
}

function spawnBenchChild(args: string[]): Promise<ChildResult> {
  return new Promise((resolve, reject) => {
    const tsxCli = path.resolve('node_modules/tsx/dist/cli.mjs');
    const scriptPath = path.resolve('scripts/benchMaestro.ts');
    const child = spawn(process.execPath, [tsxCli, scriptPath, ...args], {
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    let stdout = '';
    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString('utf8');
    });
    child.on('exit', (code) => {
      if (code !== 0) {
        reject(new Error(`benchMaestro child exited with code ${code}`));
        return;
      }
      const lines = stdout.split(/\r?\n/);
      for (let i = lines.length - 1; i >= 0; i--) {
        if (lines[i].startsWith('@@RESULT ')) {
          resolve(JSON.parse(lines[i].slice('@@RESULT '.length)) as ChildResult);
          return;
        }
      }
      reject(new Error('benchMaestro child did not emit @@RESULT line'));
    });
    child.on('error', reject);
  });
}

export async function runBenchmark(opts: BenchOptions): Promise<BenchResult> {
  const numChunks = Math.max(1, Math.min(opts.boards, Math.max(1, opts.workers)));
  const chunkSize = Math.ceil(opts.boards / numChunks);
  const tasks: (() => Promise<ChildResult>)[] = [];

  for (let start = 0; start < opts.boards; start += chunkSize) {
    const end = Math.min(opts.boards, start + chunkSize);
    const childArgs = [
      '--child',
      `--game=${opts.game}`,
      `--mode=${opts.mode}`,
      `--players=${opts.players}`,
      `--boardStart=${start}`,
      `--boardEnd=${end}`,
      `--seed=${opts.seed}`,
      `--env=${opts.env}`,
    ];
    if (opts.opponent === 'prevm') childArgs.push('--opponent=prevm');
    if (opts.candidate) childArgs.push(`--candidate=${opts.candidate}`);
    if (opts.tune) childArgs.push(`--tuneJson=${JSON.stringify(opts.tune)}`);
    tasks.push(() => spawnBenchChild(childArgs));
  }

  const chunkResults = await runPool(tasks, opts.workers);
  const allBoardScores: number[] = [];
  const allLatencies: number[] = [];
  let games = 0;
  let firstCount = 0;
  for (const r of chunkResults) {
    for (const bs of r.boardScores) allBoardScores.push(bs);
    for (const lat of r.latencies) allLatencies.push(lat);
    games += r.games;
    firstCount += r.firstCount;
  }

  allLatencies.sort((a, b) => a - b);
  const avgLat = allLatencies.reduce((a, b) => a + b, 0) / Math.max(1, allLatencies.length);
  const p95Lat = allLatencies[Math.floor(allLatencies.length * 0.95)] ?? 0;
  const maxLat = allLatencies[allLatencies.length - 1] ?? 0;

  const score = allBoardScores.reduce((a, b) => a + b, 0) / Math.max(1, allBoardScores.length);
  const ci95 = computeCi95(allBoardScores);
  const firstPct =
    opts.mode === 'vsAvanzato' || opts.mode === 'oracle'
      ? (firstCount / Math.max(1, games)) * 100
      : (firstCount / Math.max(1, games * (opts.players / 2))) * 100;

  const result: BenchResult = {
    game: opts.game,
    mode: opts.mode,
    ...(opts.opponent === 'prevm' ? { opponent: 'prevm' as BenchOpponent } : {}),
    ...(opts.candidate ? { candidate: opts.candidate } : {}),
    players: opts.players,
    boards: opts.boards,
    games,
    score: Number(score.toFixed(5)),
    ci95: Number(ci95.toFixed(5)),
    ...(opts.mode === 'vsAvanzato' || opts.mode === 'oracle'
      ? { elo: Math.round(pwToElo(score, 2000)) }
      : {}),
    firstPct: Number(firstPct.toFixed(2)),
    latency: {
      avg: roundMs(avgLat),
      p95: roundMs(p95Lat),
      max: roundMs(maxLat),
    },
  };
  return result;
}

function isMainModule(): boolean {
  const invoked = process.argv[1] ? path.resolve(process.argv[1]) : '';
  return invoked.endsWith('benchMaestro.ts') || invoked.endsWith('benchMaestro.js');
}

if (isMainModule()) {
  const args = parseArgs(process.argv.slice(2));
  if (args.child === 'true') {
    const game = args.game as BenchGame;
    const mode = args.mode as BenchMode;
    const params = {
      mode,
      opponent: (args.opponent === 'prevm' ? 'prevm' : 'v3') as BenchOpponent,
      candidate: args.candidate,
      players: Number(args.players ?? '4'),
      boardStart: Number(args.boardStart ?? '0'),
      boardEnd: Number(args.boardEnd ?? '1'),
      seed: Number(args.seed ?? '90000'),
      env: (args.env === 'browser' ? 'browser' : 'worker') as BenchEnv,
      tuneJson: args.tuneJson,
    };
    const res = game === 'bisca' ? runBiscaChild(params) : runTressetteChild(params);
    process.stdout.write(`@@RESULT ${JSON.stringify(res)}\n`);
  } else {
    const game = (args.game ?? 'tressette') as BenchGame;
    const mode = (args.mode ?? 'vsAvanzato') as BenchMode;
    const opts: BenchOptions = {
      game,
      mode,
      opponent: (args.opponent === 'prevm' ? 'prevm' : 'v3') as BenchOpponent,
      candidate: args.candidate ? path.resolve(args.candidate) : undefined,
      players: Number(args.players ?? '4'),
      boards: Number(args.boards ?? '50'),
      seed: Number(args.seed ?? (game === 'bisca' ? '95000' : '90000')),
      env: (args.env === 'browser' ? 'browser' : 'worker') as BenchEnv,
      workers: Math.max(1, Number(args.workers ?? defaultWorkers())),
      tune: args.tuneJson ? (JSON.parse(args.tuneJson) as Record<string, unknown>) : undefined,
    };
    runBenchmark(opts)
      .then((res) => {
        const json = JSON.stringify(res, null, 2);
        if (args.json) {
          atomicWriteFile(path.resolve(args.json), json);
        }
        console.log(json);
      })
      .catch((err) => {
        console.error(err);
        process.exit(1);
      });
  }
}
