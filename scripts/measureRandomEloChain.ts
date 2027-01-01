import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import {
  advanceAfterTrick,
  computeMatchStandings,
  createMatch,
  DEFAULT_BISCA_RULES,
  getCardsForRound,
  getForbiddenDeclaration,
  isAceOfDenari,
  playCard,
  startNextRound,
  submitDeclaration,
  type AceDenariChoice,
  type BiscaMatchState,
  type BotDifficulty,
} from '../src/games/bisca/biscaEngine';
import {
  chooseSmartBotDeclaration,
  chooseSmartBotPlay,
} from '../src/games/bisca/biscaAi';
import {
  chooseBiscaMaestroDeclaration,
  chooseBiscaMaestroPlay,
} from '../src/games/bisca/biscaMaestroAi';
import {
  advanceAfterTressetteTrick,
  computeTressetteStandings,
  createTressetteMatch,
  getLegalCardsForTressettePlay,
  playTressetteCard,
  startNextTressetteHand,
} from '../src/games/tressette/tressetteEngine';
import { chooseTressetteBotPlay } from '../src/games/tressette/tressetteAi';
import { chooseTressetteMaestroPlay } from '../src/games/tressette/tressetteMaestroAi';
import {
  advanceAfterBriscolaTrick,
  BRISCOLA_MIN_BID,
  BRISCOLA_PLAYER_COUNT,
  callBriscolaCard,
  canPassBriscolaAuction,
  computeBriscolaStandings,
  createBriscolaMatch,
  DEFAULT_BRISCOLA_RULES,
  getBriscolaAuctionBidBounds,
  getCallableBriscolaCards,
  passBriscolaAuction,
  playBriscolaCard,
  revealBriscolaPartner,
  startNextBriscolaHand,
  submitBriscolaBid,
  type BriscolaMatchState,
} from '../src/games/briscola/briscolaEngine';
import {
  chooseBriscolaBotAuctionAction,
  chooseBriscolaBotCalledCard,
  chooseBriscolaBotPlay,
  shouldBriscolaBotRevealPartner,
} from '../src/games/briscola/briscolaAi';
import {
  chooseBriscolaMaestroAuctionAction,
  chooseBriscolaMaestroCalledCard,
  chooseBriscolaMaestroPlay,
  shouldBriscolaMaestroRevealPartner,
} from '../src/games/briscola/briscolaMaestroAi';
import { ELO_LOGISTIC_SCALE, ELO_VARIANCE_FLOOR } from '../src/games/elo';
import type { GameType } from '../src/games/gameTypes';
import { getBotDifficultyElo } from '../src/services/accountProtocol';
import {
  atomicWriteFile,
  defaultWorkers,
  parseArgs,
  runPool,
  saveJsonAtomic,
} from './lib/trainRuntime';

type GameKind = 'bisca' | 'tressette' | 'briscola';
type ChainTier = 'random' | BotDifficulty;
type ProfileKind = 'smoke' | 'quick' | 'full';
type EnvKind = 'worker' | 'client';

interface ProfileCounts {
  pVsR: number;
  iVsP: number;
  aVsI: number;
  mVsA: number;
  crossAP: number;
  crossMI: number;
}

const PROFILE_COUNTS: Readonly<Record<ProfileKind, ProfileCounts>> = {
  smoke: { pVsR: 4, iVsP: 4, aVsI: 4, mVsA: 2, crossAP: 0, crossMI: 0 },
  quick: { pVsR: 40, iVsP: 40, aVsI: 30, mVsA: 20, crossAP: 0, crossMI: 0 },
  full: { pVsR: 80, iVsP: 80, aVsI: 60, mVsA: 40, crossAP: 40, crossMI: 20 },
};

const GAME_TO_GAME_TYPE: Readonly<Record<GameKind, GameType>> = {
  bisca: 'bisca',
  tressette: 'tressette_perdere',
  briscola: 'briscola_chiamata',
};

const GAME_LABEL: Readonly<Record<GameKind, string>> = {
  bisca: 'Bisca',
  tressette: 'Tressette a perdere',
  briscola: 'Briscola a 5',
};

const TIER_LABEL: Readonly<Record<ChainTier, string>> = {
  random: 'Random (legale)',
  principiante: 'Principiante',
  intermedio: 'Intermedio',
  difficile: 'Avanzato',
  maestro: 'Maestro',
};

const CHAIN_ORDER: readonly ChainTier[] = [
  'random',
  'principiante',
  'intermedio',
  'difficile',
  'maestro',
];

const SCRIPT_REL = 'scripts/measureRandomEloChain.ts';

interface ChildResult {
  boardScores: number[];
  games: number;
  firstSum: number;
}

interface ScaleDelta {
  delta: number;
  ci95: number;
  clamped?: boolean;
}

interface LinkSummary {
  id: string;
  label: string;
  heroTier: ChainTier;
  oppTier: ChainTier;
  players: number;
  boards: number;
  games: number;
  pw: number;
  ci95: number;
  firstPct: number;
  elapsedMs: number;
  fide400: ScaleDelta;
  scale800: ScaleDelta;
  biscaHub: ScaleDelta;
}

interface ChainRatingRow {
  tier: ChainTier;
  label: string;
  fide400: number;
  fide400Ci95: number;
  scale800: number;
  scale800Ci95: number;
  biscaHubFromRandom: number;
  biscaHubFromRandomCi95: number;
  biscaHubAnchored2000: number;
  currentStaticElo: number | null;
  anyBhFloorClamped: boolean;
}

interface CrossCheckSummary {
  label: string;
  directLink: LinkSummary;
  chainFide400: number;
  transitivityErrorFide400: number;
  chainScale800: number;
  transitivityErrorScale800: number;
}

