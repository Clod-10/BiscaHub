import type { CardInstance } from '../../../src/games/bisca/biscaEngine';
import type { MatchLuckContext } from '../../../src/games/elo';
import { evaluateBriscolaSoloAbandonStatus } from '../../../src/utils/soloAbandonPenalty';
import {
  advanceAfterBriscolaTrick,
  BRISCOLA_MAX_BID,
  BRISCOLA_MAX_PLAYERS,
  BRISCOLA_MAX_REACTIONS_PER_TRICK,
  BRISCOLA_MIN_PLAYERS,
  buildBriscolaMatchPlayerStats,
  callBriscolaCard,
  canPassBriscolaAuction,
  canRevealBriscolaPartner,
  clearBriscolaPremove,
  convertBriscolaPlayerToBot,
  createBriscolaMatch,
  getBriscolaAuctionBidBounds,
  getBriscolaAuctionTimeoutAction,
  getBriscolaTrickPoints,
  getBriscolaTrickReactionKey,
  getCallableBriscolaCards,
  getExecutableBriscolaPremove,
  normalizeBriscolaRules,
  passBriscolaAuction,
  playBriscolaCard,
  revealBriscolaPartner,
  setBriscolaPremove,
  startNextBriscolaHand,
  submitBriscolaBid,
  type BriscolaMatchState,
  type BriscolaRules,
} from '../../../src/games/briscola/briscolaEngine';
import {
  chooseBriscolaBotAuctionAction,
  chooseBriscolaBotCalledCard,
  chooseBriscolaBotPlay,
  getBriscolaTimeoutDifficultyForElo,
  shouldBriscolaBotRevealPartner,
} from '../../../src/games/briscola/briscolaAi';
import {
  BRISCOLA_BOT_PHRASE_PAUSE_MS,
  chooseBriscolaAnytimeBeersBotReaction,
  chooseBriscolaImpatientBotReaction,
  evaluateBriscolaBotHandSummaryReaction,
  evaluateBriscolaBotPrePlayReaction,
  evaluateBriscolaBotRevealReaction,
  evaluateBriscolaBotTrickReaction,
} from '../../../src/games/briscola/briscolaBotReactions';
import type { ClientWsMessage, LobbyPlayer } from '../../../src/services/realtimeProtocol';
import {
  BID_PAUSE_DURATION_MS,
  BOT_ACTION_DELAY_MS,
  PREMOVE_ACTION_DELAY_MS,
} from './biscaAdapter';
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

const BRISCOLA_ACTION_TYPES = new Set<ClientWsMessage['type']>([
  'briscola_bid',
  'briscola_pass',
  'briscola_call_card',
  'briscola_reveal_partner',
  'play_card',
  'set_premove',
  'clear_premove',
  'next_round',
]);

/** Duration of the brief modal pause when the Socio or 1vsALL caller is revealed (3s). */
export const BRISCOLA_REVEAL_PAUSE_DURATION_MS = 3_000;

function getTrickCompleteAdvanceMs(
  trickPoints: number,
  isFinalTrickOfHand: boolean
): number {
  const baseAdvanceMs = trickPoints >= 15 ? 1_650 : 1_150;
  return isFinalTrickOfHand ? Math.max(2_000, baseAdvanceMs) : baseAdvanceMs;
}

function computeBriscolaTurnKey(match: BriscolaMatchState): string {
  return `${match.roundIndex}-${match.trickIndex}-${match.phase}-${match.turnIndex}-${match.auction.actions.length}-${match.tableTrick.length}`;
}

function maybeTriggerBotPrePlayReaction(
  match: BriscolaMatchState,
  actorId: string,
  plannedCard: CardInstance | null,
  schedule: MatchScheduleState,
  nowMs: number
): boolean {
  if (
    match.phase !== 'PLAYING' ||
    !match.briscolaSuit ||
    match.tableTrick.length >= match.players.length
  ) {
    return false;
  }
  const turnKey = computeBriscolaTurnKey(match);
  if (schedule.lastBriscolaPrePlayKey === turnKey) {
    return false;
  }
  schedule.lastBriscolaPrePlayKey = turnKey;

  const scopeKey = getBriscolaTrickReactionKey(match);
  const decision = evaluateBriscolaBotPrePlayReaction({
    tableTrick: match.tableTrick,
    playedInRound: match.playedInRound,
    briscolaSuit: match.briscolaSuit,
    calledCard: match.calledCard,
    callerId: match.callerId,
    partnerId: match.partnerId,
    isSoloCall: match.isSoloCall,
    partnerRevealed: match.partnerRevealed,
    trickIndex: match.trickIndex,
    players: match.players,
    actorId,
    plannedCard,
    botPersonalities: Boolean(match.rules.botPersonalities),
    reactionCountsThisRound: syncRoundReactionCounts(schedule, scopeKey),
    maxReactionsPerRound: BRISCOLA_MAX_REACTIONS_PER_TRICK,
  });
  if (
    decision &&
    consumeBotReactionQuota(schedule, scopeKey, decision.botId, BRISCOLA_MAX_REACTIONS_PER_TRICK)
  ) {
    schedule.lastManualRoundByBot[decision.botId] = match.roundIndex;
    schedule.botReaction = {
      botId: decision.botId,
      emoji: decision.reaction.emoji,
      text: decision.reaction.text,
      sentAt: nowMs,
    };
    return true;
  }
  return false;
}

