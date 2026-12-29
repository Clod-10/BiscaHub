import type { CardInstance } from '../../../src/games/bisca/biscaEngine';
import type { MatchLuckContext } from '../../../src/games/elo';
import { LEGGE_IVAN_OVERLAY_DURATION_MS } from '../../../src/utils/handHelpers';
import { evaluateTressetteSoloAbandonStatus } from '../../../src/utils/soloAbandonPenalty';
import {
  advanceAfterTressetteTrick,
  buildTressetteMatchPlayerStats,
  clearTressettePremove,
  convertTressettePlayerToBot,
  createTressetteMatch,
  getExecutableTressettePremove,
  getLegalCardsForTressettePlay,
  getTressetteHandReactionKey,
  isAssoDiBastoni,
  normalizeTressetteRules,
  playTressetteCard,
  setTressettePremove,
  startNextTressetteHand,
  TRESSETTE_MAX_PLAYERS,
  TRESSETTE_MIN_PLAYERS,
  type TressetteMatchState,
  type TressetteRules,
} from '../../../src/games/tressette/tressetteEngine';
import { chooseTressetteBotPlay } from '../../../src/games/tressette/tressetteAi';
import {
  chooseTressetteAnytimeBeersBotReaction,
  chooseTressetteImpatientBotReaction,
  evaluateTressetteBotHandSummaryReaction,
  evaluateTressetteBotTrickReaction,
} from '../../../src/games/tressette/tressetteBotReactions';
import type { ClientWsMessage, LobbyPlayer } from '../../../src/services/realtimeProtocol';
import { BOT_ACTION_DELAY_MS, PREMOVE_ACTION_DELAY_MS } from './biscaAdapter';
import {
  consumeBotReactionQuota,
  syncRoundReactionCounts,
  type CreateServerMatchOptions,
  type GameActionResult,
  type GameNudgeTarget,
  type GameSeatSummary,
  type GameStartValidation,
  type GameTurnPushAlert,
  type MatchPlayerScoreSummary,
  type MatchScheduleState,
  type ServerGameAdapter,
} from './gameAdapter';

const TRESSETTE_ACTION_TYPES = new Set<ClientWsMessage['type']>([
  'play_card',
  'set_premove',
  'clear_premove',
  'next_round',
]);

function getTrickCompleteAdvanceMs(
  hasAssoDiBastoni: boolean,
  isFinalTrickOfHand: boolean
): number {
  const baseAdvanceMs = hasAssoDiBastoni ? 1_850 : 1_150;
  return isFinalTrickOfHand ? Math.max(2_000, baseAdvanceMs) : baseAdvanceMs;
}

function computeTressetteTurnKey(match: TressetteMatchState): string {
  return `${match.roundIndex}-${match.trickIndex}-${match.phase}-${match.turnIndex}-${match.tableTrick.length}`;
}

/**
 * Strips the active human's premove if lead-suit or Trick-1 Bastoni rules rendered it
 * illegal (or if only 1 card remains, which auto-plays anyway), preventing deadlocks
 * and stale premove indicators on clients.
 */
function pruneIllegalActivePremove(match: TressetteMatchState): TressetteMatchState {
  if (match.phase !== 'PLAYING' || !match.premoves || match.premoves.length === 0) {
    return match;
  }
  const active = match.players[match.turnIndex];
  if (!active || active.isBot) {
    return match;
  }
  const hasPremove = match.premoves.some((pm) => pm.playerId === active.id);
  if (!hasPremove) {
    return match;
  }
  if (active.hand.length <= 1 || !getExecutableTressettePremove(match, active.id)) {
    return clearTressettePremove(match, active.id);
  }
  return match;
}

/**
 * Anti-cheat per-viewer state projection for Tressette a perdere:
 * - Viewer receives only their own real hand; every other seat's hand is masked
 *   while preserving exact `hand.length`.
 * - Other players' premove card IDs are masked (preserving playerId only).
 * - Secret `armadio` / `armadio_a_parete` deal events are withheld until `GAME_OVER`
 *   so inspecting network payloads never leaks opponent hand composition.
 * - Public deck/round metadata (`exposedRemovedCard` in 7p, `removedCards`,
 *   `knownVoidSuitsByPlayer`, `tableTrick`, `lastTrick`, `playedInRound`, `history`,
 *   `leggeIvanUsed`, `bussoPlayerIds`) stays intact for every viewer.
 */
