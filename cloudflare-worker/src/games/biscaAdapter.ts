import {
  advanceAfterTrick,
  boundMatchAwardEventsForFirestore,
  canSimulateBiscaBotsToEnd,
  clearMatchPremove,
  convertPlayerToBot as convertBiscaPlayerToBot,
  createMatch as createBiscaMatch,
  DEFAULT_BISCA_RULES,
  getBiscaHandReactionKey,
  getCardsForRound,
  getForbiddenDeclaration,
  isAceOfDenari,
  playCard,
  setMatchPremove,
  startNextRound,
  submitDeclaration,
  type AceDenariChoice,
  type BiscaMatchState,
  type BiscaRules,
  type CardInstance,
} from '../../../src/games/bisca/biscaEngine';
import { simulateBiscaBotsToEnd } from '../../../src/games/bisca/biscaSimulation';
import {
  chooseBotDeclaration,
  chooseBotPlay,
} from '../../../src/games/bisca/biscaAi';
import {
  chooseAnytimeBeersBotReaction,
  chooseImpatientBotReaction,
  evaluateBotTrickReaction,
} from '../../../src/games/bisca/botReactions';
import { buildBiscaMatchPlayerStats, type MatchLuckContext } from '../../../src/games/elo';
import { LEGGE_IVAN_OVERLAY_DURATION_MS } from '../../../src/utils/handHelpers';
import { evaluateBiscaSoloAbandonStatus } from '../../../src/utils/soloAbandonPenalty';
import type { ClientWsMessage, LobbyPlayer } from '../../../src/services/realtimeProtocol';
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

export const BID_PAUSE_DURATION_MS = 5_000;
export const BOT_ACTION_DELAY_MS = 650;
export const PREMOVE_ACTION_DELAY_MS = 140;

const VALID_LIVES = new Set([1, 2, 3, 5]);
const VALID_CARDS = new Set([3, 4, 5, 6, 8]);
const VALID_TIMERS = new Set([0, 15, 20, 30]);
const VALID_DIFFICULTIES = new Set(['principiante', 'intermedio', 'difficile', 'maestro']);

const BISCA_ACTION_TYPES = new Set<ClientWsMessage['type']>([
  'bid',
  'play_card',
  'set_premove',
  'clear_premove',
  'next_round',
  'simulate_to_end',
]);

export function normalizeBiscaRules(raw: Partial<BiscaRules> | undefined): BiscaRules {
  const initialLives =
    raw && VALID_LIVES.has(Number(raw.initialLives))
      ? (Number(raw.initialLives) as BiscaRules['initialLives'])
      : DEFAULT_BISCA_RULES.initialLives;
  const initialCards =
    raw && VALID_CARDS.has(Number(raw.initialCards))
      ? (Number(raw.initialCards) as BiscaRules['initialCards'])
      : DEFAULT_BISCA_RULES.initialCards;
  const turnTimerSeconds =
    raw && VALID_TIMERS.has(Number(raw.turnTimerSeconds))
      ? (Number(raw.turnTimerSeconds) as BiscaRules['turnTimerSeconds'])
      : DEFAULT_BISCA_RULES.turnTimerSeconds;
  const botDifficulty =
    raw && typeof raw.botDifficulty === 'string' && VALID_DIFFICULTIES.has(raw.botDifficulty)
      ? (raw.botDifficulty as BiscaRules['botDifficulty'])
      : DEFAULT_BISCA_RULES.botDifficulty;
  const bonusLifeOnBlindWin = initialLives > 1 ? Boolean(raw?.bonusLifeOnBlindWin) : false;
  const ghostViewOnEliminated =
    raw?.ghostViewOnEliminated === undefined
      ? Boolean(DEFAULT_BISCA_RULES.ghostViewOnEliminated)
      : Boolean(raw.ghostViewOnEliminated);
  const botPersonalities =
    raw?.botPersonalities === undefined
      ? Boolean(DEFAULT_BISCA_RULES.botPersonalities)
      : Boolean(raw.botPersonalities);

  return {
    initialLives,
    initialCards,
    turnTimerSeconds,
    botDifficulty,
    bonusLifeOnBlindWin,
    ghostViewOnEliminated,
    botPersonalities,
  };
}

