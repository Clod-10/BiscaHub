import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUpDown,
  AtSign,
  Award,
  Bell,
  BellOff,
  BellRing,
  BookOpen,
  Bot,
  Check,
  Eye,
  EyeOff,
  Heart,
  History,
  Lock,
  LogOut,
  MessageCircle,
  MessageSquare,
  Palette,
  RotateCcw,
  Vibrate,
  Volume2,
  VolumeX,
  Waves,
  X,
} from 'lucide-react';
import {
  advanceAfterTrick,
  chooseBotDeclaration,
  chooseBotPlay,
  clearMatchPremove,
  computeBidBalanceInfo,
  computeMatchStandings,
  computeRoundSummaryRows,
  getCardsForRound,
  getFinalStandingsAwardSuffix,
  getForbiddenDeclaration,
  getLegalCardsForPlay,
  getLeggeIvanPlayerIds,
  isAceOfDenari,
  PIRATE_AWARD_DEFINITIONS,
  playCard,
  resolveTrickWinner,
  setMatchPremove,
  startNextRound,
  submitDeclaration,
  type AceDenariChoice,
  type BidBalanceInfo,
  type BiscaMatchState,
  type MatchPremove,
  type PlayedCard,
} from '../game/biscaEngine';
import {
  ACE_ARTWORKS,
  ACE_DENARI_NO_PARROT_ARTWORK,
  buildCardDef,
  COTTON_PARROT_FLYING_SPRITE,
} from '../data/deck';
import { PirateCard } from './PirateCard';
import { PirateCompassIcon } from './PirateCompassIcon';
import { ParrotFlightOverlay } from './ParrotFlightOverlay';
import { HistoryDrawer } from './HistoryDrawer';
import { prebakePokemonWatermarks } from './PokemonWatermark';
import { TableFeltBackground } from './TableFeltBackground';
import { RoomLiveChat } from './RoomLiveChat';
import { shouldShowRoomLiveChat } from '../utils/liveChat';
import { soundFx } from '../utils/sound';
import {
  BID_BALANCE_BANNER_DURATION_MS,
  getCounterClockwiseOpponentLayout,
  getDesktopHandContainerClass,
  getMobileFanMetrics,
  getSavedVibrationEnabled,
  getTrickCompleteTimings,
  isMobileVibrationSupported,
  PARROT_FLIGHT_DURATION_MS,
  PIRATE_QUICK_REACTIONS,
  resolveGameTableKeyAction,
  resolvePremoveConfirmationTransition,
  saveVibrationEnabled,
  shouldAceDenariShowParrotFled,
  shouldPlayCountdownTick,
  shouldShowBidBalanceBanner,
  shouldTriggerPiccionatoParrotFlight,
  sortHandCards,
  triggerMobileVibration,
  type HandSortMode,
} from '../utils/handHelpers';
import {
  getSavedTableTheme,
  getTableThemeConfig,
  preloadTableThemeAssets,
  saveTableTheme,
  TABLE_THEMES,
  type TableThemeId,
} from '../utils/tableThemes';
import {
  CARD_BACK_OPTIONS,
  getSavedCardBack,
  preloadCardBackAssets,
  saveCardBack,
  type CardBackId,
} from '../utils/cardBacks';
import {
  collectIncomingReactions,
  firestoreTimestampToMillis,
  getGuestStuckTurnRecoveryDelayMs,
  getHostTakeoverCandidateRank,
  getTimeoutDispatchDelayMs,
  resolveOnlinePlayerStatus,
  type RoomBotReaction,
  type RoomReaction,
  type RoomTurnNudgePayload,
} from '../services/roomService';
import {
  chooseAnytimeBeersBotReaction,
  chooseImpatientBotReaction,
  collectAutoBidReactions,
  evaluateBotTrickReaction,
} from '../game/botReactions';
import { useNotificationControl } from '../hooks/useNotificationControl';
import { createWakeLockController } from '../utils/wakeLock';

interface VisibleReactionBubble {
  emoji: string;
  text: string;
  key: string;
  expiresAt: number;
}

export interface OnlineGameActions {
  bid: (value: number, roundIndex: number, turnIndex: number) => boolean;
  playCard: (
    cardId: string,
    roundIndex: number,
    turnIndex: number,
    aceChoice?: AceDenariChoice
  ) => boolean;
  setPremove: (cardId: string, roundIndex: number, aceChoice?: AceDenariChoice) => boolean;
  clearPremove: (roundIndex: number) => boolean;
  nextRound: (roundIndex: number) => boolean;
}

interface GameTableProps {
  match: BiscaMatchState;
  humanId: string;
  humanName?: string;
  roomCode?: string;
  isOnline: boolean;
  isHost: boolean;
  isLocalNetworkOnline?: boolean;
  hostUid?: string;
  hostPingAt?: unknown;
  playerPings?: Record<string, unknown>;
  offlineUids?: readonly string[];
  playingPingBlocked?: boolean;
  serverClockOffsetMs?: number;
  turnStartedAt?: number | null;
  turnDeadlineAt?: number | null;
  bidPauseUntil?: number | null;
  lastNudgeAt?: number | null;
  reactionCountsThisRound?: Record<string, number>;
  activeTurnNudge?: RoomTurnNudgePayload | null;
  onNudgeTurn?: () => void;
  rulesOpen?: boolean;
  roomError?: string | null;
  onDismissRoomError?: () => void;
  reactions?: Record<string, RoomReaction>;
  botReaction?: RoomBotReaction;
  rematchReadyUids?: readonly string[];
  chatOpen?: boolean;
  chatUnreadCount?: number;
  chatUnreadMentioned?: boolean;
  chatOpenUnreadCount?: number;
  onConsumeChatOpenUnread?: () => void;
  onToggleChat?: () => void;
  onCloseChat?: () => void;
  onSendReaction?: (emoji: string, text: string) => void;
  onSendBotReaction?: (botId: string, emoji: string, text: string) => void;
  onConvertPlayerToBot?: (playerId: string) => void;
  onToggleRematchReady?: (ready: boolean) => Promise<void> | void;
  onlineActions?: OnlineGameActions;
  onMatchTransition: (
    updater: (current: BiscaMatchState) => BiscaMatchState | null
  ) => Promise<boolean> | boolean | void;
  onRestartMatch: () => void;
  onOpenRules: () => void;
  onLeave: () => void;
}