export function sanitizeTressetteMatchForViewer(
  match: TressetteMatchState,
  viewerUid: string
): TressetteMatchState {
  if (match.phase === 'GAME_OVER') {
    return match;
  }

  const sanitizedAwardEvents = (match.awardEvents ?? []).filter(
    (ev) => ev.kind !== 'armadio' && ev.kind !== 'armadio_a_parete'
  );

  if (match.phase === 'ROUND_SUMMARY') {
    return {
      ...match,
      awardEvents: sanitizedAwardEvents,
    };
  }

  const maskedPlayers = match.players.map((player, pIdx) => {
    const isSelf = player.id === viewerUid && !player.isBot;
    if (isSelf) {
      return player;
    }
    const hiddenHand: CardInstance[] = player.hand.map((_, cIdx) => ({
      id: `hidden-${pIdx}-${cIdx}`,
      suit: 'bastoni',
      rank: 1,
    }));
    return { ...player, hand: hiddenHand };
  });

  const maskedPremoves = (match.premoves ?? []).map((pm) =>
    pm.playerId === viewerUid
      ? pm
      : { playerId: pm.playerId, cardId: 'hidden-premove' }
  );

  return {
    ...match,
    players: maskedPlayers,
    awardEvents: sanitizedAwardEvents,
    premoves: maskedPremoves,
  };
}