function getTrickCompleteAdvanceMs(
  hasLiveStamps: boolean,
  isFinalTrickOfRound: boolean
): number {
  const extraPauseMs = hasLiveStamps ? 2_000 : 0;
  const baseAdvanceMs = 1_150 + extraPauseMs;
  return isFinalTrickOfRound ? Math.max(2_000, baseAdvanceMs) : baseAdvanceMs;
}

function countLiveTrapAwards(match: BiscaMatchState): number {
  return (match.awardEvents ?? []).filter(
    (ev) =>
      ev.kind === 'attonnato' ||
      ev.kind === 'piccionato' ||
      ev.kind === 'serpente' ||
      ev.kind === 'marraffa'
  ).length;
}

function computeTurnKey(match: BiscaMatchState): string {
  return `${match.roundIndex}-${match.phase}-${match.turnIndex}-${match.tableTrick.length}`;
}

/**
 * Anti-cheat per-viewer state projection for Bisca:
 * - Normal rounds: viewer only receives their own real hand; other players' hands are masked.
 * - 1-card blind rounds: viewer sees opponents' real cards; viewer's OWN card is masked
 *   UNLESS it's their turn to play and it's Asso di Denari (needed for MAX/MIN choice modal).
 * - Vista Fantasma: eliminated players receive all real hands when `ghostViewOnEliminated` is enabled.
 */
export function sanitizeBiscaMatchForViewer(
  match: BiscaMatchState,
  viewerUid: string
): BiscaMatchState {
  if (match.phase === 'GAME_OVER' || match.phase === 'ROUND_SUMMARY') {
    return match;
  }

  const cardsCount = getCardsForRound(match.roundIndex, match.roundSequence);
  const isBlindRound = cardsCount === 1;
  const viewer = match.players.find((p) => p.id === viewerUid && !p.isBot);
  const canGhostPeek = Boolean(match.rules.ghostViewOnEliminated && viewer?.eliminated);
  const activePlayer = match.players[match.turnIndex];

  const maskedPlayers = match.players.map((player, pIdx) => {
    const isSelf = player.id === viewerUid && !player.isBot;
    let shouldReveal = false;

    if (canGhostPeek) {
      shouldReveal = true;
    } else if (isBlindRound) {
      if (!isSelf) {
        shouldReveal = true;
      } else if (
        match.phase === 'PLAYING' &&
        activePlayer?.id === viewerUid &&
        !activePlayer.isBot &&
        player.hand.length === 1 &&
        isAceOfDenari(player.hand[0])
      ) {
        shouldReveal = true;
      }
    } else {
      shouldReveal = isSelf;
    }

    if (shouldReveal) {
      return player;
    }

    const hiddenHand: CardInstance[] = player.hand.map((_, cIdx) => ({
      id: `hidden-${pIdx}-${cIdx}`,
      suit: 'bastoni',
      rank: 1,
    }));
    return { ...player, hand: hiddenHand };
  });

  // Mask other players' premove card IDs (keep playerId so "Premove pronta" badge works without leaking card!)
  const maskedPremoves = (match.premoves ?? []).map((pm) =>
    pm.playerId === viewerUid
      ? pm
      : { playerId: pm.playerId, cardId: 'hidden-premove' }
  );

  return {
    ...match,
    players: maskedPlayers,
    premoves: maskedPremoves,
  };
}