export const GameTable: React.FC<GameTableProps> = ({
  match,
  humanId,
  humanName,
  roomCode,
  isOnline,
  isHost,
  isLocalNetworkOnline = true,
  hostUid,
  hostPingAt,
  playerPings,
  offlineUids,
  playingPingBlocked = false,
  serverClockOffsetMs = 0,
  turnStartedAt = null,
  turnDeadlineAt = null,
  bidPauseUntil = null,
  lastNudgeAt = null,
  reactionCountsThisRound,
  activeTurnNudge = null,
  onNudgeTurn,
  rulesOpen = false,
  roomError = null,
  onDismissRoomError,
  reactions,
  botReaction,
  rematchReadyUids,
  chatOpen = false,
  chatUnreadCount = 0,
  chatUnreadMentioned = false,
  chatOpenUnreadCount = 0,
  onConsumeChatOpenUnread,
  onToggleChat,
  onCloseChat,
  onSendReaction,
  onSendBotReaction,
  onConvertPlayerToBot,
  onToggleRematchReady,
  onlineActions,
  onMatchTransition,
  onRestartMatch,
  onOpenRules,
  onLeave,
}) => {
  const [muted, setMuted] = useState(soundFx.muted);
  const [ambientEnabled, setAmbientEnabled] = useState(soundFx.ambientEnabled);
  const [vibrationEnabled, setVibrationEnabled] = useState(() => getSavedVibrationEnabled());
  const notif = useNotificationControl();
  const wakeLockCtrlRef = useRef<ReturnType<typeof createWakeLockController> | null>(null);
  const [tableThemeId, setTableThemeId] = useState<TableThemeId>(() => getSavedTableTheme());
  const [cardBackId, setCardBackId] = useState<CardBackId>(() => getSavedCardBack());
  const [themeMenuOpen, setThemeMenuOpen] = useState(false);
  const [audioMenuOpen, setAudioMenuOpen] = useState(false);
  const [viewportWidth, setViewportWidth] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth : 390
  );

  useEffect(() => {
    preloadTableThemeAssets();
    prebakePokemonWatermarks();
    preloadCardBackAssets();
    const criesTimer = window.setTimeout(() => {
      soundFx.preloadPokemonCries();
    }, 900);
    if (typeof window === 'undefined') {
      return () => window.clearTimeout(criesTimer);
    }
    const onResize = () => setViewportWidth(window.innerWidth);
    window.addEventListener('resize', onResize);
    return () => {
      window.clearTimeout(criesTimer);
      window.removeEventListener('resize', onResize);
    };
  }, []);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [pendingAceCardId, setPendingAceCardId] = useState<string | null>(null);
  const pendingAceCardIdRef = useRef<string | null>(pendingAceCardId);
  pendingAceCardIdRef.current = pendingAceCardId;
  const timeoutInFlightTurnKeyRef = useRef<string | null>(null);
  const [pendingPremoveCardId, setPendingPremoveCardId] = useState<string | null>(null);
  const pendingPremoveCardIdRef = useRef<string | null>(pendingPremoveCardId);
  pendingPremoveCardIdRef.current = pendingPremoveCardId;
  const premoveModalOpenedAtRef = useRef(0);
  const [optimisticPremove, setOptimisticPremove] = useState<{
    opId: number;
    roundIndex: number;
    action: 'set' | 'clear';
    premove: MatchPremove | null;
  } | null>(null);
  const premoveOpSeqRef = useRef(0);
  const cancelingPremoveRef = useRef(false);
  const [pendingBid, setPendingBid] = useState<{ turnKey: string; value: number } | null>(null);
  const [driverRetryTick, setDriverRetryTick] = useState(0);
  const [beersCycleTick, setBeersCycleTick] = useState(0);
  const [selectedCardId, setSelectedCardId] = useState<string | null>(null);
  const [keyboardBidDraft, setKeyboardBidDraft] = useState<number | null>(null);
  const [aceDraftChoice, setAceDraftChoice] = useState<AceDenariChoice | null>(null);
  const [ghostViewEnabled, setGhostViewEnabled] = useState(true);
  const [rematchBusy, setRematchBusy] = useState(false);
  const [sortMode, setSortMode] = useState<HandSortMode>('deal');
  const [reactionsOpen, setReactionsOpen] = useState(false);
  const [visibleReactions, setVisibleReactions] = useState<Record<string, VisibleReactionBubble>>({});
  const [humanRoundReactions, setHumanRoundReactions] = useState<{ roundIndex: number; count: number }>({
    roundIndex: match.roundIndex,
    count: 0,
  });
  const [nudgeBanner, setNudgeBanner] = useState<{
    key: string;
    isForMe: boolean;
    message: string;
  } | null>(null);
  const [nudgeBellFlash, setNudgeBellFlash] = useState(false);
  const [localNudgeSentAt, setLocalNudgeSentAt] = useState<number | null>(null);
  const lastHandledNudgeAtRef = useRef<number>(0);
  const localTurnStartRef = useRef<{ turnKey: string; startedAt: number }>({
    turnKey: '',
    startedAt: Date.now(),
  });
  const [confirmBotId, setConfirmBotId] = useState<string | null>(null);
  const [botMenuOppId, setBotMenuOppId] = useState<string | null>(null);
  const [confirmLeaveOpen, setConfirmLeaveOpen] = useState(false);
  const [timedOutPlayerIds, setTimedOutPlayerIds] = useState<Set<string>>(() => new Set());
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [lastCompletedTrick, setLastCompletedTrick] = useState<{
    cards: PlayedCard[];
    winnerId: string | null;
    winnerName: string;
    roundIndex: number;
  } | null>(null);
  const [showLastTrick, setShowLastTrick] = useState(false);
  const [trickCollecting, setTrickCollecting] = useState(false);
  const [trickEvents, setTrickEvents] = useState<
    { kind: 'attonnato' | 'piccionato' | 'serpente'; playerName: string }[]
  >([]);
  const [piccionatoParrotFlight, setPiccionatoParrotFlight] = useState<{
    key: string;
    trickSig: string;
    startX: number;
    startY: number;
    startScale: number;
  } | null>(null);
  const piccionatoAceCardRef = useRef<HTMLDivElement | null>(null);
  const piccionatoFlightSigRef = useRef<string | null>(null);
  const [bidBalanceBanner, setBidBalanceBanner] = useState<
    (BidBalanceInfo & { roundIndex: number; expiresAt: number }) | null
  >(null);
  const playedIvanSoundRoundRef = useRef<number | null>(null);
  const playedBlindBonusSoundRoundRef = useRef<number | null>(null);
  const seenReactionSigsRef = useRef<Set<string>>(new Set());
  const reactionsInitializedRef = useRef<boolean>(false);
  const initializedFreshMatchRef = useRef<boolean>(false);
  const observedActivityRef = useRef<Record<string, number>>({});
  const observedPingSeqRef = useRef<Record<string, number>>({});
  const pingActivityInitRef = useRef<boolean>(false);
  const prevServerPingMsRef = useRef<Record<string, number>>({});
  const serverPingInitRef = useRef<boolean>(false);
  const recentLocalBotReactionsRef = useRef<Map<string, { text: string; at: number }>>(new Map());
  const prevBidDeclsRef = useRef<Record<string, number | null>>({});
  const prevBidRoundRef = useRef<number | null>(null);
  const spokenBidKeysRef = useRef<Set<string>>(new Set());
  const lastBotImpatientTurnKeyRef = useRef<string>('');
  const lastBotTrickReactionKeyRef = useRef<string>('');
  const lastManualRoundByBotRef = useRef<Record<string, number>>({});
  const pendingBotTimersRef = useRef<Set<ReturnType<typeof setTimeout>>>(new Set());
  const unmountedRef = useRef<boolean>(false);
  const latestPlayersRef = useRef(match.players);
  latestPlayersRef.current = match.players;
  const onSendBotReactionRef = useRef(onSendBotReaction);
  onSendBotReactionRef.current = onSendBotReaction;
  const autoPlayedTurnKeysRef = useRef<Set<string>>(new Set());
  const prevMatchRef = useRef<BiscaMatchState>(match);
  const prevPhaseForBidBannerRef = useRef<{
    phase: BiscaMatchState['phase'];
    roundIndex: number;
  }>({ phase: match.phase, roundIndex: match.roundIndex });
  const prevIsMyTurnRef = useRef(false);
  const prevAwardCountRef = useRef(
    (match.awardEvents ?? []).filter(
      (ev) => ev.kind === 'attonnato' || ev.kind === 'piccionato' || ev.kind === 'serpente'
    ).length
  );
  const prevTrickCompleteSigRef = useRef<string>('');

  useEffect(() => {
    unmountedRef.current = false;
    const timers = pendingBotTimersRef.current;
    return () => {
      unmountedRef.current = true;
      timers.forEach(clearTimeout);
      timers.clear();
    };
  }, []);

  const turnKey = `${match.roundIndex}-${match.phase}-${match.turnIndex}-${match.tableTrick.length}`;
  const turnKeyRef = useRef(turnKey);
  turnKeyRef.current = turnKey;
  const [timerState, setTimerState] = useState({
    key: turnKey,
    remaining: match.rules.turnTimerSeconds,
  });
  const lastCountdownTickRef = useRef<{ key: string; second: number | null }>({
    key: '',
    second: null,
  });

  useEffect(() => {
    setPendingBid((prev) => {
      if (!prev) return null;
      if (match.phase !== 'BIDDING' || prev.turnKey !== turnKey) return null;
      return prev;
    });
  }, [turnKey, match.phase]);

  const cardsCount = getCardsForRound(match.roundIndex, match.roundSequence);
  const isBlindRound = cardsCount === 1;
  const activePlayer = match.players[match.turnIndex];
  const activePlayerId = activePlayer?.id;
  const activePlayerIsBot = activePlayer?.isBot ?? false;
  const humanIndex = match.players.findIndex((p) => p.id === humanId);
  const isMissingOnlineSeat = isOnline && humanIndex === -1;
  const resolvedHumanIndex = humanIndex >= 0 ? humanIndex : 0;
  const humanPlayer = match.players[resolvedHumanIndex];

  useEffect(() => {
    if (isMissingOnlineSeat) {
      onLeave();
    }
  }, [isMissingOnlineSeat, onLeave]);

  const opponents = useMemo(() => {
    const ordered = [];
    for (let i = 1; i < match.players.length; i++) {
      ordered.push(match.players[(resolvedHumanIndex + i) % match.players.length]);
    }
    return ordered;
  }, [match.players, resolvedHumanIndex]);

  const ivanPlayerIds = useMemo(
    () => getLeggeIvanPlayerIds(match.history),
    [match.history]
  );

  const forbiddenBid =
    !isMissingOnlineSeat && match.phase === 'BIDDING' && activePlayer?.id === humanPlayer.id
      ? getForbiddenDeclaration(match, match.turnIndex)
      : null;

  const activePlayersForRound = match.players.filter((p) => !p.eliminated);
  const totalDeclared = activePlayersForRound.reduce(
    (acc, p) => acc + (p.declaration ?? 0),
    0
  );
  const declaredPlayersCount = activePlayersForRound.filter(
    (p) => p.declaration !== null
  ).length;
  const totalActivePlayersCount = activePlayersForRound.length;

  const isActiveSingleCardHand =
    match.phase === 'PLAYING' && Boolean(activePlayer) && activePlayer.hand.length === 1;
  const activeSingleCard = isActiveSingleCardHand ? activePlayer!.hand[0] : null;
  const isActiveHumanSingleAceChoice = Boolean(
    isActiveSingleCardHand &&
      !activePlayerIsBot &&
      activeSingleCard &&
      isAceOfDenari(activeSingleCard)
  );
  const isAutoLastCardTurn = Boolean(isActiveSingleCardHand && !isActiveHumanSingleAceChoice);

  const isBidPauseActive = Boolean(bidBalanceBanner) && match.phase === 'PLAYING';
  const serverHumanPremove = useMemo(
    () => (match.premoves ?? []).find((pm) => pm.playerId === humanPlayer.id) ?? null,
    [match.premoves, humanPlayer.id]
  );
  const serverHumanPremoveRef = useRef(serverHumanPremove);
  serverHumanPremoveRef.current = serverHumanPremove;
  const humanLockedPremove = useMemo(() => {
    if (
      humanPlayer.eliminated ||
      humanPlayer.hand.length <= 1 ||
      isBlindRound ||
      (match.phase !== 'PLAYING' && match.phase !== 'TRICK_COMPLETE')
    ) {
      return null;
    }
    if (optimisticPremove && optimisticPremove.roundIndex === match.roundIndex) {
      if (optimisticPremove.action === 'clear') {
        return null;
      }
      if (
        optimisticPremove.action === 'set' &&
        optimisticPremove.premove &&
        humanPlayer.hand.some((c) => c.id === optimisticPremove.premove!.cardId)
      ) {
        return optimisticPremove.premove;
      }
    }
    return serverHumanPremove;
  }, [
    humanPlayer.eliminated,
    humanPlayer.hand,
    isBlindRound,
    match.phase,
    match.roundIndex,
    optimisticPremove,
    serverHumanPremove,
  ]);
  const canHumanPlayNow =
    !isMissingOnlineSeat &&
    match.phase === 'PLAYING' &&
    activePlayer?.id === humanPlayer.id &&
    !isBidPauseActive &&
    (!isActiveSingleCardHand || isActiveHumanSingleAceChoice);

  const canHumanPremoveNow =
    !isMissingOnlineSeat &&
    !isBlindRound &&
    (match.phase === 'PLAYING' || match.phase === 'TRICK_COMPLETE') &&
    !humanPlayer.eliminated &&
    (match.phase === 'TRICK_COMPLETE' || activePlayer?.id !== humanPlayer.id) &&
    humanPlayer.hand.length > 1 &&
    !humanLockedPremove;

  const legalHumanCards = useMemo(() => {
    if (!canHumanPlayNow) {
      return new Set<string>();
    }
    return new Set(getLegalCardsForPlay(humanPlayer.hand).map((c) => c.id));
  }, [canHumanPlayNow, humanPlayer.hand]);

  const matchRef = useRef(match);
  matchRef.current = match;
  const humanPlayerRef = useRef(humanPlayer);
  humanPlayerRef.current = humanPlayer;
  const activePlayerRef = useRef(activePlayer);
  activePlayerRef.current = activePlayer;
  const canHumanPlayNowRef = useRef(canHumanPlayNow);
  canHumanPlayNowRef.current = canHumanPlayNow;

  const completedTricksInRound = match.players.reduce((acc, p) => acc + p.tricksWon, 0);
  const currentTrickKey = `${match.roundIndex}-${completedTricksInRound}`;

  const MAX_HUMAN_REACTIONS_PER_ROUND = 3;
  const NUDGE_ELIGIBLE_AFTER_MS = 10_000;
  const NUDGE_COOLDOWN_MS = 10_000;

  const localRoundReactionCount =
    humanRoundReactions.roundIndex === match.roundIndex ? humanRoundReactions.count : 0;
  const serverRoundReactionCount = isOnline
    ? reactionCountsThisRound?.[humanPlayer.id] ?? 0
    : 0;
  const usedReactionsThisRound = Math.max(localRoundReactionCount, serverRoundReactionCount);
  const remainingReactionsThisRound = Math.max(
    0,
    MAX_HUMAN_REACTIONS_PER_ROUND - usedReactionsThisRound
  );
  const reactionLockedThisRound = remainingReactionsThisRound <= 0;

  if (localTurnStartRef.current.turnKey !== turnKey) {
    localTurnStartRef.current = { turnKey, startedAt: Date.now() };
  }

  const resolvedTrickWinnerId = useMemo(() => {
    if (match.lastTrickWinnerId) return match.lastTrickWinnerId;
    if (match.phase === 'TRICK_COMPLETE' && match.tableTrick.length > 0) {
      return resolveTrickWinner(match.tableTrick).playerId;
    }
    return null;
  }, [match.lastTrickWinnerId, match.phase, match.tableTrick]);

  const resolvedTrickMessage = useMemo(() => {
    if (match.lastTrickMessage) return match.lastTrickMessage;
    if (match.phase === 'TRICK_COMPLETE' && resolvedTrickWinnerId) {
      const winner = match.players.find((p) => p.id === resolvedTrickWinnerId);
      return winner ? `${winner.name} vince la presa` : null;
    }
    return null;
  }, [match.lastTrickMessage, match.phase, resolvedTrickWinnerId, match.players]);

  // Reset match-scoped reaction and timeout trackers when a fresh match begins
  const isAtFreshMatchStart =
    match.history.length === 0 &&
    match.roundIndex === 0 &&
    match.tableTrick.length === 0 &&
    match.phase === 'BIDDING' &&
    match.players.every((p) => p.declaration === null);

  useEffect(() => {
    if (isAtFreshMatchStart) {
      if (!initializedFreshMatchRef.current) {
        initializedFreshMatchRef.current = true;
        autoPlayedTurnKeysRef.current = new Set();
        setTimedOutPlayerIds(new Set());
        spokenBidKeysRef.current = new Set();
        lastBotImpatientTurnKeyRef.current = '';
        lastBotTrickReactionKeyRef.current = '';
        lastManualRoundByBotRef.current = {};
        prevBidDeclsRef.current = {};
        prevBidRoundRef.current = null;
        piccionatoFlightSigRef.current = null;
        setPiccionatoParrotFlight(null);
        setHumanRoundReactions({ roundIndex: 0, count: 0 });
        setNudgeBanner(null);
        setNudgeBellFlash(false);
        setLocalNudgeSentAt(null);
      }
    } else {
      initializedFreshMatchRef.current = false;
    }
  }, [isAtFreshMatchStart]);

  // Close reactions drawer automatically if all 3 round reactions have been used
  useEffect(() => {
    if (reactionLockedThisRound && reactionsOpen) {
      setReactionsOpen(false);
    }
  }, [reactionLockedThisRound, reactionsOpen]);

  // Handle incoming online "Suona la Campana!" nudge events
  useEffect(() => {
    if (!activeTurnNudge || activeTurnNudge.sentAt <= lastHandledNudgeAtRef.current) return;
    lastHandledNudgeAtRef.current = activeTurnNudge.sentAt;
    // Ignore stale nudges (e.g. leftover from a previous match before remount)
    const approxAgeMs = Date.now() + serverClockOffsetMs - activeTurnNudge.sentAt;
    if (approxAgeMs > 6_000) return;

    const isForMe = activeTurnNudge.targetUid === humanPlayer.id;
    soundFx.playShipBell(!isForMe);
    if (isForMe && vibrationEnabled) {
      triggerMobileVibration([140, 80, 220]);
    }
    setNudgeBanner({
      key: `nudge-${activeTurnNudge.sentAt}`,
      isForMe,
      message: isForMe
        ? `${activeTurnNudge.fromName} ha suonato la campana — tocca a te!`
        : `${activeTurnNudge.fromName} ha suonato la campana per ${activeTurnNudge.targetName}`,
    });
    if (isForMe) {
      setNudgeBellFlash(true);
    }
    const timer = window.setTimeout(() => {
      setNudgeBanner((prev) => (prev?.key === `nudge-${activeTurnNudge.sentAt}` ? null : prev));
      if (isForMe) {
        setNudgeBellFlash(false);
      }
    }, isForMe ? 3800 : 3000);
    return () => window.clearTimeout(timer);
  }, [activeTurnNudge, humanPlayer.id, serverClockOffsetMs, vibrationEnabled]);

  // Track remote heartbeat pings embedded in match.awardEvents (used when PLAYING playerPings is blocked)
  useEffect(() => {
    const matchPings = (match.awardEvents ?? []).filter((ev) => ev.kind === 'ping');
    if (!pingActivityInitRef.current) {
      pingActivityInitRef.current = true;
      for (const ev of matchPings) {
        observedPingSeqRef.current[ev.playerId] = Math.max(
          observedPingSeqRef.current[ev.playerId] ?? 0,
          ev.roundNumber
        );
      }
      return;
    }

    const activeIds: string[] = [];
    const now = Date.now();
    for (const ev of matchPings) {
      const prevSeq = observedPingSeqRef.current[ev.playerId] ?? 0;
      if (ev.roundNumber > prevSeq) {
        observedPingSeqRef.current[ev.playerId] = ev.roundNumber;
        observedActivityRef.current[ev.playerId] = now;
        activeIds.push(ev.playerId);
      }
    }
    if (activeIds.length > 0) {
      setTimedOutPlayerIds((current) => {
        let changed = false;
        const next = new Set(current);
        for (const id of activeIds) {
          if (next.delete(id)) changed = true;
        }
        return changed ? next : current;
      });
    }
  }, [match.awardEvents]);

  // Immediately clear timed-out flag & mark online whenever Firestore playerPings/hostPingAt advances or local network recovers
  useEffect(() => {
    if (!isOnline) return;
    const hostMs = firestoreTimestampToMillis(hostPingAt);
    const getPlayerLatestMs = (pid: string): number | null => {
      const pMs = firestoreTimestampToMillis(playerPings?.[pid]);
      if (hostUid && pid === hostUid) {
        if (hostMs === null && pMs === null) return null;
        return Math.max(hostMs ?? -Infinity, pMs ?? -Infinity);
      }
      return pMs;
    };

    if (!serverPingInitRef.current) {
      serverPingInitRef.current = true;
      for (const p of match.players) {
        if (p.isBot) continue;
        const ms = getPlayerLatestMs(p.id);
        if (ms !== null && Number.isFinite(ms)) {
          prevServerPingMsRef.current[p.id] = ms;
        }
      }
      return;
    }

    const recoveredIds: string[] = [];
    const now = Date.now();
    for (const p of match.players) {
      if (p.isBot) continue;
      const ms = getPlayerLatestMs(p.id);
      if (ms !== null && Number.isFinite(ms)) {
        const prev = prevServerPingMsRef.current[p.id] ?? 0;
        if (ms > prev) {
          prevServerPingMsRef.current[p.id] = ms;
          observedActivityRef.current[p.id] = now;
          recoveredIds.push(p.id);
        }
      }
    }
    if (recoveredIds.length > 0) {
      setTimedOutPlayerIds((current) => {
        let changed = false;
        const next = new Set(current);
        for (const id of recoveredIds) {
          if (next.delete(id)) changed = true;
        }
        return changed ? next : current;
      });
    }
  }, [isOnline, playerPings, hostPingAt, hostUid, match.players]);

  useEffect(() => {
    if (!isOnline || !isLocalNetworkOnline) return;
    observedActivityRef.current[humanPlayer.id] = Date.now();
    setTimedOutPlayerIds((current) => {
      if (!current.has(humanPlayer.id)) return current;
      const next = new Set(current);
      next.delete(humanPlayer.id);
      return next;
    });
  }, [isOnline, isLocalNetworkOnline, humanPlayer.id]);

  // Clear timed-out status, record live activity, & trigger SFX on incoming server match deltas
  useEffect(() => {
    const prev = prevMatchRef.current;
    prevMatchRef.current = match;
    if (prev === match) return;

    if (isOnline) {
      if (
        prev.phase === 'TRICK_COMPLETE' &&
        (match.phase === 'ROUND_SUMMARY' || match.phase === 'GAME_OVER')
      ) {
        const humanEntry = match.history[match.history.length - 1]?.results.find(
          (r) => r.playerId === humanPlayer.id
        );
        if (humanEntry && humanEntry.livesDelta < 0) {
          soundFx.playLifeLost();
        } else {
          soundFx.playTrickWin();
        }
      } else if (prev.phase === 'PLAYING' && match.phase === 'TRICK_COMPLETE') {
        soundFx.playTrickWin();
      } else if (
        prev.roundIndex === match.roundIndex &&
        match.tableTrick.length > prev.tableTrick.length
      ) {
        const lastPlayed = match.tableTrick[match.tableTrick.length - 1];
        if (lastPlayed && lastPlayed.playerId !== humanPlayer.id) {
          soundFx.playCardSnap();
        }
      } else if (prev.phase === 'BIDDING' && prev.roundIndex === match.roundIndex) {
        const remoteBid = match.players.some((nextP) => {
          if (nextP.id === humanPlayer.id) return false;
          const prevP = prev.players.find((p) => p.id === nextP.id);
          return Boolean(prevP && prevP.declaration === null && nextP.declaration !== null);
        });
        if (remoteBid) {
          soundFx.playCardSnap();
        }
      }
    }

    const prevTurnKey = `${prev.roundIndex}-${prev.phase}-${prev.turnIndex}-${prev.tableTrick.length}`;
    if (autoPlayedTurnKeysRef.current.has(prevTurnKey)) {
      return;
    }

    const actedIds: string[] = [];
    for (const nextP of match.players) {
      const prevP = prev.players.find((p) => p.id === nextP.id);
      if (!prevP) continue;
      if (
        (prevP.declaration === null && nextP.declaration !== null) ||
        nextP.hand.length < prevP.hand.length
      ) {
        actedIds.push(nextP.id);
      }
    }
    if (actedIds.length > 0) {
      const now = Date.now();
      for (const id of actedIds) {
        observedActivityRef.current[id] = now;
      }
      setTimedOutPlayerIds((current) => {
        let changed = false;
        const next = new Set(current);
        for (const id of actedIds) {
          if (next.delete(id)) changed = true;
        }
        return changed ? next : current;
      });
    }
  }, [match, isOnline, humanPlayer.id]);

  // Periodic clock ONLY when actually needed (5s bid pause, active reaction bubbles, or online bell eligibility/cooldown)
  const hasVisibleBubbles = Object.keys(visibleReactions).length > 0;
  const isWaitingOtherHumanOnline = Boolean(
    isOnline &&
      onNudgeTurn &&
      (match.phase === 'BIDDING' || (match.phase === 'PLAYING' && !isBidPauseActive)) &&
      activePlayer &&
      !activePlayer.isBot &&
      !activePlayer.eliminated &&
      activePlayer.id !== humanPlayer.id
  );
  useEffect(() => {
    if (!hasVisibleBubbles && !isBidPauseActive && !isWaitingOtherHumanOnline) return;
    const tickMs = isBidPauseActive || hasVisibleBubbles ? 500 : 1000;
    const interval = setInterval(() => {
      const now = Date.now();
      if (isBidPauseActive || isWaitingOtherHumanOnline) {
        setNowMs(now);
      }
      if (hasVisibleBubbles) {
        setVisibleReactions((prev) => {
          let changed = false;
          const next: Record<string, VisibleReactionBubble> = {};
          for (const [pid, bubble] of Object.entries(prev)) {
            if (bubble.expiresAt > now) {
              next[pid] = bubble;
            } else {
              changed = true;
            }
          }
          return changed ? next : prev;
        });
      }
    }, tickMs);
    return () => clearInterval(interval);
  }, [hasVisibleBubbles, isBidPauseActive, isWaitingOtherHumanOnline]);

  // Play audio chime + subtle haptic when Legge Ivan or Blind Bonus triggers on round summary
  useEffect(() => {
    if (match.phase === 'ROUND_SUMMARY') {
      const latest = match.history[match.history.length - 1];
      if (!latest) return;
      if (latest.leggeIvanTriggered && playedIvanSoundRoundRef.current !== latest.roundNumber) {
        playedIvanSoundRoundRef.current = latest.roundNumber;
        soundFx.playLeggeIvan();
        if (vibrationEnabled) {
          triggerMobileVibration([50, 40, 80]);
        }
      }
      if (latest.blindBonusTriggered && playedBlindBonusSoundRoundRef.current !== latest.roundNumber) {
        playedBlindBonusSoundRoundRef.current = latest.roundNumber;
        soundFx.playBlindBonusLife();
        if (vibrationEnabled) {
          triggerMobileVibration([45, 35, 65]);
        }
      }
    }
  }, [match.phase, match.history, vibrationEnabled]);

  // Keep screen awake while match is in progress; release on GAME_OVER or unmount
  useEffect(() => {
    const ctrl = createWakeLockController();
    wakeLockCtrlRef.current = ctrl;
    return () => {
      ctrl.dispose();
      wakeLockCtrlRef.current = null;
    };
  }, []);

  useEffect(() => {
    wakeLockCtrlRef.current?.setActive(match.phase !== 'GAME_OVER');
  }, [match.phase]);

  // Stop ambient ocean audio when leaving the game table
  useEffect(() => {
    return () => {
      soundFx.stopAmbient();
    };
  }, []);

  // Discrete audio chime (and ultra-soft haptic tap in online rooms only) when turn transitions to the human player.
  // Background/OS turn notifications are dispatched authoritatively from App.tsx onState + FCM push.
  useEffect(() => {
    const isMyTurn =
      (match.phase === 'BIDDING' || (match.phase === 'PLAYING' && !isBidPauseActive)) &&
      activePlayer?.id === humanPlayer.id;
    const wasMyTurn = prevIsMyTurnRef.current;
    if (isMyTurn && !wasMyTurn) {
      soundFx.playTurnAlert();
      if (isOnline && vibrationEnabled) {
        triggerMobileVibration(14, 70);
      }
    }
    prevIsMyTurnRef.current = isMyTurn;
  }, [isOnline, match.phase, activePlayer?.id, humanPlayer.id, isBidPauseActive, vibrationEnabled]);

  // Clear selected card & pending premove modal when no longer applicable or on Escape
  useEffect(() => {
    if (!canHumanPlayNow && !canHumanPremoveNow) {
      setSelectedCardId(null);
    }
  }, [canHumanPlayNow, canHumanPremoveNow, match.roundIndex, match.turnIndex]);

  useEffect(() => {
    if (
      canHumanPlayNow &&
      isActiveHumanSingleAceChoice &&
      activeSingleCard &&
      pendingAceCardIdRef.current !== activeSingleCard.id
    ) {
      setPendingAceCardId(activeSingleCard.id);
    }
  }, [canHumanPlayNow, isActiveHumanSingleAceChoice, activeSingleCard]);

  useEffect(() => {
    if (!optimisticPremove) return;
    if (
      optimisticPremove.roundIndex !== match.roundIndex ||
      (match.phase !== 'PLAYING' && match.phase !== 'TRICK_COMPLETE') ||
      humanPlayer.eliminated ||
      humanPlayer.hand.length <= 1
    ) {
      setOptimisticPremove(null);
      return;
    }
    if (optimisticPremove.action === 'set') {
      const target = optimisticPremove.premove;
      if (!target || !humanPlayer.hand.some((c) => c.id === target.cardId)) {
        setOptimisticPremove(null);
        return;
      }
      if (
        serverHumanPremove &&
        serverHumanPremove.cardId === target.cardId &&
        serverHumanPremove.aceChoice === target.aceChoice
      ) {
        setOptimisticPremove(null);
      }
      return;
    }
    if (optimisticPremove.action === 'clear' && !serverHumanPremove && !cancelingPremoveRef.current) {
      setOptimisticPremove(null);
    }
  }, [
    optimisticPremove,
    serverHumanPremove,
    match.roundIndex,
    match.phase,
    humanPlayer.eliminated,
    humanPlayer.hand,
  ]);

  useEffect(() => {
    if (!canHumanPlayNow) {
      setPendingAceCardId(null);
    }
  }, [canHumanPlayNow]);

  useEffect(() => {
    if (
      (!canHumanPremoveNow && !canHumanPlayNow) ||
      isBlindRound ||
      humanPlayer.eliminated ||
      humanPlayer.hand.length <= 1
    ) {
      pendingPremoveCardIdRef.current = null;
      setPendingPremoveCardId(null);
      return;
    }
    setPendingPremoveCardId((prev) => {
      const next = prev && !humanPlayer.hand.some((c) => c.id === prev) ? null : prev;
      if (!next) {
        pendingPremoveCardIdRef.current = null;
      }
      return next;
    });
  }, [
    canHumanPremoveNow,
    canHumanPlayNow,
    isBlindRound,
    humanPlayer.eliminated,
    humanPlayer.hand,
  ]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setSelectedCardId(null);
        if (!isActiveHumanSingleAceChoice) {
          setPendingAceCardId(null);
        }
        setPendingPremoveCardId(null);
        setThemeMenuOpen(false);
        setAudioMenuOpen(false);
        setHistoryOpen(false);
        setShowLastTrick(false);
        setConfirmLeaveOpen(false);
        setConfirmBotId(null);
        setBotMenuOppId(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isActiveHumanSingleAceChoice]);

  // Show +X/-X bid balance banner for 5s right after the dealer finishes bidding (skipped in 1-card blind rounds)
  useEffect(() => {
    const prev = prevPhaseForBidBannerRef.current;
    prevPhaseForBidBannerRef.current = { phase: match.phase, roundIndex: match.roundIndex };

    if (isOnline && match.phase === 'PLAYING' && bidPauseUntil !== null) {
      const info = computeBidBalanceInfo(match);
      const localExpiresAt = bidPauseUntil - serverClockOffsetMs;
      const now = Date.now();
      if (shouldShowBidBalanceBanner(info.cardsCount) && localExpiresAt > now) {
        setNowMs(now);
        setBidBalanceBanner({
          ...info,
          roundIndex: match.roundIndex,
          expiresAt: localExpiresAt,
        });
        return;
      }
      setBidBalanceBanner(null);
      return;
    }

    if (
      prev.phase === 'BIDDING' &&
      match.phase === 'PLAYING' &&
      prev.roundIndex === match.roundIndex
    ) {
      const info = computeBidBalanceInfo(match);
      if (!shouldShowBidBalanceBanner(info.cardsCount)) {
        setBidBalanceBanner(null);
        return;
      }
      const now = Date.now();
      setNowMs(now);
      setBidBalanceBanner({
        ...info,
        roundIndex: match.roundIndex,
        expiresAt: now + BID_BALANCE_BANNER_DURATION_MS,
      });
      return;
    }

    if (
      match.phase === 'ROUND_SUMMARY' ||
      match.phase === 'GAME_OVER' ||
      match.phase === 'BIDDING' ||
      (isOnline && bidPauseUntil === null)
    ) {
      setBidBalanceBanner(null);
    }
  }, [match, isOnline, bidPauseUntil, serverClockOffsetMs]);

  useEffect(() => {
    if (!bidBalanceBanner) return;
    const remaining = Math.max(0, bidBalanceBanner.expiresAt - Date.now());
    const timer = setTimeout(() => {
      setBidBalanceBanner(null);
    }, remaining);
    return () => clearTimeout(timer);
  }, [bidBalanceBanner]);

  // Track last completed trick, trick collection flight (3.1), and live Attonnato/Piccionato/Serpiente stamps (3.2)
  useEffect(() => {
    if (lastCompletedTrick && lastCompletedTrick.roundIndex !== match.roundIndex) {
      setLastCompletedTrick(null);
      setShowLastTrick(false);
    }
  }, [match.roundIndex, lastCompletedTrick]);

  const trickAddedAwards = useMemo(() => {
    if (match.phase !== 'TRICK_COMPLETE') return [];
    const all = (match.awardEvents ?? []).filter(
      (ev): ev is { kind: 'attonnato' | 'piccionato' | 'serpente'; playerId: string; roundNumber: number } =>
        ev.kind === 'attonnato' || ev.kind === 'piccionato' || ev.kind === 'serpente'
    );
    return all.slice(prevAwardCountRef.current);
  }, [match.phase, match.awardEvents]);

  const hasLiveTrickStamps = trickAddedAwards.length > 0;
  const isFinalTrickOfRound =
    match.phase === 'TRICK_COMPLETE' &&
    !match.players.some((p) => !p.eliminated && p.hand.length > 0);

  useEffect(() => {
    if (match.phase !== 'TRICK_COMPLETE') {
      setTrickCollecting(false);
      setTrickEvents([]);
      prevAwardCountRef.current = (match.awardEvents ?? []).filter(
        (ev) => ev.kind === 'attonnato' || ev.kind === 'piccionato' || ev.kind === 'serpente'
      ).length;
      return;
    }

    const sig = `${match.roundIndex}-${completedTricksInRound}-${match.tableTrick.map((t) => t.card.id).join(',')}`;
    if (prevTrickCompleteSigRef.current !== sig && match.tableTrick.length > 0) {
      prevTrickCompleteSigRef.current = sig;
      const winner = match.players.find((p) => p.id === resolvedTrickWinnerId);
      setLastCompletedTrick({
        cards: match.tableTrick,
        winnerId: resolvedTrickWinnerId,
        winnerName: winner?.name ?? 'Pirata',
        roundIndex: match.roundIndex,
      });
      setShowLastTrick(false);

      if (trickAddedAwards.length > 0) {
        setTrickEvents(
          trickAddedAwards.map((ev) => ({
            kind: ev.kind,
            playerName: match.players.find((p) => p.id === ev.playerId)?.name ?? 'Pirata',
          }))
        );
      } else {
        setTrickEvents([]);
      }
    }

    const { collectDelayMs } = getTrickCompleteTimings(hasLiveTrickStamps, isFinalTrickOfRound);
    const collectTimer = setTimeout(() => {
      setTrickCollecting(true);
    }, collectDelayMs);
    return () => clearTimeout(collectTimer);
  }, [
    match.phase,
    match.roundIndex,
    match.tableTrick,
    match.players,
    match.awardEvents,
    completedTricksInRound,
    resolvedTrickWinnerId,
    trickAddedAwards,
    hasLiveTrickStamps,
    isFinalTrickOfRound,
  ]);

  const currentTrickCompleteSig = `${match.roundIndex}-${completedTricksInRound}-${match.tableTrick
    .map((t) => t.card.id)
    .join(',')}`;
  const isPiccionatoTrickActive = shouldTriggerPiccionatoParrotFlight(
    match.phase,
    trickAddedAwards,
    match.tableTrick
  );

  // Preload and decode parrot flight assets once so takeoff & card artwork render instantaneously with zero flicker
  const preloadedParrotAssetsRef = useRef<HTMLImageElement[]>([]);
  useEffect(() => {
    if (typeof Image === 'undefined') return;
    const withParrotImg = new Image();
    withParrotImg.src = ACE_ARTWORKS.denari;
    void withParrotImg.decode?.().catch(() => {});
    const baseImg = new Image();
    baseImg.src = ACE_DENARI_NO_PARROT_ARTWORK;
    void baseImg.decode?.().catch(() => {});
    const parrotImg = new Image();
    parrotImg.src = COTTON_PARROT_FLYING_SPRITE;
    void parrotImg.decode?.().catch(() => {});
    preloadedParrotAssetsRef.current = [withParrotImg, baseImg, parrotImg];
  }, []);

  useEffect(() => {
    if (!isPiccionatoTrickActive) return;
    if (piccionatoFlightSigRef.current === currentTrickCompleteSig) return;
    piccionatoFlightSigRef.current = currentTrickCompleteSig;

    const rect = piccionatoAceCardRef.current?.getBoundingClientRect();
    const isDesktop = typeof window !== 'undefined' && window.innerWidth >= 640;
    const targetSpriteHeight = isDesktop ? 208 : 161;
    const startX =
      rect && rect.width > 0
        ? rect.left + rect.width * 0.43
        : typeof window !== 'undefined'
          ? window.innerWidth * 0.5
          : 200;
    const startY =
      rect && rect.height > 0
        ? rect.top + rect.height * 0.44
        : typeof window !== 'undefined'
          ? window.innerHeight * 0.42
          : 260;
    const startScale =
      rect && rect.height > 0
        ? Math.max(0.32, Math.min(0.68, (rect.height * 0.64) / targetSpriteHeight))
        : 0.44;

    setPiccionatoParrotFlight({
      key: `${currentTrickCompleteSig}-${Date.now()}`,
      trickSig: currentTrickCompleteSig,
      startX,
      startY,
      startScale: Number(startScale.toFixed(3)),
    });
  }, [isPiccionatoTrickActive, currentTrickCompleteSig]);

  useEffect(() => {
    if (match.phase === 'BIDDING' || match.phase === 'ROUND_SUMMARY' || match.phase === 'GAME_OVER') {
      setPiccionatoParrotFlight(null);
    }
  }, [match.phase]);

  useEffect(() => {
    if (!piccionatoParrotFlight) return;
    const timer = setTimeout(() => {
      setPiccionatoParrotFlight(null);
    }, PARROT_FLIGHT_DURATION_MS + 180);
    return () => clearTimeout(timer);
  }, [piccionatoParrotFlight?.key]);

  // Universal online reaction listener (immune to device clock skew)
  useEffect(() => {
    const isInitialSync = !reactionsInitializedRef.current;
    reactionsInitializedRef.current = true;
    const estimatedServerNowMs =
      serverClockOffsetMs !== 0 ? Date.now() + serverClockOffsetMs : null;
    const matchEmotes = (match.awardEvents ?? []).filter((ev) => ev.kind === 'emote');

    const incomingList = collectIncomingReactions({
      reactions,
      botReaction,
      matchEmotes,
      humanPlayerId: humanPlayer.id,
      seenSigs: seenReactionSigsRef.current,
      isInitialSync,
      estimatedServerNowMs,
    });

    if (incomingList.length > 0) {
      const now = Date.now();
      let shouldPlayAudio = false;
      for (const item of incomingList) {
        observedActivityRef.current[item.playerId] = now;
        const recentLocal = recentLocalBotReactionsRef.current.get(item.playerId);
        const isHostEcho =
          Boolean(recentLocal) &&
          recentLocal!.text === item.text &&
          now - recentLocal!.at < 3_000;
        if (!isHostEcho) {
          shouldPlayAudio = true;
        }
      }
      setTimedOutPlayerIds((current) => {
        let changed = false;
        const next = new Set(current);
        for (const item of incomingList) {
          if (next.delete(item.playerId)) changed = true;
        }
        return changed ? next : current;
      });
      setVisibleReactions((prev) => {
        const next = { ...prev };
        for (const item of incomingList) {
          next[item.playerId] = {
            emoji: item.emoji,
            text: item.text,
            key: item.sig,
            expiresAt: now + 4000,
          };
        }
        return next;
      });
      if (shouldPlayAudio) {
        soundFx.playEmote();
      }
    }
  }, [reactions, botReaction, match.awardEvents, humanPlayer.id, serverClockOffsetMs]);

  const scheduleBotReaction = (
    botId: string,
    emoji: string,
    text: string,
    delayMs: number
  ) => {
    const timer = setTimeout(() => {
      pendingBotTimersRef.current.delete(timer);
      if (unmountedRef.current) return;
      const now = Date.now();
      recentLocalBotReactionsRef.current.set(botId, { text, at: now });
      setVisibleReactions((prev) => ({
        ...prev,
        [botId]: {
          emoji,
          text,
          key: `bot-${botId}-${now}`,
          expiresAt: now + 4000,
        },
      }));
      soundFx.playEmote();
      if (isOnline && isHost && onSendBotReactionRef.current) {
        onSendBotReactionRef.current(botId, emoji, text);
      }
    }, delayMs);
    pendingBotTimersRef.current.add(timer);
  };

  const scheduleLocalBidReaction = (
    playerId: string,
    emoji: string,
    text: string,
    delayMs: number
  ) => {
    const timer = setTimeout(() => {
      pendingBotTimersRef.current.delete(timer);
      if (unmountedRef.current) return;
      const now = Date.now();
      setVisibleReactions((prev) => ({
        ...prev,
        [playerId]: {
          emoji,
          text,
          key: `bid-${playerId}-${now}`,
          expiresAt: now + 4000,
        },
      }));
      soundFx.playEmote();
    }, delayMs);
    pendingBotTimersRef.current.add(timer);
  };

  // Universal automatic bid phrases for BOTH bots and human players (does NOT consume manual phrase cooldown):
  // 0 -> Tarallo, 1 -> Mezzo Soldato, 2 -> Soldato Desmond, 3 -> Famiglia Desmond
  useEffect(() => {
    const { events, nextDeclarations, nextRoundIndex } = collectAutoBidReactions({
      phase: match.phase,
      roundIndex: match.roundIndex,
      players: match.players,
      prevDeclarations: prevBidDeclsRef.current,
      prevRoundIndex: prevBidRoundRef.current,
      spokenBidKeys: spokenBidKeysRef.current,
    });
    prevBidDeclsRef.current = nextDeclarations;
    prevBidRoundRef.current = nextRoundIndex;

    events.forEach((ev, idx) => {
      scheduleLocalBidReaction(ev.playerId, ev.reaction.emoji, ev.reaction.text, 160 + idx * 320);
    });
  }, [match.phase, match.roundIndex, match.players]);

  // Bot impatient reactions ("JAMOOOO", "Lo zì...") when a human player takes a long time on their turn (offline only; server handles online)
  useEffect(() => {
    if (isOnline) return;
    if (
      !activePlayerId ||
      activePlayerIsBot ||
      (match.phase !== 'BIDDING' && (match.phase !== 'PLAYING' || isBidPauseActive))
    ) {
      return;
    }
    if (lastBotImpatientTurnKeyRef.current === turnKey) return;

    const delayMs =
      match.rules.turnTimerSeconds > 0
        ? Math.min(11_000, Math.max(7_000, Math.round(match.rules.turnTimerSeconds * 550)))
        : 11_000;
    const expectedTurnKey = turnKey;
    const targetPlayerId = activePlayerId;

    const timer = setTimeout(() => {
      if (unmountedRef.current || lastBotImpatientTurnKeyRef.current === expectedTurnKey) return;
      const picked = chooseImpatientBotReaction({
        players: latestPlayersRef.current,
        activePlayerId: targetPlayerId,
      });
      if (!picked) return;
      lastBotImpatientTurnKeyRef.current = expectedTurnKey;
      lastManualRoundByBotRef.current[picked.botId] = match.roundIndex;
      scheduleBotReaction(picked.botId, picked.reaction.emoji, picked.reaction.text, 0);
    }, delayMs);

    return () => clearTimeout(timer);
  }, [
    isOnline,
    isHost,
    turnKey,
    match.phase,
    match.roundIndex,
    match.rules.turnTimerSeconds,
    isBidPauseActive,
    activePlayerId,
    activePlayerIsBot,
  ]);

  // Bot anytime casual "Beers?" reactions at random moments during BIDDING/PLAYING (offline only; server handles online)
  useEffect(() => {
    if (isOnline) return;
    if (match.phase !== 'BIDDING' && match.phase !== 'PLAYING') return;

    const delayMs = 2400 + Math.round(Math.random() * 9100);
    const expectedRound = match.roundIndex;

    const timer = setTimeout(() => {
      if (unmountedRef.current) return;
      const decision = chooseAnytimeBeersBotReaction({
        players: latestPlayersRef.current,
        roundIndex: expectedRound,
        lastManualRoundByBot: lastManualRoundByBotRef.current,
      });
      if (!decision) return;
      lastManualRoundByBotRef.current[decision.botId] = expectedRound;
      scheduleBotReaction(decision.botId, decision.reaction.emoji, decision.reaction.text, 0);
      setBeersCycleTick((t) => t + 1);
    }, delayMs);

    return () => clearTimeout(timer);
  }, [isOnline, isHost, match.phase, match.roundIndex, beersCycleTick]);

  // Bot trick reactions: Attonnato/Piccionato/Serpiente context phrases (offline only; server handles online)
  useEffect(() => {
    if (isOnline) return;
    if (match.phase !== 'TRICK_COMPLETE') return;
    if (lastBotTrickReactionKeyRef.current === currentTrickKey) return;
    lastBotTrickReactionKeyRef.current = currentTrickKey;

    const decision = evaluateBotTrickReaction({
      trickAwards: trickAddedAwards,
      players: match.players,
      allowRandomBeers: false,
    });
    if (!decision) return;
    lastManualRoundByBotRef.current[decision.botId] = match.roundIndex;
    scheduleBotReaction(decision.botId, decision.reaction.emoji, decision.reaction.text, 320);
  }, [isOnline, isHost, match.phase, match.roundIndex, match.players, trickAddedAwards, currentTrickKey]);

  const hostPresenceOnline = useMemo(() => {
    if (!isOnline || !hostUid) return true;
    return resolveOnlinePlayerStatus({
      isOnline,
      isBot: false,
      playerId: hostUid,
      hostUid,
      hostPingAt,
      playerPings,
      offlineUids,
      serverNowMs: nowMs + serverClockOffsetMs,
      observedActivityMs: observedActivityRef.current[hostUid] ?? null,
      localNowMs: nowMs,
      playingPingBlocked,
      isTimedOut: timedOutPlayerIds.has(hostUid),
      authoritativePresence: true,
    });
  }, [
    isOnline,
    hostUid,
    hostPingAt,
    playerPings,
    offlineUids,
    nowMs,
    serverClockOffsetMs,
    playingPingBlocked,
    timedOutPlayerIds,
  ]);
  const isHostOffline = isOnline && !hostPresenceOnline;
  const isTopOnlineGuestRef = useRef(false);
  isTopOnlineGuestRef.current = (() => {
    if (!isOnline || isHost || !hostUid) return false;
    const humanIds = match.players.filter((p) => !p.isBot).map((p) => p.id);
    return (
      getHostTakeoverCandidateRank({
        memberUids: humanIds,
        hostUid,
        candidateUid: humanPlayer.id,
        playerPings,
        serverNowMs: nowMs + serverClockOffsetMs,
        status: 'PLAYING',
      }) === 0
    );
  })();

  // Turn timer countdown (wall-clock accurate even when mobile tabs throttle; synced to server deadline in online mode)
  useEffect(() => {
    const totalSeconds = match.rules.turnTimerSeconds;
    const deadlineMs =
      isOnline && turnDeadlineAt !== null
        ? turnDeadlineAt - serverClockOffsetMs
        : Date.now() + totalSeconds * 1000;
    const initialRemaining =
      totalSeconds <= 0 ||
      isBidPauseActive ||
      isAutoLastCardTurn ||
      (match.phase !== 'BIDDING' && match.phase !== 'PLAYING')
        ? totalSeconds
        : Math.max(0, Math.min(totalSeconds, Math.ceil((deadlineMs - Date.now()) / 1000)));
    setTimerState({ key: turnKey, remaining: initialRemaining });
    if (
      totalSeconds <= 0 ||
      isBidPauseActive ||
      isAutoLastCardTurn ||
      (match.phase !== 'BIDDING' && match.phase !== 'PLAYING')
    ) {
      return;
    }
    const syncRemaining = () => {
      const nextRemaining = Math.max(
        0,
        Math.min(totalSeconds, Math.ceil((deadlineMs - Date.now()) / 1000))
      );
      setTimerState((prev) => {
        if (prev.key !== turnKey || prev.remaining === nextRemaining) return prev;
        return { key: prev.key, remaining: nextRemaining };
      });
    };
    const interval = setInterval(syncRemaining, 250);
    return () => clearInterval(interval);
  }, [
    turnKey,
    match.phase,
    match.rules.turnTimerSeconds,
    isBidPauseActive,
    isAutoLastCardTurn,
    isOnline,
    turnDeadlineAt,
    serverClockOffsetMs,
  ]);

  const activePlayerHasPremove =
    match.phase === 'PLAYING' &&
    !isBlindRound &&
    !isActiveSingleCardHand &&
    Boolean(activePlayerId && (match.premoves ?? []).some((pm) => pm.playerId === activePlayerId));

  const isBidSubmitting =
    match.phase === 'BIDDING' && pendingBid !== null && pendingBid.turnKey === turnKey;

  useEffect(() => {
    if (lastCountdownTickRef.current.key !== turnKey) {
      lastCountdownTickRef.current = { key: turnKey, second: null };
    }
    if (timerState.key !== turnKey) return;
    if (
      shouldPlayCountdownTick({
        turnTimerSeconds: match.rules.turnTimerSeconds,
        remainingSeconds: timerState.remaining,
        lastTickedSecond: lastCountdownTickRef.current.second,
        isMyTurn: activePlayerId === humanPlayer.id,
        isBidPauseActive,
        isAutoLastCardTurn,
        isSubmittingBid: isBidSubmitting,
        phase: match.phase,
      })
    ) {
      lastCountdownTickRef.current = { key: turnKey, second: timerState.remaining };
      soundFx.playTimerTick();
    }
  }, [
    turnKey,
    timerState,
    match.rules.turnTimerSeconds,
    match.phase,
    activePlayerId,
    humanPlayer.id,
    isBidPauseActive,
    isAutoLastCardTurn,
    isBidSubmitting,
  ]);

  const isTimerExpired =
    !isBidPauseActive &&
    !isBidSubmitting &&
    !isAutoLastCardTurn &&
    !activePlayerHasPremove &&
    match.rules.turnTimerSeconds > 0 &&
    timerState.key === turnKey &&
    timerState.remaining === 0;

  const scheduleDriverRetry = (delayMs: number = 750) => {
    const retryTimer = setTimeout(() => {
      pendingBotTimersRef.current.delete(retryTimer);
      if (!unmountedRef.current) {
        setDriverRetryTick((tick) => tick + 1);
      }
    }, delayMs);
    pendingBotTimersRef.current.add(retryTimer);
  };

  // Enforce automatic fallback when human decision timer hits 0 (offline only; Cloudflare server drives online timeouts)
  useEffect(() => {
    if (isOnline) return;
    if (!isTimerExpired) {
      return;
    }
    if (!activePlayerId || activePlayerIsBot) return;

    const isMyTurn = activePlayerId === humanPlayer.id;
    const delayMs =
      getTimeoutDispatchDelayMs({ isOnline, isHost, isMyTurn }) ??
      getGuestStuckTurnRecoveryDelayMs({
        isOnline,
        isHost,
        isHostOffline,
        isTopOnlineGuest: isTopOnlineGuestRef.current,
        isMyTurn,
      });
    if (delayMs === null) return;

    const isBackupDispatch = isOnline && !isMyTurn && (isHost || isHostOffline);
    const expectedRound = match.roundIndex;
    const expectedTurn = match.turnIndex;
    const expectedTrickLen = match.tableTrick.length;
    const expectedPhase = match.phase;
    const targetId = activePlayerId;

    const dispatchedTurnKey = turnKey;
    const dispatchTimeoutMove = () => {
      if (timeoutInFlightTurnKeyRef.current === dispatchedTurnKey) {
        return;
      }
      timeoutInFlightTurnKeyRef.current = dispatchedTurnKey;

      const handleTransitionDone = (ok: unknown) => {
        if (timeoutInFlightTurnKeyRef.current === dispatchedTurnKey) {
          timeoutInFlightTurnKeyRef.current = null;
        }
        if (ok === false) {
          scheduleDriverRetry(750);
        } else if (!unmountedRef.current && turnKeyRef.current === dispatchedTurnKey) {
          scheduleDriverRetry(1200);
        }
      };

      if (expectedPhase === 'BIDDING') {
        soundFx.playCardSnap();
        void Promise.resolve(
          onMatchTransition((current) => {
            if (
              current.phase !== 'BIDDING' ||
              current.roundIndex !== expectedRound ||
              current.turnIndex !== expectedTurn ||
              current.players[current.turnIndex]?.id !== targetId
            ) {
              return null;
            }
            const autoBid = chooseBotDeclaration(current, targetId);
            return submitDeclaration(current, targetId, autoBid);
          })
        ).then(handleTransitionDone, () => handleTransitionDone(false));
      } else if (expectedPhase === 'PLAYING') {
        const openAceId = pendingAceCardIdRef.current;
        if (isMyTurn && openAceId) {
          setPendingAceCardId(null);
          soundFx.playCardSnap();
          void Promise.resolve(
            onMatchTransition((current) => {
              if (
                current.phase !== 'PLAYING' ||
                current.roundIndex !== expectedRound ||
                current.turnIndex !== expectedTurn ||
                current.tableTrick.length !== expectedTrickLen ||
                current.players[current.turnIndex]?.id !== targetId
              ) {
                return null;
              }
              return playCard(current, targetId, openAceId, 'max');
            })
          ).then(handleTransitionDone, () => handleTransitionDone(false));
          return;
        }
        soundFx.playCardSnap();
        void Promise.resolve(
          onMatchTransition((current) => {
            if (
              current.phase !== 'PLAYING' ||
              current.roundIndex !== expectedRound ||
              current.turnIndex !== expectedTurn ||
              current.tableTrick.length !== expectedTrickLen ||
              current.players[current.turnIndex]?.id !== targetId
            ) {
              return null;
            }
            const move = chooseBotPlay(current, targetId);
            return playCard(current, targetId, move.cardId, move.aceChoice);
          })
        ).then(handleTransitionDone, () => handleTransitionDone(false));
      } else {
        if (timeoutInFlightTurnKeyRef.current === dispatchedTurnKey) {
          timeoutInFlightTurnKeyRef.current = null;
        }
      }
    };

    if (delayMs > 0) {
      const delayedTimer = setTimeout(() => {
        if (isBackupDispatch) {
          autoPlayedTurnKeysRef.current.add(turnKey);
          setTimedOutPlayerIds((prev) => {
            if (prev.has(targetId)) return prev;
            const next = new Set(prev);
            next.add(targetId);
            return next;
          });
        }
        dispatchTimeoutMove();
      }, delayMs);
      return () => clearTimeout(delayedTimer);
    }

    dispatchTimeoutMove();
  }, [
    turnKey,
    isTimerExpired,
    match.roundIndex,
    match.turnIndex,
    match.tableTrick.length,
    match.phase,
    activePlayerId,
    activePlayerIsBot,
    humanPlayer.id,
    isOnline,
    isHost,
    isHostOffline,
    onMatchTransition,
    driverRetryTick,
  ]);

  // Automated Bot Turn Driver, 1-card auto-play driver & Trick Clear Driver (offline only; Cloudflare server drives online)
  useEffect(() => {
    if (isOnline) return;
    const canDriveAsGuestBackup = false;
    const backupDelayOffsetMs = 0;

    if (match.phase === 'TRICK_COMPLETE') {
      const expectedRound = match.roundIndex;
      const expectedTrickLen = match.tableTrick.length;
      const { advanceDelayMs } = getTrickCompleteTimings(hasLiveTrickStamps, isFinalTrickOfRound);
      const timer = setTimeout(() => {
        void Promise.resolve(
          onMatchTransition((current) => {
            if (
              current.phase !== 'TRICK_COMPLETE' ||
              current.roundIndex !== expectedRound ||
              current.tableTrick.length !== expectedTrickLen
            ) {
              return null;
            }
            const next = advanceAfterTrick(current);
            if (next.phase === 'ROUND_SUMMARY' || next.phase === 'GAME_OVER') {
              const humanEntry = next.history[next.history.length - 1]?.results.find(
                (r) => r.playerId === humanPlayer.id
              );
              if (humanEntry && humanEntry.livesDelta < 0) {
                soundFx.playLifeLost();
              } else {
                soundFx.playTrickWin();
              }
            }
            return next;
          })
        ).then((ok) => {
          if (ok === false) scheduleDriverRetry();
        });
      }, advanceDelayMs + backupDelayOffsetMs);
      return () => clearTimeout(timer);
    }

    const shouldDriverAct =
      !isBidPauseActive &&
      Boolean(activePlayerId) &&
      ((match.phase === 'BIDDING' && activePlayerIsBot) ||
        (match.phase === 'PLAYING' && (activePlayerIsBot || isAutoLastCardTurn)));

    if (shouldDriverAct && activePlayerId) {
      const expectedRound = match.roundIndex;
      const expectedTurn = match.turnIndex;
      const expectedTrickLen = match.tableTrick.length;
      const expectedPhase = match.phase;
      const actorId = activePlayerId;

      const timer = setTimeout(() => {
        void Promise.resolve(
          onMatchTransition((current) => {
            if (
              current.phase !== expectedPhase ||
              current.roundIndex !== expectedRound ||
              current.turnIndex !== expectedTurn ||
              current.tableTrick.length !== expectedTrickLen ||
              current.players[current.turnIndex]?.id !== actorId
            ) {
              return null;
            }
            if (current.phase === 'BIDDING') {
              const bid = chooseBotDeclaration(current, actorId);
              soundFx.playCardSnap();
              return submitDeclaration(current, actorId, bid);
            }
            const currentActor = current.players[current.turnIndex];
            if (!currentActor || currentActor.hand.length === 0) {
              return null;
            }
            if (currentActor.hand.length === 1) {
              const lastCard = currentActor.hand[0];
              if (!currentActor.isBot && isAceOfDenari(lastCard)) {
                return null;
              }
              const aceChoice: AceDenariChoice | undefined = isAceOfDenari(lastCard)
                ? (currentActor.declaration ?? 0) > currentActor.tricksWon
                  ? 'max'
                  : 'min'
                : undefined;
              soundFx.playCardSnap();
              const next = playCard(current, actorId, lastCard.id, aceChoice);
              if (next.phase === 'TRICK_COMPLETE') {
                soundFx.playTrickWin();
              }
              return next;
            }
            const move = chooseBotPlay(current, actorId);
            soundFx.playCardSnap();
            const next = playCard(current, actorId, move.cardId, move.aceChoice);
            if (next.phase === 'TRICK_COMPLETE') {
              soundFx.playTrickWin();
            }
            return next;
          })
        ).then((ok) => {
          if (ok === false) scheduleDriverRetry();
        });
      }, 650 + backupDelayOffsetMs);
      return () => clearTimeout(timer);
    }
  }, [
    isOnline,
    isHost,
    isHostOffline,
    isBidPauseActive,
    isAutoLastCardTurn,
    match.phase,
    match.roundIndex,
    match.turnIndex,
    match.tableTrick.length,
    activePlayerId,
    activePlayerIsBot,
    hasLiveTrickStamps,
    isFinalTrickOfRound,
    humanPlayer.id,
    onMatchTransition,
    driverRetryTick,
  ]);

  // Execute locked premove immediately when that player's turn arrives (offline only; Cloudflare server executes online premoves)
  useEffect(() => {
    if (isOnline) return;
    if (
      match.phase !== 'PLAYING' ||
      isBidPauseActive ||
      isBlindRound ||
      !activePlayerId ||
      activePlayerIsBot
    ) {
      return;
    }
    if (activePlayerId === humanPlayer.id && cancelingPremoveRef.current) {
      return;
    }
    const pm = (match.premoves ?? []).find((entry) => entry.playerId === activePlayerId);
    if (!pm) return;

    const actor = match.players[match.turnIndex];
    if (!actor || actor.hand.length <= 1 || !actor.hand.some((c) => c.id === pm.cardId)) return;

    const isSelf = activePlayerId === humanPlayer.id;
    const shouldDispatch = !isOnline || isSelf || isHost;
    if (!shouldDispatch) return;

    const dispatchDelayMs = !isOnline || isSelf ? 25 : 550;
    const expectedRound = match.roundIndex;
    const expectedTurn = match.turnIndex;
    const expectedTrickLen = match.tableTrick.length;
    const actorId = activePlayerId;

    const timer = setTimeout(() => {
      if (isSelf && cancelingPremoveRef.current) return;
      soundFx.playCardSnap();
      void Promise.resolve(
        onMatchTransition((current) => {
          if (
            current.phase !== 'PLAYING' ||
            current.roundIndex !== expectedRound ||
            current.turnIndex !== expectedTurn ||
            current.tableTrick.length !== expectedTrickLen ||
            current.players[current.turnIndex]?.id !== actorId
          ) {
            return null;
          }
          const currentActor = current.players[current.turnIndex];
          if (!currentActor || currentActor.hand.length <= 1) {
            return null;
          }
          const livePremove = (current.premoves ?? []).find((entry) => entry.playerId === actorId);
          if (!livePremove) return null;
          const next = playCard(current, actorId, livePremove.cardId, livePremove.aceChoice);
          if (next.phase === 'TRICK_COMPLETE') {
            soundFx.playTrickWin();
          }
          return next;
        })
      ).then((ok) => {
        if (ok === false) scheduleDriverRetry();
      });
    }, dispatchDelayMs);

    return () => clearTimeout(timer);
  }, [
    match.phase,
    match.roundIndex,
    match.turnIndex,
    match.tableTrick.length,
    match.premoves,
    match.players,
    isBidPauseActive,
    isBlindRound,
    activePlayerId,
    activePlayerIsBot,
    humanPlayer.id,
    isOnline,
    isHost,
    onMatchTransition,
    driverRetryTick,
  ]);

  const submitHumanBid = (n: number) => {
    if (forbiddenBid === n || isBidSubmitting) return;
    const submittedTurnKey = turnKey;
    const actorId = humanPlayer.id;
    const expectedRound = match.roundIndex;
    const expectedTurn = match.turnIndex;
    setKeyboardBidDraft(null);
    setPendingBid({ turnKey: submittedTurnKey, value: n });
    soundFx.playCardSnap();
    if (isOnline && onlineActions) {
      const sent = onlineActions.bid(n, expectedRound, expectedTurn);
      if (!sent) {
        setPendingBid(null);
      }
      return;
    }
    void Promise.resolve(
      onMatchTransition((current) => {
        if (
          current.phase !== 'BIDDING' ||
          current.roundIndex !== expectedRound ||
          current.turnIndex !== expectedTurn ||
          current.players[current.turnIndex]?.id !== actorId
        ) {
          return null;
        }
        return submitDeclaration(current, actorId, n);
      })
    ).finally(() => {
      if (!unmountedRef.current && turnKeyRef.current === submittedTurnKey) {
        setPendingBid((prev) =>
          prev?.turnKey === submittedTurnKey ? null : prev
        );
      }
    });
  };

  const handleHumanPlayCard = (cardId: string) => {
    if (!canHumanPlayNow) return;
    if (!legalHumanCards.has(cardId)) return;
    const card = humanPlayer.hand.find((c) => c.id === cardId);
    if (!card) return;

    if (isAceOfDenari(card)) {
      setPendingAceCardId(cardId);
      return;
    }
    const actorId = humanPlayer.id;
    const expectedRound = match.roundIndex;
    const expectedTurn = match.turnIndex;
    soundFx.playCardSnap();
    if (isOnline && onlineActions) {
      onlineActions.playCard(cardId, expectedRound, expectedTurn);
      return;
    }
    onMatchTransition((current) => {
      if (
        current.phase !== 'PLAYING' ||
        current.roundIndex !== expectedRound ||
        current.turnIndex !== expectedTurn ||
        current.players[current.turnIndex]?.id !== actorId
      ) {
        return null;
      }
      const next = playCard(current, actorId, cardId);
      if (next.phase === 'TRICK_COMPLETE') soundFx.playTrickWin();
      return next;
    });
  };

  const confirmAceChoice = (choice: AceDenariChoice) => {
    if (!pendingAceCardId || isBidPauseActive) return;
    const id = pendingAceCardId;
    const actorId = humanPlayer.id;
    const expectedRound = match.roundIndex;
    const expectedTurn = match.turnIndex;
    setAceDraftChoice(null);
    setPendingAceCardId(null);
    soundFx.playCardSnap();
    if (isOnline && onlineActions) {
      onlineActions.playCard(id, expectedRound, expectedTurn, choice);
      return;
    }
    onMatchTransition((current) => {
      if (
        current.phase !== 'PLAYING' ||
        current.roundIndex !== expectedRound ||
        current.turnIndex !== expectedTurn ||
        current.players[current.turnIndex]?.id !== actorId
      ) {
        return null;
      }
      const next = playCard(current, actorId, id, choice);
      if (next.phase === 'TRICK_COMPLETE') soundFx.playTrickWin();
      return next;
    });
  };

  const openPremoveConfirmModal = (cardId: string) => {
    premoveModalOpenedAtRef.current = Date.now();
    pendingPremoveCardIdRef.current = cardId;
    setPendingPremoveCardId(cardId);
  };

  const confirmPremove = (explicitCardId?: string, aceChoice?: AceDenariChoice) => {
    if (!pendingPremoveCardIdRef.current) return;
    const id = explicitCardId ?? pendingPremoveCardIdRef.current;
    if (explicitCardId && pendingPremoveCardIdRef.current !== explicitCardId) return;
    const actorSnapshot = humanPlayerRef.current;
    const matchSnapshot = matchRef.current;
    if (!id || !actorSnapshot || !matchSnapshot) return;
    if (
      matchSnapshot.phase !== 'PLAYING' &&
      matchSnapshot.phase !== 'TRICK_COMPLETE'
    ) {
      return;
    }
    if (!actorSnapshot.hand.some((c) => c.id === id)) {
      pendingPremoveCardIdRef.current = null;
      setPendingPremoveCardId(null);
      return;
    }

    const turnIsMineNow =
      canHumanPlayNowRef.current &&
      matchSnapshot.phase === 'PLAYING' &&
      activePlayerRef.current?.id === actorSnapshot.id;
    if (!turnIsMineNow && actorSnapshot.hand.length <= 1) {
      pendingPremoveCardIdRef.current = null;
      setPendingPremoveCardId(null);
      return;
    }

    const actorId = actorSnapshot.id;
    const expectedRound = matchSnapshot.roundIndex;
    const expectedTurn = matchSnapshot.turnIndex;
    const opId = ++premoveOpSeqRef.current;
    cancelingPremoveRef.current = false;
    pendingPremoveCardIdRef.current = null;
    setPendingPremoveCardId(null);
    setSelectedCardId(null);

    if (turnIsMineNow) {
      soundFx.playCardSnap();
    } else {
      setOptimisticPremove({
        opId,
        roundIndex: expectedRound,
        action: 'set',
        premove: aceChoice ? { playerId: actorId, cardId: id, aceChoice } : { playerId: actorId, cardId: id },
      });
      soundFx.playCardSelect();
    }

    if (isOnline && onlineActions) {
      if (turnIsMineNow) {
        onlineActions.playCard(id, expectedRound, expectedTurn, aceChoice);
      } else {
        const ok = onlineActions.setPremove(id, expectedRound, aceChoice);
        if (!ok) {
          setOptimisticPremove((prev) => (prev?.opId === opId ? null : prev));
        }
      }
      return;
    }

    const runAttempt = async (attempt: number): Promise<void> => {
      if (
        unmountedRef.current ||
        premoveOpSeqRef.current !== opId ||
        cancelingPremoveRef.current
      ) {
        return;
      }

      let updaterExecuted = false;
      let transitionMode: 'played' | 'premoved' | null = null;
      let transitionNextPhase: BiscaMatchState['phase'] | null = null;

      const ok = await Promise.resolve(
        onMatchTransition((current) => {
          updaterExecuted = true;
          transitionMode = null;
          transitionNextPhase = null;
          if (
            unmountedRef.current ||
            premoveOpSeqRef.current !== opId ||
            cancelingPremoveRef.current
          ) {
            return null;
          }
          const resolved = resolvePremoveConfirmationTransition({
            current,
            actorId,
            cardId: id,
            expectedRound,
            aceChoice,
            canceled: cancelingPremoveRef.current,
            playDirectlyIfMyTurn: true,
          });
          if (!resolved) {
            return null;
          }
          transitionMode = resolved.mode;
          transitionNextPhase = resolved.nextState.phase;
          return resolved.nextState;
        })
      );

      if (
        unmountedRef.current ||
        premoveOpSeqRef.current !== opId ||
        cancelingPremoveRef.current
      ) {
        return;
      }

      if (ok === false) {
        if (attempt < 3) {
          await new Promise((resolve) => setTimeout(resolve, 100 * (attempt + 1)));
          return runAttempt(attempt + 1);
        }
        setOptimisticPremove((prev) => (prev?.opId === opId ? null : prev));
        return;
      }

      if (transitionMode === 'played') {
        if (!turnIsMineNow) {
          soundFx.playCardSnap();
        }
        if (transitionNextPhase === 'TRICK_COMPLETE') {
          soundFx.playTrickWin();
        }
        setOptimisticPremove((prev) => (prev?.opId === opId ? null : prev));
      } else if (updaterExecuted && transitionMode === null) {
        setOptimisticPremove((prev) => (prev?.opId === opId ? null : prev));
      }
    };

    void runAttempt(0);
  };

  const cancelLockedPremove = () => {
    const actorId = humanPlayerRef.current.id;
    const expectedRound = matchRef.current.roundIndex;
    const opId = ++premoveOpSeqRef.current;
    cancelingPremoveRef.current = true;
    setOptimisticPremove({
      opId,
      roundIndex: expectedRound,
      action: 'clear',
      premove: null,
    });
    soundFx.playCardSelect();
    if (isOnline && onlineActions) {
      onlineActions.clearPremove(expectedRound);
      cancelingPremoveRef.current = false;
      return;
    }
    void Promise.resolve(
      onMatchTransition((current) => {
        if (premoveOpSeqRef.current !== opId) {
          return null;
        }
        if (
          (current.phase !== 'PLAYING' && current.phase !== 'TRICK_COMPLETE') ||
          current.roundIndex !== expectedRound
        ) {
          return null;
        }
        const next = clearMatchPremove(current, actorId);
        return next === current ? null : next;
      })
    ).finally(() => {
      if (premoveOpSeqRef.current === opId) {
        cancelingPremoveRef.current = false;
      }
      if (!unmountedRef.current) {
        setOptimisticPremove((prev) =>
          prev?.opId === opId && !serverHumanPremoveRef.current ? null : prev
        );
      }
    });
  };

  const handleCardTap = (cardId: string) => {
    if (canHumanPlayNow) {
      if (!legalHumanCards.has(cardId)) return;
      if (selectedCardId === cardId) {
        setSelectedCardId(null);
        handleHumanPlayCard(cardId);
        return;
      }
      setSelectedCardId(cardId);
      soundFx.playCardSelect();
      if (vibrationEnabled) {
        triggerMobileVibration(12);
      }
      return;
    }

    if (canHumanPremoveNow) {
      if (selectedCardId === cardId) {
        setSelectedCardId(null);
        openPremoveConfirmModal(cardId);
        return;
      }
      setSelectedCardId(cardId);
      soundFx.playCardSelect();
      if (vibrationEnabled) {
        triggerMobileVibration(12);
      }
    }
  };

  const handleCardSwipe = (cardId: string) => {
    if (canHumanPlayNow) {
      if (!legalHumanCards.has(cardId)) return;
      setSelectedCardId(null);
      handleHumanPlayCard(cardId);
      return;
    }
    if (canHumanPremoveNow) {
      setSelectedCardId(null);
      openPremoveConfirmModal(cardId);
    }
  };

  const toggleMute = () => {
    soundFx.setMuted(!soundFx.muted);
    setMuted(soundFx.muted);
  };

  const handleToggleVibration = () => {
    const next = !vibrationEnabled;
    setVibrationEnabled(next);
    saveVibrationEnabled(next);
    if (next) {
      triggerMobileVibration(18);
    }
  };

  const handleToggleAmbient = () => {
    const next = soundFx.toggleAmbient();
    setAmbientEnabled(next);
  };

  const handleSelectTheme = (id: TableThemeId) => {
    if (id !== tableThemeId) {
      soundFx.playPokemonCry(id);
    }
    setTableThemeId(id);
    saveTableTheme(id);
    setThemeMenuOpen(false);
  };

  const handleSelectCardBack = (id: CardBackId) => {
    if (id !== cardBackId) {
      soundFx.playCardSelect();
    }
    setCardBackId(id);
    saveCardBack(id);
    setThemeMenuOpen(false);
  };

  const handlePickReaction = (emoji: string, text: string) => {
    if (reactionLockedThisRound) return;
    setReactionsOpen(false);
    setHumanRoundReactions((prev) => ({
      roundIndex: match.roundIndex,
      count: (prev.roundIndex === match.roundIndex ? prev.count : 0) + 1,
    }));
    const now = Date.now();
    setVisibleReactions((prev) => ({
      ...prev,
      [humanPlayer.id]: {
        emoji,
        text,
        key: `local-${now}`,
        expiresAt: now + 4000,
      },
    }));
    soundFx.playEmote();
    if (isOnline && onSendReaction) {
      onSendReaction(emoji, text);
    }
  };

  const handleRingShipBell = () => {
    if (!isWaitingOtherHumanOnline || !onNudgeTurn) return;
    if (vibrationEnabled) {
      triggerMobileVibration([35, 45, 55]);
    }
    setLocalNudgeSentAt(Date.now());
    onNudgeTurn();
  };

  const getActiveReaction = (playerId: string): { emoji: string; text: string; key: string } | null => {
    const entry = visibleReactions[playerId];
    if (!entry || entry.expiresAt <= Date.now()) return null;
    return { emoji: entry.emoji, text: entry.text, key: entry.key };
  };

  const standings = useMemo(
    () => (match.phase === 'GAME_OVER' ? computeMatchStandings(match) : []),
    [match]
  );

  const isHumanTurnToBid =
    !isMissingOnlineSeat && match.phase === 'BIDDING' && activePlayer?.id === humanPlayer.id;
  const canHumanGhostPeek =
    Boolean(match.rules.ghostViewOnEliminated) &&
    humanPlayer.eliminated &&
    match.phase !== 'GAME_OVER';
  const bidPauseSecondsLeft = bidBalanceBanner
    ? Math.max(1, Math.min(5, Math.ceil((bidBalanceBanner.expiresAt - nowMs) / 1000)))
    : 0;
  const oppLayout = useMemo(
    () => getCounterClockwiseOpponentLayout(opponents.length),
    [opponents.length]
  );
  const activeTableTheme = getTableThemeConfig(tableThemeId);
  const isLightTableTheme =
    tableThemeId === 'togepi' || tableThemeId === 'jigglypuff' || tableThemeId === 'upisdown';
  const estServerNowMs = nowMs + serverClockOffsetMs;
  const effectiveTurnStartServerMs =
    turnStartedAt ?? localTurnStartRef.current.startedAt + serverClockOffsetMs;
  const turnElapsedMs = Math.max(0, estServerNowMs - effectiveTurnStartServerMs);
  const effectiveLastNudgeMs = Math.max(
    lastNudgeAt ?? 0,
    localNudgeSentAt ? localNudgeSentAt + serverClockOffsetMs : 0
  );
  const nudgeCooldownLeftMs =
    effectiveLastNudgeMs > 0
      ? Math.max(0, NUDGE_COOLDOWN_MS - (estServerNowMs - effectiveLastNudgeMs))
      : 0;
  const nudgeCooldownSecLeft = Math.ceil(nudgeCooldownLeftMs / 1000);
  const showShipBellButton = Boolean(
    isWaitingOtherHumanOnline && turnElapsedMs >= NUDGE_ELIGIBLE_AFTER_MS
  );
  const displayedHand = useMemo(() => {
    const filtered =
      humanLockedPremove && (match.phase === 'PLAYING' || match.phase === 'TRICK_COMPLETE')
        ? humanPlayer.hand.filter((c) => c.id !== humanLockedPremove.cardId)
        : humanPlayer.hand;
    return sortHandCards(filtered, sortMode);
  }, [humanPlayer.hand, humanLockedPremove, match.phase, sortMode]);
  const interactiveCardIds = useMemo(() => {
    if (canHumanPlayNow) {
      return displayedHand.filter((c) => legalHumanCards.has(c.id)).map((c) => c.id);
    }
    if (canHumanPremoveNow) {
      return displayedHand.map((c) => c.id);
    }
    return [];
  }, [canHumanPlayNow, canHumanPremoveNow, displayedHand, legalHumanCards]);

  useEffect(() => {
    if (!isHumanTurnToBid) {
      setKeyboardBidDraft(null);
    }
  }, [isHumanTurnToBid, turnKey]);

  useEffect(() => {
    if (!pendingAceCardId) {
      setAceDraftChoice(null);
    }
  }, [pendingAceCardId]);

  useEffect(() => {
    if (selectedCardId && !interactiveCardIds.includes(selectedCardId)) {
      setSelectedCardId(null);
    }
  }, [selectedCardId, interactiveCardIds]);

  const keyboardActionHandlerRef = useRef<(e: KeyboardEvent) => void>(() => {});
  keyboardActionHandlerRef.current = (e: KeyboardEvent) => {
    const targetEl = e.target as HTMLElement | null;
    const modalBlocked =
      rulesOpen ||
      historyOpen ||
      confirmLeaveOpen ||
      themeMenuOpen ||
      audioMenuOpen ||
      Boolean(pendingPremoveCardId) ||
      match.phase === 'ROUND_SUMMARY' ||
      match.phase === 'GAME_OVER';

    const action = resolveGameTableKeyAction({
      key: e.key,
      repeat: e.repeat,
      metaKey: e.metaKey,
      ctrlKey: e.ctrlKey,
      altKey: e.altKey,
      targetTagName: targetEl?.tagName ?? null,
      isContentEditable: Boolean(targetEl?.isContentEditable),
      modalBlocked,
      pendingAceCardId,
      aceDraftChoice,
      isHumanTurnToBid,
      isBidSubmitting,
      cardsCount,
      forbiddenBid,
      keyboardBidDraft,
      canPlayOrPremove: canHumanPlayNow || canHumanPremoveNow,
      interactiveCardIds,
      selectedCardId,
      reactionsOpen,
    });

    if (action.type === 'noop') return;
    e.preventDefault();

    switch (action.type) {
      case 'select_ace_draft':
        setAceDraftChoice(action.choice);
        soundFx.playCardSelect();
        break;
      case 'confirm_ace':
        confirmAceChoice(action.choice);
        break;
      case 'cancel_ace':
        if (!isActiveHumanSingleAceChoice) {
          setAceDraftChoice(null);
          setPendingAceCardId(null);
        }
        break;
      case 'select_bid_draft':
        setKeyboardBidDraft(action.value);
        if (action.value !== null) {
          soundFx.playCardSelect();
        }
        break;
      case 'confirm_bid':
        submitHumanBid(action.value);
        break;
      case 'select_card':
        setSelectedCardId(action.cardId);
        if (action.cardId) {
          soundFx.playCardSelect();
        }
        break;
      case 'confirm_card':
        setSelectedCardId(null);
        if (canHumanPlayNow) {
          handleHumanPlayCard(action.cardId);
        } else if (canHumanPremoveNow) {
          openPremoveConfirmModal(action.cardId);
        }
        break;
      case 'close_reactions':
        setReactionsOpen(false);
        break;
    }
  };

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const listener = (e: KeyboardEvent) => keyboardActionHandlerRef.current(e);
    window.addEventListener('keydown', listener);
    return () => window.removeEventListener('keydown', listener);
  }, []);

  const mobileFanMaxWidth = Math.min(326, Math.max(256, viewportWidth - 44));
  const mobileFanMetrics = useMemo(
    () => getMobileFanMetrics(displayedHand.length, mobileFanMaxWidth),
    [displayedHand.length, mobileFanMaxWidth]
  );
  const isHumanOnline = resolveOnlinePlayerStatus({
    isOnline,
    isBot: false,
    playerId: humanPlayer.id,
    hostUid,
    hostPingAt,
    playerPings,
    offlineUids,
    serverNowMs: nowMs + serverClockOffsetMs,
    observedActivityMs: observedActivityRef.current[humanPlayer.id] ?? null,
    localNowMs: nowMs,
    playingPingBlocked,
    isTimedOut: timedOutPlayerIds.has(humanPlayer.id),
    isLocalPlayerOffline: isOnline && !isLocalNetworkOnline,
    authoritativePresence: true,
  });
  const latestSummaryEntry =
    match.phase === 'ROUND_SUMMARY' ? match.history[match.history.length - 1] : undefined;
  const isRoundSummaryIvan = Boolean(latestSummaryEntry?.leggeIvanTriggered);
  const isRoundSummaryBlindBonus = Boolean(latestSummaryEntry?.blindBonusTriggered);

  return (
    <div
      className="min-h-[100dvh] flex flex-col bg-[#0d0907] text-[#f5ecd8]"
      onClick={() => {
        if (selectedCardId) setSelectedCardId(null);
        if (themeMenuOpen) setThemeMenuOpen(false);
        if (audioMenuOpen) setAudioMenuOpen(false);
        if (botMenuOppId) setBotMenuOppId(null);
        if (confirmBotId) setConfirmBotId(null);
      }}
    >
      {/* Compact Game HUD Header */}
      <header className="flex items-center justify-between gap-2 sm:gap-4 px-2.5 min-[390px]:px-3 sm:px-5 py-2 sm:py-2.5 border-b border-white/10 bg-[#140e0a]">
        <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
          <img
            src="/favicon.png"
            alt="BiscaHub"
            className="w-5 h-5 sm:w-6 sm:h-6 rounded-full shrink-0"
          />
          <span className="font-display text-sm sm:text-base font-bold text-[#fdf8ec] whitespace-nowrap">
            BiscaHub
          </span>
        </div>

        <div className="game-header-actions-container flex-1 min-w-0 sm:flex-none">
          <div className="game-header-actions-row flex items-center justify-end w-full sm:w-auto relative">
          {shouldShowRoomLiveChat(isOnline) && onToggleChat && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onToggleChat();
              }}
              data-testid="gametable-live-chat-toggle"
              aria-pressed={chatOpen}
              aria-label={
                chatOpen
                  ? 'Chiudi Circus LiveChat'
                  : chatUnreadCount > 0
                    ? chatUnreadMentioned
                      ? `Apri Circus LiveChat (${chatUnreadCount} nuovi messaggi, hai menzioni o risposte)`
                      : `Apri Circus LiveChat (${chatUnreadCount} nuovi messaggi)`
                    : 'Apri Circus LiveChat'
              }
              title={
                chatOpen
                  ? 'Chiudi Circus LiveChat'
                  : chatUnreadCount > 0
                    ? chatUnreadMentioned
                      ? `${chatUnreadCount} nuovi messaggi (menzione o risposta)`
                      : `${chatUnreadCount} nuovi messaggi in LiveChat`
                    : 'Apri Circus LiveChat'
              }
              className={`game-header-action-slot game-header-action-btn relative inline-flex items-center sm:gap-1.5 rounded-lg border text-xs cursor-pointer whitespace-nowrap transition-all ${
                chatOpen
                  ? 'border-[#d4a74a] bg-[#241912] text-[#f5d078]'
                  : chatUnreadCount > 0
                    ? 'border-[#f5c451] bg-gradient-to-r from-[#452a0c] via-[#5c3911] to-[#452a0c] text-[#fef08a] shadow-[0_0_16px_rgba(245,196,81,0.45)] animate-chat-unread'
                    : 'border-white/12 text-[#d6cbb8] hover:text-white hover:bg-white/5'
              }`}
            >
              <MessageSquare className="game-header-action-icon" />
              <span className="hidden sm:inline">Chat</span>
              {!chatOpen && chatUnreadCount > 0 && (
                <span className="absolute -top-2 -right-1.5 inline-flex items-center gap-0.5 pointer-events-none">
                  {chatUnreadMentioned && (
                    <span
                      data-testid="gametable-live-chat-mention"
                      aria-label="Menzione o risposta a un tuo messaggio"
                      className="inline-flex items-center justify-center w-[14px] h-[14px] sm:w-[15px] sm:h-[15px] rounded-full bg-[#fbbf24] text-[#140e09] shadow ring-1 ring-[#fef3c7]/60"
                    >
                      <AtSign
                        className="w-[10px] h-[10px] sm:w-[10.5px] sm:h-[10.5px] block"
                        strokeWidth={2.75}
                        aria-hidden="true"
                      />
                    </span>
                  )}
                  <span
                    data-testid="gametable-live-chat-unread"
                    className="min-w-[14px] h-[14px] sm:min-w-[15px] sm:h-[15px] px-1 rounded-full bg-[#fbbf24] text-[#140e09] text-[9px] font-bold font-mono-num flex items-center justify-center shadow ring-1 ring-[#fef3c7]/60"
                  >
                    {chatUnreadCount}
                  </span>
                </span>
              )}
            </button>
          )}
          <button
            type="button"
            onClick={() => setHistoryOpen(true)}
            aria-label="Apri diario"
            className="game-header-action-slot game-header-action-btn inline-flex items-center sm:gap-1.5 rounded-lg border border-white/12 text-xs text-[#d6cbb8] hover:text-white hover:bg-white/5 cursor-pointer whitespace-nowrap"
          >
            <History className="game-header-action-icon" />
            <span className="hidden sm:inline">Diario</span>
          </button>
          <button
            type="button"
            onClick={onOpenRules}
            aria-label="Apri regole"
            className="game-header-action-slot game-header-action-btn inline-flex items-center sm:gap-1.5 rounded-lg border border-white/12 text-xs text-[#d6cbb8] hover:text-white hover:bg-white/5 cursor-pointer whitespace-nowrap"
          >
            <BookOpen className="game-header-action-icon" />
            <span className="hidden sm:inline">Regole</span>
          </button>
          <div className="game-header-action-slot relative" onClick={(e) => e.stopPropagation()}>
            <button
              type="button"
              onClick={() => {
                setAudioMenuOpen(false);
                setThemeMenuOpen((v) => !v);
              }}
              aria-label="Personalizza tavolo e dorso carte"
              title="Cambia sfondo del tavolo o dorso delle carte"
              className={`game-header-action-btn game-header-action-btn-icon-only w-full sm:w-auto inline-flex items-center rounded-lg border text-xs cursor-pointer transition-colors ${
                themeMenuOpen
                  ? 'border-[#d4a74a] bg-[#241912] text-[#f5d078]'
                  : 'border-white/12 text-[#d6cbb8] hover:text-white hover:bg-white/5'
              }`}
            >
              <Palette className="game-header-action-icon" />
            </button>
            {themeMenuOpen && (
              <div
                data-testid="customization-popover"
                className="fixed inset-x-2 top-12 mx-auto w-[min(340px,calc(100vw-1rem))] sm:inset-x-auto sm:mx-0 sm:absolute sm:right-0 sm:top-full sm:mt-1.5 sm:w-[328px] z-50 rounded-xl bg-[#19120d] border border-[#d4a74a]/45 p-2.5 shadow-2xl grid grid-cols-2 gap-2"
              >
                {/* Left Column: Table Background */}
                <div className="min-w-0 pr-2 border-r border-white/10 space-y-1">
                  <div className="px-2 py-0.5 text-[10px] uppercase tracking-wider text-[#9e8d73] font-semibold">
                    Sfondo Tavolo
                  </div>
                  {TABLE_THEMES.map((theme) => (
                    <button
                      key={theme.id}
                      type="button"
                      onClick={() => handleSelectTheme(theme.id)}
                      className={`w-full flex items-center gap-2 px-2 py-1.5 rounded-lg text-xs text-left cursor-pointer transition-colors whitespace-nowrap ${
                        tableThemeId === theme.id
                          ? 'bg-[#2a1f16] text-[#f5d078] font-semibold'
                          : 'text-[#e6dac3] hover:bg-white/5'
                      }`}
                    >
                      <span
                        className="w-3 h-3 rounded-full border border-white/25 shrink-0"
                        style={{ backgroundColor: theme.swatchColor }}
                      />
                      <span className="truncate">{theme.label}</span>
                    </button>
                  ))}
                </div>

                {/* Right Column: Card Back */}
                <div className="min-w-0 space-y-1">
                  <div className="px-2 py-0.5 text-[10px] uppercase tracking-wider text-[#9e8d73] font-semibold">
                    Dorso Carte
                  </div>
                  {CARD_BACK_OPTIONS.map((back) => (
                    <button
                      key={back.id}
                      type="button"
                      onClick={() => handleSelectCardBack(back.id)}
                      className={`w-full flex items-center gap-2 px-2 py-1.5 rounded-lg text-xs text-left cursor-pointer transition-colors whitespace-nowrap ${
                        cardBackId === back.id
                          ? 'bg-[#2a1f16] text-[#f5d078] font-semibold'
                          : 'text-[#e6dac3] hover:bg-white/5'
                      }`}
                    >
                      <span
                        className="w-2.5 h-3.5 rounded-[2px] border border-white/30 shrink-0"
                        style={{ backgroundColor: back.swatchColor }}
                      />
                      <span className="truncate">{back.label}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
          {isOnline && notif.supported && (
            <button
              type="button"
              data-testid="game-notifications-toggle"
              onClick={() => void notif.toggleNotifications()}
              aria-pressed={notif.isActive}
              aria-label={
                notif.permission === 'denied'
                  ? 'Notifiche bloccate dal browser'
                  : notif.isActive
                    ? 'Disattiva avvisi turno'
                    : 'Attiva avvisi turno'
              }
              title={
                notif.permission === 'denied'
                  ? 'Notifiche bloccate dalle impostazioni del browser'
                  : notif.isActive
                    ? 'Avvisi turno attivi (quando cambi scheda o app)'
                    : 'Attiva avvisi turno in background'
              }
              className={`game-header-action-slot game-header-action-btn game-header-action-btn-icon-only inline-flex items-center rounded-lg border cursor-pointer transition-colors ${
                notif.isActive
                  ? 'border-[#d4a74a]/60 bg-[#231910] text-[#f5d078]'
                  : notif.permission === 'denied'
                    ? 'border-white/10 text-[#7e725f]'
                    : 'border-white/12 text-[#d6cbb8] hover:text-white hover:bg-white/5'
              }`}
            >
              {notif.isActive ? (
                <Bell className="game-header-action-icon" />
              ) : (
                <BellOff className="game-header-action-icon" />
              )}
            </button>
          )}
          <div className="game-header-action-slot relative" onClick={(e) => e.stopPropagation()}>
            <button
              type="button"
              onClick={() => {
                setThemeMenuOpen(false);
                setAudioMenuOpen((v) => !v);
              }}
              data-testid="audio-controls-toggle"
              aria-expanded={audioMenuOpen}
              aria-haspopup="menu"
              aria-label="Opzioni audio, vibrazione e onde"
              title="Suoni, vibrazione e onde"
              className={`game-header-action-btn game-header-action-btn-icon-only w-full sm:w-auto inline-flex items-center rounded-lg border cursor-pointer transition-colors ${
                audioMenuOpen
                  ? 'border-[#d4a74a] bg-[#241912] text-[#f5d078]'
                  : !muted
                    ? 'border-[#d4a74a]/60 bg-[#231910] text-[#f5d078]'
                    : 'border-white/12 text-[#d6cbb8] hover:text-white hover:bg-white/5'
              }`}
            >
              {muted ? (
                <VolumeX className="game-header-action-icon" />
              ) : (
                <Volume2 className="game-header-action-icon" />
              )}
            </button>
            {audioMenuOpen && (
              <div
                data-testid="audio-controls-popover"
                role="menu"
                aria-label="Controlli audio e vibrazione"
                className="absolute right-0 top-full mt-1.5 w-[178px] z-50 rounded-xl bg-[#19120d] border border-[#d4a74a]/45 p-2 shadow-2xl space-y-1"
              >
                <div className="px-2 py-0.5 text-[10px] uppercase tracking-wider text-[#9e8d73] font-semibold">
                  Audio e Feedback
                </div>
                <button
                  type="button"
                  role="menuitemcheckbox"
                  aria-checked={!muted}
                  onClick={toggleMute}
                  className={`w-full flex items-center justify-between gap-2 px-2 py-1.5 rounded-lg text-xs text-left cursor-pointer transition-colors whitespace-nowrap ${
                    !muted
                      ? 'bg-[#2a1f16] text-[#f5d078] font-semibold'
                      : 'text-[#e6dac3] hover:bg-white/5'
                  }`}
                >
                  <span className="inline-flex items-center gap-2 min-w-0">
                    {muted ? (
                      <VolumeX className="w-3.5 h-3.5 shrink-0" />
                    ) : (
                      <Volume2 className="w-3.5 h-3.5 shrink-0" />
                    )}
                    <span className="truncate">Suoni</span>
                  </span>
                  <span className="text-[10px] font-mono-num uppercase opacity-80">
                    {muted ? 'Off' : 'On'}
                  </span>
                </button>
                <button
                  type="button"
                  role="menuitemcheckbox"
                  aria-checked={vibrationEnabled}
                  onClick={handleToggleVibration}
                  className={`w-full flex items-center justify-between gap-2 px-2 py-1.5 rounded-lg text-xs text-left cursor-pointer transition-colors whitespace-nowrap ${
                    vibrationEnabled
                      ? 'bg-[#2a1f16] text-[#f5d078] font-semibold'
                      : 'text-[#e6dac3] hover:bg-white/5'
                  }`}
                >
                  <span className="inline-flex items-center gap-2 min-w-0">
                    <Vibrate className="w-3.5 h-3.5 shrink-0" />
                    <span className="truncate">Vibrazione</span>
                  </span>
                  <span className="text-[10px] font-mono-num uppercase opacity-80">
                    {vibrationEnabled ? 'On' : 'Off'}
                  </span>
                </button>
                <button
                  type="button"
                  role="menuitemcheckbox"
                  aria-checked={ambientEnabled && !muted}
                  onClick={handleToggleAmbient}
                  className={`w-full flex items-center justify-between gap-2 px-2 py-1.5 rounded-lg text-xs text-left cursor-pointer transition-colors whitespace-nowrap ${
                    ambientEnabled && !muted
                      ? 'bg-[#2a1f16] text-[#f5d078] font-semibold'
                      : 'text-[#e6dac3] hover:bg-white/5'
                  }`}
                >
                  <span className="inline-flex items-center gap-2 min-w-0">
                    <Waves className="w-3.5 h-3.5 shrink-0" />
                    <span className="truncate">Onde</span>
                  </span>
                  <span className="text-[10px] font-mono-num uppercase opacity-80">
                    {ambientEnabled && !muted ? 'On' : 'Off'}
                  </span>
                </button>
              </div>
            )}
          </div>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              if (match.phase === 'GAME_OVER') {
                onLeave();
              } else {
                setConfirmLeaveOpen(true);
              }
            }}
            aria-label="Esci dalla partita"
            className="game-header-action-slot game-header-action-btn inline-flex items-center sm:gap-1.5 rounded-lg border border-white/12 text-xs text-[#d6cbb8] hover:text-white hover:bg-white/5 cursor-pointer whitespace-nowrap"
          >
            <LogOut className="game-header-action-icon" />
            <span className="hidden sm:inline">Esci</span>
          </button>
          </div>
        </div>
      </header>

      {roomError && (
        <div
          role="alert"
          data-testid="gametable-sync-error"
          className="mx-2 sm:mx-6 mt-2 max-w-7xl self-center w-[calc(100%-1rem)] sm:w-[calc(100%-3rem)] rounded-lg bg-[#2a1212] border border-[#f87171]/45 px-3 py-2 text-xs text-[#fca5a5] flex items-center justify-between gap-2 shadow-lg"
        >
          <span>{roomError}</span>
          {onDismissRoomError && (
            <button
              type="button"
              onClick={onDismissRoomError}
              aria-label="Chiudi avviso"
              className="p-1 rounded hover:bg-white/10 text-[#fca5a5] hover:text-white cursor-pointer shrink-0"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      )}

      {/* Main Felt Table */}
      <main className="flex-1 flex flex-col justify-between p-2 sm:p-6 gap-2 sm:gap-4 max-w-7xl w-full mx-auto">
        {/* Mahogany + Dynamic Felt Arena */}
        <div
          className={`relative flex-1 min-h-[215px] sm:min-h-[420px] rounded-[22px] sm:rounded-[36px] p-2 sm:p-3 mahogany-rim flex flex-col ${
            isRoundSummaryBlindBonus
              ? 'animate-blind-bonus-flash'
              : isRoundSummaryIvan
                ? 'animate-ivan-flash'
                : ''
          }`}
        >
          <div className="flex-1 rounded-[16px] sm:rounded-[26px] border border-[#d4a74a]/20 bg-[#0b1912] p-2 sm:p-6 pt-3 sm:pt-6 flex flex-col justify-between relative overflow-visible">
            {/* Isolated, memoized Felt / Up-is-Down Map / Pokemon Watermark background */}
            <TableFeltBackground
              themeId={tableThemeId}
              feltBackground={activeTableTheme.feltBackground}
              backgroundImage={activeTableTheme.backgroundImage}
            />

            {/* Opponents Row (counter-clockwise perimeter horseshoe on mobile/tablet, single row on desktop) */}
            <div
              data-testid="opponents-grid"
              className={`relative z-10 grid ${oppLayout.gridColsClass} lg:max-w-none lg:flex lg:flex-nowrap items-start justify-center gap-1.5 ${
                oppLayout.compactDesktop ? 'lg:gap-3 xl:gap-5' : 'lg:gap-8'
              }`}
            >
              {opponents.map((opp, oppIdx) => {
                const slot = oppLayout.slots[oppIdx] ?? {
                  gridClass: '',
                  popoverAlign: 'center' as const,
                  ringOrder: oppIdx,
                };
                const mobilePopoverAlignClass =
                  slot.popoverAlign === 'left'
                    ? 'left-0 lg:left-1/2 lg:-translate-x-1/2'
                    : slot.popoverAlign === 'right'
                      ? 'right-0 lg:right-auto lg:left-1/2 lg:-translate-x-1/2'
                      : 'left-1/2 -translate-x-1/2';
                const isTurn =
                  (match.phase === 'BIDDING' || (match.phase === 'PLAYING' && !isBidPauseActive)) &&
                  activePlayer?.id === opp.id;
                const isDealer = match.players[match.dealerIndex]?.id === opp.id;
                const isOppOnline = resolveOnlinePlayerStatus({
                  isOnline,
                  isBot: opp.isBot,
                  playerId: opp.id,
                  hostUid,
                  hostPingAt,
                  playerPings,
                  offlineUids,
                  serverNowMs: nowMs + serverClockOffsetMs,
                  observedActivityMs: observedActivityRef.current[opp.id] ?? null,
                  localNowMs: nowMs,
                  playingPingBlocked,
                  isTimedOut: timedOutPlayerIds.has(opp.id),
                  authoritativePresence: true,
                });
                const activeBubble = getActiveReaction(opp.id);
                const oppHasPremove =
                  !isBlindRound &&
                  (match.phase === 'PLAYING' || match.phase === 'TRICK_COMPLETE') &&
                  opp.hand.length > 1 &&
                  (match.premoves ?? []).some((pm) => pm.playerId === opp.id);
                const oppVisibleHand = opp.hand;
                const canManageOppBot = Boolean(
                  isOnline && isHost && !opp.isBot && !opp.eliminated && onConvertPlayerToBot
                );
                const isBotMenuVisible =
                  canManageOppBot && (confirmBotId === opp.id || botMenuOppId === opp.id);
                return (
                  <div
                    key={opp.id}
                    data-opponent-slot={oppIdx}
                    className={`relative flex flex-col items-center gap-1 sm:gap-2 min-w-0 ${slot.gridClass}`}
                  >
                    {activeBubble && (
                      <div
                        key={activeBubble.key}
                        data-testid={`opponent-bubble-${opp.id}`}
                        className="animate-emote-pop absolute bottom-full mb-1 left-1/2 -translate-x-1/2 z-30 pointer-events-none w-max max-w-full rounded-xl bg-[#19120d]/95 border border-[#d4a74a] px-2 py-0.5 text-[10px] sm:text-[11px] font-semibold text-[#fdf8ec] shadow-xl text-center leading-tight break-words"
                      >
                        <span className="mr-1">{activeBubble.emoji}</span>
                        {activeBubble.text}
                      </div>
                    )}

                    <div className="relative group/opp w-full min-w-0 lg:w-auto">
                      <div
                        role={canManageOppBot ? 'button' : undefined}
                        tabIndex={canManageOppBot ? 0 : undefined}
                        onKeyDown={
                          canManageOppBot
                            ? (e) => {
                                if (e.key === 'Enter' || e.key === ' ') {
                                  e.preventDefault();
                                  e.stopPropagation();
                                  setConfirmBotId(null);
                                  setBotMenuOppId((prev) => (prev === opp.id ? null : opp.id));
                                }
                              }
                            : undefined
                        }
                        onClick={
                          canManageOppBot
                            ? (e) => {
                                e.stopPropagation();
                                setConfirmBotId(null);
                                setBotMenuOppId((prev) => (prev === opp.id ? null : opp.id));
                              }
                            : undefined
                        }
                        title={
                          canManageOppBot
                            ? isOppOnline
                              ? 'Passa sopra o clicca per passare a Bot'
                              : 'Giocatore offline · clicca per passare a Bot'
                            : undefined
                        }
                        className={`rounded-xl px-2 py-1.5 sm:px-3.5 sm:py-2 border text-[11px] sm:text-xs w-full min-w-0 lg:w-auto ${
                          oppLayout.compactDesktop
                            ? 'lg:min-w-[116px] xl:min-w-[144px]'
                            : 'lg:min-w-[156px]'
                        } transition-all duration-200 ${
                          opp.eliminated ? 'opacity-40' : ''
                        } ${canManageOppBot ? 'cursor-pointer' : ''} ${
                          isTurn
                            ? 'bg-gradient-to-br from-[#5c3d11]/95 via-[#432b0b]/95 to-[#2b1a07]/95 border-[#f8cf6a] ring-1 ring-[#f8cf6a]/55 shadow-[0_0_24px_rgba(245,196,81,0.52)] animate-turn-glow'
                            : isOnline && !opp.isBot && !isOppOnline && !opp.eliminated
                              ? 'bg-[#1b0e0e]/90 border-[#f87171]/65'
                              : 'bg-[#120d0a]/85 border-white/10'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-1.5">
                          <div className="flex items-center gap-1.5 min-w-0">
                            {isOnline && !opp.isBot && (
                              <span
                                className={`inline-block w-1.5 h-1.5 sm:w-2 sm:h-2 rounded-full shrink-0 ${
                                  isOppOnline ? 'bg-[#34d399]' : 'bg-[#ef4444]'
                                }`}
                                title={isOppOnline ? 'Online' : 'Offline'}
                              />
                            )}
                            {opp.isBot && isOnline && (
                              <Bot className="w-3 h-3 text-[#d4a74a] shrink-0" aria-hidden="true" />
                            )}
                            <span
                              className={`font-semibold truncate ${
                                isTurn ? 'text-[#fef3c7]' : 'text-[#fdf8ec]'
                              }`}
                            >
                              {opp.name}
                            </span>
                            {isTurn && (
                              <span
                                data-testid={`opponent-turn-badge-${opp.id}`}
                                className="hidden sm:inline-flex items-center px-1.5 py-0.2 rounded-full bg-[#f5c451]/25 border border-[#f8cf6a]/60 text-[9px] font-bold uppercase tracking-wider text-[#fef08a] shrink-0"
                              >
                                Turno
                              </span>
                            )}
                          </div>
                          {isDealer && (
                            <span
                              title="Mazziere di questo round"
                              aria-label="Mazziere di questo round"
                              data-testid="dealer-compass-icon"
                              className="inline-flex items-center justify-center shrink-0"
                            >
                              <PirateCompassIcon className="w-3.5 h-3.5" />
                            </span>
                          )}
                        </div>

                        <div className="flex items-center justify-between gap-1 sm:gap-2 mt-0.5 sm:mt-1 text-[10px] sm:text-[11px] font-mono-num">
                          {(() => {
                            const isIvanOne =
                              !opp.eliminated && opp.lives === 1 && ivanPlayerIds.has(opp.id);
                            return (
                              <span
                                className={`inline-flex items-center gap-0.5 sm:gap-1 ${
                                  isIvanOne ? 'text-[#6ee7b7]' : 'text-[#fca5a5]'
                                }`}
                                title={isIvanOne ? 'Rientrato con Legge Ivan' : undefined}
                              >
                                <Heart
                                  className={`w-2.5 h-2.5 sm:w-3 sm:h-3 ${
                                    isIvanOne
                                      ? 'fill-[#34d399] text-[#34d399]'
                                      : 'fill-[#dc2626] text-[#dc2626]'
                                  }`}
                                />
                                {opp.lives}
                              </span>
                            );
                          })()}
                          <span className="text-[#cbbba0] whitespace-nowrap">
                            <span className="hidden sm:inline">Prese: </span>
                            {opp.tricksWon}/{opp.declaration ?? '—'}
                          </span>
                        </div>
                      </div>

                      {canManageOppBot && (
                        <div
                          onClick={(e) => e.stopPropagation()}
                          className={`absolute ${mobilePopoverAlignClass} top-full pt-1 z-30 ${
                            isBotMenuVisible ? 'flex' : 'hidden sm:group-hover/opp:flex'
                          }`}
                        >
                          <div
                            className={`rounded-lg bg-[#19120d]/95 border px-2.5 py-1.5 sm:py-1 shadow-2xl whitespace-nowrap ${
                              isBotMenuVisible || !isOppOnline
                                ? 'border-[#d4a74a]/75'
                                : 'border-white/20'
                            }`}
                          >
                            {confirmBotId === opp.id ? (
                              <div className="flex items-center gap-2.5 sm:gap-2 text-[11px] sm:text-[10px]">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setConfirmBotId(null);
                                    setBotMenuOppId(null);
                                    onConvertPlayerToBot?.(opp.id);
                                  }}
                                  className="py-0.5 font-semibold text-[#f5d078] hover:underline cursor-pointer"
                                >
                                  Conferma Bot
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setConfirmBotId(null);
                                    setBotMenuOppId(null);
                                  }}
                                  className="py-0.5 text-[#9e8d73] hover:text-white cursor-pointer"
                                >
                                  Annulla
                                </button>
                              </div>
                            ) : (
                              <button
                                type="button"
                                onClick={() => {
                                  setBotMenuOppId(opp.id);
                                  setConfirmBotId(opp.id);
                                }}
                                className={`inline-flex items-center gap-1 py-0.5 text-[11px] sm:text-[10px] cursor-pointer transition-colors ${
                                  isOppOnline
                                    ? 'text-[#e6dac3] hover:text-[#f5d078]'
                                    : 'text-[#f87171] font-semibold hover:text-[#fca5a5]'
                                }`}
                              >
                                <Bot className="w-3 h-3 sm:w-2.5 sm:h-2.5 shrink-0" />
                                {isOppOnline ? 'Passa a Bot' : 'Offline · Passa a Bot'}
                              </button>
                            )}
                          </div>
                        </div>
                      )}
                    </div>

                    {/* Opponent cards: hidden in normal rounds, FACE-UP in blind 1-card round or Vista Fantasma spectator mode */}
                    {!opp.eliminated && oppVisibleHand.length > 0 && (
                      <>
                        <div
                          className={`${
                            oppLayout.compactDesktop ? 'flex lg:hidden' : 'flex sm:hidden'
                          } items-center justify-center max-w-full overflow-hidden ${
                            oppVisibleHand.length >= 8
                              ? '-space-x-[41px]'
                              : oppVisibleHand.length >= 6
                                ? '-space-x-10'
                                : oppVisibleHand.length === 5
                                  ? '-space-x-9'
                                  : '-space-x-8'
                          }`}
                        >
                          {oppVisibleHand.map((card) => (
                            <PirateCard
                              key={card.id}
                              suit={card.suit}
                              rank={card.rank}
                              size="xs"
                              faceDown={!isBlindRound && !(canHumanGhostPeek && ghostViewEnabled)}
                              className={
                                canHumanGhostPeek && ghostViewEnabled && !isBlindRound
                                  ? 'opacity-90'
                                  : ''
                              }
                            />
                          ))}
                        </div>
                        <div
                          className={`${
                            oppLayout.compactDesktop ? 'hidden lg:flex' : 'hidden sm:flex'
                          } items-center justify-center max-w-full ${
                            oppLayout.compactDesktop
                              ? oppVisibleHand.length >= 6
                                ? '-space-x-[54px]'
                                : oppVisibleHand.length === 5
                                  ? '-space-x-12'
                                  : oppVisibleHand.length === 4
                                    ? '-space-x-10'
                                    : '-space-x-5'
                              : oppVisibleHand.length >= 8
                                ? '-space-x-[52px]'
                                : oppVisibleHand.length >= 6
                                  ? '-space-x-12'
                                  : oppVisibleHand.length === 5
                                    ? '-space-x-11'
                                    : oppVisibleHand.length === 4
                                      ? '-space-x-8'
                                      : '-space-x-4'
                          }`}
                        >
                          {oppVisibleHand.map((card) => (
                            <PirateCard
                              key={card.id}
                              suit={card.suit}
                              rank={card.rank}
                              size="sm"
                              faceDown={!isBlindRound && !(canHumanGhostPeek && ghostViewEnabled)}
                              className={
                                canHumanGhostPeek && ghostViewEnabled && !isBlindRound
                                  ? 'opacity-90'
                                  : ''
                              }
                            />
                          ))}
                        </div>
                      </>
                    )}

                    {/* Lightweight text indicator under opponent when premove is ready */}
                    {oppHasPremove && (
                      <div
                        data-testid={`premove-table-card-${opp.id}`}
                        title="Carta pronta (premove)"
                        className="animate-card-enter inline-flex items-center gap-1 text-[9.5px] sm:text-[11px] tracking-tight sm:tracking-normal whitespace-nowrap font-mono-num font-semibold text-[#f5d078] drop-shadow-[0_1px_2px_rgba(0,0,0,0.85)]"
                      >
                        <Lock className="w-2.5 h-2.5 shrink-0" />
                        <span>Premove pronta</span>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            {/* Center Trick Zone */}
            <div className="my-auto py-1 sm:py-4 flex flex-col items-center justify-center gap-1.5 sm:gap-3 relative z-20">
              {isBlindRound && (match.phase === 'BIDDING' || match.phase === 'PLAYING') && (
                <div className="rounded-lg bg-[#19120d]/85 border border-[#f59e0b]/45 px-3 py-1 text-[11px] sm:text-xs text-[#fcd34d] text-center max-w-md">
                  Giro alla cieca: non vedi la tua carta, ma vedi quelle degli altri pirati
                </div>
              )}

              {nudgeBanner && (
                <div
                  key={nudgeBanner.key}
                  role="status"
                  aria-live="polite"
                  data-testid="turn-nudge-banner"
                  className={`animate-card-enter inline-flex items-center gap-2 rounded-full px-3.5 py-1.5 text-xs font-semibold shadow-2xl border ${
                    nudgeBanner.isForMe
                      ? 'bg-gradient-to-r from-[#58370c] via-[#754911] to-[#58370c] border-[#fde047]/85 text-[#fef9c3] shadow-[0_0_24px_rgba(250,204,21,0.5)]'
                      : 'bg-[#1d140c]/95 border-[#d4a74a]/65 text-[#f5d078]'
                  }`}
                >
                  <BellRing className="w-4 h-4 text-[#fde047] animate-bell-swing shrink-0" />
                  <span>{nudgeBanner.message}</span>
                </div>
              )}

              <div
                aria-live="polite"
                className={`text-center ${
                  isLightTableTheme
                    ? 'rounded-xl bg-[#140e0a]/75 border border-[#d4a74a]/30 px-3 py-1.5 shadow-lg'
                    : ''
                }`}
              >
                {match.phase === 'BIDDING' && (
                  <div className="drop-shadow-[0_1px_3px_rgba(0,0,0,0.8)]">
                    <div className="text-xs sm:text-base font-semibold text-[#fdf8ec]">
                      {isHumanTurnToBid
                        ? 'Tocca a te dichiarare quante prese farai'
                        : `Dichiarazione di ${activePlayer?.name}...`}
                    </div>
                    <div
                      data-testid="bidding-table-counters"
                      className="text-[11px] sm:text-xs text-[#eef7f1]/90 font-mono-num mt-0.5"
                    >
                      Somma dichiarata: {totalDeclared} · Dichiarazioni: {declaredPlayersCount}/{totalActivePlayersCount}
                    </div>
                  </div>
                )}
                {match.phase === 'PLAYING' && (
                  <div className="flex flex-col items-center gap-1.5">
                    <div className="text-xs sm:text-base font-semibold text-[#fdf8ec] drop-shadow-[0_1px_3px_rgba(0,0,0,0.8)]">
                      {isBidPauseActive
                        ? `Attendi ${bidPauseSecondsLeft}s · inizierà ${activePlayer?.name}`
                        : isAutoLastCardTurn
                          ? `Giocata automatica di ${activePlayer?.name}...`
                          : isActiveHumanSingleAceChoice
                            ? activePlayer?.id === humanPlayer.id
                              ? 'Scegli il valore dell’Asso di Denari'
                              : `${activePlayer?.name} sta scegliendo l’Asso di Denari...`
                            : canHumanPlayNow
                              ? 'Tocca a te giocare una carta'
                              : `Turno di ${activePlayer?.name}...`}
                    </div>
                    {bidBalanceBanner && (
                      <div
                        data-testid="bid-balance-banner"
                        className="pointer-events-none max-w-[calc(100vw-2rem)] sm:max-w-none animate-card-enter inline-flex flex-wrap items-center justify-center gap-1.5 sm:gap-2 rounded-xl bg-[#19120d] border border-[#d4a74a]/85 px-2.5 py-1.5 sm:px-3.5 sm:py-2 text-[11px] sm:text-xs shadow-[0_12px_32px_rgba(0,0,0,0.92)]"
                      >
                        <span
                          className={`font-mono-num font-bold px-2 py-0.5 rounded ${
                            bidBalanceBanner.delta > 0
                              ? 'bg-[#0f291c] text-[#6ee7b7] border border-[#34d399]/60'
                              : 'bg-[#2c1512] text-[#fca5a5] border border-[#f87171]/60'
                          }`}
                        >
                          {bidBalanceBanner.delta >= 0
                            ? `+${bidBalanceBanner.delta}`
                            : bidBalanceBanner.delta}
                        </span>
                        <span className="text-[#fdf8ec] font-medium">
                          ({bidBalanceBanner.totalDeclared} dichiarate su {bidBalanceBanner.cardsCount}{' '}
                          {bidBalanceBanner.cardsCount === 1 ? 'presa' : 'prese'})
                        </span>
                        <span className="text-[#e7c97f] font-mono-num font-semibold">
                          · {bidBalanceBanner.totalCardsInPlay} carte totali in ballo · {bidPauseSecondsLeft}s
                        </span>
                      </div>
                    )}
                  </div>
                )}
                {showShipBellButton && activePlayer && (
                  <div className="mt-1.5 flex justify-center">
                    <button
                      type="button"
                      data-testid="ship-bell-nudge-button"
                      disabled={nudgeCooldownSecLeft > 0}
                      onClick={handleRingShipBell}
                      aria-label={
                        nudgeCooldownSecLeft > 0
                          ? `Campana in ricarica (${nudgeCooldownSecLeft}s)`
                          : `Suona la campana per svegliare ${activePlayer.name}`
                      }
                      title={
                        nudgeCooldownSecLeft > 0
                          ? `Puoi risuonare la campana tra ${nudgeCooldownSecLeft}s`
                          : `Invia un avviso sonoro/push a ${activePlayer.name}`
                      }
                      className={`group inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-[11px] sm:text-xs font-semibold border transition-all ${
                        nudgeCooldownSecLeft > 0
                          ? 'bg-[#1a130c]/85 border-white/15 text-[#9e8d73] cursor-not-allowed'
                          : 'bg-gradient-to-b from-[#5c3c13] via-[#3c250b] to-[#231507] border-[#f5c451]/85 text-[#fef08a] shadow-[0_4px_16px_rgba(245,196,81,0.35),inset_0_1px_0_rgba(254,243,199,0.35)] hover:from-[#704917] hover:via-[#4c2f0e] hover:border-[#fde047] active:scale-95 cursor-pointer'
                      }`}
                    >
                      <BellRing
                        className={`w-3.5 h-3.5 shrink-0 ${
                          nudgeCooldownSecLeft > 0
                            ? 'text-[#7e725f]'
                            : 'text-[#fde047] animate-bell-swing'
                        }`}
                      />
                      <span>
                        {nudgeCooldownSecLeft > 0
                          ? `Campana (${nudgeCooldownSecLeft}s)`
                          : `Suona la campana a ${activePlayer.name}`}
                      </span>
                    </button>
                  </div>
                )}
                {match.phase === 'TRICK_COMPLETE' && (
                  <div className="space-y-1">
                    <div className="animate-winner-pulse text-sm sm:text-base font-display font-bold text-[#f5d078]">
                      {resolvedTrickMessage}
                    </div>
                    {trickEvents.length > 0 && (
                      <div className="flex flex-wrap items-center justify-center gap-1.5">
                        {trickEvents.map((ev, idx) => (
                          <span
                            key={`${ev.kind}-${ev.playerName}-${idx}`}
                            className={`animate-event-stamp inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[10px] sm:text-xs font-bold border shadow-md ${
                              ev.kind === 'serpente'
                                ? 'bg-[#0f291c] border-[#34d399]/70 text-[#6ee7b7]'
                                : 'bg-[#2c1210] border-[#f87171]/70 text-[#fca5a5]'
                            }`}
                          >
                            {ev.kind === 'attonnato'
                              ? '🐟 Attonnato!'
                              : ev.kind === 'piccionato'
                                ? '🐦 Piccionato!'
                                : '🐍 Serpiente!'}{' '}
                            {ev.playerName}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Played Cards on Felt */}
              <div
                className={`min-h-[84px] sm:min-h-[150px] flex flex-wrap items-center justify-center gap-2 sm:gap-4 px-2 sm:px-4 ${
                  match.phase === 'TRICK_COMPLETE' && trickCollecting
                    ? resolvedTrickWinnerId === humanPlayer.id
                      ? 'animate-trick-collect-down'
                      : 'animate-trick-collect-up'
                    : ''
                }`}
              >
                {match.tableTrick.length === 0 ? (
                  <div className="w-20 h-20 sm:w-24 sm:h-36 rounded-xl border border-dashed border-white/25 bg-black/15 flex items-center justify-center text-center text-[10px] sm:text-[11px] text-[#fdf8ec]/80 px-2">
                    {match.phase === 'BIDDING' ? 'Fase dichiarazioni' : 'Banco pronto'}
                  </div>
                ) : (
                  match.tableTrick.map((play, idx) => {
                    const p = match.players.find((pl) => pl.id === play.playerId);
                    const isWinner =
                      match.phase === 'TRICK_COMPLETE' &&
                      resolvedTrickWinnerId === play.playerId;
                    const isAceDenariCard = isAceOfDenari(play.card);
                    const isParrotFledOnCard =
                      isAceDenariCard &&
                      shouldAceDenariShowParrotFled({
                        phase: match.phase,
                        hasPiccionatoStampVisible: trickEvents.some((ev) => ev.kind === 'piccionato'),
                        flightTrickSig: piccionatoParrotFlight?.trickSig,
                        currentTrickSig: currentTrickCompleteSig,
                      });
                    const badge = play.aceChoice
                      ? play.aceChoice === 'max'
                        ? 'MAX'
                        : 'MIN'
                      : undefined;
                    return (
                      <div
                        key={play.card.id}
                        className={`animate-card-enter flex flex-col items-center gap-1 sm:gap-1.5 ${
                          isWinner ? 'animate-winner-pulse' : ''
                        }`}
                      >
                        <div
                          ref={isAceDenariCard ? piccionatoAceCardRef : undefined}
                          className="relative inline-block"
                        >
                          <div className="sm:hidden">
                            <PirateCard
                              suit={play.card.suit}
                              rank={play.card.rank}
                              size="sm"
                              parrotFled={isParrotFledOnCard}
                              highlight={isWinner ? 'winner' : 'none'}
                              badgeText={badge}
                            />
                          </div>
                          <div className="hidden sm:block">
                            <PirateCard
                              suit={play.card.suit}
                              rank={play.card.rank}
                              size="md"
                              parrotFled={isParrotFledOnCard}
                              highlight={isWinner ? 'winner' : 'none'}
                              badgeText={badge}
                            />
                          </div>
                        </div>
                        <span
                          className={`text-[10px] sm:text-[11px] font-medium max-w-[76px] sm:max-w-[104px] truncate text-center ${
                            isWinner ? 'text-[#f5d078] font-bold' : 'text-[#cce3d5]'
                          }`}
                        >
                          {p?.name}
                        </span>
                      </div>
                    );
                  })
                )}
              </div>

              {/* Last Trick Quick Reminder (1.6) */}
              {match.phase === 'PLAYING' &&
                lastCompletedTrick &&
                lastCompletedTrick.roundIndex === match.roundIndex && (
                  <div className="flex flex-col items-center gap-1.5 pt-0.5">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setShowLastTrick((v) => !v);
                      }}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-[#120d0a]/80 border border-[#d4a74a]/35 px-2.5 py-1 text-[10px] sm:text-[11px] text-[#e7c97f] hover:border-[#d4a74a]/70 hover:text-[#fdf8ec] cursor-pointer transition-colors"
                    >
                      <Eye className="w-3 h-3 shrink-0" />
                      <span>
                        Ultima presa: <strong>{lastCompletedTrick.winnerName}</strong>
                      </span>
                    </button>
                    {showLastTrick && (
                      <div className="animate-card-enter rounded-xl bg-[#140e0a]/95 border border-[#d4a74a]/45 p-2 flex flex-wrap items-center justify-center gap-2 shadow-2xl">
                        {lastCompletedTrick.cards.map((play) => {
                          const p = match.players.find((pl) => pl.id === play.playerId);
                          const isW = play.playerId === lastCompletedTrick.winnerId;
                          return (
                            <div key={play.card.id} className="flex flex-col items-center gap-0.5">
                              <PirateCard
                                suit={play.card.suit}
                                rank={play.card.rank}
                                size="xs"
                                highlight={isW ? 'winner' : 'none'}
                              />
                              <span
                                className={`text-[9px] max-w-[56px] truncate ${
                                  isW ? 'text-[#f5d078] font-bold' : 'text-[#cbbba0]'
                                }`}
                              >
                                {p?.name}
                              </span>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}

            </div>
          </div>
        </div>

        {/* Bottom Player Dock */}
        <section
          className={`relative rounded-2xl border p-2 sm:p-4 space-y-2 sm:space-y-4 transition-all duration-200 ${
            nudgeBellFlash
              ? 'bg-gradient-to-b from-[#3d260a] via-[#21160a] to-[#16100c] border-[#fde047] shadow-[0_-6px_30px_rgba(250,204,21,0.42)]'
              : isHumanTurnToBid || canHumanPlayNow
                ? 'bg-gradient-to-b from-[#0f2f23] via-[#141d18] to-[#140e0a] border-[#34d399]/75 shadow-[0_-6px_28px_rgba(16,185,129,0.28)]'
                : 'bg-[#16100c] border-[#d4a74a]/25'
          }`}
        >
          {(() => {
            const myBubble = getActiveReaction(humanPlayer.id);
            if (!myBubble) return null;
            return (
              <div
                key={myBubble.key}
                className="animate-emote-pop absolute -top-3 left-1/2 -translate-x-1/2 z-30 pointer-events-none rounded-full bg-[#19120d]/95 border border-[#d4a74a] px-3 py-1 text-xs font-semibold text-[#fdf8ec] shadow-xl whitespace-nowrap"
              >
                <span className="mr-1.5">{myBubble.emoji}</span>
                {myBubble.text}
              </div>
            );
          })()}

          {reactionsOpen && (
            <div
              data-testid="reactions-drawer"
              className="rounded-xl bg-[#1d140e] border border-[#d4a74a]/40 p-2 space-y-1.5"
            >
              <div className="text-[10px] font-mono-num text-[#cbbba0] text-center">
                Frasi rimaste questo round:{' '}
                <strong className="text-[#f5d078]">
                  {remainingReactionsThisRound}/{MAX_HUMAN_REACTIONS_PER_ROUND}
                </strong>
              </div>
              <div className="flex flex-wrap gap-1.5 justify-center">
                {PIRATE_QUICK_REACTIONS.map((item) => (
                  <button
                    key={item.text}
                    type="button"
                    onClick={() => handlePickReaction(item.emoji, item.text)}
                    className="inline-flex items-center justify-center gap-1.5 px-2.5 py-2 rounded-lg bg-[#120d0a] border border-white/10 text-xs font-medium text-[#fdf8ec] hover:border-[#d4a74a]/60 hover:bg-[#2a1d14] transition-colors cursor-pointer whitespace-nowrap"
                  >
                    <span>{item.emoji}</span>
                    <span>{item.text}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Bidding Prompt Bar when it's player's turn to declare */}
          {isHumanTurnToBid && (
            <div className="flex flex-wrap items-center justify-between gap-2 sm:gap-3 rounded-xl bg-[#1f1610] border border-[#d4a74a]/35 px-3 py-2 sm:px-4 sm:py-3">
              <div>
                <div className="text-xs sm:text-sm font-semibold text-[#fdf8ec]">
                  Quante prese dichiari di fare?
                </div>
                <div className="text-[11px] sm:text-xs text-[#cbbba0]">
                  Scegli un numero esatto da 0 a {cardsCount}.
                </div>
              </div>
              <div className="flex flex-wrap gap-1.5 sm:gap-2">
                {Array.from({ length: cardsCount + 1 }, (_, n) => {
                  const isForbidden = forbiddenBid === n;
                  const isSelectedPending = isBidSubmitting && pendingBid?.value === n;
                  const isKeyboardDraft = !isBidSubmitting && keyboardBidDraft === n;
                  return (
                    <button
                      key={n}
                      type="button"
                      disabled={isForbidden || isBidSubmitting}
                      onClick={() => submitHumanBid(n)}
                      className={`w-9 h-9 sm:w-11 sm:h-11 rounded-lg font-mono-num font-bold text-xs sm:text-sm transition-colors ${
                        isForbidden
                          ? 'bg-white/5 text-[#6d5f4b] line-through cursor-not-allowed'
                          : isSelectedPending
                            ? 'bg-[#e5b95f] text-[#140e09] ring-2 ring-[#fdf8ec] opacity-90 cursor-wait'
                            : isKeyboardDraft
                              ? 'bg-[#e5b95f] text-[#140e09] ring-2 ring-[#fdf8ec] cursor-pointer'
                              : isBidSubmitting
                                ? 'bg-[#d4a74a]/50 text-[#140e09]/70 cursor-wait'
                                : 'bg-[#d4a74a] text-[#140e09] hover:bg-[#e5b95f] cursor-pointer'
                      }`}
                    >
                      {n}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Player Info + Cards */}
          <div className="flex flex-col xl:flex-row items-center justify-between gap-2.5 sm:gap-3 min-w-0">
            <div className="flex flex-col gap-1.5 w-full min-w-0 xl:w-auto xl:shrink-0">
              <div className="flex items-center gap-1.5 sm:gap-2 w-full min-w-0 xl:w-auto justify-between xl:justify-start">
              <div
                data-testid="human-player-info-box"
                className={`flex-1 min-w-0 xl:flex-initial rounded-xl px-2.5 py-2 sm:px-3.5 sm:py-2.5 border flex items-center justify-between xl:justify-start gap-2 sm:gap-2.5 text-xs transition-all duration-200 ${
                  nudgeBellFlash
                    ? 'bg-gradient-to-r from-[#5c3a0f] via-[#754b14] to-[#52330c] border-[#fde047] ring-2 ring-[#facc15]/75 shadow-[0_0_28px_rgba(250,204,21,0.58)]'
                    : isHumanTurnToBid || canHumanPlayNow
                      ? 'bg-gradient-to-r from-[#0e5239] via-[#136949] to-[#0c4430] border-[#5eead4] ring-2 ring-[#34d399]/70 shadow-[0_0_26px_rgba(52,211,153,0.52)] animate-turn-glow'
                      : 'bg-[#110c09] border-white/10'
                }`}
              >
                <div className="min-w-0">
                  <div className="font-semibold text-xs sm:text-sm text-[#fdf8ec] truncate flex items-center gap-1 sm:gap-1.5">
                    {isOnline && (
                      <span
                        className={`inline-block w-2 h-2 rounded-full shrink-0 ${
                          isHumanOnline ? 'bg-[#34d399]' : 'bg-[#ef4444]'
                        }`}
                        title={isHumanOnline ? 'Online' : 'Offline'}
                      />
                    )}
                    <span className="truncate max-w-[140px] sm:max-w-[180px]">{humanPlayer.name}</span>
                    <span className="text-[#d4a74a] text-[11px] sm:text-xs font-normal shrink-0">(Tu)</span>
                    {(isHumanTurnToBid || canHumanPlayNow) && (
                      <span
                        data-testid="human-turn-pill"
                        className="inline-flex items-center px-1.5 py-0.5 rounded-full bg-[#34d399]/25 border border-[#6ee7b7]/75 text-[9px] sm:text-[10px] font-bold uppercase tracking-wider text-[#d1fae5] shrink-0"
                      >
                        Tocca a te
                      </span>
                    )}
                    {match.players[match.dealerIndex]?.id === humanPlayer.id && (
                      <span
                        title="Mazziere di questo round"
                        aria-label="Mazziere di questo round"
                        data-testid="dealer-compass-icon"
                        className="ml-0.5 inline-flex items-center gap-1 font-mono-num text-[10px] text-[#e7c97f] align-middle shrink-0"
                      >
                        <PirateCompassIcon className="w-3.5 h-3.5 shrink-0" />
                        <span className="hidden sm:inline">Mazziere</span>
                      </span>
                    )}
                  </div>
                  {humanPlayer.eliminated && (
                    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 mt-0.5">
                      <span className="text-[11px] text-[#f87171]">Abbandonato sull&apos;isola</span>
                      {canHumanGhostPeek && (
                        <button
                          type="button"
                          data-testid="ghost-view-spectator-toggle"
                          onClick={(e) => {
                            e.stopPropagation();
                            setGhostViewEnabled((v) => !v);
                          }}
                          className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-medium border transition-colors cursor-pointer ${
                            ghostViewEnabled
                              ? 'bg-[#192836] border-[#7dd3fc]/50 text-[#bae6fd] hover:bg-[#213447]'
                              : 'bg-[#16120e] border-white/15 text-[#9e8d73] hover:text-[#f5ecd8]'
                          }`}
                        >
                          {ghostViewEnabled ? (
                            <>
                              <Eye className="w-3 h-3 shrink-0" />
                              Vista Fantasma
                            </>
                          ) : (
                            <>
                              <EyeOff className="w-3 h-3 shrink-0" />
                              Carte nascoste
                            </>
                          )}
                        </button>
                      )}
                    </div>
                  )}
                </div>
                <div className="flex items-center gap-2 sm:gap-2.5 font-mono-num shrink-0">
                  {(() => {
                    const isHumanIvanOne =
                      !humanPlayer.eliminated &&
                      humanPlayer.lives === 1 &&
                      ivanPlayerIds.has(humanPlayer.id);
                    return (
                      <span
                        className={`inline-flex items-center gap-1 ${
                          isHumanIvanOne ? 'text-[#6ee7b7]' : 'text-[#fca5a5]'
                        }`}
                        title={isHumanIvanOne ? 'Rientrato con Legge Ivan' : undefined}
                      >
                        <Heart
                          className={`w-3.5 h-3.5 ${
                            isHumanIvanOne
                              ? 'fill-[#34d399] text-[#34d399]'
                              : 'fill-[#dc2626] text-[#dc2626]'
                          }`}
                        />
                        {humanPlayer.lives}
                      </span>
                    );
                  })()}
                  <span className="text-[#cbbba0]">
                    <span className="hidden sm:inline">Prese: </span>
                    <strong className="text-[#fdf8ec]">{humanPlayer.tricksWon}</strong>/{humanPlayer.declaration ?? '—'}
                  </span>
                  <span className="text-[#b4a489]">
                    {match.rules.turnTimerSeconds === 0
                      ? '∞'
                      : `${timerState.key === turnKey ? timerState.remaining : match.rules.turnTimerSeconds}s`}
                  </span>
                </div>
              </div>

              {humanPlayer.hand.length > 1 && !isBlindRound && (
                <button
                  type="button"
                  onClick={() =>
                    setSortMode((m) => (m === 'deal' ? 'strength' : 'deal'))
                  }
                  aria-label={sortMode === 'strength' ? 'Ordine pescata' : 'Ordina per seme e forza'}
                  title={sortMode === 'strength' ? 'Ordine pescata' : 'Ordina per seme e forza'}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-2 sm:px-2.5 sm:py-2.5 rounded-xl border text-xs font-medium transition-colors shrink-0 cursor-pointer ${
                    sortMode === 'strength'
                      ? 'bg-[#2a1d14] border-[#d4a74a] text-[#f5d078]'
                      : 'bg-[#110c09] border-white/12 text-[#cbbba0] hover:border-[#d4a74a]/50 hover:text-[#fdf8ec]'
                  }`}
                >
                  <ArrowUpDown className="w-4 h-4" />
                  <span className="hidden sm:inline">Ordina</span>
                </button>
              )}

              <button
                type="button"
                disabled={reactionLockedThisRound}
                onClick={() => setReactionsOpen((v) => !v)}
                aria-expanded={reactionsOpen}
                aria-label={`Invia frase pirata (${remainingReactionsThisRound} rimaste questo round)`}
                title={
                  reactionLockedThisRound
                    ? `Hai usato tutte le ${MAX_HUMAN_REACTIONS_PER_ROUND} frasi di questo round`
                    : `Invia una frase al tavolo (${remainingReactionsThisRound}/${MAX_HUMAN_REACTIONS_PER_ROUND} rimaste)`
                }
                className={`inline-flex items-center gap-1.5 px-2.5 py-2 sm:px-2.5 sm:py-2.5 rounded-xl border text-xs font-medium transition-colors shrink-0 ${
                  reactionLockedThisRound
                    ? 'bg-[#110c09] border-white/5 text-[#6d5f4b] cursor-not-allowed'
                    : reactionsOpen
                      ? 'bg-[#d4a74a] text-[#140e09] border-[#d4a74a] cursor-pointer'
                      : 'bg-[#110c09] border-white/12 text-[#e7c97f] hover:border-[#d4a74a]/50 cursor-pointer'
                }`}
              >
                <MessageCircle className="w-4 h-4" />
                <span className="hidden sm:inline">
                  {reactionLockedThisRound
                    ? '0/3'
                    : `Frasi (${remainingReactionsThisRound})`}
                </span>
                <span className="sm:hidden font-mono-num text-[10px]">
                  {remainingReactionsThisRound}
                </span>
              </button>
            </div>

            {humanLockedPremove &&
              (match.phase === 'PLAYING' || match.phase === 'TRICK_COMPLETE') &&
              !isBlindRound && (() => {
              const lockedCard = humanPlayer.hand.find(
                (c) => c.id === humanLockedPremove.cardId
              );
              const lockedLabel = lockedCard
                ? buildCardDef(lockedCard.suit, lockedCard.rank).label
                : '';
              return (
                <div
                  data-testid="human-premove-slot"
                  className="flex flex-wrap items-center gap-x-2 gap-y-0.5 px-1 text-[11px] text-[#f5d078]"
                  onClick={(e) => e.stopPropagation()}
                >
                  <span className="inline-flex items-center gap-1 font-mono-num font-semibold">
                    <Lock className="w-3 h-3 shrink-0" />
                    Premove pronta{lockedLabel ? ':' : ''}
                  </span>
                  {lockedLabel && (
                    <span className="font-semibold text-[#fdf8ec]">
                      {lockedLabel}
                      {humanLockedPremove.aceChoice
                        ? ` (${humanLockedPremove.aceChoice === 'max' ? 'MAX' : 'MIN'})`
                        : ''}
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={cancelLockedPremove}
                    className="py-1 px-1.5 -my-1 text-[11px] font-semibold text-[#f87171] hover:text-white underline underline-offset-2 cursor-pointer"
                  >
                    Annulla premove
                  </button>
                </div>
              );
            })()}
            </div>

            {/* Player Hand (compact fan on mobile, 4+4 grid for 8 cards / row on desktop) */}
            <div className="flex flex-col items-center xl:items-end gap-2.5 sm:gap-3 w-full xl:w-auto xl:min-w-0">
              {(canHumanPlayNow || canHumanPremoveNow) && !humanLockedPremove && displayedHand.length > 0 && (
                <div className="relative z-10 text-[10px] sm:text-[11px] text-[#e7c97f]/95 font-medium text-center px-2">
                  {canHumanPlayNow
                    ? selectedCardId
                      ? 'Carta selezionata: clicca di nuovo o trascina su per giocare'
                      : 'Doppio clic o trascina su una carta per giocarla'
                    : selectedCardId
                      ? 'Carta selezionata per premove: clicca di nuovo o trascina su per confermare'
                      : 'Premove: doppio clic o trascina su una carta per prepararla'}
                </div>
              )}

              {/* Mobile fan layout */}
              <div data-testid="mobile-hand" className="flex sm:hidden items-end justify-center w-full pt-4 pb-1">
                {displayedHand.map((card, idx) => {
                  const isInteractive = canHumanPlayNow
                    ? legalHumanCards.has(card.id)
                    : canHumanPremoveNow;
                  const isSelected = isInteractive && selectedCardId === card.id;
                  const isDimmed = canHumanPlayNow && !legalHumanCards.has(card.id);
                  const fan = mobileFanMetrics.items[idx] ?? {
                    overlapPx: 0,
                    rotateDeg: 0,
                    archPx: 0,
                  };
                  return (
                    <div
                      key={`${match.roundIndex}-${card.id}`}
                      className="animate-card-deal transition-transform duration-150"
                      style={{
                        marginLeft: idx === 0 ? 0 : `-${fan.overlapPx}px`,
                        transform: isSelected
                          ? 'translateY(-4px) rotate(0deg)'
                          : `rotate(${fan.rotateDeg}deg) translateY(${fan.archPx}px)`,
                        zIndex: isSelected ? 40 : idx + 1,
                        animationDelay: `${idx * 40}ms`,
                      }}
                    >
                      <PirateCard
                        suit={card.suit}
                        rank={card.rank}
                        size="md"
                        faceDown={isBlindRound}
                        highlight={
                          isSelected
                            ? 'selected'
                            : isInteractive
                              ? 'playable'
                              : isDimmed
                                ? 'dimmed'
                                : 'none'
                        }
                        disabled={!isInteractive}
                        onClick={isInteractive ? () => handleCardTap(card.id) : undefined}
                        onSwipePlay={isInteractive ? () => handleCardSwipe(card.id) : undefined}
                      />
                    </div>
                  );
                })}
              </div>

              {/* Desktop grid/row layout */}
              <div
                data-testid="desktop-hand"
                className={getDesktopHandContainerClass(displayedHand.length)}
              >
                {displayedHand.map((card, idx) => {
                  const isInteractive = canHumanPlayNow
                    ? legalHumanCards.has(card.id)
                    : canHumanPremoveNow;
                  const isSelected = isInteractive && selectedCardId === card.id;
                  const isDimmed = canHumanPlayNow && !legalHumanCards.has(card.id);
                  return (
                    <div
                      key={`${match.roundIndex}-${card.id}`}
                      className="animate-card-deal"
                      style={{ animationDelay: `${idx * 40}ms` }}
                    >
                      <PirateCard
                        suit={card.suit}
                        rank={card.rank}
                        size="lg"
                        faceDown={isBlindRound}
                        highlight={
                          isSelected
                            ? 'selected'
                            : isInteractive
                              ? 'playable'
                              : isDimmed
                                ? 'dimmed'
                                : 'none'
                        }
                        disabled={!isInteractive}
                        onClick={isInteractive ? () => handleCardTap(card.id) : undefined}
                        onSwipePlay={isInteractive ? () => handleCardSwipe(card.id) : undefined}
                      />
                    </div>
                  );
                })}
              </div>

              {displayedHand.length === 0 && !humanLockedPremove && !humanPlayer.eliminated && (
                <div className="text-xs text-[#9e8d73] py-3 sm:py-6">Mano completata</div>
              )}
            </div>
          </div>
        </section>
      </main>

      {/* Asso di Denari Choice Modal */}
      {pendingAceCardId && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-md rounded-xl bg-[#19120d] border border-[#d4a74a]/45 p-6 text-center space-y-4">
            <h3 className="font-display text-xl font-bold text-[#fdf8ec]">
              Asso di Denari — Scelta Strategica
            </h3>
            <p className="text-sm text-[#cbbba0]">
              {isBlindRound
                ? 'Carta scoperta: hai pescato l’Asso di Denari! '
                : isActiveSingleCardHand
                  ? 'Ultima carta in mano: '
                  : ''}
              Vuoi che l’Asso di Denari valga come carta più forte o più debole della presa?
            </p>
            <div className="grid grid-cols-2 gap-3 pt-2">
              <button
                type="button"
                onClick={() => confirmAceChoice('max')}
                className={`py-3 px-4 rounded-lg bg-[#d4a74a] text-[#140e09] font-semibold text-sm hover:bg-[#e5b95f] cursor-pointer ${
                  aceDraftChoice === 'max' ? 'ring-2 ring-[#fdf8ec]' : ''
                }`}
              >
                Massimo (Prende)
              </button>
              <button
                type="button"
                onClick={() => confirmAceChoice('min')}
                className={`py-3 px-4 rounded-lg bg-[#271c15] border border-white/15 text-[#fdf8ec] font-semibold text-sm hover:bg-[#33241b] cursor-pointer ${
                  aceDraftChoice === 'min' ? 'ring-2 ring-[#fdf8ec]' : ''
                }`}
              >
                Minimo (Lascia)
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Premove Confirmation Modal */}
      {pendingPremoveCardId && (() => {
        const pendingCard = humanPlayer.hand.find((c) => c.id === pendingPremoveCardId);
        if (!pendingCard) return null;
        const cardDef = buildCardDef(pendingCard.suit, pendingCard.rank);
        const isPendingAce = isAceOfDenari(pendingCard);
        const isTurnAlreadyMine =
          canHumanPlayNow && match.phase === 'PLAYING' && activePlayer?.id === humanPlayer.id;
        return (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
            role="dialog"
            aria-modal="true"
            data-testid="premove-confirm-modal"
            onClick={(e) => {
              if (e.target !== e.currentTarget) return;
              if (Date.now() - premoveModalOpenedAtRef.current < 260) return;
              pendingPremoveCardIdRef.current = null;
              setPendingPremoveCardId(null);
            }}
          >
            <div
              className="w-full max-w-sm rounded-xl bg-[#19120d] border border-[#d4a74a]/55 p-4 sm:p-5 text-center space-y-3.5 shadow-2xl"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex flex-col items-center gap-2">
                <h3 className="font-display text-xl font-bold text-[#fdf8ec] h-7 leading-7 whitespace-nowrap">
                  {isTurnAlreadyMine ? 'Tocca già a te!' : 'Conferma Premove'}
                </h3>
                <PirateCard suit={pendingCard.suit} rank={pendingCard.rank} size="sm" />
                <div className="h-[4.75rem] flex items-center justify-center px-1">
                  <p className="text-xs sm:text-sm text-[#cbbba0] leading-relaxed">
                    {isTurnAlreadyMine
                      ? isPendingAce
                        ? 'È arrivato il tuo turno: scegli se l’Asso di Denari deve prendere tutto o non prendere.'
                        : `È arrivato il tuo turno: vuoi giocare subito ${cardDef.label}?`
                      : isPendingAce
                        ? 'Scegli subito se l’Asso di Denari in premove dovrà prendere tutto o non prendere.'
                        : `Vuoi preparare ${cardDef.label} in premove? Verrà giocata al tuo turno.`}
                  </p>
                </div>
              </div>
              {isPendingAce ? (
                <div className="space-y-2.5">
                  <div className="grid grid-cols-2 gap-2.5">
                    <button
                      key="premove-ace-max-btn"
                      type="button"
                      onPointerUp={(e) => {
                        if (e.pointerType !== 'touch') return;
                        if (Date.now() - premoveModalOpenedAtRef.current < 140) return;
                        const rect = e.currentTarget.getBoundingClientRect();
                        if (
                          e.clientX < rect.left ||
                          e.clientX > rect.right ||
                          e.clientY < rect.top ||
                          e.clientY > rect.bottom
                        ) {
                          return;
                        }
                        e.stopPropagation();
                        confirmPremove(pendingCard.id, 'max');
                      }}
                      onClick={(e) => {
                        e.stopPropagation();
                        confirmPremove(pendingCard.id, 'max');
                      }}
                      className="h-12 px-2 sm:px-3 rounded-lg bg-[#d4a74a] text-[#140e09] font-semibold text-[11px] sm:text-sm hover:bg-[#e5b95f] cursor-pointer touch-manipulation select-none whitespace-nowrap flex items-center justify-center"
                    >
                      Massimo (Prende)
                    </button>
                    <button
                      key="premove-ace-min-btn"
                      type="button"
                      onPointerUp={(e) => {
                        if (e.pointerType !== 'touch') return;
                        if (Date.now() - premoveModalOpenedAtRef.current < 140) return;
                        const rect = e.currentTarget.getBoundingClientRect();
                        if (
                          e.clientX < rect.left ||
                          e.clientX > rect.right ||
                          e.clientY < rect.top ||
                          e.clientY > rect.bottom
                        ) {
                          return;
                        }
                        e.stopPropagation();
                        confirmPremove(pendingCard.id, 'min');
                      }}
                      onClick={(e) => {
                        e.stopPropagation();
                        confirmPremove(pendingCard.id, 'min');
                      }}
                      className="h-12 px-2 sm:px-3 rounded-lg bg-[#271c15] border border-[#d4a74a]/40 text-[#fdf8ec] font-semibold text-[11px] sm:text-sm hover:bg-[#33241b] cursor-pointer touch-manipulation select-none whitespace-nowrap flex items-center justify-center"
                    >
                      Minimo (Lascia)
                    </button>
                  </div>
                  <button
                    key="premove-ace-cancel-btn"
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      pendingPremoveCardIdRef.current = null;
                      setPendingPremoveCardId(null);
                    }}
                    className="w-full h-10 rounded-lg border border-white/15 text-xs text-[#cbbba0] hover:text-white hover:bg-white/10 cursor-pointer touch-manipulation select-none flex items-center justify-center"
                  >
                    Annulla
                  </button>
                </div>
              ) : (
                <div className="grid grid-cols-2 gap-2.5 pt-1">
                  <button
                    key="premove-cancel-btn"
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      pendingPremoveCardIdRef.current = null;
                      setPendingPremoveCardId(null);
                    }}
                    className="h-12 px-2 sm:px-3 rounded-lg border border-white/15 text-xs sm:text-sm font-medium text-[#e6dac3] hover:bg-white/10 cursor-pointer touch-manipulation select-none whitespace-nowrap flex items-center justify-center"
                  >
                    Annulla
                  </button>
                  <button
                    key="premove-confirm-btn"
                    type="button"
                    data-testid="confirm-premove-btn"
                    onPointerUp={(e) => {
                      if (e.pointerType !== 'touch') return;
                      if (Date.now() - premoveModalOpenedAtRef.current < 140) return;
                      const rect = e.currentTarget.getBoundingClientRect();
                      if (
                        e.clientX < rect.left ||
                        e.clientX > rect.right ||
                        e.clientY < rect.top ||
                        e.clientY > rect.bottom
                      ) {
                        return;
                      }
                      e.stopPropagation();
                      confirmPremove(pendingCard.id);
                    }}
                    onClick={(e) => {
                      e.stopPropagation();
                      confirmPremove(pendingCard.id);
                    }}
                    className="h-12 px-2 sm:px-3 rounded-lg bg-[#d4a74a] text-[#140e09] font-semibold text-[11px] sm:text-sm hover:bg-[#e5b95f] cursor-pointer touch-manipulation select-none whitespace-nowrap flex items-center justify-center"
                  >
                    {isTurnAlreadyMine ? 'Gioca Subito' : 'Conferma Premove'}
                  </button>
                </div>
              )}
            </div>
          </div>
        );
      })()}

      {/* Round Summary Modal */}
      {match.phase === 'ROUND_SUMMARY' && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
          role="dialog"
          aria-modal="true"
        >
          <div
            className={`w-full max-w-lg max-h-[90vh] overflow-y-auto rounded-xl bg-[#19120d] border p-4 sm:p-6 space-y-4 ${
              isRoundSummaryBlindBonus
                ? 'border-[#f87171]/80 animate-blind-bonus-flash'
                : isRoundSummaryIvan
                  ? 'border-[#34d399]/65 animate-ivan-flash'
                  : 'border-[#d4a74a]/40'
            }`}
          >
            <div>
              <h2 className="font-display text-2xl font-bold text-[#fdf8ec]">
                Riepilogo vite
              </h2>
              <p className="text-xs text-[#cbbba0] mt-0.5">
                Round a {cardsCount} {cardsCount === 1 ? 'carta' : 'carte'}
              </p>
            </div>

            {match.history[match.history.length - 1]?.leggeIvanTriggered && (() => {
              const revived = match.history[match.history.length - 1].results.filter(
                (r) => r.revivedByLeggeIvan
              );
              return (
                <div className="rounded-lg bg-[#0f2419] border border-[#34d399]/40 px-3.5 py-2.5 text-xs text-[#6ee7b7]">
                  <strong>Legge Ivan attivata:</strong>{' '}
                  {revived.map((r) => r.name).join(', ')}{' '}
                  {revived.length > 1
                    ? 'tornano in vita con una vita!'
                    : 'torna in vita con una vita!'}
                </div>
              );
            })()}

            {match.history[match.history.length - 1]?.blindBonusTriggered && (() => {
              const winners = match.history[match.history.length - 1].results.filter(
                (r) => r.bonusLifeByBlindWin
              );
              return (
                <div
                  data-testid="blind-bonus-summary-banner"
                  className="rounded-lg bg-[#3f161a] border border-[#f87171]/70 px-3.5 py-2.5 text-xs text-[#fecaca] animate-blind-bonus-flash"
                >
                  <strong>Bonus Balù attivato:</strong>{' '}
                  {winners.map((r) => r.name).join(', ')}{' '}
                  {winners.length > 1
                    ? 'recuperano una vita!'
                    : 'recupera una vita!'}
                </div>
              );
            })()}

            <div className="space-y-2">
              {computeRoundSummaryRows(match.history[match.history.length - 1]?.results ?? []).map(
                ({ rank, result: r }) => (
                  <div
                    key={r.playerId}
                    className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1.5 sm:gap-3 rounded-lg bg-[#110c09] border border-white/10 px-3.5 py-2.5 sm:px-4 text-sm"
                  >
                    <div className="flex items-center flex-wrap gap-x-2 gap-y-0.5 min-w-0">
                      <span className="font-mono-num font-bold text-[#d4a74a] shrink-0">
                        #{rank}
                      </span>
                      <span className="font-medium text-[#fdf8ec] truncate max-w-full">
                        {r.name}
                      </span>
                      {r.revivedByLeggeIvan && (
                        <span className="text-xs font-medium text-[#34d399] whitespace-nowrap">
                          Legge Ivan · 1 ♥
                        </span>
                      )}
                      {r.bonusLifeByBlindWin && (
                        <span className="text-xs font-medium text-[#f87171] whitespace-nowrap">
                          Bonus Balù · +1 ♥
                        </span>
                      )}
                      {r.eliminatedNow && (
                        <span className="text-xs font-medium text-[#f87171] whitespace-nowrap">
                          Affondato
                        </span>
                      )}
                    </div>
                    <div className="flex items-center justify-between sm:justify-end gap-3 sm:gap-4 pl-7 sm:pl-0 font-mono-num text-xs shrink-0">
                      <span className="text-[#cbbba0]">
                        Prese {r.won}/{r.declared}
                      </span>
                      <span
                        className={
                          r.livesDelta > 0 || r.bonusLifeByBlindWin
                            ? 'text-[#f87171] font-semibold'
                            : r.livesDelta < 0
                              ? 'text-[#f87171]'
                              : 'text-[#a6957a]'
                        }
                      >
                        {r.livesDelta > 0
                          ? `+${r.livesDelta} ${r.livesDelta === 1 ? 'vita' : 'vite'}`
                          : r.livesDelta === 0
                            ? 'Salvo'
                            : r.livesDelta === -1
                              ? '-1 vita'
                              : `${r.livesDelta} vite`}
                      </span>
                      <span
                        className={
                          r.bonusLifeByBlindWin
                            ? 'text-[#f87171] font-semibold'
                            : r.livesAfter === 1 && ivanPlayerIds.has(r.playerId)
                              ? 'text-[#6ee7b7]'
                              : 'text-[#f5d078]'
                        }
                      >
                        {r.livesAfter} ♥
                      </span>
                    </div>
                  </div>
                )
              )}
            </div>

            {!isOnline || isHost ? (
              <button
                type="button"
                onClick={() => {
                  const expectedRound = match.roundIndex;
                  if (isOnline && onlineActions) {
                    onlineActions.nextRound(expectedRound);
                    return;
                  }
                  onMatchTransition((current) => {
                    if (
                      current.phase !== 'ROUND_SUMMARY' ||
                      current.roundIndex !== expectedRound
                    ) {
                      return null;
                    }
                    return startNextRound(current);
                  });
                }}
                className="w-full py-3 rounded-lg bg-[#d4a74a] text-[#140e09] font-semibold text-sm hover:bg-[#e5b95f] cursor-pointer"
              >
                Prossimo Round
              </button>
            ) : (
              <div className="w-full rounded-lg border border-[#d4a74a]/30 bg-[#110c09] py-3 px-4 text-center text-xs text-[#e7c97f]">
                In attesa che l’host avvii il prossimo round...
              </div>
            )}
          </div>
        </div>
      )}

      {/* Game Over Modal with Final Crew Standings & Pirate Titles */}
      {match.phase === 'GAME_OVER' && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="relative z-50 w-full max-w-xl max-h-[90vh] overflow-y-auto rounded-xl bg-[#19120d] border border-[#d4a74a]/50 p-5 sm:p-6 text-center space-y-4">
            <div>
              <div className="text-xs uppercase tracking-widest text-[#d4a74a] font-semibold">
                Partita Conclusa
              </div>
              <h2 className="font-display text-2xl sm:text-3xl font-bold text-[#fdf8ec] mt-1">
                {match.winnerIds.includes(humanPlayer.id)
                  ? 'Sei il re dei piccioni'
                  : "Cent'anni sull'Olandese per te"}
              </h2>
              <p className="text-sm text-[#cbbba0] mt-1.5">
                Vincitore:{' '}
                <strong className="text-[#f5d078]">
                  {match.players
                    .filter((p) => match.winnerIds.includes(p.id))
                    .map((p) => p.name)
                    .join(', ')}
                </strong>
              </p>
            </div>

            <div className="grid grid-cols-2 gap-3 text-left">
              <div className="rounded-lg bg-[#110c09] border border-white/10 p-3">
                <div className="text-[11px] text-[#9e8d73]">Round giocati</div>
                <div className="font-mono-num text-lg sm:text-xl font-bold text-[#fdf8ec]">
                  {match.history.length}
                </div>
              </div>
              <div className="rounded-lg bg-[#110c09] border border-white/10 p-3">
                <div className="text-[11px] text-[#9e8d73]">Le tue vite rimaste</div>
                <div className="font-mono-num text-lg sm:text-xl font-bold text-[#f5d078]">
                  {humanPlayer.lives}
                </div>
              </div>
            </div>

            {/* Standings & Pirate Badges */}
            <div className="text-left space-y-2">
              <div className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-[#d4a74a]">
                <Award className="w-3.5 h-3.5" />
                Classifica
              </div>
              <div className="space-y-1.5">
                {standings.map((s) => (
                  <div
                    key={s.playerId}
                    className={`rounded-lg border px-3 py-2 text-xs ${
                      s.isWinner
                        ? 'bg-[#1c1a0f] border-[#d4a74a]/50'
                        : 'bg-[#110c09] border-white/10'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="font-mono-num font-bold text-[#d4a74a]">#{s.rank}</span>
                        <span className="font-semibold text-[#fdf8ec] truncate">{s.name}</span>
                        {s.isBot && (
                          <span className="text-[10px] text-[#9e8d73]">Bot</span>
                        )}
                      </div>
                      {s.lives > 0 && (
                        <div className="flex items-center gap-3 font-mono-num shrink-0">
                          <span className="text-[#f5d078]">{s.lives} ♥</span>
                        </div>
                      )}
                    </div>
                    {s.awards.length > 0 && (
                      <div className="flex flex-wrap gap-1.5 mt-1.5">
                        {s.awards.map((award) => {
                          const countSuffix = getFinalStandingsAwardSuffix(award);
                          return (
                            <span
                              key={award.id}
                              title={award.description}
                              data-testid={`final-award-${s.playerId}-${award.id}`}
                              className="inline-flex items-center rounded bg-[#261b12] border border-[#d4a74a]/35 px-2 py-0.5 text-[10px] font-medium text-[#f5d078]"
                            >
                              {countSuffix ? `${award.label} ${countSuffix}` : award.label}
                            </span>
                          );
                        })}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>

            {/* Complete Pirate Badges Legend (all badges, assigned or unassigned) */}
            <div className="text-left rounded-lg bg-[#110c09] border border-white/10 p-3.5 space-y-2">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-[#d4a74a]">
                Legenda Badge Pirata
              </div>
              <dl className="space-y-1.5 text-[11px] leading-relaxed">
                {PIRATE_AWARD_DEFINITIONS.map((def) => {
                  const isAssigned = standings.some((st) =>
                    st.awards.some((a) => a.id === def.id)
                  );
                  return (
                    <div
                      key={def.id}
                      className="flex flex-col sm:flex-row sm:items-baseline gap-0.5 sm:gap-2"
                    >
                      <dt
                        className={`font-semibold shrink-0 sm:min-w-[110px] ${
                          isAssigned ? 'text-[#f5d078]' : 'text-[#cbbba0]'
                        }`}
                      >
                        {def.label}
                      </dt>
                      <dd className="text-[#9e8d73]">{def.description}</dd>
                    </div>
                  );
                })}
              </dl>
            </div>

            {isOnline && (() => {
              const humanCrew = match.players.filter((p) => !p.isBot);
              const readySet = new Set(rematchReadyUids ?? []);
              const readyCount = humanCrew.filter((p) => readySet.has(p.id)).length;
              const isHumanReady = readySet.has(humanPlayer.id);
              return (
                <div
                  data-testid="online-rematch-panel"
                  className="text-left rounded-lg bg-[#110c09] border border-white/10 p-3.5 space-y-2.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[11px] font-semibold uppercase tracking-wider text-[#d4a74a]">
                      Voto Rivincita · Pronti {readyCount}/{humanCrew.length}
                    </span>
                    {onToggleRematchReady && (
                      <button
                        type="button"
                        disabled={rematchBusy}
                        data-testid="toggle-rematch-ready-btn"
                        onClick={() => {
                          if (rematchBusy) return;
                          setRematchBusy(true);
                          void Promise.resolve(onToggleRematchReady(!isHumanReady)).finally(() => {
                            if (!unmountedRef.current) setRematchBusy(false);
                          });
                        }}
                        className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer disabled:opacity-60 ${
                          isHumanReady
                            ? 'bg-[#123322] border border-[#34d399]/60 text-[#6ee7b7] hover:bg-[#17402b]'
                            : 'bg-[#261b12] border border-[#d4a74a]/50 text-[#f5d078] hover:bg-[#332418]'
                        }`}
                      >
                        <Check className="w-3.5 h-3.5 shrink-0" />
                        {isHumanReady ? 'Pronto per rivincita' : 'Segnati pronto'}
                      </button>
                    )}
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {humanCrew.map((p) => {
                      const ready = readySet.has(p.id);
                      return (
                        <span
                          key={p.id}
                          className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] border ${
                            ready
                              ? 'bg-[#10261a] border-[#34d399]/45 text-[#6ee7b7]'
                              : 'bg-[#19120d] border-white/10 text-[#9e8d73]'
                          }`}
                        >
                          {ready && <Check className="w-3 h-3 shrink-0" />}
                          <span>{p.name}</span>
                        </span>
                      );
                    })}
                  </div>
                </div>
              );
            })()}

            <div className="flex gap-3 pt-1">
              {(!isOnline || isHost) ? (
                <>
                  <button
                    type="button"
                    data-start="true"
                    onClick={onRestartMatch}
                    className="flex-1 inline-flex items-center justify-center gap-2 py-3 rounded-lg bg-[#d4a74a] text-[#140e09] font-semibold text-sm hover:bg-[#e5b95f] cursor-pointer"
                  >
                    <RotateCcw className="w-4 h-4" />
                    Gioca Ancora
                  </button>
                  <button
                    type="button"
                    onClick={onLeave}
                    className="px-4 py-3 rounded-lg border border-white/15 text-sm text-[#e6dac3] hover:bg-white/10 cursor-pointer"
                  >
                    Torna in Lobby
                  </button>
                </>
              ) : (
                <>
                  <div className="flex-1 rounded-lg border border-[#d4a74a]/30 bg-[#110c09] py-3 px-3 text-xs text-[#e7c97f] flex items-center justify-center">
                    In attesa dell’host per rigiocare o tornare in lobby...
                  </div>
                  <button
                    type="button"
                    onClick={onLeave}
                    className="px-4 py-3 rounded-lg border border-white/15 text-sm text-[#e6dac3] hover:bg-white/10 cursor-pointer"
                  >
                    Lascia stanza
                  </button>
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {confirmLeaveOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="leave-confirm-title"
          onClick={() => setConfirmLeaveOpen(false)}
        >
          <div
            className="w-full max-w-sm rounded-xl bg-[#19120d] border border-[#d4a74a]/45 p-5 text-center space-y-4 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 id="leave-confirm-title" className="font-display text-xl font-bold text-[#fdf8ec]">
              Abbandonare la partita?
            </h3>
            <p className="text-xs sm:text-sm text-[#cbbba0] leading-relaxed">
              {isOnline
                ? isHost
                  ? 'Sei l’host della stanza: uscendo riporterai tutta la ciurma in lobby e la partita in corso verrà chiusa.'
                  : 'La partita online è ancora in corso: se esci ora lascerai il tavolo.'
                : 'La partita contro i bot è ancora in corso: uscendo perderai i progressi di questa mano.'}
            </p>
            <div className="grid grid-cols-2 gap-2.5 pt-1">
              <button
                type="button"
                onClick={() => setConfirmLeaveOpen(false)}
                className="py-2.5 px-3 rounded-lg border border-white/15 text-xs sm:text-sm font-medium text-[#e6dac3] hover:bg-white/10 cursor-pointer"
              >
                Resta al tavolo
              </button>
              <button
                type="button"
                onClick={() => {
                  setConfirmLeaveOpen(false);
                  onLeave();
                }}
                className="py-2.5 px-3 rounded-lg bg-[#b91c1c] text-white text-xs sm:text-sm font-semibold hover:bg-[#dc2626] cursor-pointer"
              >
                Esci davvero
              </button>
            </div>
          </div>
        </div>
      )}

      <HistoryDrawer
        isOpen={historyOpen}
        onClose={() => setHistoryOpen(false)}
        history={match.history}
      />

      {piccionatoParrotFlight && (
        <ParrotFlightOverlay
          key={piccionatoParrotFlight.key}
          flightKey={piccionatoParrotFlight.key}
          startX={piccionatoParrotFlight.startX}
          startY={piccionatoParrotFlight.startY}
          startScale={piccionatoParrotFlight.startScale}
          onComplete={(completedKey) =>
            setPiccionatoParrotFlight((prev) => (prev?.key === completedKey ? null : prev))
          }
        />
      )}

      {shouldShowRoomLiveChat(isOnline) && roomCode && onCloseChat && (
        <RoomLiveChat
          isOpen={chatOpen}
          isOnline={isOnline}
          roomCode={roomCode}
          currentUserId={humanId}
          currentPlayerName={
            humanName ||
            match.players.find((p) => p.id === humanId)?.name ||
            'Pirata'
          }
          hostUid={hostUid}
          participants={match.players
            .filter((p) => !p.isBot)
            .map((p) => ({ id: p.id, name: p.name }))}
          initialUnreadCount={chatOpenUnreadCount}
          onConsumeInitialUnread={onConsumeChatOpenUnread}
          onClose={onCloseChat}
        />
      )}
    </div>
  );
};
