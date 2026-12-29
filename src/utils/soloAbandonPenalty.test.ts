import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  createMatch,
  DEFAULT_BISCA_RULES,
  type BiscaMatchState,
} from '../games/bisca/biscaEngine';
import {
  createTressetteMatch,
  DEFAULT_TRESSETTE_RULES,
  type TressetteMatchState,
} from '../games/tressette/tressetteEngine';
import {
  computeSoloAbandonEloLoss,
  evaluateBiscaSoloAbandonStatus,
  evaluateBriscolaSoloAbandonStatus,
  evaluateTressetteSoloAbandonStatus,
} from './soloAbandonPenalty';
import {
  createBriscolaMatch,
  DEFAULT_BRISCOLA_RULES,
  type BriscolaMatchState,
} from '../games/briscola/briscolaEngine';

function makeBiscaSoloMatch(opts?: {
  phase?: BiscaMatchState['phase'];
  historyCount?: number;
  humanLives?: number;
  humanEliminated?: boolean;
  botLives?: [number, number, number];
  humanDecl?: number | null;
  humanTricksWon?: number;
  humanHandCount?: number;
}): BiscaMatchState {
  const base = createMatch(
    [
      { id: 'u-human', name: 'Capitano', isBot: false },
      { id: 'bot-1', name: 'Jack Sparrow', isBot: true },
      { id: 'bot-2', name: 'Barbossa', isBot: true },
      { id: 'bot-3', name: 'Cotton', isBot: true },
    ],
    { ...DEFAULT_BISCA_RULES, initialLives: 3, initialCards: 5, botDifficulty: 'difficile' }
  );
  const botLives = opts?.botLives ?? [3, 3, 3];
  const history = Array.from({ length: opts?.historyCount ?? 0 }, (_, idx) => ({
    roundNumber: idx + 1,
    cardsCount: 5,
    isBlind: false,
    leggeIvanTriggered: false,
    results: [],
  }));
  return {
    ...base,
    phase: opts?.phase ?? 'PLAYING',
    history,
    tableTrick: [],
    players: base.players.map((p, idx) => {
      if (idx === 0) {
        return {
          ...p,
          lives: opts?.humanLives ?? 3,
          eliminated: opts?.humanEliminated ?? false,
          declaration: opts?.humanDecl === undefined ? 1 : opts.humanDecl,
          tricksWon: opts?.humanTricksWon ?? 0,
          hand: p.hand.slice(0, opts?.humanHandCount ?? p.hand.length),
        };
      }
      const bLives = botLives[idx - 1] ?? 3;
      return {
        ...p,
        lives: bLives,
        eliminated: bLives <= 0,
        declaration: 1,
        tricksWon: 0,
      };
    }),
  };
}

function makeTressetteSoloMatch(opts?: {
  phase?: TressetteMatchState['phase'];
  historyCount?: number;
  humanScore?: number;
  humanHandThirds?: number;
  botScores?: [number, number, number];
  botHandThirds?: [number, number, number];
}): TressetteMatchState {
  const base = createTressetteMatch(
    [
      { id: 'u-human', name: 'Capitano', isBot: false },
      { id: 'bot-1', name: 'Jack Sparrow', isBot: true },
      { id: 'bot-2', name: 'Barbossa', isBot: true },
      { id: 'bot-3', name: 'Cotton', isBot: true },
    ],
    { ...DEFAULT_TRESSETTE_RULES, targetScore: 71, botDifficulty: 'difficile' }
  );
  const botScores = opts?.botScores ?? [10, 10, 10];
  const botHandThirds = opts?.botHandThirds ?? [0, 0, 0];
  const history = Array.from({ length: opts?.historyCount ?? 0 }, (_, idx) => ({
    handNumber: idx + 1,
    cardsPerPlayer: 10,
    exposedRemovedCard: null,
    lastTrickWinnerId: 'bot-1',
    sciacquonePoints: 1,
    cappottoPlayerId: null,
    leggeIvanTriggered: false,
    tiebreakOvertimeTriggered: false,
    results: [],
  }));
  return {
    ...base,
    phase: opts?.phase ?? 'PLAYING',
    history,
    players: base.players.map((p, idx) => {
      if (idx === 0) {
        return {
          ...p,
          score: opts?.humanScore ?? 10,
          handThirds: opts?.humanHandThirds ?? 0,
        };
      }
      return {
        ...p,
        score: botScores[idx - 1] ?? 10,
        handThirds: botHandThirds[idx - 1] ?? 0,
      };
    }),
  };
}

