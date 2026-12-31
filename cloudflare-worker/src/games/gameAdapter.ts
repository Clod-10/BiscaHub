import type { MatchLuckContext } from '../../../src/games/elo';
import type { GameType } from '../../../src/games/gameTypes';
import type { SpecialRuleId } from '../../../src/services/accountProtocol';
import { MAX_REACTIONS_PER_ROUND } from '../../../src/utils/handHelpers';
import type {
  ClientWsMessage,
  LobbyPlayer,
  RealtimeBotReaction,
  RealtimeGameRules,
  RealtimeMatchState,
} from '../../../src/services/realtimeProtocol';

/**
 * Union of supported game rules on the server.
 * Widens to `BiscaRules | TressetteRules | BriscolaRules` across Phases 3–4.
 */
export type RoomRules = RealtimeGameRules;

/**
 * Union of supported live match states on the server.
 * Widens to `BiscaMatchState | TressetteMatchState | BriscolaMatchState` across Phases 3–4.
 */
export type RoomMatchState = RealtimeMatchState;

export interface GameSeatSummary {
  id: string;
  name: string;
  isBot: boolean;
  eliminated?: boolean;
}

export type GameStartValidation =
  | { ok: true }
  | { ok: false; message: string };

export interface GameNudgeTarget {
  playerId: string;
  playerName: string;
}

export interface GameTurnPushAlert {
  eventType: 'turn_bid' | 'turn_play';
  eventKey: string;
  title: string;
  body: string;
}

export type GameActionErrorCode = 'FORBIDDEN' | 'INVALID_ACTION' | 'COOLDOWN';

export type GameActionResult<TMatch> =
  | { handled: false }
  | { handled: true; ok: false; code: GameActionErrorCode; message: string }
  | {
      handled: true;
      ok: true;
      match: TMatch;
      broadcastState: boolean;
    };

/**
 * Mutable slice of ServerRoomState owned/updated by game-level schedulers and alarm ticks.
 * ServerRoomState satisfies this interface directly so adapters operate in place with zero allocations.
 */
export interface MatchScheduleState {
  bidPauseUntil: number | null;
  turnStartedAt?: number | null;
  turnDeadlineAt: number | null;
  trickAdvanceAt: number | null;
  roundSummaryLockedUntil?: number | null;
  nextBotActionAt: number | null;
  impatientReactionAt: number | null;
  impatientTurnKey: string | null;
  activeTurnKey?: string | null;
  nextBeersAt: number | null;
  botReaction?: RealtimeBotReaction;
  reactionUsageKey?: string;
  reactionCountsByUid?: Record<string, number>;
  lastManualRoundByBot: Record<string, number>;
  lastTrickAwardCount: number;
  lastTrickReactionKey: string | null;
  pendingBriscolaBotPlay?: { turnKey: string; botId: string; cardId: string } | null;
  lastBriscolaPrePlayKey?: string | null;
  /** Server-private per-seat D1 rating snapshot (`elo` + `gamesPlayed`) captured at match start. */
  playerRatingsByUid?: Record<string, { elo: number; gamesPlayed: number }>;
  updatedAt: number;
}

export function syncRoundReactionCounts(
  schedule: MatchScheduleState,
  scopeKey: string
): Record<string, number> {
  if (schedule.reactionUsageKey !== scopeKey || !schedule.reactionCountsByUid) {
    schedule.reactionUsageKey = scopeKey;
    schedule.reactionCountsByUid = {};
  }
  return schedule.reactionCountsByUid;
}

export function consumeBotReactionQuota(
  schedule: MatchScheduleState,
  scopeKey: string,
  botId: string,
  maxPerRound: number = MAX_REACTIONS_PER_ROUND
): boolean {
  const counts = syncRoundReactionCounts(schedule, scopeKey);
  const used = counts[botId] ?? 0;
  if (used >= maxPerRound) return false;
  counts[botId] = used + 1;
  return true;
}