function refreshTressetteMatchSchedules(
  match: TressetteMatchState,
  schedule: MatchScheduleState,
  nowMs: number,
  prevPhase?: string,
  _prevRoundIndex?: number
): void {
  // Tressette has no bidding phase or post-bid pause
  schedule.bidPauseUntil = null;

  if (match.phase === 'TRICK_COMPLETE') {
    schedule.turnStartedAt = null;
    schedule.turnDeadlineAt = null;
    schedule.nextBotActionAt = null;
    schedule.impatientReactionAt = null;
    schedule.activeTurnKey = null;

    const hasAsso = match.tableTrick.some((play) => isAssoDiBastoni(play.card));
    const isFinalTrickOfHand = match.players.every((p) => p.hand.length === 0);
    const advanceDelayMs = getTrickCompleteAdvanceMs(hasAsso, isFinalTrickOfHand);
    if (schedule.trickAdvanceAt === null) {
      schedule.trickAdvanceAt = nowMs + advanceDelayMs;
    }

    const trickKey = `${match.roundIndex}-${match.trickIndex}`;
    if (schedule.lastTrickReactionKey !== trickKey) {
      schedule.lastTrickReactionKey = trickKey;
      const scopeKey = getTressetteHandReactionKey(match);
      const decision = evaluateTressetteBotTrickReaction({
        completedTrick: match.tableTrick,
        trickWinnerId: match.lastTrickWinnerId ?? '',
        players: match.players,
        allowRandomBeers: false,
        botPersonalities: Boolean(match.rules.botPersonalities),
        reactionCountsThisRound: syncRoundReactionCounts(schedule, scopeKey),
      });
      if (decision && consumeBotReactionQuota(schedule, scopeKey, decision.botId)) {
        schedule.lastManualRoundByBot[decision.botId] = match.roundIndex;
        schedule.botReaction = {
          botId: decision.botId,
          emoji: decision.reaction.emoji,
          text: decision.reaction.text,
          sentAt: nowMs,
        };
      }
    }
    return;
  }

  schedule.trickAdvanceAt = null;

  if (match.phase === 'ROUND_SUMMARY' || match.phase === 'GAME_OVER') {
    schedule.turnStartedAt = null;
    schedule.turnDeadlineAt = null;
    schedule.nextBotActionAt = null;
    schedule.impatientReactionAt = null;
    schedule.activeTurnKey = null;
    schedule.nextBeersAt = null;

    if (prevPhase === 'TRICK_COMPLETE') {
      const summaryKey = `summary-${match.roundIndex}`;
      const latestHand = match.history[match.history.length - 1];
      if (match.phase === 'ROUND_SUMMARY') {
        schedule.roundSummaryLockedUntil = latestHand?.leggeIvanTriggered
          ? nowMs + LEGGE_IVAN_OVERLAY_DURATION_MS
          : null;
      } else {
        schedule.roundSummaryLockedUntil = null;
      }
      if (latestHand && schedule.lastTrickReactionKey !== summaryKey) {
        schedule.lastTrickReactionKey = summaryKey;
        const scopeKey = getTressetteHandReactionKey(match);
        const decision = evaluateTressetteBotHandSummaryReaction({
          handEntry: latestHand,
          players: match.players,
          botPersonalities: Boolean(match.rules.botPersonalities),
          reactionCountsThisRound: syncRoundReactionCounts(schedule, scopeKey),
        });
        if (decision && consumeBotReactionQuota(schedule, scopeKey, decision.botId)) {
          schedule.lastManualRoundByBot[decision.botId] = match.roundIndex;
          schedule.botReaction = {
            botId: decision.botId,
            emoji: decision.reaction.emoji,
            text: decision.reaction.text,
            sentAt: nowMs,
          };
        }
      }
    } else if (match.phase !== 'ROUND_SUMMARY') {
      schedule.roundSummaryLockedUntil = null;
    }
    return;
  }

  schedule.roundSummaryLockedUntil = null;

  const activePlayer = match.players[match.turnIndex];
  if (!activePlayer) {
    schedule.turnStartedAt = null;
    schedule.turnDeadlineAt = null;
    schedule.nextBotActionAt = null;
    schedule.impatientReactionAt = null;
    schedule.activeTurnKey = null;
    return;
  }

  // Schedule occasional casual "Beers?" bot phrase during active play
  const hasBots = match.players.some((p) => p.isBot);
  if (hasBots && schedule.nextBeersAt === null) {
    schedule.nextBeersAt = nowMs + 3_500 + Math.round(Math.random() * 8_000);
  } else if (!hasBots) {
    schedule.nextBeersAt = null;
  }

  // Final card of hand has only 1 legal move -> smooth auto-play
  const isAutoLastCard = activePlayer.hand.length === 1;

  // Executable locked human premove (strictly validated against follow-suit & Trick-1 Bastoni)
  const executablePremove =
    !activePlayer.isBot && !isAutoLastCard
      ? getExecutableTressettePremove(match, activePlayer.id)
      : null;

  if (executablePremove) {
    schedule.nextBotActionAt = nowMs + PREMOVE_ACTION_DELAY_MS;
    schedule.turnStartedAt = null;
    schedule.turnDeadlineAt = null;
    schedule.impatientReactionAt = null;
    schedule.activeTurnKey = null;
    return;
  }

  if (activePlayer.isBot || isAutoLastCard) {
    schedule.nextBotActionAt = nowMs + BOT_ACTION_DELAY_MS;
    schedule.turnStartedAt = null;
    schedule.turnDeadlineAt = null;
    schedule.impatientReactionAt = null;
    schedule.activeTurnKey = null;
    return;
  }

  // Human turn
  schedule.nextBotActionAt = null;
  const tKey = computeTressetteTurnKey(match);
  const isNewHumanTurn = schedule.activeTurnKey !== tKey;
  if (isNewHumanTurn) {
    schedule.activeTurnKey = tKey;
    schedule.turnStartedAt = nowMs;
  } else if (schedule.turnStartedAt == null) {
    schedule.turnStartedAt = nowMs;
  }

  if (match.rules.turnTimerSeconds > 0) {
    if (isNewHumanTurn || schedule.turnDeadlineAt === null) {
      schedule.turnDeadlineAt = nowMs + match.rules.turnTimerSeconds * 1000;
    }
  } else {
    schedule.turnDeadlineAt = null;
  }

  if (hasBots && schedule.impatientTurnKey !== tKey) {
    schedule.impatientTurnKey = tKey;
    const impatientDelayMs =
      match.rules.turnTimerSeconds > 0
        ? Math.min(11_000, Math.max(7_000, Math.round(match.rules.turnTimerSeconds * 550)))
        : 11_000;
    schedule.impatientReactionAt = nowMs + impatientDelayMs;
  } else if (!hasBots) {
    schedule.impatientReactionAt = null;
  }
}