interface GameReport {
  game: GameKind;
  gameType: GameType;
  label: string;
  players: number;
  links: LinkSummary[];
  chain: ChainRatingRow[];
  crossChecks: CrossCheckSummary[];
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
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

function setWorkerNavigator(): void {
  Object.defineProperty(globalThis, 'navigator', {
    value: { userAgent: 'Cloudflare-Workers' },
    configurable: true,
  });
}

function computeCi95(boardScores: readonly number[]): number {
  const n = boardScores.length;
  if (n <= 1) return 0;
  let mean = 0;
  for (let i = 0; i < n; i++) mean += boardScores[i];
  mean /= n;
  let sq = 0;
  for (let i = 0; i < n; i++) {
    const d = boardScores[i] - mean;
    sq += d * d;
  }
  return 1.96 * Math.sqrt(sq / (n - 1) / n);
}

function deltaPureLogistic(p: number, scale: number): number {
  return scale * Math.log10(p / (1 - p));
}

function deltaBiscaHubLogistic(p: number): number {
  const pMin = ELO_VARIANCE_FLOOR + 0.005;
  const pMax = 1 - pMin;
  const span = 1 - 2 * ELO_VARIANCE_FLOOR;
  const clamped = clamp(p, pMin, pMax);
  const pAdj = (clamped - ELO_VARIANCE_FLOOR) / span;
  return ELO_LOGISTIC_SCALE * Math.log10(pAdj / (1 - pAdj));
}

function computeScaleDelta(
  pw: number,
  ci95: number,
  eps: number,
  kind: 'fide400' | 'scale800' | 'biscaHub'
): ScaleDelta {
  if (kind === 'biscaHub') {
    const pMin = ELO_VARIANCE_FLOOR + 0.005;
    const pMax = 1 - pMin;
    const clamped = pw <= pMin || pw >= pMax;
    const d = deltaBiscaHubLogistic(pw);
    const lo = deltaBiscaHubLogistic(pw - ci95);
    const hi = deltaBiscaHubLogistic(pw + ci95);
    return {
      delta: d,
      ci95: Math.max(Math.abs(hi - d), Math.abs(d - lo)),
      clamped,
    };
  }
  const scale = kind === 'fide400' ? 400 : ELO_LOGISTIC_SCALE;
  const pSafe = clamp(pw, eps, 1 - eps);
  const pLo = clamp(pw - ci95, eps, 1 - eps);
  const pHi = clamp(pw + ci95, eps, 1 - eps);
  const d = deltaPureLogistic(pSafe, scale);
  const lo = deltaPureLogistic(pLo, scale);
  const hi = deltaPureLogistic(pHi, scale);
  return {
    delta: d,
    ci95: Math.max(Math.abs(hi - d), Math.abs(d - lo)),
    clamped: pw <= eps || pw >= 1 - eps,
  };
}

function pickRandomBiscaDeclaration(
  state: BiscaMatchState,
  rng: () => number
): number {
  const cardsCount = getCardsForRound(state.roundIndex, state.roundSequence);
  const forbidden = getForbiddenDeclaration(state, state.turnIndex);
  const legal: number[] = [];
  for (let b = 0; b <= cardsCount; b++) {
    if (forbidden !== null && b === forbidden) continue;
    legal.push(b);
  }
  return legal[Math.floor(rng() * legal.length)];
}

function pickRandomBiscaPlay(
  hand: BiscaMatchState['players'][number]['hand'],
  rng: () => number
): { cardId: string; aceChoice?: AceDenariChoice } {
  const legal: { cardId: string; aceChoice?: AceDenariChoice }[] = [];
  for (let i = 0; i < hand.length; i++) {
    const c = hand[i];
    if (isAceOfDenari(c)) {
      legal.push({ cardId: c.id, aceChoice: 'max' });
      legal.push({ cardId: c.id, aceChoice: 'min' });
    } else {
      legal.push({ cardId: c.id });
    }
  }
  return legal[Math.floor(rng() * legal.length)];
}

function runBiscaShard(params: {
  heroTier: ChainTier;
  oppTier: ChainTier;
  boardStart: number;
  boardEnd: number;
  seed: number;
  botPersonalities: boolean;
}): ChildResult {
  const { heroTier, oppTier, boardStart, boardEnd, seed, botPersonalities } = params;
  const playerCount = 4;
  const boardScores: number[] = [];
  let games = 0;
  let firstSum = 0;

  for (let b = boardStart; b < boardEnd; b++) {
    const dealSeed = seed + b * 104729;
    let boardPwSum = 0;

    for (let heroSeat = 0; heroSeat < playerCount; heroSeat++) {
      const heroId = `p${heroSeat + 1}`;
      const players = Array.from({ length: playerCount }, (_, idx) => ({
        id: `p${idx + 1}`,
        name: idx === heroSeat ? 'Hero' : `Opp${idx + 1}`,
        isBot: true,
      }));
      const baseOppDiff: BotDifficulty = oppTier === 'random' ? 'intermedio' : oppTier;
      let state: BiscaMatchState = createMatch(
        players,
        {
          ...DEFAULT_BISCA_RULES,
          initialCards: 5,
          initialLives: 3,
          botDifficulty: baseOppDiff,
          botPersonalities: false,
        },
        createRng(dealSeed)
      );

      let roundIdx = 0;
      const aiRng = createRng(dealSeed ^ (heroSeat * 7919 + 29));
      let guard = 1200;

      while (guard-- > 0 && state.phase !== 'GAME_OVER') {
        if (state.phase === 'BIDDING') {
          const pIdx = state.turnIndex;
          const p = state.players[pIdx];
          const isHero = pIdx === heroSeat;
          const actorTier = isHero ? heroTier : oppTier;
          let bid: number;
          if (actorTier === 'random') {
            bid = pickRandomBiscaDeclaration(state, aiRng);
          } else {
            const viewState: BiscaMatchState = {
              ...state,
              rules: {
                ...state.rules,
                botDifficulty: actorTier,
                botPersonalities: isHero ? botPersonalities : false,
              },
            };
            bid =
              actorTier === 'maestro'
                ? chooseBiscaMaestroDeclaration(viewState, p.id, aiRng)
                : chooseSmartBotDeclaration(viewState, p.id, aiRng);
          }
          state = submitDeclaration(state, p.id, bid);
        } else if (state.phase === 'PLAYING') {
          const pIdx = state.turnIndex;
          const p = state.players[pIdx];
          const isHero = pIdx === heroSeat;
          const actorTier = isHero ? heroTier : oppTier;
          let play: { cardId: string; aceChoice?: AceDenariChoice };
          if (actorTier === 'random') {
            play = pickRandomBiscaPlay(p.hand, aiRng);
          } else {
            const viewState: BiscaMatchState = {
              ...state,
              rules: {
                ...state.rules,
                botDifficulty: actorTier,
                botPersonalities: isHero ? botPersonalities : false,
              },
            };
            play =
              actorTier === 'maestro'
                ? chooseBiscaMaestroPlay(viewState, p.id, undefined, aiRng)
                : chooseSmartBotPlay(viewState, p.id);
          }
          state = playCard(state, p.id, play.cardId, play.aceChoice);
          if (state.phase === 'TRICK_COMPLETE') {
            state = advanceAfterTrick(state);
          }
        } else if (state.phase === 'ROUND_SUMMARY') {
          roundIdx++;
          state = startNextRound(state, createRng(dealSeed + roundIdx * 1013904223));
        }
      }

      if (state.phase !== 'GAME_OVER') {
        throw new Error(`Bisca match exceeded guard limit on board ${b}, seat ${heroSeat}`);
      }

      const standings = computeMatchStandings(state);
      const heroRow = standings.find((r) => r.playerId === heroId)!;
      let pts = 0;
      let rank1Count = 0;
      for (const row of standings) {
        if (row.rank === 1) rank1Count++;
        if (row.playerId === heroId) continue;
        if (heroRow.rank < row.rank) pts += 1;
        else if (heroRow.rank === row.rank) pts += 0.5;
      }
      boardPwSum += pts / (playerCount - 1);
      games++;
      if (heroRow.rank === 1) {
        firstSum += 1 / Math.max(1, rank1Count);
      }
    }

    boardScores.push(boardPwSum / playerCount);
  }

  return { boardScores, games, firstSum };
}

function runTressetteShard(params: {
  heroTier: ChainTier;
  oppTier: ChainTier;
  boardStart: number;
  boardEnd: number;
  seed: number;
  botPersonalities: boolean;
}): ChildResult {
  const { heroTier, oppTier, boardStart, boardEnd, seed, botPersonalities } = params;
  const playerCount = 4;
  const boardScores: number[] = [];
  let games = 0;
  let firstSum = 0;

  for (let b = boardStart; b < boardEnd; b++) {
    const dealSeed = seed + b * 104729;
    let boardPwSum = 0;

    for (let heroSeat = 0; heroSeat < playerCount; heroSeat++) {
      const heroId = `p${heroSeat + 1}`;
      const players = Array.from({ length: playerCount }, (_, idx) => ({
        id: `p${idx + 1}`,
        name: idx === heroSeat ? 'Hero' : `Opp${idx + 1}`,
        isBot: true,
      }));
      const baseOppDiff: BotDifficulty = oppTier === 'random' ? 'intermedio' : oppTier;
      let state = createTressetteMatch(
        players,
        {
          targetScore: 71,
          leggeIvanEnabled: false,
          botDifficulty: baseOppDiff,
          botPersonalities: false,
        },
        createRng(dealSeed)
      );

      let handIdx = 0;
      const aiRng = createRng(dealSeed ^ (heroSeat * 7919 + 41));
      let guard = 3000;

      while (guard-- > 0 && state.phase !== 'GAME_OVER') {
        if (state.phase === 'PLAYING') {
          const pIdx = state.turnIndex;
          const p = state.players[pIdx];
          const isHero = pIdx === heroSeat;
          const actorTier = isHero ? heroTier : oppTier;
          let cardId: string;
          if (actorTier === 'random') {
            const legal = getLegalCardsForTressettePlay({
              hand: p.hand,
              tableTrick: state.tableTrick,
              trickIndex: state.trickIndex,
            });
            cardId = legal[Math.floor(aiRng() * legal.length)].id;
          } else {
            const viewState = {
              ...state,
              rules: {
                ...state.rules,
                botDifficulty: actorTier,
                botPersonalities: isHero ? botPersonalities : false,
              },
            };
            const chosen =
              actorTier === 'maestro'
                ? chooseTressetteMaestroPlay(viewState, p.id, aiRng)
                : chooseTressetteBotPlay(viewState, p.id, actorTier, aiRng);
            cardId = chosen.id;
          }
          state = playTressetteCard(state, p.id, cardId);
          if (state.phase === 'TRICK_COMPLETE') {
            state = advanceAfterTressetteTrick(state);
          }
        } else if (state.phase === 'ROUND_SUMMARY') {
          handIdx++;
          state = startNextTressetteHand(state, createRng(dealSeed + handIdx * 1013904223));
        }
      }

      if (state.phase !== 'GAME_OVER') {
        throw new Error(`Tressette match exceeded guard limit on board ${b}, seat ${heroSeat}`);
      }

      const standings = computeTressetteStandings(state);
      const heroRow = standings.find((r) => r.playerId === heroId)!;
      let pts = 0;
      let winnersCount = 0;
      for (const row of standings) {
        if (row.isWinner) winnersCount++;
        if (row.playerId === heroId) continue;
        if (heroRow.rank < row.rank) pts += 1;
        else if (heroRow.rank === row.rank) pts += 0.5;
      }
      boardPwSum += pts / (playerCount - 1);
      games++;
      if (heroRow.isWinner) {
        firstSum += 1 / Math.max(1, winnersCount);
      }
    }

    boardScores.push(boardPwSum / playerCount);
  }

  return { boardScores, games, firstSum };
}

function pickRandomBriscolaAuctionAction(
  state: BriscolaMatchState,
  actorId: string,
  rng: () => number
): { type: 'bid'; amount: number } | { type: 'pass' } {
  const canPass = canPassBriscolaAuction(state, actorId);
  const bounds = getBriscolaAuctionBidBounds(state.auction);
  if (!canPass) {
    return { type: 'bid', amount: BRISCOLA_MIN_BID };
  }
  if (!bounds) {
    return { type: 'pass' };
  }
  return rng() < 0.5 ? { type: 'pass' } : { type: 'bid', amount: bounds.minBid };
}

function runBriscolaShard(params: {
  heroTier: ChainTier;
  oppTier: ChainTier;
  boardStart: number;
  boardEnd: number;
  seed: number;
  botPersonalities: boolean;
}): ChildResult {
  const { heroTier, oppTier, boardStart, boardEnd, seed, botPersonalities } = params;
  const playerCount = BRISCOLA_PLAYER_COUNT;
  const boardScores: number[] = [];
  let games = 0;
  let firstSum = 0;

  for (let b = boardStart; b < boardEnd; b++) {
    const dealSeed = seed + b * 104729;
    let boardPwSum = 0;

    for (let heroSeat = 0; heroSeat < playerCount; heroSeat++) {
      const heroId = `p${heroSeat}`;
      const players = Array.from({ length: playerCount }, (_, idx) => ({
        id: `p${idx}`,
        name: idx === heroSeat ? 'Hero' : `Opp${idx}`,
        isBot: true,
      }));
      const baseOppDiff: BotDifficulty = oppTier === 'random' ? 'intermedio' : oppTier;
      let state: BriscolaMatchState = createBriscolaMatch(
        players,
        {
          ...DEFAULT_BRISCOLA_RULES,
          targetScore: 4,
          allowSelfCall: true,
          botDifficulty: baseOppDiff,
          botPersonalities: false,
        },
        createRng(dealSeed)
      );

      let handIdx = 0;
      const aiRng = createRng(dealSeed ^ (heroSeat * 7919 + 53));
      let guard = 3000;

      while (guard-- > 0 && state.phase !== 'GAME_OVER') {
        if (state.phase === 'AUCTION') {
          const pIdx = state.turnIndex;
          const actorId = state.players[pIdx].id;
          const isHero = pIdx === heroSeat;
          const actorTier = isHero ? heroTier : oppTier;
          let act: { type: 'bid'; amount: number } | { type: 'pass' };
          if (actorTier === 'random') {
            act = pickRandomBriscolaAuctionAction(state, actorId, aiRng);
          } else {
            const viewState: BriscolaMatchState = {
              ...state,
              rules: {
                ...state.rules,
                botDifficulty: actorTier,
                botPersonalities: isHero ? botPersonalities : false,
              },
            };
            act =
              actorTier === 'maestro'
                ? chooseBriscolaMaestroAuctionAction(viewState, actorId, aiRng)
                : chooseBriscolaBotAuctionAction(viewState, actorId, actorTier, aiRng);
          }
          state =
            act.type === 'bid'
              ? submitBriscolaBid(state, actorId, act.amount)
              : passBriscolaAuction(state, actorId);
        } else if (state.phase === 'CALL_CARD') {
          const pIdx = state.turnIndex;
          const actorId = state.players[pIdx].id;
          const isHero = pIdx === heroSeat;
          const actorTier = isHero ? heroTier : oppTier;
          let cardId: string;
          if (actorTier === 'random') {
            const callable = getCallableBriscolaCards(state, actorId);
            cardId = callable[Math.floor(aiRng() * callable.length)].id;
          } else {
            const viewState: BriscolaMatchState = {
              ...state,
              rules: {
                ...state.rules,
                botDifficulty: actorTier,
                botPersonalities: isHero ? botPersonalities : false,
              },
            };
            cardId =
              actorTier === 'maestro'
                ? chooseBriscolaMaestroCalledCard(viewState, actorId, aiRng)
                : chooseBriscolaBotCalledCard(viewState, actorId, actorTier, aiRng);
          }
          state = callBriscolaCard(state, actorId, cardId);
        } else if (state.phase === 'PLAYING') {
          for (let i = 0; i < playerCount; i++) {
            const isHero = i === heroSeat;
            const actorTier = isHero ? heroTier : oppTier;
            if (actorTier === 'random') continue;
            const pid = state.players[i].id;
            const viewState: BriscolaMatchState = {
              ...state,
              rules: {
                ...state.rules,
                botDifficulty: actorTier,
                botPersonalities: isHero ? botPersonalities : false,
              },
            };
            const doRev =
              actorTier === 'maestro'
                ? shouldBriscolaMaestroRevealPartner(viewState, pid, aiRng)
                : shouldBriscolaBotRevealPartner(viewState, pid, actorTier, aiRng);
            if (doRev) {
              state = revealBriscolaPartner(state, pid);
              break;
            }
          }

          const pIdx = state.turnIndex;
          const actor = state.players[pIdx];
          const isHero = pIdx === heroSeat;
          const actorTier = isHero ? heroTier : oppTier;
          let cardId: string;
          if (actorTier === 'random') {
            cardId = actor.hand[Math.floor(aiRng() * actor.hand.length)].id;
          } else {
            const viewState: BriscolaMatchState = {
              ...state,
              rules: {
                ...state.rules,
                botDifficulty: actorTier,
                botPersonalities: isHero ? botPersonalities : false,
              },
            };
            const card =
              actorTier === 'maestro'
                ? chooseBriscolaMaestroPlay(viewState, actor.id, aiRng)
                : chooseBriscolaBotPlay(viewState, actor.id, actorTier, aiRng);
            cardId = card.id;
          }
          state = playBriscolaCard(state, actor.id, cardId);
        } else if (state.phase === 'TRICK_COMPLETE') {
          state = advanceAfterBriscolaTrick(state);
        } else if (state.phase === 'ROUND_SUMMARY') {
          handIdx++;
          state = startNextBriscolaHand(state, createRng(dealSeed + handIdx * 1013904223));
        }
      }

      if (state.phase !== 'GAME_OVER') {
        throw new Error(`Briscola match exceeded guard limit on board ${b}, seat ${heroSeat}`);
      }

      const standings = computeBriscolaStandings(state);
      const heroRow = standings.find((r) => r.playerId === heroId)!;
      let pts = 0;
      for (const row of standings) {
        if (row.playerId === heroId) continue;
        if (heroRow.score > row.score) pts += 1;
        else if (heroRow.score === row.score) pts += 0.5;
      }
      boardPwSum += pts / (playerCount - 1);
      games++;
      if (heroRow.isWinner) {
        firstSum += 1 / Math.max(1, state.winnerIds.length);
      }
    }

    boardScores.push(boardPwSum / playerCount);
  }

  return { boardScores, games, firstSum };
}

function runChildMain(args: Record<string, string>): void {
  const game = args.game as GameKind;
  const env = (args.env ?? 'worker') as EnvKind;
  if (env === 'worker') {
    setWorkerNavigator();
  }
  const params = {
    heroTier: args.heroTier as ChainTier,
    oppTier: args.oppTier as ChainTier,
    boardStart: Number(args.boardStart ?? 0),
    boardEnd: Number(args.boardEnd ?? 1),
    seed: Number(args.seed ?? 90210),
    botPersonalities: args.botPersonalities === 'true',
  };

  let res: ChildResult;
  if (game === 'bisca') res = runBiscaShard(params);
  else if (game === 'tressette') res = runTressetteShard(params);
  else if (game === 'briscola') res = runBriscolaShard(params);
  else throw new Error(`Unknown game: ${game}`);

  process.stdout.write(`@@RESULT ${JSON.stringify(res)}\n`);
}

function spawnChild(args: string[]): Promise<ChildResult> {
  return new Promise((resolve, reject) => {
    const tsxCli = path.resolve('node_modules/tsx/dist/cli.mjs');
    const scriptPath = path.resolve(SCRIPT_REL);
    const child = spawn(process.execPath, [tsxCli, scriptPath, '--child', ...args], {
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    let stdout = '';
    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString('utf8');
    });
    child.on('exit', (code) => {
      if (code !== 0) {
        reject(new Error(`measureRandomEloChain child exited with code ${code}`));
        return;
      }
      const lines = stdout.split(/\r?\n/);
      for (let i = lines.length - 1; i >= 0; i--) {
        if (lines[i].startsWith('@@RESULT ')) {
          resolve(JSON.parse(lines[i].slice('@@RESULT '.length)) as ChildResult);
          return;
        }
      }
      reject(new Error('Child did not emit @@RESULT line'));
    });
    child.on('error', reject);
  });
}

async function runLink(params: {
  id: string;
  game: GameKind;
  heroTier: ChainTier;
  oppTier: ChainTier;
  boards: number;
  seed: number;
  env: EnvKind;
  workers: number;
  botPersonalities: boolean;
}): Promise<LinkSummary> {
  const { id, game, heroTier, oppTier, boards, seed, env, workers, botPersonalities } = params;
  const players = game === 'briscola' ? BRISCOLA_PLAYER_COUNT : 4;
  const label = `${TIER_LABEL[heroTier]} vs ${players - 1}x ${TIER_LABEL[oppTier]}`;
  const t0 = Date.now();

  const shards = Math.max(1, Math.min(workers, boards));
  const tasks: (() => Promise<ChildResult>)[] = [];
  for (let s = 0; s < shards; s++) {
    const start = Math.floor((boards * s) / shards);
    const end = Math.floor((boards * (s + 1)) / shards);
    if (end <= start) continue;
    tasks.push(() =>
      spawnChild([
        `--game=${game}`,
        `--heroTier=${heroTier}`,
        `--oppTier=${oppTier}`,
        `--boardStart=${start}`,
        `--boardEnd=${end}`,
        `--seed=${seed}`,
        `--env=${env}`,
        `--botPersonalities=${botPersonalities ? 'true' : 'false'}`,
      ])
    );
  }

  const parts = await runPool(tasks, workers);
  const boardScores: number[] = [];
  let games = 0;
  let firstSum = 0;
  for (const p of parts) {
    for (const sc of p.boardScores) boardScores.push(sc);
    games += p.games;
    firstSum += p.firstSum;
  }

  const pw = boardScores.reduce((a, b) => a + b, 0) / Math.max(1, boardScores.length);
  const ci95 = computeCi95(boardScores);
  const firstPct = (100 * firstSum) / Math.max(1, games);
  const eps = 1 / (2 * games * (players - 1) + 2);
  const elapsedMs = Date.now() - t0;

  return {
    id,
    label,
    heroTier,
    oppTier,
    players,
    boards,
    games,
    pw,
    ci95,
    firstPct,
    elapsedMs,
    fide400: computeScaleDelta(pw, ci95, eps, 'fide400'),
    scale800: computeScaleDelta(pw, ci95, eps, 'scale800'),
    biscaHub: computeScaleDelta(pw, ci95, eps, 'biscaHub'),
  };
}

function fmtSigned(v: number): string {
  const r = Math.round(v);
  return `${r >= 0 ? '+' : ''}${r}`;
}

function buildChainRows(
  game: GameKind,
  linksById: ReadonlyMap<string, LinkSummary>,
  randomAnchor: number
): ChainRatingRow[] {
  const gameType = GAME_TO_GAME_TYPE[game];
  const stepIds: Readonly<Record<Exclude<ChainTier, 'random'>, string>> = {
    principiante: 'pVsR',
    intermedio: 'iVsP',
    difficile: 'aVsI',
    maestro: 'mVsA',
  };

  let fide = randomAnchor;
  let fideVar = 0;
  let s800 = randomAnchor;
  let s800Var = 0;
  let bh = randomAnchor;
  let bhVar = 0;
  let anyClamped = false;

  const rawRows: {
    tier: ChainTier;
    fide: number;
    fideCi: number;
    s800: number;
    s800Ci: number;
    bh: number;
    bhCi: number;
    anyClamped: boolean;
  }[] = [
    {
      tier: 'random',
      fide,
      fideCi: 0,
      s800,
      s800Ci: 0,
      bh,
      bhCi: 0,
      anyClamped: false,
    },
  ];

  for (const tier of CHAIN_ORDER.slice(1) as Exclude<ChainTier, 'random'>[]) {
    const link = linksById.get(stepIds[tier])!;
    fide += link.fide400.delta;
    fideVar += link.fide400.ci95 * link.fide400.ci95;
    s800 += link.scale800.delta;
    s800Var += link.scale800.ci95 * link.scale800.ci95;
    bh += link.biscaHub.delta;
    bhVar += link.biscaHub.ci95 * link.biscaHub.ci95;
    anyClamped = anyClamped || Boolean(link.biscaHub.clamped);

    rawRows.push({
      tier,
      fide,
      fideCi: Math.sqrt(fideVar),
      s800,
      s800Ci: Math.sqrt(s800Var),
      bh,
      bhCi: Math.sqrt(bhVar),
      anyClamped,
    });
  }

  const advRow = rawRows.find((r) => r.tier === 'difficile')!;
  const bhShiftTo2000 = 2000 - advRow.bh;

  return rawRows.map((r) => ({
    tier: r.tier,
    label: TIER_LABEL[r.tier],
    fide400: Math.round(r.fide),
    fide400Ci95: Math.round(r.fideCi),
    scale800: Math.round(r.s800),
    scale800Ci95: Math.round(r.s800Ci),
    biscaHubFromRandom: Math.round(r.bh),
    biscaHubFromRandomCi95: Math.round(r.bhCi),
    biscaHubAnchored2000: Math.round(r.bh + bhShiftTo2000),
    currentStaticElo: r.tier === 'random' ? null : getBotDifficultyElo(r.tier, gameType),
    anyBhFloorClamped: r.anyClamped,
  }));
}

function renderMarkdownReport(
  meta: {
    timestamp: string;
    profile: ProfileKind;
    env: EnvKind;
    randomAnchor: number;
    workers: number;
    botPersonalities: boolean;
    seed: number;
    crossCheck: boolean;
  },
  reports: readonly GameReport[]
): string {
  const lines: string[] = [];
  lines.push('# Calibrazione ELO a catena (ancorata a Random legale)');
  lines.push('');
  lines.push(
    `- **Data**: \`${meta.timestamp}\` | **Profilo**: \`${meta.profile}\` | **Ambiente**: \`${meta.env}\` | **Ancora Random**: \`${meta.randomAnchor}\``
  );
  lines.push(
    `- **Workers**: \`${meta.workers}\` | **Personalità bot**: \`${meta.botPersonalities}\` | **Cross-check**: \`${meta.crossCheck}\` | **Seed**: \`${meta.seed}\``
  );
  lines.push(
    `- **Nota scale**: \`FIDE 400\` = \`400 * log10(p / (1 - p))\`; \`Scala 800\` = \`800 * log10(p / (1 - p))\`; \`BiscaHub elo.ts\` = scala \`${ELO_LOGISTIC_SCALE}\` con floor varianza \`${ELO_VARIANCE_FLOOR}\`.`
  );
  lines.push('');

  for (const rep of reports) {
    lines.push(`## ${rep.label} (${rep.players} giocatori)`);
    lines.push('');
    lines.push('### Gradini della catena (duplicate board su tutti i posti)');
    lines.push('');
    lines.push(
      '| Matchup | Deal | Partite | pw (±CI95) | 1°% | Δ FIDE 400 | Δ Scala 800 | Δ BiscaHub | Tempo |'
    );
    lines.push('|---|---:|---:|---:|---:|---:|---:|---:|---:|');
    for (const l of rep.links) {
      const bhFlag = l.biscaHub.clamped ? '*' : '';
      const fFlag = l.fide400.clamped ? '*' : '';
      lines.push(
        `| ${l.label} | ${l.boards} | ${l.games} | ${(100 * l.pw).toFixed(1)}% ±${(100 * l.ci95).toFixed(1)}% | ${l.firstPct.toFixed(1)}% | ${fmtSigned(l.fide400.delta)} ±${Math.round(l.fide400.ci95)}${fFlag} | ${fmtSigned(l.scale800.delta)} ±${Math.round(l.scale800.ci95)}${fFlag} | ${fmtSigned(l.biscaHub.delta)} ±${Math.round(l.biscaHub.ci95)}${bhFlag} | ${(l.elapsedMs / 1000).toFixed(1)}s |`
      );
    }
    lines.push('');

    lines.push(`### Rating cumulativi (Random = ${meta.randomAnchor})`);
    lines.push('');
    lines.push(
      '| Livello | FIDE 400 (±CI95) | Scala 800 (±CI95) | BiscaHub da Random (±CI95) | BiscaHub (Avanzato=2000) | Attuale statico |'
    );
    lines.push('|---|---:|---:|---:|---:|---:|');
    for (const r of rep.chain) {
      const flag = r.anyBhFloorClamped ? '*' : '';
      const cur = r.currentStaticElo === null ? '—' : String(r.currentStaticElo);
      const fStr = r.tier === 'random' ? `${r.fide400}` : `${r.fide400} ±${r.fide400Ci95}`;
      const sStr = r.tier === 'random' ? `${r.scale800}` : `${r.scale800} ±${r.scale800Ci95}`;
      const bStr =
        r.tier === 'random'
          ? `${r.biscaHubFromRandom}`
          : `${r.biscaHubFromRandom} ±${r.biscaHubFromRandomCi95}${flag}`;
      lines.push(
        `| ${r.label} | ${fStr} | ${sStr} | ${bStr} | ${r.biscaHubAnchored2000}${flag} | ${cur} |`
      );
    }
    lines.push('');

    if (rep.crossChecks.length > 0) {
      lines.push('### Verifica transitività (cross-check)');
      lines.push('');
      lines.push(
        '| Cross-check | Δ diretto FIDE | Δ catena FIDE | Errore FIDE | Δ diretto 800 | Δ catena 800 | Errore 800 |'
      );
      lines.push('|---|---:|---:|---:|---:|---:|---:|');
      for (const cc of rep.crossChecks) {
        lines.push(
          `| ${cc.label} | ${fmtSigned(cc.directLink.fide400.delta)} | ${fmtSigned(cc.chainFide400)} | ${fmtSigned(cc.transitivityErrorFide400)} | ${fmtSigned(cc.directLink.scale800.delta)} | ${fmtSigned(cc.chainScale800)} | ${fmtSigned(cc.transitivityErrorScale800)} |`
        );
      }
      lines.push('');
    }
  }

  lines.push('## Riepilogo comparativo multi-gioco');
  lines.push('');
  lines.push('| Livello | Bisca (FIDE / 800 / BH2000) | Tressette (FIDE / 800 / BH2000) | Briscola a 5 (FIDE / 800 / BH2000) |');
  lines.push('|---|---|---|---|');
  const byGame = new Map<GameKind, GameReport>(reports.map((r) => [r.game, r]));
  for (const tier of CHAIN_ORDER) {
    const cell = (g: GameKind): string => {
      const rep = byGame.get(g);
      if (!rep) return '—';
      const row = rep.chain.find((r) => r.tier === tier);
      if (!row) return '—';
      return `${row.fide400} / ${row.scale800} / ${row.biscaHubAnchored2000}`;
    };
    lines.push(`| ${TIER_LABEL[tier]} | ${cell('bisca')} | ${cell('tressette')} | ${cell('briscola')} |`);
  }
  lines.push('');
  lines.push('`*` indica che `pw` ha toccato il clamp di sicurezza (Laplace per `FIDE`/`800`, oppure floor `0.12` per `BiscaHub elo.ts`).');
  lines.push('');
  return lines.join('\n');
}

function printGameConsoleSummary(rep: GameReport, randomAnchor: number): void {
  console.log(`\n=== ${rep.label} (${rep.players} giocatori) ===`);
  for (const l of rep.links) {
    const bhFlag = l.biscaHub.clamped ? '*' : '';
    const fFlag = l.fide400.clamped ? '*' : '';
    console.log(
      `  ${l.label.padEnd(36)} | pw ${(100 * l.pw).toFixed(1).padStart(5)}% ±${(100 * l.ci95).toFixed(1).padStart(4)}% | 1° ${l.firstPct.toFixed(1).padStart(5)}% | FIDE ${fmtSigned(l.fide400.delta).padStart(5)}${fFlag} | 800 ${fmtSigned(l.scale800.delta).padStart(5)}${fFlag} | BH ${fmtSigned(l.biscaHub.delta).padStart(5)}${bhFlag} (${(l.elapsedMs / 1000).toFixed(1)}s)`
    );
  }
  console.log(`  --- Rating cumulativi (Random = ${randomAnchor}) ---`);
  for (const r of rep.chain) {
    const cur = r.currentStaticElo === null ? '—' : String(r.currentStaticElo);
    const flag = r.anyBhFloorClamped ? '*' : '';
    console.log(
      `  ${r.label.padEnd(16)} | FIDE ${String(r.fide400).padStart(4)} ±${String(r.fide400Ci95).padStart(3)} | 800 ${String(r.scale800).padStart(4)} ±${String(r.scale800Ci95).padStart(3)} | BH ${String(r.biscaHubFromRandom).padStart(4)} ±${String(r.biscaHubFromRandomCi95).padStart(3)}${flag} | BH(Av=2000) ${String(r.biscaHubAnchored2000).padStart(4)}${flag} | attuale ${cur}`
    );
  }
  for (const cc of rep.crossChecks) {
    console.log(
      `  [cross] ${cc.label}: err FIDE ${fmtSigned(cc.transitivityErrorFide400)}, err 800 ${fmtSigned(cc.transitivityErrorScale800)}`
    );
  }
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  if (args.child === 'true') {
    runChildMain(args);
    return;
  }

  const profileRaw = (args.profile ?? 'full') as ProfileKind;
  if (!(profileRaw in PROFILE_COUNTS)) {
    throw new Error(`Profilo non valido: ${profileRaw} (usa smoke | quick | full)`);
  }
  const profile = profileRaw;
  const counts = PROFILE_COUNTS[profile];
  const env = (args.env ?? 'worker') as EnvKind;
  if (env !== 'worker' && env !== 'client') {
    throw new Error(`Ambiente non valido: ${env} (usa worker | client)`);
  }
  const workers = args.workers ? Math.max(1, Math.floor(Number(args.workers))) : defaultWorkers();
  const randomAnchor = args.randomAnchor ? Number(args.randomAnchor) : 400;
  const botPersonalities = args.botPersonalities === 'true';
  const seed = args.seed ? Math.floor(Number(args.seed)) : 90210;
  const crossCheck =
    args.crossCheck !== undefined ? args.crossCheck === 'true' : profile === 'full';
  const outDir = path.resolve(args.outDir ?? '.train-runs/random-elo-chain');
  const gamesRaw = (args.games ?? 'bisca,tressette,briscola')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean) as GameKind[];
  for (const g of gamesRaw) {
    if (g !== 'bisca' && g !== 'tressette' && g !== 'briscola') {
      throw new Error(`Gioco non valido: ${g} (usa bisca, tressette, briscola)`);
    }
  }