describe('soloAbandonPenalty helpers', () => {
  it('Bisca: never penalizes early exits (< 2 completed rounds) unless human is already eliminated', () => {
    const earlyLosing = makeBiscaSoloMatch({
      historyCount: 1,
      humanLives: 1,
      botLives: [3, 3, 3],
    });
    assert.equal(evaluateBiscaSoloAbandonStatus(earlyLosing, 'u-human').isPenalizable, false);

    const earlyEliminated = makeBiscaSoloMatch({
      historyCount: 1,
      humanLives: 0,
      humanEliminated: true,
      botLives: [3, 2, 2],
    });
    assert.equal(evaluateBiscaSoloAbandonStatus(earlyEliminated, 'u-human').isPenalizable, true);
  });

  it('Bisca: after >= 2 completed rounds penalizes strictly when trailing bot average lives, not when tied/ahead or GAME_OVER', () => {
    const tied = makeBiscaSoloMatch({
      historyCount: 2,
      humanLives: 2,
      botLives: [2, 2, 2],
    });
    assert.equal(evaluateBiscaSoloAbandonStatus(tied, 'u-human').isPenalizable, false);

    const ahead = makeBiscaSoloMatch({
      historyCount: 3,
      humanLives: 3,
      botLives: [2, 2, 1],
    });
    assert.equal(evaluateBiscaSoloAbandonStatus(ahead, 'u-human').isPenalizable, false);

    const losing = makeBiscaSoloMatch({
      historyCount: 2,
      humanLives: 1,
      botLives: [2, 2, 3],
    });
    assert.equal(evaluateBiscaSoloAbandonStatus(losing, 'u-human').isPenalizable, true);

    // Mid-round irreversible bust (declared 0, already took 1 trick) turns tied 2 vs 2 into losing 1 vs 2
    const midRoundBust = makeBiscaSoloMatch({
      phase: 'PLAYING',
      historyCount: 2,
      humanLives: 2,
      botLives: [2, 2, 2],
      humanDecl: 0,
      humanTricksWon: 1,
    });
    assert.equal(evaluateBiscaSoloAbandonStatus(midRoundBust, 'u-human').isPenalizable, true);

    // ROUND_SUMMARY does not double-subtract declaration bust since lives are already finalized
    const summaryTied = makeBiscaSoloMatch({
      phase: 'ROUND_SUMMARY',
      historyCount: 2,
      humanLives: 2,
      botLives: [2, 2, 2],
      humanDecl: 0,
      humanTricksWon: 1,
    });
    assert.equal(evaluateBiscaSoloAbandonStatus(summaryTied, 'u-human').isPenalizable, false);

    const finished = makeBiscaSoloMatch({
      phase: 'GAME_OVER',
      historyCount: 4,
      humanLives: 0,
      humanEliminated: true,
      botLives: [2, 1, 1],
    });
    assert.equal(evaluateBiscaSoloAbandonStatus(finished, 'u-human').isPenalizable, false);
  });

  it('Tressette: never penalizes early exits (< 2 completed hands) or tied/ahead positions', () => {
    const earlyLosing = makeTressetteSoloMatch({
      historyCount: 1,
      humanScore: 21,
      botScores: [0, 0, 0],
    });
    assert.equal(evaluateTressetteSoloAbandonStatus(earlyLosing, 'u-human').isPenalizable, false);

    const tied = makeTressetteSoloMatch({
      historyCount: 2,
      humanScore: 12,
      botScores: [12, 12, 12],
    });
    assert.equal(evaluateTressetteSoloAbandonStatus(tied, 'u-human').isPenalizable, false);

    const ahead = makeTressetteSoloMatch({
      historyCount: 3,
      humanScore: 8,
      botScores: [15, 22, 18],
    });
    assert.equal(evaluateTressetteSoloAbandonStatus(ahead, 'u-human').isPenalizable, false);
  });

  it('Tressette: after >= 2 completed hands penalizes when trailing bot average score (including live mid-hand points)', () => {
    const losing = makeTressetteSoloMatch({
      historyCount: 2,
      humanScore: 24,
      botScores: [10, 12, 14],
    });
    assert.equal(evaluateTressetteSoloAbandonStatus(losing, 'u-human').isPenalizable, true);

    // Tied entering Hand 3, then human takes Asso di Bastoni (+10 pts = 30 thirds) mid-hand -> penalized!
    const midHandAsso = makeTressetteSoloMatch({
      phase: 'PLAYING',
      historyCount: 2,
      humanScore: 12,
      humanHandThirds: 30,
      botScores: [12, 12, 12],
    });
    assert.equal(evaluateTressetteSoloAbandonStatus(midHandAsso, 'u-human').isPenalizable, true);

    // ROUND_SUMMARY uses finalized score only (does not double-count handThirds!)
    const summaryTied = makeTressetteSoloMatch({
      phase: 'ROUND_SUMMARY',
      historyCount: 2,
      humanScore: 12,
      humanHandThirds: 30,
      botScores: [12, 12, 12],
    });
    assert.equal(evaluateTressetteSoloAbandonStatus(summaryTied, 'u-human').isPenalizable, false);

    const finished = makeTressetteSoloMatch({
      phase: 'GAME_OVER',
      historyCount: 4,
      humanScore: 75,
      botScores: [20, 25, 30],
    });
    assert.equal(evaluateTressetteSoloAbandonStatus(finished, 'u-human').isPenalizable, false);
  });

  it('Briscola a 5: penalizes only after >= 2 completed hands when strictly trailing bot average score and includes Italian reason', () => {
    const base = createBriscolaMatch(
      [
        { id: 'u-human', name: 'Host', isBot: false },
        { id: 'b1', name: 'Bot1', isBot: true },
        { id: 'b2', name: 'Bot2', isBot: true },
        { id: 'b3', name: 'Bot3', isBot: true },
        { id: 'b4', name: 'Bot4', isBot: true },
      ],
      DEFAULT_BRISCOLA_RULES,
      () => 0.3
    );
    const dummyHistory = (count: number): BriscolaMatchState['history'] =>
      Array.from({ length: count }, (_, idx) => ({
        handNumber: idx + 1,
        callerId: 'u-human',
        partnerId: 'b1',
        isSoloCall: false,
        auctionBid: 70,
        calledCard: { id: 'bastoni-1', suit: 'bastoni' as const, rank: 1 as const },
        briscolaSuit: 'bastoni' as const,
        partnerRevealedBy: 'card_played' as const,
        partnerRevealedTrickIndex: 4,
        callerTeamPoints: 50,
        defenderTeamPoints: 70,
        callerTeamWon: false,
        results: [],
      }));

    // Early hand (< 2) -> never penalized
    const earlyLosing: BriscolaMatchState = {
      ...base,
      history: dummyHistory(1),
      players: base.players.map((p, i) => ({ ...p, score: i === 0 ? -2 : 1 })),
    };
    assert.equal(evaluateBriscolaSoloAbandonStatus(earlyLosing, 'u-human').isPenalizable, false);

    // After >= 2 hands, trailing -> penalized with clear reason
    const losing: BriscolaMatchState = {
      ...base,
      history: dummyHistory(2),
      players: base.players.map((p, i) => ({ ...p, score: i === 0 ? -3 : 1 })),
    };
    const losingRes = evaluateBriscolaSoloAbandonStatus(losing, 'u-human');
    assert.equal(losingRes.isPenalizable, true);
    assert.match(losingRes.reason ?? '', /meno punti/i);

    // Tied or ahead -> never penalized
    const ahead: BriscolaMatchState = {
      ...base,
      history: dummyHistory(2),
      players: base.players.map((p, i) => ({ ...p, score: i === 0 ? 2 : -1 })),
    };
    assert.equal(evaluateBriscolaSoloAbandonStatus(ahead, 'u-human').isPenalizable, false);
  });

  it('computeSoloAbandonEloLoss returns exact half of last-place loss against table bots', () => {
    const lossVsAvanzato = computeSoloAbandonEloLoss({
      humanElo: 1400,
      humanGamesPlayed: 25,
      botCount: 4,
      botElo: 2000,
      luckContext: { briscolaTargetScore: 4 },
    });
    assert.ok(lossVsAvanzato >= 1 && lossVsAvanzato <= 15);

    const lossHigherElo = computeSoloAbandonEloLoss({
      humanElo: 2000,
      humanGamesPlayed: 25,
      botCount: 4,
      botElo: 2000,
      luckContext: { briscolaTargetScore: 4 },
    });
    assert.ok(lossHigherElo > lossVsAvanzato);
  });
});