export const tressetteServerAdapter: ServerGameAdapter<TressetteRules, TressetteMatchState> = {
  gameType: 'tressette_perdere',
  minPlayers: TRESSETTE_MIN_PLAYERS,
  maxPlayers: TRESSETTE_MAX_PLAYERS,

  handlesAction(type: ClientWsMessage['type']): boolean {
    return TRESSETTE_ACTION_TYPES.has(type);
  },

  normalizeRules(raw: Partial<TressetteRules> | undefined): TressetteRules {
    return normalizeTressetteRules(raw);
  },

  adjustRulesForLobbyCount(rules: TressetteRules, _lobbyPlayerCount: number): TressetteRules {
    return rules;
  },

  validateStart(lobbyPlayers: readonly LobbyPlayer[]): GameStartValidation {
    if (lobbyPlayers.length < TRESSETTE_MIN_PLAYERS) {
      return {
        ok: false,
        message: `Servono almeno ${TRESSETTE_MIN_PLAYERS} pirati per iniziare Tressette a perdere.`,
      };
    }
    if (lobbyPlayers.length > TRESSETTE_MAX_PLAYERS) {
      return {
        ok: false,
        message: `Tressette a perdere supporta al massimo ${TRESSETTE_MAX_PLAYERS} pirati.`,
      };
    }
    return { ok: true };
  },

  resolveRulesForMatchStart(rules: TressetteRules, _lobbyPlayerCount: number): TressetteRules {
    return normalizeTressetteRules(rules);
  },

  isBotDifficultyRanked(rules: TressetteRules): boolean {
    return rules.botDifficulty === 'difficile' || rules.botDifficulty === 'maestro';
  },

  getMatchLuckContext(rules: TressetteRules): MatchLuckContext {
    return {
      tressetteTargetScore: rules.targetScore,
    };
  },

  createMatch(
    lobbyPlayers: readonly LobbyPlayer[],
    rules: TressetteRules,
    rng: () => number,
    options?: CreateServerMatchOptions
  ): TressetteMatchState {
    return createTressetteMatch([...lobbyPlayers], rules, rng, {
      randomizeSeating: true,
      randomizeDealer: true,
      specialRulesByPlayer: options?.specialRulesByPlayer,
    });
  },

  isGameOver(match: TressetteMatchState): boolean {
    return match.phase === 'GAME_OVER';
  },

  evaluateSoloAbandonStatus(match: TressetteMatchState, humanPlayerId: string) {
    return evaluateTressetteSoloAbandonStatus(match, humanPlayerId);
  },

  extractMatchScoreSummary(match: TressetteMatchState): MatchPlayerScoreSummary[] {
    return buildTressetteMatchPlayerStats(match).map((row) => ({
      playerId: row.playerId,
      rank: row.rank,
      isWinner: row.isWinner,
      tressette: row.tressette,
      badges: row.badges,
    }));
  },

  getPhase(match: TressetteMatchState): string {
    return match.phase;
  },

  getRoundIndex(match: TressetteMatchState): number {
    return match.roundIndex;
  },

  getReactionScopeKey(match: TressetteMatchState): string {
    return getTressetteHandReactionKey(match);
  },

  getPlayers(match: TressetteMatchState): readonly GameSeatSummary[] {
    return match.players;
  },

  convertPlayerToBot(match: TressetteMatchState, targetPlayerId: string): TressetteMatchState {
    return convertTressettePlayerToBot(match, targetPlayerId);
  },

  sanitizeMatchForViewer(match: TressetteMatchState, viewerUid: string): TressetteMatchState {
    return sanitizeTressetteMatchForViewer(match, viewerUid);
  },

  getActiveHumanTurnUid(
    match: TressetteMatchState,
    _schedule: Readonly<MatchScheduleState>
  ): string | null {
    if (match.phase !== 'PLAYING') {
      return null;
    }
    const activeSeat = match.players[match.turnIndex];
    if (activeSeat && !activeSeat.isBot) {
      return activeSeat.id;
    }
    return null;
  },

  getNudgeTarget(
    match: TressetteMatchState,
    _schedule: Readonly<MatchScheduleState>,
    _nowMs: number
  ): GameNudgeTarget | null {
    if (match.phase !== 'PLAYING') {
      return null;
    }
    const active = match.players[match.turnIndex];
    if (!active || active.isBot) {
      return null;
    }
    return { playerId: active.id, playerName: active.name };
  },

  buildTurnPushAlert(
    match: TressetteMatchState,
    roomCode: string,
    _activeHumanUid: string
  ): GameTurnPushAlert | null {
    if (match.phase !== 'PLAYING') {
      return null;
    }
    return {
      eventType: 'turn_play',
      eventKey: `turn_play:${roomCode}:r${match.roundIndex}:p${match.playedInRound.length}:t${match.turnIndex}`,
      title: 'È il tuo turno!',
      body: 'Tocca a te a Tressette: evita l’Asso di Bastoni!',
    };
  },

  applyGameAction({
    match,
    schedule,
    hostUid,
    uid,
    msg,
    nowMs,
    rng,
  }): GameActionResult<TressetteMatchState> {
    switch (msg.type) {
      case 'play_card': {
        if (match.phase !== 'PLAYING') {
          return { handled: true, ok: true, match, broadcastState: false };
        }
        if (match.roundIndex !== msg.roundIndex || match.turnIndex !== msg.turnIndex) {
          return { handled: true, ok: true, match, broadcastState: false };
        }
        const active = match.players[match.turnIndex];
        if (!active || active.isBot || active.id !== uid) {
          return {
            handled: true,
            ok: false,
            code: 'FORBIDDEN',
            message: 'Non è il tuo turno.',
          };
        }
        const card = active.hand.find((c) => c.id === msg.cardId);
        if (!card) {
          return {
            handled: true,
            ok: false,
            code: 'INVALID_ACTION',
            message: 'Carta non presente in mano.',
          };
        }
        const legalCards = getLegalCardsForTressettePlay({
          hand: active.hand,
          tableTrick: match.tableTrick,
          trickIndex: match.trickIndex,
        });
        if (!legalCards.some((c) => c.id === card.id)) {
          const isTrickOneBastoniBlocked =
            match.trickIndex === 0 &&
            card.suit === 'bastoni' &&
            active.hand.some((c) => c.suit !== 'bastoni');
          return {
            handled: true,
            ok: false,
            code: 'INVALID_ACTION',
            message: isTrickOneBastoniBlocked
              ? 'Nella prima presa non puoi giocare Bastoni se hai altre carte giocabili.'
              : 'Devi rispondere al seme d’uscita.',
          };
        }
        const prevPhase = match.phase;
        const prevRound = match.roundIndex;
        const nextMatch = pruneIllegalActivePremove(playTressetteCard(match, uid, card.id));
        refreshTressetteMatchSchedules(nextMatch, schedule, nowMs, prevPhase, prevRound);
        return { handled: true, ok: true, match: nextMatch, broadcastState: true };
      }

      case 'set_premove': {
        if (
          (match.phase !== 'PLAYING' && match.phase !== 'TRICK_COMPLETE') ||
          match.roundIndex !== msg.roundIndex
        ) {
          return { handled: true, ok: true, match, broadcastState: false };
        }
        const actor = match.players.find((p) => p.id === uid && !p.isBot);
        if (!actor) {
          return { handled: true, ok: true, match, broadcastState: false };
        }
        const card = actor.hand.find((c) => c.id === msg.cardId);
        if (!card) {
          return { handled: true, ok: true, match, broadcastState: false };
        }

        // If it already became this player's turn while the packet was in flight:
        // play immediately when legal, or silently clear premove if lead-suit/Trick-1 made it illegal.
        if (match.phase === 'PLAYING' && match.players[match.turnIndex]?.id === uid) {
          const legalCards = getLegalCardsForTressettePlay({
            hand: actor.hand,
            tableTrick: match.tableTrick,
            trickIndex: match.trickIndex,
          });
          if (legalCards.some((c) => c.id === card.id)) {
            const prevPhase = match.phase;
            const prevRound = match.roundIndex;
            const nextMatch = pruneIllegalActivePremove(playTressetteCard(match, uid, card.id));
            refreshTressetteMatchSchedules(nextMatch, schedule, nowMs, prevPhase, prevRound);
            return { handled: true, ok: true, match: nextMatch, broadcastState: true };
          }
          const cleared = clearTressettePremove(match, uid);
          refreshTressetteMatchSchedules(cleared, schedule, nowMs);
          return {
            handled: true,
            ok: true,
            match: cleared,
            broadcastState: cleared !== match,
          };
        }

        if (actor.hand.length <= 1) {
          return { handled: true, ok: true, match, broadcastState: false };
        }
        const nextMatch = setTressettePremove(match, uid, card.id);
        refreshTressetteMatchSchedules(nextMatch, schedule, nowMs);
        return { handled: true, ok: true, match: nextMatch, broadcastState: true };
      }

      case 'clear_premove': {
        if (
          (match.phase !== 'PLAYING' && match.phase !== 'TRICK_COMPLETE') ||
          match.roundIndex !== msg.roundIndex
        ) {
          return { handled: true, ok: true, match, broadcastState: false };
        }
        const nextMatch = clearTressettePremove(match, uid);
        if (nextMatch === match) {
          return { handled: true, ok: true, match, broadcastState: false };
        }
        refreshTressetteMatchSchedules(nextMatch, schedule, nowMs);
        return { handled: true, ok: true, match: nextMatch, broadcastState: true };
      }

      case 'next_round': {
        if (match.phase !== 'ROUND_SUMMARY' || match.roundIndex !== msg.roundIndex) {
          return { handled: true, ok: true, match, broadcastState: false };
        }
        if (schedule.roundSummaryLockedUntil && nowMs < schedule.roundSummaryLockedUntil) {
          return { handled: true, ok: true, match, broadcastState: false };
        }
        if (hostUid !== uid) {
          return {
            handled: true,
            ok: false,
            code: 'FORBIDDEN',
            message: 'Solo il capitano può avviare la prossima mano.',
          };
        }
        const prevPhase = match.phase;
        const prevRound = match.roundIndex;
        const nextMatch = startNextTressetteHand(match, rng);
        refreshTressetteMatchSchedules(nextMatch, schedule, nowMs, prevPhase, prevRound);
        return {
          handled: true,
          ok: true,
          match: nextMatch,
          broadcastState: true,
        };
      }

      default:
        return { handled: false };
    }
  },

  refreshMatchSchedules: refreshTressetteMatchSchedules,

  processMatchAlarmTick(
    match: TressetteMatchState,
    schedule: MatchScheduleState,
    nowMs: number
  ): { match: TressetteMatchState; changed: boolean } {
    let changed = false;

    // 1. Advance TRICK_COMPLETE
    if (
      match.phase === 'TRICK_COMPLETE' &&
      schedule.trickAdvanceAt !== null &&
      nowMs >= schedule.trickAdvanceAt
    ) {
      const prevPhase = match.phase;
      const prevRound = match.roundIndex;
      schedule.trickAdvanceAt = null;
      const nextMatch = pruneIllegalActivePremove(advanceAfterTressetteTrick(match));
      refreshTressetteMatchSchedules(nextMatch, schedule, nowMs, prevPhase, prevRound);
      schedule.updatedAt = nowMs;
      return { match: nextMatch, changed: true };
    }

    // 2. Bot turns, single-card auto-play & legal locked human premoves
    if (
      match.phase === 'PLAYING' &&
      schedule.nextBotActionAt !== null &&
      nowMs >= schedule.nextBotActionAt
    ) {
      const active = match.players[match.turnIndex];
      if (active) {
        const prevPhase = match.phase;
        const prevRound = match.roundIndex;

        const executablePremove =
          !active.isBot && active.hand.length > 1
            ? getExecutableTressettePremove(match, active.id)
            : null;
        if (executablePremove) {
          const nextMatch = pruneIllegalActivePremove(
            playTressetteCard(match, active.id, executablePremove.cardId)
          );
          refreshTressetteMatchSchedules(nextMatch, schedule, nowMs, prevPhase, prevRound);
          schedule.updatedAt = nowMs;
          return { match: nextMatch, changed: true };
        }

        if (active.hand.length === 1) {
          const nextMatch = pruneIllegalActivePremove(
            playTressetteCard(match, active.id, active.hand[0].id)
          );
          refreshTressetteMatchSchedules(nextMatch, schedule, nowMs, prevPhase, prevRound);
          schedule.updatedAt = nowMs;
          return { match: nextMatch, changed: true };
        }

        if (active.isBot && active.hand.length > 0) {
          const move = chooseTressetteBotPlay(match, active.id);
          const nextMatch = pruneIllegalActivePremove(
            playTressetteCard(match, active.id, move.id)
          );
          refreshTressetteMatchSchedules(nextMatch, schedule, nowMs, prevPhase, prevRound);
          schedule.updatedAt = nowMs;
          return { match: nextMatch, changed: true };
        }
      }

      // Defensive fallback if an illegal premove slipped through: clear & re-arm human turn
      const cleaned = pruneIllegalActivePremove(match);
      schedule.nextBotActionAt = null;
      refreshTressetteMatchSchedules(cleaned, schedule, nowMs);
      if (cleaned !== match) {
        schedule.updatedAt = nowMs;
        return { match: cleaned, changed: true };
      }
      changed = true;
    }

    // 3. Human decision timeout enforcement
    if (
      match.phase === 'PLAYING' &&
      schedule.turnDeadlineAt !== null &&
      nowMs >= schedule.turnDeadlineAt
    ) {
      const active = match.players[match.turnIndex];
      if (active && !active.isBot && active.hand.length > 0) {
        const prevPhase = match.phase;
        const prevRound = match.roundIndex;
        const move = chooseTressetteBotPlay(match, active.id);
        const nextMatch = pruneIllegalActivePremove(
          playTressetteCard(match, active.id, move.id)
        );
        refreshTressetteMatchSchedules(nextMatch, schedule, nowMs, prevPhase, prevRound);
        schedule.updatedAt = nowMs;
        return { match: nextMatch, changed: true };
      }
    }

    // 4. Impatient bot reaction on slow human turn
    if (
      match.phase === 'PLAYING' &&
      schedule.impatientReactionAt !== null &&
      nowMs >= schedule.impatientReactionAt
    ) {
      schedule.impatientReactionAt = null;
      const active = match.players[match.turnIndex];
      if (active && !active.isBot) {
        const scopeKey = getTressetteHandReactionKey(match);
        const picked = chooseTressetteImpatientBotReaction({
          players: match.players,
          activePlayerId: active.id,
          botPersonalities: Boolean(match.rules.botPersonalities),
          reactionCountsThisRound: syncRoundReactionCounts(schedule, scopeKey),
        });
        if (picked && consumeBotReactionQuota(schedule, scopeKey, picked.botId)) {
          schedule.lastManualRoundByBot[picked.botId] = match.roundIndex;
          schedule.botReaction = {
            botId: picked.botId,
            emoji: picked.reaction.emoji,
            text: picked.reaction.text,
            sentAt: nowMs,
          };
          schedule.updatedAt = nowMs;
          changed = true;
        }
      }
    }

    // 5. Occasional ambient "Beers?" bot phrase
    if (
      match.phase === 'PLAYING' &&
      schedule.nextBeersAt !== null &&
      nowMs >= schedule.nextBeersAt
    ) {
      schedule.nextBeersAt = nowMs + 6_000 + Math.round(Math.random() * 8_000);
      const scopeKey = getTressetteHandReactionKey(match);
      const decision = chooseTressetteAnytimeBeersBotReaction({
        players: match.players,
        roundIndex: match.roundIndex,
        lastManualRoundByBot: schedule.lastManualRoundByBot,
        botPersonalities: Boolean(match.rules.botPersonalities),
        reactionCountsThisRound: syncRoundReactionCounts(schedule, scopeKey),
      });
      if (decision && consumeBotReactionQuota(schedule, scopeKey, decision.botId)) {
        schedule.lastManualRoundByBot[decision.botId] = match.roundIndex;
        schedule.botReaction = {
          botId: decision.botId,
          emoji: decision.reaction.emoji,
          text: decision.reaction.text,
          sentAt: nowMs,
        };
        schedule.updatedAt = nowMs;
        changed = true;
      }
    }

    return { match, changed };
  },
};