function maybeTriggerBotRevealReaction(
  match: BriscolaMatchState,
  revealerId: string,
  schedule: MatchScheduleState,
  nowMs: number
): void {
  const scopeKey = getBriscolaTrickReactionKey(match);
  const decision = evaluateBriscolaBotRevealReaction({
    revealerId,
    isSoloCall: match.isSoloCall,
    players: match.players,
    botPersonalities: Boolean(match.rules.botPersonalities),
    reactionCountsThisRound: syncRoundReactionCounts(schedule, scopeKey),
    maxReactionsPerRound: BRISCOLA_MAX_REACTIONS_PER_TRICK,
  });
  if (
    decision &&
    consumeBotReactionQuota(schedule, scopeKey, decision.botId, BRISCOLA_MAX_REACTIONS_PER_TRICK)
  ) {
    schedule.lastManualRoundByBot[decision.botId] = match.roundIndex;
    schedule.botReaction = {
      botId: decision.botId,
      emoji: decision.reaction.emoji,
      text: decision.reaction.text,
      sentAt: nowMs,
    };
  }
}

/**
 * Strict anti-cheat per-viewer state projection for Briscola a chiamata a 5:
 * - On `GAME_OVER`, returns the full match including all hands, history, and awardEvents.
 * - Before `GAME_OVER`:
 *   1. `awardEvents` are withheld (`[]`) until `GAME_OVER` so network payloads never leak
 *      secret trick/role badge triggers mid-match.
 *   2. Every other seat's hand is replaced with dummy hidden cards preserving exact `hand.length`.
 *   3. Other players' premove card IDs are masked (`hidden-premove`).
 *   4. Secret partner & solo call identity (`partnerId`, `isSoloCall`) are STRICTLY masked
 *      while `!partnerRevealed` and `phase !== 'ROUND_SUMMARY'`:
 *      - The secret partner (holder of `calledCard`) sees their own `partnerId` (`viewerUid`)
 *        and `isSoloCall: false`.
 *      - The solo caller (holder of `calledCard`) sees `partnerId: null` and `isSoloCall: true`.
 *      - Every other viewer (including a non-solo caller and every defender) ALWAYS receives
 *        `partnerId: null` and `isSoloCall: false` until `partnerRevealed === true`.
 */