  console.log(
    `Avvio misura ELO a catena | games=${gamesRaw.join(',')} | profile=${profile} | env=${env} | workers=${workers} | randomAnchor=${randomAnchor} | crossCheck=${crossCheck} | botPersonalities=${botPersonalities}`
  );

  const reports: GameReport[] = [];
  for (let gi = 0; gi < gamesRaw.length; gi++) {
    const game = gamesRaw[gi];
    const gameSeedBase = seed + gi * 1_000_003;
    const links: LinkSummary[] = [];
    const linksById = new Map<string, LinkSummary>();

    const coreDefs: { id: string; hero: ChainTier; opp: ChainTier; boards: number; off: number }[] = [
      { id: 'pVsR', hero: 'principiante', opp: 'random', boards: counts.pVsR, off: 11 },
      { id: 'iVsP', hero: 'intermedio', opp: 'principiante', boards: counts.iVsP, off: 23 },
      { id: 'aVsI', hero: 'difficile', opp: 'intermedio', boards: counts.aVsI, off: 37 },
      { id: 'mVsA', hero: 'maestro', opp: 'difficile', boards: counts.mVsA, off: 53 },
    ];

    for (const def of coreDefs) {
      console.log(
        `  [${GAME_LABEL[game]}] ${TIER_LABEL[def.hero]} vs ${TIER_LABEL[def.opp]} (${def.boards} deal duplicate)...`
      );
      const summary = await runLink({
        id: def.id,
        game,
        heroTier: def.hero,
        oppTier: def.opp,
        boards: def.boards,
        seed: gameSeedBase + def.off * 9973,
        env,
        workers,
        botPersonalities,
      });
      links.push(summary);
      linksById.set(def.id, summary);
    }

    const crossChecks: CrossCheckSummary[] = [];
    if (crossCheck) {
      const crossDefs: {
        id: string;
        hero: ChainTier;
        opp: ChainTier;
        boards: number;
        off: number;
        sumIds: string[];
      }[] = [
        {
          id: 'crossAP',
          hero: 'difficile',
          opp: 'principiante',
          boards: counts.crossAP,
          off: 71,
          sumIds: ['iVsP', 'aVsI'],
        },
        {
          id: 'crossMI',
          hero: 'maestro',
          opp: 'intermedio',
          boards: counts.crossMI,
          off: 89,
          sumIds: ['aVsI', 'mVsA'],
        },
      ];
      for (const cd of crossDefs) {
        if (cd.boards <= 0) continue;
        console.log(
          `  [${GAME_LABEL[game]}] cross-check ${TIER_LABEL[cd.hero]} vs ${TIER_LABEL[cd.opp]} (${cd.boards} deal duplicate)...`
        );
        const direct = await runLink({
          id: cd.id,
          game,
          heroTier: cd.hero,
          oppTier: cd.opp,
          boards: cd.boards,
          seed: gameSeedBase + cd.off * 9973,
          env,
          workers,
          botPersonalities,
        });
        links.push(direct);
        const chainFide400 = cd.sumIds.reduce((acc, id) => acc + linksById.get(id)!.fide400.delta, 0);
        const chainScale800 = cd.sumIds.reduce((acc, id) => acc + linksById.get(id)!.scale800.delta, 0);
        crossChecks.push({
          label: direct.label,
          directLink: direct,
          chainFide400,
          transitivityErrorFide400: direct.fide400.delta - chainFide400,
          chainScale800,
          transitivityErrorScale800: direct.scale800.delta - chainScale800,
        });
      }
    }

    const chain = buildChainRows(game, linksById, randomAnchor);
    const rep: GameReport = {
      game,
      gameType: GAME_TO_GAME_TYPE[game],
      label: GAME_LABEL[game],
      players: game === 'briscola' ? BRISCOLA_PLAYER_COUNT : 4,
      links,
      chain,
      crossChecks,
    };
    reports.push(rep);
    printGameConsoleSummary(rep, randomAnchor);
  }

  const meta = {
    timestamp: new Date().toISOString(),
    profile,
    env,
    randomAnchor,
    workers,
    botPersonalities,
    seed,
    crossCheck,
    eloLogisticScale: ELO_LOGISTIC_SCALE,
    eloVarianceFloor: ELO_VARIANCE_FLOOR,
  };

  fs.mkdirSync(outDir, { recursive: true });
  const jsonPath = path.join(outDir, 'random_elo_chain.json');
  const mdPath = path.join(outDir, 'random_elo_chain.md');
  saveJsonAtomic(jsonPath, { meta, games: reports });
  atomicWriteFile(mdPath, renderMarkdownReport(meta, reports));
  console.log(`\nReport salvati:\n  - ${jsonPath}\n  - ${mdPath}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