export interface MatchPlayerScoreSummary {
  playerId: string;
  rank: number;
  isWinner: boolean;
  bisca?: {
    roundsPlayed: number;
    exactBids: number;
    livesLost: number;
  };
  tressette?: {
    handsPlayed: number;
    pointsTotal: number;
    cappottiMade: number;
    cappottiSuffered: number;
    isLast: boolean;
  };
  briscola?: {
    auctionsWon: number;
    auctionsSucceeded: number;
    auctionBidSum: number;
    timesPartner: number;
    soloWins: number;
    isLast: boolean;
  };
  badges?: Record<string, number>;
}

export interface CreateServerMatchOptions {
  specialRulesByPlayer?: Record<string, readonly SpecialRuleId[]>;
}

export interface ServerGameAdapter<TRules = RoomRules, TMatch = RoomMatchState> {
  readonly gameType: GameType;
  readonly minPlayers: number;
  readonly maxPlayers: number;
  /** Optional override for quick-reaction phrases allowed per player per scope (defaults to MAX_REACTIONS_PER_ROUND = 3). */
  readonly maxReactionsPerScope?: number;

  // Lobby rules & start validation
  normalizeRules(raw: Partial<TRules> | undefined): TRules;
  adjustRulesForLobbyCount(rules: TRules, lobbyPlayerCount: number): TRules;
  validateStart(lobbyPlayers: readonly LobbyPlayer[], rules: TRules): GameStartValidation;
  resolveRulesForMatchStart(rules: TRules, lobbyPlayerCount: number): TRules;
  /** True when the configured bot level is eligible for ranked ELO matches (Avanzato = 'difficile' or Maestro = 'maestro'). */
  isBotDifficultyRanked(rules: TRules): boolean;
  /** Optional luck-adjusted ELO weight parameters derived from match rules (e.g. lives/cards or targetScore). */
  getMatchLuckContext?(rules: TRules): MatchLuckContext | undefined;

  // Match lifecycle & game-agnostic inspection
  createMatch(
    lobbyPlayers: readonly LobbyPlayer[],
    rules: TRules,
    rng: () => number,
    options?: CreateServerMatchOptions
  ): TMatch;
  isGameOver(match: TMatch): boolean;
  /**
   * Evaluates whether abandoning an active ranked solo-vs-bots match should
   * incur the anti-farming ELO penalty (only when losing after >= 2 completed rounds/hands).
   */
  evaluateSoloAbandonStatus?(
    match: TMatch,
    humanPlayerId: string
  ): { isPenalizable: boolean };
  extractMatchScoreSummary(match: TMatch): MatchPlayerScoreSummary[];
  getPhase(match: TMatch): string;
  getRoundIndex(match: TMatch): number;
  /** Scope key for per-round/per-trick quick-phrase quotas. Changing key resets counts automatically. */
  getReactionScopeKey(match: TMatch): string;
  getPlayers(match: TMatch): readonly GameSeatSummary[];
  convertPlayerToBot(match: TMatch, targetPlayerId: string): TMatch;
  sanitizeMatchForViewer(match: TMatch, viewerUid: string): TMatch;

  // Turn awareness for push alerts, ship bell, and /poll
  getActiveHumanTurnUid(
    match: TMatch,
    schedule: Readonly<MatchScheduleState>,
    options?: { checkBidPauseExpiryAtMs?: number }
  ): string | null;
  getNudgeTarget(
    match: TMatch,
    schedule: Readonly<MatchScheduleState>,
    nowMs: number
  ): GameNudgeTarget | null;
  buildTurnPushAlert(
    match: TMatch,
    roomCode: string,
    activeHumanUid: string
  ): GameTurnPushAlert | null;

  // Game-specific WebSocket actions & server alarm ticks
  handlesAction(type: ClientWsMessage['type']): boolean;
  applyGameAction(params: {
    match: TMatch;
    schedule: MatchScheduleState;
    hostUid: string;
    uid: string;
    msg: ClientWsMessage;
    nowMs: number;
    rng: () => number;
  }): GameActionResult<TMatch>;

  refreshMatchSchedules(
    match: TMatch,
    schedule: MatchScheduleState,
    nowMs: number,
    prevPhase?: string,
    prevRoundIndex?: number
  ): void;

  processMatchAlarmTick(
    match: TMatch,
    schedule: MatchScheduleState,
    nowMs: number
  ): { match: TMatch; changed: boolean };
}