function refreshBiscaMatchSchedules(
  match: BiscaMatchState,
  schedule: MatchScheduleState,
  nowMs: number,
  prevPhase?: string,
  prevRoundIndex?: number
): void {
  const cardsCount = getCardsForRound(match.roundIndex, match.roundSequence);
  const isBlindRound = cardsCount === 1;

  // Trigger 5s post-dealer pause when transitioning BIDDING -> PLAYING on 2+ card rounds
  if (
    prevPhase === 'BIDDING' &&
    match.phase === 'PLAYING' &&
    prevRoundIndex === match.roundIndex &&
    !isBlindRound
  ) {
    schedule.bidPauseUntil = nowMs + BID_PAUSE_DURATION_MS;
  } else if (
    match.phase === 'BIDDING' ||
    match.phase === 'ROUND_SUMMARY' ||
    match.phase === 'GAME_OVER'
  ) {
    schedule.bidPauseUntil = null;
  } else if (schedule.bidPauseUntil !== null && nowMs >= schedule.bidPauseUntil) {
    schedule.bidPauseUntil = null;
  }

  const effectiveStartMs =
    schedule.bidPauseUntil !== null && schedule.bidPauseUntil > nowMs
      ? schedule.bidPauseUntil
      : nowMs;

  if (match.phase === 'TRICK_COMPLETE') {
    schedule.turnStartedAt = null;
    schedule.turnDeadlineAt = null;
    schedule.nextBotActionAt = null;
    schedule.impatientReactionAt = null;
    schedule.activeTurnKey = null;
    const allTraps = (match.awardEvents ?? []).filter(
      (
        ev
      ): ev is {
        kind: 'attonnato' | 'piccionato' | 'serpente' | 'marraffa';
        playerId: string;
        roundNumber: number;
      } =>
        ev.kind === 'attonnato' ||
        ev.kind === 'piccionato' ||
        ev.kind === 'serpente' ||
        ev.kind === 'marraffa'
    );
    const newlyAdded = allTraps.slice(schedule.lastTrickAwardCount);
    const hasLiveStamps = newlyAdded.length > 0;
    const isFinalTrickOfRound = !match.players.some((p) => !p.eliminated && p.hand.length > 0);
    const advanceDelayMs = getTrickCompleteAdvanceMs(hasLiveStamps, isFinalTrickOfRound);
    if (schedule.trickAdvanceAt === null) {
      schedule.trickAdvanceAt = nowMs + advanceDelayMs;
    }

    // Contextual bot reaction for Attonnato/Piccionato/Serpiente
    const completedTricks = match.players.reduce((acc, p) => acc + p.tricksWon, 0);
    const trickKey = `${match.roundIndex}-${completedTricks}`;
    if (schedule.lastTrickReactionKey !== trickKey) {
      schedule.lastTrickReactionKey = trickKey;
      const scopeKey = getBiscaHandReactionKey(match);
      const decision = evaluateBotTrickReaction({
        trickAwards: newlyAdded,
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

  // Leaving TRICK_COMPLETE resets trick timers and updates baseline trap award count
  schedule.trickAdvanceAt = null;
  schedule.lastTrickAwardCount = countLiveTrapAwards(match);

  if (match.phase === 'ROUND_SUMMARY' || match.phase === 'GAME_OVER') {
    schedule.turnStartedAt = null;
    schedule.turnDeadlineAt = null;
    schedule.nextBotActionAt = null;
    schedule.impatientReactionAt = null;
    schedule.activeTurnKey = null;
    schedule.nextBeersAt = null;
    if (match.phase === 'ROUND_SUMMARY') {
      if (prevPhase === 'TRICK_COMPLETE') {
        schedule.roundSummaryLockedUntil = match.history[match.history.length - 1]?.leggeIvanTriggered
          ? nowMs + LEGGE_IVAN_OVERLAY_DURATION_MS
          : null;
      }
    } else {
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

  // Schedule occasional casual Beers? bot phrase during BIDDING/PLAYING
  const hasAliveBots = match.players.some((p) => p.isBot && !p.eliminated);
  if (hasAliveBots && schedule.nextBeersAt === null) {
    schedule.nextBeersAt = effectiveStartMs + 3_500 + Math.round(Math.random() * 8_000);
  } else if (!hasAliveBots) {
    schedule.nextBeersAt = null;
  }

  const isSingleCardPlay = match.phase === 'PLAYING' && activePlayer.hand.length === 1;
  const isHumanSingleAce =
    isSingleCardPlay && !activePlayer.isBot && isAceOfDenari(activePlayer.hand[0]);
  const isAutoLastCard = isSingleCardPlay && !isHumanSingleAce;

  const activePremove =
    match.phase === 'PLAYING' && !isBlindRound && !isSingleCardPlay && !activePlayer.isBot
      ? (match.premoves ?? []).find((pm) => pm.playerId === activePlayer.id) ?? null
      : null;

  if (activePremove && activePlayer.hand.some((c) => c.id === activePremove.cardId)) {
    schedule.nextBotActionAt = effectiveStartMs + PREMOVE_ACTION_DELAY_MS;
    schedule.turnStartedAt = null;
    schedule.turnDeadlineAt = null;
    schedule.impatientReactionAt = null;
    schedule.activeTurnKey = null;
    return;
  }

  if (activePlayer.isBot || isAutoLastCard) {
    schedule.nextBotActionAt = effectiveStartMs + BOT_ACTION_DELAY_MS;
    schedule.turnStartedAt = null;
    schedule.turnDeadlineAt = null;
    schedule.impatientReactionAt = null;
    schedule.activeTurnKey = null;
    return;
  }

  // Human turn
  schedule.nextBotActionAt = null;
  const tKey = computeTurnKey(match);
  const isNewHumanTurn = schedule.activeTurnKey !== tKey;
  if (isNewHumanTurn) {
    schedule.activeTurnKey = tKey;
    schedule.turnStartedAt = effectiveStartMs;
  } else if (schedule.turnStartedAt == null) {
    schedule.turnStartedAt = effectiveStartMs;
  }
  if (match.rules.turnTimerSeconds > 0) {
    if (isNewHumanTurn || schedule.turnDeadlineAt === null) {
      schedule.turnDeadlineAt = effectiveStartMs + match.rules.turnTimerSeconds * 1000;
    }
  } else {
    schedule.turnDeadlineAt = null;
  }

  if (hasAliveBots && schedule.impatientTurnKey !== tKey) {
    schedule.impatientTurnKey = tKey;
    const impatientDelayMs =
      match.rules.turnTimerSeconds > 0
        ? Math.min(11_000, Math.max(7_000, Math.round(match.rules.turnTimerSeconds * 550)))
        : 11_000;
    schedule.impatientReactionAt = effectiveStartMs + impatientDelayMs;
  } else if (!hasAliveBots) {
    schedule.impatientReactionAt = null;
  }
}

export const biscaServerAdapter: ServerGameAdapter<BiscaRules, BiscaMatchState> = {
  gameType: 'bisca',
  minPlayers: 2,
  maxPlayers: 8,

  handlesAction(type: ClientWsMessage['type']): boolean {
    return BISCA_ACTION_TYPES.has(type);
  },

  normalizeRules(raw: Partial<BiscaRules> | undefined): BiscaRules {
    return normalizeBiscaRules(raw);
  },

  adjustRulesForLobbyCount(rules: BiscaRules, lobbyPlayerCount: number): BiscaRules {
    if (lobbyPlayerCount <= 5 && rules.initialCards === 6) {
      return { ...rules, initialCards: 8 };
    }
    return rules;
  },

  validateStart(lobbyPlayers: readonly LobbyPlayer[]): GameStartValidation {
    if (lobbyPlayers.length < 2) {
      return { ok: false, message: 'Servono almeno 2 pirati per iniziare.' };
    }
    if (lobbyPlayers.length > 8) {
      return { ok: false, message: 'La Bisca supporta al massimo 8 pirati.' };
    }
    return { ok: true };
  },

  resolveRulesForMatchStart(rules: BiscaRules, lobbyPlayerCount: number): BiscaRules {
    return lobbyPlayerCount < 4 ? { ...rules, bonusLifeOnBlindWin: false } : rules;
  },

  isBotDifficultyRanked(rules: BiscaRules): boolean {
    return rules.botDifficulty === 'difficile' || rules.botDifficulty === 'maestro';
  },

  getMatchLuckContext(rules: BiscaRules): MatchLuckContext {
    return {
      initialLives: rules.initialLives,
      initialCards: rules.initialCards,
    };
  },

  createMatch(
    lobbyPlayers: readonly LobbyPlayer[],
    rules: BiscaRules,
    rng: () => number,
    options?: CreateServerMatchOptions
  ): BiscaMatchState {
    return createBiscaMatch([...lobbyPlayers], rules, rng, {
      randomizeSeating: true,
      randomizeDealer: true,
      specialRulesByPlayer: options?.specialRulesByPlayer,
    });
  },

  isGameOver(match: BiscaMatchState): boolean {
    return match.phase === 'GAME_OVER';
  },

  evaluateSoloAbandonStatus(match: BiscaMatchState, humanPlayerId: string) {
    return evaluateBiscaSoloAbandonStatus(match, humanPlayerId);
  },

  extractMatchScoreSummary(match: BiscaMatchState): MatchPlayerScoreSummary[] {
    return buildBiscaMatchPlayerStats(match).map((row) => ({
      playerId: row.playerId,
      rank: row.rank,
      isWinner: row.isWinner,
      bisca: {
        roundsPlayed: row.roundsPlayed,
        exactBids: row.exactBids,
        livesLost: row.livesLost,
      },
      badges: row.badges,
    }));
  },

  getPhase(match: BiscaMatchState): string {
    return match.phase;
  },

  getRoundIndex(match: BiscaMatchState): number {
    return match.roundIndex;
  },

  getReactionScopeKey(match: BiscaMatchState): string {
    return getBiscaHandReactionKey(match);
  },

  getPlayers(match: BiscaMatchState): readonly GameSeatSummary[] {
    return match.players;
  },

  convertPlayerToBot(match: BiscaMatchState, targetPlayerId: string): BiscaMatchState {
    return convertBiscaPlayerToBot(match, targetPlayerId);
  },

  sanitizeMatchForViewer(match: BiscaMatchState, viewerUid: string): BiscaMatchState {
    return sanitizeBiscaMatchForViewer(match, viewerUid);
  },

  getActiveHumanTurnUid(
    match: BiscaMatchState,
    schedule: Readonly<MatchScheduleState>,
    options?: { checkBidPauseExpiryAtMs?: number }
  ): string | null {
    const phase = match.phase;
    const bidPauseActive =
      options?.checkBidPauseExpiryAtMs !== undefined
        ? Boolean(schedule.bidPauseUntil && options.checkBidPauseExpiryAtMs < schedule.bidPauseUntil)
        : schedule.bidPauseUntil !== null;
    const activeSeat = match.players[match.turnIndex];
    if (
      activeSeat &&
      !activeSeat.isBot &&
      (phase === 'BIDDING' || (phase === 'PLAYING' && !bidPauseActive))
    ) {
      if (phase === 'PLAYING') {
        const cardsCount = getCardsForRound(match.roundIndex, match.roundSequence);
        const isBlindRound = cardsCount === 1;
        const hasReadyPremove =
          !isBlindRound &&
          activeSeat.hand.length > 1 &&
          (match.premoves ?? []).some(
            (pm) =>
              pm.playerId === activeSeat.id &&
              activeSeat.hand.some((c) => c.id === pm.cardId)
          );
        if (hasReadyPremove) {
          return null;
        }
      }
      return activeSeat.id;
    }
    return null;
  },

  getNudgeTarget(
    match: BiscaMatchState,
    schedule: Readonly<MatchScheduleState>,
    nowMs: number
  ): GameNudgeTarget | null {
    if (match.phase !== 'BIDDING' && match.phase !== 'PLAYING') {
      return null;
    }
    const bidPauseActive = schedule.bidPauseUntil !== null && nowMs < schedule.bidPauseUntil;
    if (match.phase === 'PLAYING' && bidPauseActive) {
      return null;
    }
    const active = match.players[match.turnIndex];
    if (!active || active.isBot || active.eliminated) {
      return null;
    }
    return { playerId: active.id, playerName: active.name };
  },

  buildTurnPushAlert(
    match: BiscaMatchState,
    roomCode: string,
    _activeHumanUid: string
  ): GameTurnPushAlert | null {
    if (match.phase === 'BIDDING') {
      return {
        eventType: 'turn_bid',
        eventKey: `turn_bid:${roomCode}:r${match.roundIndex}:t${match.turnIndex}`,
        title: 'È il tuo turno di dichiarare!',
        body: 'Quanti anni sull’Olandese betti?',
      };
    }
    if (match.phase === 'PLAYING') {
      return {
        eventType: 'turn_play',
        eventKey: `turn_play:${roomCode}:r${match.roundIndex}:p${match.playedInRound?.length ?? 0}:t${match.turnIndex}`,
        title: 'È il tuo turno!',
        body: 'Butta una carta e attonna il serpiente!',
      };
    }
    return null;
  },

  applyGameAction({
    match,
    schedule,
    hostUid,
    uid,
    msg,
    nowMs,
    rng,
  }): GameActionResult<BiscaMatchState> {
    switch (msg.type) {
      case 'bid': {
        if (match.phase !== 'BIDDING') {
          return { handled: true, ok: true, match, broadcastState: false };
        }
        if (match.roundIndex !== msg.roundIndex || match.turnIndex !== msg.turnIndex) {
          return { handled: true, ok: true, match, broadcastState: false };
        }
        const activeBidder = match.players[match.turnIndex];
        if (!activeBidder || activeBidder.isBot || activeBidder.id !== uid) {
          return {
            handled: true,
            ok: false,
            code: 'FORBIDDEN',
            message: 'Non è il tuo turno di dichiarare.',
          };
        }
        const cardsCount = getCardsForRound(match.roundIndex, match.roundSequence);
        if (!Number.isInteger(msg.value) || msg.value < 0 || msg.value > cardsCount) {
          return {
            handled: true,
            ok: false,
            code: 'INVALID_ACTION',
            message: 'Dichiarazione non valida.',
          };
        }
        const forbidden = getForbiddenDeclaration(match, match.turnIndex);
        if (forbidden !== null && msg.value === forbidden) {
          return {
            handled: true,
            ok: false,
            code: 'INVALID_ACTION',
            message: `Come mazziere non puoi dichiarare ${forbidden}.`,
          };
        }
        const prevPhase = match.phase;
        const prevRound = match.roundIndex;
        const nextMatch = submitDeclaration(match, uid, msg.value);
        refreshBiscaMatchSchedules(nextMatch, schedule, nowMs, prevPhase, prevRound);
        return { handled: true, ok: true, match: nextMatch, broadcastState: true };
      }

      case 'play_card': {
        if (match.phase !== 'PLAYING') {
          return { handled: true, ok: true, match, broadcastState: false };
        }
        if (schedule.bidPauseUntil !== null && nowMs < schedule.bidPauseUntil) {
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
        const aceChoice: AceDenariChoice | undefined = isAceOfDenari(card)
          ? msg.aceChoice === 'min'
            ? 'min'
            : 'max'
          : undefined;
        const prevPhase = match.phase;
        const prevRound = match.roundIndex;
        const nextMatch = playCard(match, uid, card.id, aceChoice);
        nextMatch.awardEvents = boundMatchAwardEventsForFirestore(nextMatch.awardEvents ?? []);
        refreshBiscaMatchSchedules(nextMatch, schedule, nowMs, prevPhase, prevRound);
        return { handled: true, ok: true, match: nextMatch, broadcastState: true };
      }

      case 'set_premove': {
        if (
          (match.phase !== 'PLAYING' && match.phase !== 'TRICK_COMPLETE') ||
          match.roundIndex !== msg.roundIndex
        ) {
          return { handled: true, ok: true, match, broadcastState: false };
        }
        const cardsCount = getCardsForRound(match.roundIndex, match.roundSequence);
        if (cardsCount === 1) {
          return { handled: true, ok: true, match, broadcastState: false };
        }
        const actor = match.players.find((p) => p.id === uid && !p.eliminated && !p.isBot);
        if (!actor || !actor.hand.some((c) => c.id === msg.cardId)) {
          return { handled: true, ok: true, match, broadcastState: false };
        }
        const card = actor.hand.find((c) => c.id === msg.cardId)!;
        const aceChoice: AceDenariChoice | undefined = isAceOfDenari(card)
          ? msg.aceChoice === 'min'
            ? 'min'
            : 'max'
          : undefined;

        // If it already became this player's turn:
        // - if bid pause is over, play immediately;
        // - if bid pause is still active, allow locking a premove for the 1st-to-act player.
        const bidPauseActive = schedule.bidPauseUntil !== null && nowMs < schedule.bidPauseUntil;
        if (match.phase === 'PLAYING' && match.players[match.turnIndex]?.id === uid) {
          if (bidPauseActive) {
            if (actor.hand.length <= 1) {
              return { handled: true, ok: true, match, broadcastState: false };
            }
            const nextMatch = setMatchPremove(match, uid, card.id, aceChoice, {
              allowActiveTurn: true,
            });
            refreshBiscaMatchSchedules(nextMatch, schedule, nowMs);
            return { handled: true, ok: true, match: nextMatch, broadcastState: true };
          }
          const prevPhase = match.phase;
          const prevRound = match.roundIndex;
          const nextMatch = playCard(match, uid, card.id, aceChoice);
          nextMatch.awardEvents = boundMatchAwardEventsForFirestore(nextMatch.awardEvents ?? []);
          refreshBiscaMatchSchedules(nextMatch, schedule, nowMs, prevPhase, prevRound);
          return { handled: true, ok: true, match: nextMatch, broadcastState: true };
        }

        if (actor.hand.length <= 1) {
          return { handled: true, ok: true, match, broadcastState: false };
        }
        const nextMatch = setMatchPremove(match, uid, card.id, aceChoice);
        refreshBiscaMatchSchedules(nextMatch, schedule, nowMs);
        return { handled: true, ok: true, match: nextMatch, broadcastState: true };
      }

      case 'clear_premove': {
        if (
          (match.phase !== 'PLAYING' && match.phase !== 'TRICK_COMPLETE') ||
          match.roundIndex !== msg.roundIndex
        ) {
          return { handled: true, ok: true, match, broadcastState: false };
        }
        const nextMatch = clearMatchPremove(match, uid);
        if (nextMatch === match) {
          return { handled: true, ok: true, match, broadcastState: false };
        }
        refreshBiscaMatchSchedules(nextMatch, schedule, nowMs);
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
            message: 'Solo il capitano può avviare il prossimo round.',
          };
        }
        const prevPhase = match.phase;
        const prevRound = match.roundIndex;
        const nextMatch = startNextRound(match, rng);
        refreshBiscaMatchSchedules(nextMatch, schedule, nowMs, prevPhase, prevRound);
        return {
          handled: true,
          ok: true,
          match: nextMatch,
          broadcastState: true,
        };
      }

      case 'simulate_to_end': {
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
            message: 'Solo il capitano può simulare la partita fino alla fine.',
          };
        }
        if (!canSimulateBiscaBotsToEnd(match)) {
          return {
            handled: true,
            ok: false,
            code: 'INVALID_ACTION',
            message:
              'La simulazione rapida è disponibile solo quando restano in vita esclusivamente bot.',
          };
        }
        const prevPhase = match.phase;
        const prevRound = match.roundIndex;
        const nextMatch = simulateBiscaBotsToEnd(match, { rng });
        nextMatch.awardEvents = boundMatchAwardEventsForFirestore(nextMatch.awardEvents ?? []);
        refreshBiscaMatchSchedules(nextMatch, schedule, nowMs, prevPhase, prevRound);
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

  refreshMatchSchedules: refreshBiscaMatchSchedules,

  processMatchAlarmTick(
    match: BiscaMatchState,
    schedule: MatchScheduleState,
    nowMs: number
  ): { match: BiscaMatchState; changed: boolean } {
    let changed = false;

    // 3. Clear expired bid pause banner
    if (schedule.bidPauseUntil !== null && nowMs >= schedule.bidPauseUntil) {
      schedule.bidPauseUntil = null;
      refreshBiscaMatchSchedules(match, schedule, nowMs);
      changed = true;
    }

    // 4. Advance TRICK_COMPLETE
    if (
      match.phase === 'TRICK_COMPLETE' &&
      schedule.trickAdvanceAt !== null &&
      nowMs >= schedule.trickAdvanceAt
    ) {
      const prevPhase = match.phase;
      const prevRound = match.roundIndex;
      schedule.trickAdvanceAt = null;
      const nextMatch = advanceAfterTrick(match);
      refreshBiscaMatchSchedules(nextMatch, schedule, nowMs, prevPhase, prevRound);
      schedule.updatedAt = nowMs;
      return { match: nextMatch, changed: true };
    }

    // 5. Bot turns, 1-card auto-play & locked human premoves
    if (
      (match.phase === 'BIDDING' || match.phase === 'PLAYING') &&
      (schedule.bidPauseUntil === null || nowMs >= schedule.bidPauseUntil) &&
      schedule.nextBotActionAt !== null &&
      nowMs >= schedule.nextBotActionAt
    ) {
      const active = match.players[match.turnIndex];
      if (active) {
        const prevPhase = match.phase;
        const prevRound = match.roundIndex;
        const cardsCount = getCardsForRound(match.roundIndex, match.roundSequence);
        const isBlindRound = cardsCount === 1;

        if (match.phase === 'BIDDING' && active.isBot) {
          const bid = chooseBotDeclaration(match, active.id);
          const nextMatch = submitDeclaration(match, active.id, bid);
          refreshBiscaMatchSchedules(nextMatch, schedule, nowMs, prevPhase, prevRound);
          schedule.updatedAt = nowMs;
          return { match: nextMatch, changed: true };
        }

        if (match.phase === 'PLAYING') {
          const pm =
            !active.isBot && !isBlindRound && active.hand.length > 1
              ? (match.premoves ?? []).find((entry) => entry.playerId === active.id)
              : undefined;
          if (pm && active.hand.some((c) => c.id === pm.cardId)) {
            const nextMatch = playCard(match, active.id, pm.cardId, pm.aceChoice);
            nextMatch.awardEvents = boundMatchAwardEventsForFirestore(nextMatch.awardEvents ?? []);
            refreshBiscaMatchSchedules(nextMatch, schedule, nowMs, prevPhase, prevRound);
            schedule.updatedAt = nowMs;
            return { match: nextMatch, changed: true };
          }
          if (active.hand.length === 1) {
            const lastCard = active.hand[0];
            if (active.isBot || !isAceOfDenari(lastCard)) {
              const aceChoice: AceDenariChoice | undefined = isAceOfDenari(lastCard)
                ? (active.declaration ?? 0) > active.tricksWon
                  ? 'max'
                  : 'min'
                : undefined;
              const nextMatch = playCard(match, active.id, lastCard.id, aceChoice);
              nextMatch.awardEvents = boundMatchAwardEventsForFirestore(nextMatch.awardEvents ?? []);
              refreshBiscaMatchSchedules(nextMatch, schedule, nowMs, prevPhase, prevRound);
              schedule.updatedAt = nowMs;
              return { match: nextMatch, changed: true };
            }
          }
          if (active.isBot && active.hand.length > 0) {
            const move = chooseBotPlay(match, active.id);
            const nextMatch = playCard(match, active.id, move.cardId, move.aceChoice);
            nextMatch.awardEvents = boundMatchAwardEventsForFirestore(nextMatch.awardEvents ?? []);
            refreshBiscaMatchSchedules(nextMatch, schedule, nowMs, prevPhase, prevRound);
            schedule.updatedAt = nowMs;
            return { match: nextMatch, changed: true };
          }
        }
      }
      schedule.nextBotActionAt = null;
    }

    // 6. Human decision timeout enforcement
    if (
      (match.phase === 'BIDDING' || match.phase === 'PLAYING') &&
      (schedule.bidPauseUntil === null || nowMs >= schedule.bidPauseUntil) &&
      schedule.turnDeadlineAt !== null &&
      nowMs >= schedule.turnDeadlineAt
    ) {
      const active = match.players[match.turnIndex];
      if (active && !active.isBot) {
        const prevPhase = match.phase;
        const prevRound = match.roundIndex;
        let nextMatch = match;
        if (match.phase === 'BIDDING') {
          const autoBid = chooseBotDeclaration(match, active.id);
          nextMatch = submitDeclaration(match, active.id, autoBid);
        } else if (active.hand.length > 0) {
          if (active.hand.length === 1 && isAceOfDenari(active.hand[0])) {
            nextMatch = playCard(match, active.id, active.hand[0].id, 'max');
          } else {
            const move = chooseBotPlay(match, active.id);
            nextMatch = playCard(match, active.id, move.cardId, move.aceChoice);
          }
          nextMatch.awardEvents = boundMatchAwardEventsForFirestore(nextMatch.awardEvents ?? []);
        }
        refreshBiscaMatchSchedules(nextMatch, schedule, nowMs, prevPhase, prevRound);
        schedule.updatedAt = nowMs;
        return { match: nextMatch, changed: true };
      }
    }

    // 7. Impatient bot reaction on slow human turn
    if (
      (match.phase === 'BIDDING' || match.phase === 'PLAYING') &&
      schedule.impatientReactionAt !== null &&
      nowMs >= schedule.impatientReactionAt
    ) {
      schedule.impatientReactionAt = null;
      const active = match.players[match.turnIndex];
      if (active && !active.isBot) {
        const scopeKey = getBiscaHandReactionKey(match);
        const picked = chooseImpatientBotReaction({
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

    // 8. Occasional casual "Beers?" bot phrase
    if (
      (match.phase === 'BIDDING' || match.phase === 'PLAYING') &&
      schedule.nextBeersAt !== null &&
      nowMs >= schedule.nextBeersAt
    ) {
      schedule.nextBeersAt = nowMs + 6_000 + Math.round(Math.random() * 8_000);
      const scopeKey = getBiscaHandReactionKey(match);
      const decision = chooseAnytimeBeersBotReaction({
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