export function sanitizeBriscolaMatchForViewer(
  match: BriscolaMatchState,
  viewerUid: string
): BriscolaMatchState {
  if (match.phase === 'GAME_OVER') {
    return match;
  }

  if (match.phase === 'ROUND_SUMMARY') {
    return {
      ...match,
      awardEvents: [],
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

  let visiblePartnerId: string | null = match.partnerId;
  let visibleIsSoloCall: boolean = match.isSoloCall;

  if (!match.partnerRevealed) {
    const viewerSeat = match.players.find((p) => p.id === viewerUid && !p.isBot);
    const viewerIsSecretPartner = Boolean(
      viewerSeat && !match.isSoloCall && match.partnerId === viewerUid
    );
    const viewerIsSoloCaller = Boolean(
      viewerSeat && match.isSoloCall && match.callerId === viewerUid
    );
    visiblePartnerId = viewerIsSecretPartner ? viewerUid : null;
    visibleIsSoloCall = viewerIsSoloCaller;
  }

  return {
    ...match,
    players: maskedPlayers,
    partnerId: visiblePartnerId,
    isSoloCall: visibleIsSoloCall,
    awardEvents: [],
    premoves: maskedPremoves,
  };
}

function refreshBriscolaMatchSchedules(
  match: BriscolaMatchState,
  schedule: MatchScheduleState,
  nowMs: number,
  prevPhase?: string,
  prevRoundIndex?: number,
  options?: { triggerDecisionPause?: boolean; triggerRevealPause?: boolean }
): void {
  const enteredCallCard =
    prevPhase === 'AUCTION' &&
    match.phase === 'CALL_CARD' &&
    prevRoundIndex === match.roundIndex;
  const callerSeatForPause = enteredCallCard
    ? match.players.find((p) => p.id === match.callerId)
    : undefined;
  const enteredCallCardForBot = enteredCallCard && Boolean(callerSeatForPause?.isBot);
  const enteredPlayingFromCall =
    prevPhase === 'CALL_CARD' &&
    match.phase === 'PLAYING' &&
    prevRoundIndex === match.roundIndex;
  const decisionPauseMs = options?.triggerRevealPause
    ? BRISCOLA_REVEAL_PAUSE_DURATION_MS
    : options?.triggerDecisionPause || enteredCallCardForBot || enteredPlayingFromCall
      ? BID_PAUSE_DURATION_MS
      : 0;
  const triggerDecisionPause = decisionPauseMs > 0;

  if (match.phase !== 'PLAYING') {
    schedule.pendingBriscolaBotPlay = null;
  }

  if (
    decisionPauseMs > 0 &&
    (match.phase === 'CALL_CARD' || match.phase === 'PLAYING' || match.phase === 'TRICK_COMPLETE')
  ) {
    schedule.bidPauseUntil = nowMs + decisionPauseMs;
  } else if (
    match.phase === 'AUCTION' ||
    match.phase === 'ROUND_SUMMARY' ||
    match.phase === 'GAME_OVER'
  ) {
    schedule.bidPauseUntil = null;
  } else if (match.phase === 'TRICK_COMPLETE' && schedule.trickAdvanceAt === null) {
    schedule.bidPauseUntil = null;
  } else if (schedule.bidPauseUntil !== null && nowMs >= schedule.bidPauseUntil) {
    schedule.bidPauseUntil = null;
  }

  schedule.roundSummaryLockedUntil = null;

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

    const trickPoints = getBriscolaTrickPoints(match.tableTrick);
    const isFinalTrickOfHand = match.players.every((p) => p.hand.length === 0);
    const advanceDelayMs = decisionPauseMs > 0
      ? decisionPauseMs
      : getTrickCompleteAdvanceMs(trickPoints, isFinalTrickOfHand);
    if (schedule.trickAdvanceAt === null || decisionPauseMs > 0) {
      schedule.trickAdvanceAt = nowMs + advanceDelayMs;
    }

    const trickKey = `${match.roundIndex}-${match.trickIndex}`;
    if (schedule.lastTrickReactionKey !== trickKey && match.briscolaSuit) {
      schedule.lastTrickReactionKey = trickKey;
      const scopeKey = getBriscolaTrickReactionKey(match);
      const decision = evaluateBriscolaBotTrickReaction({
        completedTrick: match.tableTrick,
        trickWinnerId: match.lastTrickWinnerId ?? '',
        briscolaSuit: match.briscolaSuit,
        trickIndex: match.trickIndex,
        partnerRevealed: match.partnerRevealed,
        callerId: match.callerId,
        partnerId: match.partnerId,
        players: match.players,
        allowRandomBeers: false,
        botPersonalities: Boolean(match.rules.botPersonalities),
        reactionCountsThisRound: syncRoundReactionCounts(schedule, scopeKey),
        maxReactionsPerRound: BRISCOLA_MAX_REACTIONS_PER_TRICK,
      });
      if (
        decision &&
        consumeBotReactionQuota(
          schedule,
          scopeKey,
          decision.botId,
          BRISCOLA_MAX_REACTIONS_PER_TRICK
        )
      ) {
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
      if (latestHand && schedule.lastTrickReactionKey !== summaryKey) {
        schedule.lastTrickReactionKey = summaryKey;
        const scopeKey = getBriscolaTrickReactionKey(match);
        const decision = evaluateBriscolaBotHandSummaryReaction({
          handEntry: latestHand,
          players: match.players,
          botPersonalities: Boolean(match.rules.botPersonalities),
          reactionCountsThisRound: syncRoundReactionCounts(schedule, scopeKey),
          maxReactionsPerRound: BRISCOLA_MAX_REACTIONS_PER_TRICK,
        });
        if (
          decision &&
          consumeBotReactionQuota(
            schedule,
            scopeKey,
            decision.botId,
            BRISCOLA_MAX_REACTIONS_PER_TRICK
          )
        ) {
          schedule.lastManualRoundByBot[decision.botId] = match.roundIndex;
          schedule.botReaction = {
            botId: decision.botId,
            emoji: decision.reaction.emoji,
            text: decision.reaction.text,
            sentAt: nowMs,
          };
        }
      }
    }
    return;
  }

  const activePlayer =
    match.phase === 'CALL_CARD'
      ? match.players.find((p) => p.id === match.callerId)
      : match.players[match.turnIndex];

  if (!activePlayer) {
    schedule.turnStartedAt = null;
    schedule.turnDeadlineAt = null;
    schedule.nextBotActionAt = null;
    schedule.impatientReactionAt = null;
    schedule.activeTurnKey = null;
    return;
  }

  const hasBots = match.players.some((p) => p.isBot);
  if (match.phase === 'PLAYING' && hasBots && (schedule.nextBeersAt === null || triggerDecisionPause)) {
    schedule.nextBeersAt = effectiveStartMs + 4_000 + Math.round(Math.random() * 8_000);
  } else if (match.phase !== 'PLAYING' || !hasBots) {
    schedule.nextBeersAt = null;
  }

  const isAutoLastCard = match.phase === 'PLAYING' && activePlayer.hand.length === 1;
  const executablePremove =
    match.phase === 'PLAYING' && !activePlayer.isBot && !isAutoLastCard
      ? getExecutableBriscolaPremove(match, activePlayer.id)
      : null;

  if (executablePremove) {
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

  // Human turn (AUCTION, CALL_CARD, or PLAYING)
  schedule.nextBotActionAt = null;
  const tKey = computeBriscolaTurnKey(match);
  const isNewHumanTurn = schedule.activeTurnKey !== tKey;
  if (isNewHumanTurn || triggerDecisionPause) {
    schedule.activeTurnKey = tKey;
    schedule.turnStartedAt = effectiveStartMs;
  } else if (schedule.turnStartedAt == null) {
    schedule.turnStartedAt = effectiveStartMs;
  }

  if (match.rules.turnTimerSeconds > 0) {
    if (isNewHumanTurn || triggerDecisionPause || schedule.turnDeadlineAt === null) {
      schedule.turnDeadlineAt = effectiveStartMs + match.rules.turnTimerSeconds * 1000;
    }
  } else {
    schedule.turnDeadlineAt = null;
  }

  if (hasBots && (schedule.impatientTurnKey !== tKey || triggerDecisionPause)) {
    schedule.impatientTurnKey = tKey;
    const impatientDelayMs =
      match.rules.turnTimerSeconds > 0
        ? Math.min(11_000, Math.max(7_000, Math.round(match.rules.turnTimerSeconds * 550)))
        : 11_000;
    schedule.impatientReactionAt = effectiveStartMs + impatientDelayMs;
  } else if (!hasBots) {
    schedule.impatientReactionAt = null;
  }

  // On a new active human PLAYING turn (no pause active), allow waiting bots to call `Carica!`
  if (
    hasBots &&
    match.phase === 'PLAYING' &&
    isNewHumanTurn &&
    (schedule.bidPauseUntil === null || schedule.bidPauseUntil <= nowMs)
  ) {
    maybeTriggerBotPrePlayReaction(match, activePlayer.id, null, schedule, nowMs);
  }
}

function getActiveHumanSeat(match: BriscolaMatchState) {
  if (match.phase === 'CALL_CARD') {
    const caller = match.players.find((p) => p.id === match.callerId);
    return caller && !caller.isBot ? caller : null;
  }
  if (match.phase === 'AUCTION' || match.phase === 'PLAYING') {
    const active = match.players[match.turnIndex];
    return active && !active.isBot ? active : null;
  }
  return null;
}

export const briscolaServerAdapter: ServerGameAdapter<BriscolaRules, BriscolaMatchState> = {
  gameType: 'briscola_chiamata',
  minPlayers: BRISCOLA_MIN_PLAYERS,
  maxPlayers: BRISCOLA_MAX_PLAYERS,
  maxReactionsPerScope: BRISCOLA_MAX_REACTIONS_PER_TRICK,

  handlesAction(type: ClientWsMessage['type']): boolean {
    return BRISCOLA_ACTION_TYPES.has(type);
  },

  normalizeRules(raw: Partial<BriscolaRules> | undefined): BriscolaRules {
    return normalizeBriscolaRules(raw);
  },

  adjustRulesForLobbyCount(rules: BriscolaRules, _lobbyPlayerCount: number): BriscolaRules {
    return rules;
  },

  validateStart(lobbyPlayers: readonly LobbyPlayer[]): GameStartValidation {
    if (lobbyPlayers.length < BRISCOLA_MIN_PLAYERS) {
      return {
        ok: false,
        message: `Briscola a 5 richiede esattamente ${BRISCOLA_MIN_PLAYERS} pirati.`,
      };
    }
    if (lobbyPlayers.length > BRISCOLA_MAX_PLAYERS) {
      return {
        ok: false,
        message: `Briscola a 5 supporta esattamente ${BRISCOLA_MAX_PLAYERS} pirati.`,
      };
    }
    return { ok: true };
  },

  resolveRulesForMatchStart(rules: BriscolaRules, _lobbyPlayerCount: number): BriscolaRules {
    return normalizeBriscolaRules(rules);
  },

  isBotDifficultyRanked(rules: BriscolaRules): boolean {
    return rules.botDifficulty === 'difficile' || rules.botDifficulty === 'maestro';
  },

  getMatchLuckContext(rules: BriscolaRules): MatchLuckContext {
    return {
      briscolaTargetScore: rules.targetScore,
    };
  },

  createMatch(
    lobbyPlayers: readonly LobbyPlayer[],
    rules: BriscolaRules,
    rng: () => number,
    _options?: CreateServerMatchOptions
  ): BriscolaMatchState {
    return createBriscolaMatch([...lobbyPlayers], rules, rng, {
      randomizeSeating: true,
      randomizeDealer: true,
    });
  },

  isGameOver(match: BriscolaMatchState): boolean {
    return match.phase === 'GAME_OVER';
  },

  evaluateSoloAbandonStatus(match: BriscolaMatchState, humanPlayerId: string) {
    return evaluateBriscolaSoloAbandonStatus(match, humanPlayerId);
  },

  extractMatchScoreSummary(match: BriscolaMatchState): MatchPlayerScoreSummary[] {
    return buildBriscolaMatchPlayerStats(match).map((row) => ({
      playerId: row.playerId,
      rank: row.rank,
      isWinner: row.isWinner,
      briscola: row.briscola,
      badges: row.badges,
    }));
  },

  getPhase(match: BriscolaMatchState): string {
    return match.phase;
  },

  getRoundIndex(match: BriscolaMatchState): number {
    return match.roundIndex;
  },

  getReactionScopeKey(match: BriscolaMatchState): string {
    return getBriscolaTrickReactionKey(match);
  },

  getPlayers(match: BriscolaMatchState): readonly GameSeatSummary[] {
    return match.players;
  },

  convertPlayerToBot(match: BriscolaMatchState, targetPlayerId: string): BriscolaMatchState {
    return convertBriscolaPlayerToBot(match, targetPlayerId);
  },

  sanitizeMatchForViewer(match: BriscolaMatchState, viewerUid: string): BriscolaMatchState {
    return sanitizeBriscolaMatchForViewer(match, viewerUid);
  },

  getActiveHumanTurnUid(
    match: BriscolaMatchState,
    schedule: Readonly<MatchScheduleState>,
    options?: { checkBidPauseExpiryAtMs?: number }
  ): string | null {
    const bidPauseActive =
      options?.checkBidPauseExpiryAtMs !== undefined
        ? Boolean(schedule.bidPauseUntil && options.checkBidPauseExpiryAtMs < schedule.bidPauseUntil)
        : schedule.bidPauseUntil !== null;
    if ((match.phase === 'CALL_CARD' || match.phase === 'PLAYING') && bidPauseActive) {
      return null;
    }
    const active = getActiveHumanSeat(match);
    if (!active) return null;
    if (match.phase === 'PLAYING' && active.hand.length > 1) {
      if (getExecutableBriscolaPremove(match, active.id)) {
        return null;
      }
    }
    return active.id;
  },

  getNudgeTarget(
    match: BriscolaMatchState,
    schedule: Readonly<MatchScheduleState>,
    nowMs: number
  ): GameNudgeTarget | null {
    const bidPauseActive = schedule.bidPauseUntil !== null && nowMs < schedule.bidPauseUntil;
    if ((match.phase === 'CALL_CARD' || match.phase === 'PLAYING') && bidPauseActive) {
      return null;
    }
    const active = getActiveHumanSeat(match);
    if (!active) return null;
    return { playerId: active.id, playerName: active.name };
  },

  buildTurnPushAlert(
    match: BriscolaMatchState,
    roomCode: string,
    _activeHumanUid: string
  ): GameTurnPushAlert | null {
    if (match.phase === 'AUCTION') {
      return {
        eventType: 'turn_bid',
        eventKey: `turn_bid:${roomCode}:r${match.roundIndex}:a${match.auction.actions.length}:t${match.turnIndex}`,
        title: 'È il tuo turno!',
        body: 'Tocca a te all’asta di Briscola a 5!',
      };
    }
    if (match.phase === 'CALL_CARD') {
      return {
        eventType: 'turn_bid',
        eventKey: `turn_bid:${roomCode}:r${match.roundIndex}:call:${match.callerId ?? ''}`,
        title: 'Hai vinto l’asta!',
        body: 'Scegli la carta da chiamare per la briscola!',
      };
    }
    if (match.phase === 'PLAYING') {
      return {
        eventType: 'turn_play',
        eventKey: `turn_play:${roomCode}:r${match.roundIndex}:p${match.playedInRound.length}:t${match.turnIndex}`,
        title: 'È il tuo turno!',
        body: 'Tocca a te a Briscola a 5: gioca una carta!',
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
  }): GameActionResult<BriscolaMatchState> {
    switch (msg.type) {
      case 'briscola_bid': {
        if (match.phase !== 'AUCTION') {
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
            message: 'Non è il tuo turno all’asta.',
          };
        }
        const bounds = getBriscolaAuctionBidBounds(match.auction);
        if (
          !bounds ||
          typeof msg.amount !== 'number' ||
          !Number.isInteger(msg.amount) ||
          msg.amount < bounds.minBid ||
          msg.amount > bounds.maxBid
        ) {
          return {
            handled: true,
            ok: false,
            code: 'INVALID_ACTION',
            message: `Offerta non valida (minimo ${bounds?.minBid ?? BRISCOLA_MAX_BID}, massimo ${BRISCOLA_MAX_BID}).`,
          };
        }
        const prevPhase = match.phase;
        const prevRound = match.roundIndex;
        const nextMatch = submitBriscolaBid(match, uid, msg.amount);
        refreshBriscolaMatchSchedules(nextMatch, schedule, nowMs, prevPhase, prevRound);
        return { handled: true, ok: true, match: nextMatch, broadcastState: true };
      }

      case 'briscola_pass': {
        if (match.phase !== 'AUCTION') {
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
            message: 'Non è il tuo turno all’asta.',
          };
        }
        if (!canPassBriscolaAuction(match, uid)) {
          return {
            handled: true,
            ok: false,
            code: 'INVALID_ACTION',
            message: 'Devi aprire l’asta con almeno 61 punti: il primo giocatore non può passare.',
          };
        }
        const prevPhase = match.phase;
        const prevRound = match.roundIndex;
        const nextMatch = passBriscolaAuction(match, uid);
        refreshBriscolaMatchSchedules(nextMatch, schedule, nowMs, prevPhase, prevRound);
        return { handled: true, ok: true, match: nextMatch, broadcastState: true };
      }

      case 'briscola_call_card': {
        if (match.phase !== 'CALL_CARD') {
          return { handled: true, ok: true, match, broadcastState: false };
        }
        if (schedule.bidPauseUntil !== null && nowMs < schedule.bidPauseUntil) {
          return { handled: true, ok: true, match, broadcastState: false };
        }
        if (match.roundIndex !== msg.roundIndex) {
          return { handled: true, ok: true, match, broadcastState: false };
        }
        const caller = match.players.find((p) => p.id === match.callerId);
        if (!caller || caller.isBot || caller.id !== uid) {
          return {
            handled: true,
            ok: false,
            code: 'FORBIDDEN',
            message: 'Solo chi ha vinto l’asta può chiamare la carta.',
          };
        }
        const callable = getCallableBriscolaCards(match, uid);
        if (!callable.some((c) => c.id === msg.cardId)) {
          return {
            handled: true,
            ok: false,
            code: 'INVALID_ACTION',
            message: 'Carta non chiamabile con le regole di questa stanza.',
          };
        }
        const prevPhase = match.phase;
        const prevRound = match.roundIndex;
        const nextMatch = callBriscolaCard(match, uid, msg.cardId);
        refreshBriscolaMatchSchedules(nextMatch, schedule, nowMs, prevPhase, prevRound);
        return { handled: true, ok: true, match: nextMatch, broadcastState: true };
      }

      case 'briscola_reveal_partner': {
        // Allowed at ANY time during PLAYING (even out of turn!) for secret partner or solo caller
        if (match.phase !== 'PLAYING' || match.roundIndex !== msg.roundIndex) {
          return { handled: true, ok: true, match, broadcastState: false };
        }
        const actor = match.players.find((p) => p.id === uid && !p.isBot);
        if (!actor || !canRevealBriscolaPartner(match, uid)) {
          return {
            handled: true,
            ok: false,
            code: 'FORBIDDEN',
            message: 'Non puoi rivelarti in questo momento.',
          };
        }
        const nextMatch = revealBriscolaPartner(match, uid);
        schedule.pendingBriscolaBotPlay = null;
        maybeTriggerBotRevealReaction(nextMatch, uid, schedule, nowMs);
        refreshBriscolaMatchSchedules(nextMatch, schedule, nowMs, match.phase, match.roundIndex, {
          triggerRevealPause: true,
        });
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
        const wasRevealed = match.partnerRevealed;
        const prevPhase = match.phase;
        const prevRound = match.roundIndex;
        schedule.pendingBriscolaBotPlay = null;
        const nextMatch = playBriscolaCard(match, uid, card.id);
        const revealedNow = !wasRevealed && nextMatch.partnerRevealed;
        if (revealedNow && nextMatch.phase === 'PLAYING') {
          maybeTriggerBotRevealReaction(nextMatch, uid, schedule, nowMs);
        }
        refreshBriscolaMatchSchedules(nextMatch, schedule, nowMs, prevPhase, prevRound, {
          triggerRevealPause: revealedNow,
        });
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
        const bidPauseActive = schedule.bidPauseUntil !== null && nowMs < schedule.bidPauseUntil;
        if (match.phase === 'PLAYING' && match.players[match.turnIndex]?.id === uid) {
          if (bidPauseActive) {
            if (actor.hand.length <= 1) {
              return { handled: true, ok: true, match, broadcastState: false };
            }
            const nextMatch = setBriscolaPremove(match, uid, card.id, {
              allowActiveTurn: true,
            });
            refreshBriscolaMatchSchedules(nextMatch, schedule, nowMs);
            return { handled: true, ok: true, match: nextMatch, broadcastState: true };
          }
          const wasRevealed = match.partnerRevealed;
          const prevPhase = match.phase;
          const prevRound = match.roundIndex;
          schedule.pendingBriscolaBotPlay = null;
          const nextMatch = playBriscolaCard(match, uid, card.id);
          const revealedNow = !wasRevealed && nextMatch.partnerRevealed;
          if (revealedNow && nextMatch.phase === 'PLAYING') {
            maybeTriggerBotRevealReaction(nextMatch, uid, schedule, nowMs);
          }
          refreshBriscolaMatchSchedules(nextMatch, schedule, nowMs, prevPhase, prevRound, {
            triggerRevealPause: revealedNow,
          });
          return { handled: true, ok: true, match: nextMatch, broadcastState: true };
        }
        if (actor.hand.length <= 1) {
          return { handled: true, ok: true, match, broadcastState: false };
        }
        const nextMatch = setBriscolaPremove(match, uid, card.id);
        refreshBriscolaMatchSchedules(nextMatch, schedule, nowMs);
        return { handled: true, ok: true, match: nextMatch, broadcastState: true };
      }

      case 'clear_premove': {
        if (
          (match.phase !== 'PLAYING' && match.phase !== 'TRICK_COMPLETE') ||
          match.roundIndex !== msg.roundIndex
        ) {
          return { handled: true, ok: true, match, broadcastState: false };
        }
        const nextMatch = clearBriscolaPremove(match, uid);
        if (nextMatch === match) {
          return { handled: true, ok: true, match, broadcastState: false };
        }
        refreshBriscolaMatchSchedules(nextMatch, schedule, nowMs);
        return { handled: true, ok: true, match: nextMatch, broadcastState: true };
      }

      case 'next_round': {
        if (match.phase !== 'ROUND_SUMMARY' || match.roundIndex !== msg.roundIndex) {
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
        const nextMatch = startNextBriscolaHand(match, rng);
        refreshBriscolaMatchSchedules(nextMatch, schedule, nowMs, prevPhase, prevRound);
        return { handled: true, ok: true, match: nextMatch, broadcastState: true };
      }

      default:
        return { handled: false };
    }
  },

  refreshMatchSchedules: refreshBriscolaMatchSchedules,

  processMatchAlarmTick(
    match: BriscolaMatchState,
    schedule: MatchScheduleState,
    nowMs: number
  ): { match: BriscolaMatchState; changed: boolean } {
    let changed = false;

    // 0. Clear expired decision pause banner
    if (
      match.phase !== 'TRICK_COMPLETE' &&
      schedule.bidPauseUntil !== null &&
      nowMs >= schedule.bidPauseUntil
    ) {
      schedule.bidPauseUntil = null;
      refreshBriscolaMatchSchedules(match, schedule, nowMs);
      changed = true;
    }

    // 1. Advance TRICK_COMPLETE
    if (
      match.phase === 'TRICK_COMPLETE' &&
      schedule.trickAdvanceAt !== null &&
      nowMs >= schedule.trickAdvanceAt
    ) {
      const prevPhase = match.phase;
      const prevRound = match.roundIndex;
      schedule.trickAdvanceAt = null;
      const nextMatch = advanceAfterBriscolaTrick(match);
      refreshBriscolaMatchSchedules(nextMatch, schedule, nowMs, prevPhase, prevRound);
      schedule.updatedAt = nowMs;
      return { match: nextMatch, changed: true };
    }

    // 2. Bot turns (AUCTION, CALL_CARD, PLAYING), single-card auto-play & locked premoves
    if (
      (match.phase === 'AUCTION' || match.phase === 'CALL_CARD' || match.phase === 'PLAYING') &&
      (schedule.bidPauseUntil === null || nowMs >= schedule.bidPauseUntil) &&
      schedule.nextBotActionAt !== null &&
      nowMs >= schedule.nextBotActionAt
    ) {
      const prevPhase = match.phase;
      const prevRound = match.roundIndex;

      if (match.phase === 'AUCTION') {
        const active = match.players[match.turnIndex];
        if (active && active.isBot) {
          const decision = chooseBriscolaBotAuctionAction(match, active.id);
          const nextMatch =
            decision.type === 'bid'
              ? submitBriscolaBid(match, active.id, decision.amount)
              : passBriscolaAuction(match, active.id);
          refreshBriscolaMatchSchedules(nextMatch, schedule, nowMs, prevPhase, prevRound);
          schedule.updatedAt = nowMs;
          return { match: nextMatch, changed: true };
        }
      } else if (match.phase === 'CALL_CARD') {
        const caller = match.players.find((p) => p.id === match.callerId);
        if (caller && caller.isBot) {
          const cardId = chooseBriscolaBotCalledCard(match, caller.id);
          const nextMatch = callBriscolaCard(match, caller.id, cardId);
          refreshBriscolaMatchSchedules(nextMatch, schedule, nowMs, prevPhase, prevRound);
          schedule.updatedAt = nowMs;
          return { match: nextMatch, changed: true };
        }
      } else if (match.phase === 'PLAYING') {
        // Tactical bot reveal runs as its own step so the 5s reveal pause plays before the next card!
        if (!match.partnerRevealed) {
          const revealerId = match.isSoloCall ? match.callerId : match.partnerId;
          const revealerSeat = revealerId
            ? match.players.find((p) => p.id === revealerId)
            : undefined;
          if (
            revealerSeat &&
            revealerSeat.isBot &&
            canRevealBriscolaPartner(match, revealerSeat.id) &&
            shouldBriscolaBotRevealPartner(match, revealerSeat.id)
          ) {
            const nextMatch = revealBriscolaPartner(match, revealerSeat.id);
            schedule.pendingBriscolaBotPlay = null;
            maybeTriggerBotRevealReaction(nextMatch, revealerSeat.id, schedule, nowMs);
            refreshBriscolaMatchSchedules(nextMatch, schedule, nowMs, prevPhase, prevRound, {
              triggerRevealPause: true,
            });
            schedule.updatedAt = nowMs;
            return { match: nextMatch, changed: true };
          }
        }

        const active = match.players[match.turnIndex];
        if (active) {
          const executablePremove =
            !active.isBot && active.hand.length > 1
              ? getExecutableBriscolaPremove(match, active.id)
              : null;
          if (executablePremove) {
            const wasRevealed = match.partnerRevealed;
            schedule.pendingBriscolaBotPlay = null;
            const nextMatch = playBriscolaCard(match, active.id, executablePremove.cardId);
            const revealedNow = !wasRevealed && nextMatch.partnerRevealed;
            if (revealedNow && nextMatch.phase === 'PLAYING') {
              maybeTriggerBotRevealReaction(nextMatch, active.id, schedule, nowMs);
            }
            refreshBriscolaMatchSchedules(nextMatch, schedule, nowMs, prevPhase, prevRound, {
              triggerRevealPause: revealedNow,
            });
            schedule.updatedAt = nowMs;
            return { match: nextMatch, changed: true };
          }

          if (active.hand.length === 1) {
            const wasRevealed = match.partnerRevealed;
            schedule.pendingBriscolaBotPlay = null;
            const nextMatch = playBriscolaCard(match, active.id, active.hand[0].id);
            const revealedNow = !wasRevealed && nextMatch.partnerRevealed;
            if (revealedNow && nextMatch.phase === 'PLAYING') {
              maybeTriggerBotRevealReaction(nextMatch, active.id, schedule, nowMs);
            }
            refreshBriscolaMatchSchedules(nextMatch, schedule, nowMs, prevPhase, prevRound, {
              triggerRevealPause: revealedNow,
            });
            schedule.updatedAt = nowMs;
            return { match: nextMatch, changed: true };
          }

          if (active.isBot && active.hand.length > 0) {
            const turnKey = computeBriscolaTurnKey(match);
            let moveCardId: string;
            if (
              schedule.pendingBriscolaBotPlay &&
              schedule.pendingBriscolaBotPlay.turnKey === turnKey &&
              schedule.pendingBriscolaBotPlay.botId === active.id &&
              active.hand.some((c) => c.id === schedule.pendingBriscolaBotPlay!.cardId)
            ) {
              moveCardId = schedule.pendingBriscolaBotPlay.cardId;
              schedule.pendingBriscolaBotPlay = null;
            } else {
              schedule.pendingBriscolaBotPlay = null;
              const planned = chooseBriscolaBotPlay(match, active.id);
              const emittedPhrase = maybeTriggerBotPrePlayReaction(
                match,
                active.id,
                planned,
                schedule,
                nowMs
              );
              if (emittedPhrase) {
                schedule.pendingBriscolaBotPlay = {
                  turnKey,
                  botId: active.id,
                  cardId: planned.id,
                };
                schedule.nextBotActionAt = nowMs + BRISCOLA_BOT_PHRASE_PAUSE_MS;
                schedule.updatedAt = nowMs;
                return { match, changed: true };
              }
              moveCardId = planned.id;
            }
            const wasRevealed = match.partnerRevealed;
            const nextMatch = playBriscolaCard(match, active.id, moveCardId);
            const revealedNow = !wasRevealed && nextMatch.partnerRevealed;
            if (revealedNow && nextMatch.phase === 'PLAYING') {
              maybeTriggerBotRevealReaction(nextMatch, active.id, schedule, nowMs);
            }
            refreshBriscolaMatchSchedules(nextMatch, schedule, nowMs, prevPhase, prevRound, {
              triggerRevealPause: revealedNow,
            });
            schedule.updatedAt = nowMs;
            return { match: nextMatch, changed: true };
          }
        }
      }

      schedule.nextBotActionAt = null;
      refreshBriscolaMatchSchedules(match, schedule, nowMs);
      changed = true;
    }

    // 3. Human decision timeout enforcement
    if (
      (match.phase === 'AUCTION' || match.phase === 'CALL_CARD' || match.phase === 'PLAYING') &&
      (schedule.bidPauseUntil === null || nowMs >= schedule.bidPauseUntil) &&
      schedule.turnDeadlineAt !== null &&
      nowMs >= schedule.turnDeadlineAt
    ) {
      const prevPhase = match.phase;
      const prevRound = match.roundIndex;

      if (match.phase === 'AUCTION') {
        const active = match.players[match.turnIndex];
        if (active && !active.isBot) {
          const fallback = getBriscolaAuctionTimeoutAction(match, active.id);
          const nextMatch =
            fallback.type === 'bid'
              ? submitBriscolaBid(match, active.id, fallback.amount)
              : passBriscolaAuction(match, active.id);
          refreshBriscolaMatchSchedules(nextMatch, schedule, nowMs, prevPhase, prevRound);
          schedule.updatedAt = nowMs;
          return { match: nextMatch, changed: true };
        }
      } else if (match.phase === 'CALL_CARD') {
        const caller = match.players.find((p) => p.id === match.callerId);
        if (caller && !caller.isBot) {
          // Closest AI tier to the player's real ELO (anonymous -> principiante 1000)
          const humanElo = schedule.playerRatingsByUid?.[caller.id]?.elo ?? null;
          const timeoutTier = getBriscolaTimeoutDifficultyForElo(humanElo);
          const cardId = chooseBriscolaBotCalledCard(match, caller.id, timeoutTier);
          const nextMatch = callBriscolaCard(match, caller.id, cardId);
          refreshBriscolaMatchSchedules(nextMatch, schedule, nowMs, prevPhase, prevRound);
          schedule.updatedAt = nowMs;
          return { match: nextMatch, changed: true };
        }
      } else if (match.phase === 'PLAYING') {
        const active = match.players[match.turnIndex];
        if (active && !active.isBot && active.hand.length > 0) {
          const humanElo = schedule.playerRatingsByUid?.[active.id]?.elo ?? null;
          const timeoutTier = getBriscolaTimeoutDifficultyForElo(humanElo);
          const move = chooseBriscolaBotPlay(match, active.id, timeoutTier);
          const wasRevealed = match.partnerRevealed;
          schedule.pendingBriscolaBotPlay = null;
          const nextMatch = playBriscolaCard(match, active.id, move.id);
          const revealedNow = !wasRevealed && nextMatch.partnerRevealed;
          if (revealedNow && nextMatch.phase === 'PLAYING') {
            maybeTriggerBotRevealReaction(nextMatch, active.id, schedule, nowMs);
          }
          refreshBriscolaMatchSchedules(nextMatch, schedule, nowMs, prevPhase, prevRound, {
            triggerRevealPause: revealedNow,
          });
          schedule.updatedAt = nowMs;
          return { match: nextMatch, changed: true };
        }
      }
    }

    // 4. Impatient bot reaction on slow human turn
    if (
      (match.phase === 'AUCTION' || match.phase === 'CALL_CARD' || match.phase === 'PLAYING') &&
      schedule.impatientReactionAt !== null &&
      nowMs >= schedule.impatientReactionAt
    ) {
      schedule.impatientReactionAt = null;
      const active = getActiveHumanSeat(match);
      if (active) {
        const scopeKey = getBriscolaTrickReactionKey(match);
        const picked = chooseBriscolaImpatientBotReaction({
          players: match.players,
          activePlayerId: active.id,
          botPersonalities: Boolean(match.rules.botPersonalities),
          reactionCountsThisRound: syncRoundReactionCounts(schedule, scopeKey),
          maxReactionsPerRound: BRISCOLA_MAX_REACTIONS_PER_TRICK,
        });
        if (
          picked &&
          consumeBotReactionQuota(
            schedule,
            scopeKey,
            picked.botId,
            BRISCOLA_MAX_REACTIONS_PER_TRICK
          )
        ) {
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

    // 5. Occasional ambient "Beers?" bot phrase during active play
    if (
      match.phase === 'PLAYING' &&
      schedule.nextBeersAt !== null &&
      nowMs >= schedule.nextBeersAt
    ) {
      schedule.nextBeersAt = nowMs + 6_000 + Math.round(Math.random() * 8_000);
      const scopeKey = getBriscolaTrickReactionKey(match);
      const decision = chooseBriscolaAnytimeBeersBotReaction({
        players: match.players,
        roundIndex: match.roundIndex,
        lastManualRoundByBot: schedule.lastManualRoundByBot,
        botPersonalities: Boolean(match.rules.botPersonalities),
        reactionCountsThisRound: syncRoundReactionCounts(schedule, scopeKey),
        maxReactionsPerRound: BRISCOLA_MAX_REACTIONS_PER_TRICK,
      });
      if (
        decision &&
        consumeBotReactionQuota(
          schedule,
          scopeKey,
          decision.botId,
          BRISCOLA_MAX_REACTIONS_PER_TRICK
        )
      ) {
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
