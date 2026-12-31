import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUpDown,
  Award,
  Eye,
  EyeOff,
  FastForward,
  Lock,
  Megaphone,
  Minus,
  TrendingDown,
  TrendingUp,
} from 'lucide-react';
import {
  advanceAfterTrick,
  canSimulateBiscaBotsToEnd,
  clearMatchPremove,
  computeBidBalanceInfo,
  computeMatchStandings,
  computeRoundSummaryRows,
  getBiscaHandReactionKey,
  getCardsForRound,
  getFinalStandingsAwardSuffix,
  getForbiddenDeclaration,
  getLegalCardsForPlay,
  getLeggeIvanPlayerIds,
  isAceOfDenari,
  isPerpetualLeggeIvanActiveForPlayer,
  PIRATE_AWARD_DEFINITIONS,
  playCard,
  resolveTrickWinner,
  startNextRound,
  submitDeclaration,
  type AceDenariChoice,
  type BidBalanceInfo,
  type BiscaMatchState,
  type MatchPremove,
  type PlayedCard,
} from './biscaEngine';
import { chooseBotDeclaration, chooseBotPlay } from './biscaAi';
import { simulateBiscaBotsToEnd } from './biscaSimulation';
import {
  ACE_ARTWORKS,
  ACE_DENARI_NO_PARROT_ARTWORK,
  buildCardDef,
  COTTON_PARROT_FLYING_SPRITE,
  LEGGE_IVAN_PIRATE_SPRITE,
} from '../../data/deck';
import { PirateCard } from '../../components/PirateCard';
import { ParrotFlightOverlay } from './ParrotFlightOverlay';
import { LeggeIvanPeekOverlay } from '../../components/LeggeIvanPeekOverlay';
import { HistoryDrawer } from './HistoryDrawer';
import { InfinityPlusMark } from '../../components/InfinityPlusMark';
import { TableFeltBackground } from '../../components/TableFeltBackground';
import { RoomLiveChat } from '../../components/RoomLiveChat';
import { PlayerAvatar } from '../../components/PlayerAvatar';
import type { AvatarId } from '../../services/accountProtocol';
import { EloMilestoneModal } from '../../components/EloMilestoneModal';
import { PlayerIdentityBadge } from '../../components/VerifiedAccountBadge';
import { INITIAL_ELO, type PirateTitleCode } from '../elo';
import { RANKED_SOLO_MIN_BOTS, type AbandonVerdict } from '../../services/accountProtocol';
import type { RealtimePlayerEloDelta } from '../../services/realtimeProtocol';
import type { TableBackResult } from '../../utils/androidBackButton';
import { formatMatchEloDelta } from '../../utils/eloDisplay';
import { evaluateBiscaSoloAbandonStatus } from '../../utils/soloAbandonPenalty';
import {
  AbandonVerdictModal,
  AnimatedLivesBadge,
  AnimatedTricksDeclaration,
  ConfirmLeaveModal,
  ConvertToBotPopover,
  DealerCompassBadge,
  GameTableHeader,
  getHumanDockClass,
  getHumanInfoBoxClass,
  getOpponentSeatBoxClass,
  MaestroAnalysisPanel,
  OnlineRematchControls,
  OnlineStatusDot,
  OpponentReactionBubble,
  OpponentTurnBadge,
  PerpetualIvanBadge,
  ReactionsDrawer,
  ReactionsToggleButton,
  SeatBotBadge,
  SelfReactionBubble,
  ShipBellNudgeButton,
  StandingsAwardPopover,
  StandingsBadgeButton,
  TableEventFlashOverlay,
  TurnNudgeBanner,
  TurnTimerDisplay,
  type ActiveStandingsAwardPopover,
} from '../../components/table';
import { shouldShowRoomLiveChat } from '../../utils/liveChat';
import { soundFx } from '../../utils/sound';
import {
  analyzeBiscaRoundWithMaestro,
  type BiscaRoundDecisionsRecord,
} from './biscaMaestroAnalysis';
import type { MaestroHandReviewSummary } from '../maestroAnalysis';
import {
  BID_BALANCE_BANNER_DURATION_MS,
  buildMobileHandRows,
  computeTrickCollectionVector,
  getCardFlightOrigin,
  getCenterTrickDragUiState,
  getCounterClockwiseOpponentLayout,
  getDesktopFanMetrics,
  getDesktopHandContainerClass,
  getLeggeIvanOverlayKey,
  getOpponentVisibleHand,
  getTrickCompleteTimings,
  PARROT_FLIGHT_DURATION_MS,
  resolveGameTableKeyAction,
  resolvePremoveConfirmationTransition,
  shouldAceDenariShowParrotFled,
  shouldShowBidBalanceBanner,
  shouldTriggerPiccionatoParrotFlight,
  sortHandCards,
  triggerMobileVibration,
  type BoxRectLike,
  type HandSortMode,
  type Point2D,
} from '../../utils/handHelpers';
import {
  resolveOnlinePlayerStatus,
  type RoomBotReaction,
  type RoomReaction,
  type RoomTurnNudgePayload,
} from '../../services/roomService';
import {
  chooseAnytimeBeersBotReaction,
  chooseImpatientBotReaction,
  collectAutoBidReactions,
  evaluateBotTrickReaction,
} from './botReactions';
import { useTablePreferences } from '../../hooks/useTablePreferences';
import { useTurnAlert } from '../../hooks/useTurnAlert';
import { useShipBellNudge } from '../../hooks/useShipBellNudge';
import { useTableReactions } from '../../hooks/useTableReactions';
import { useMatchReviewRecorder } from '../../hooks/useMatchReviewRecorder';
import {
  buildCheerReactionText,
  CHEER_REACTION_EMOJI,
  getAliveCheerTargets,
  resolveCheerTargetId,
} from '../../utils/cheerHelpers';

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
  simulateToEnd: (roundIndex: number) => boolean;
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
  offlineUids?: readonly string[];
  isRankedMatch?: boolean;
  soloAbandonEloLoss?: number;
  matchEloUpdates?: Record<string, RealtimePlayerEloDelta>;
  verifiedAccountsByUid?: Record<string, string>;
  creatorUids?: readonly string[];
  playerTitlesByUid?: Record<string, PirateTitleCode>;
  playerAvatarsByUid?: Record<string, AvatarId>;
  onOpenPlayerProfile?: (accountUserId: string) => void;
  serverClockOffsetMs?: number;
  turnStartedAt?: number | null;
  turnDeadlineAt?: number | null;
  bidPauseUntil?: number | null;
  lastNudgeAt?: number | null;
  reactionCountsThisHand?: Record<string, number>;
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
  onConvertPlayerToBot?: (playerId: string, abandonVerdict?: AbandonVerdict) => void;
  onToggleRematchReady?: (ready: boolean) => Promise<void> | void;
  onlineActions?: OnlineGameActions;
  onMatchTransition: (
    updater: (current: BiscaMatchState) => BiscaMatchState | null
  ) => Promise<boolean> | boolean | void;
  onRestartMatch: () => void;
  onOpenRules: () => void;
  onLeave: () => void;
  onOpenMatchReview?: (matchId: string) => void;
  onMatchReviewSaved?: () => void;
  onRegisterBackHandler?: (handler: (() => TableBackResult) | null) => void;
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
  offlineUids,
  isRankedMatch = false,
  soloAbandonEloLoss,
  matchEloUpdates,
  verifiedAccountsByUid,
  creatorUids,
  playerTitlesByUid,
  playerAvatarsByUid,
  onOpenPlayerProfile,
  serverClockOffsetMs = 0,
  turnStartedAt = null,
  turnDeadlineAt = null,
  bidPauseUntil = null,
  lastNudgeAt = null,
  reactionCountsThisHand,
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
  onConvertPlayerToBot,
  onToggleRematchReady,
  onlineActions,
  onMatchTransition,
  onRestartMatch,
  onOpenRules,
  onLeave,
  onOpenMatchReview,
  onMatchReviewSaved,
  onRegisterBackHandler,
}) => {
  const creatorUidSet = useMemo(() => new Set(creatorUids ?? []), [creatorUids]);
  const {
    muted,
    ambientEnabled,
    vibrationEnabled,
    tableThemeId,
    activeTableTheme,
    isLightTableTheme,
    cardBackId,
    themeMenuOpen,
    setThemeMenuOpen,
    audioMenuOpen,
    setAudioMenuOpen,
    viewportWidth,
    toggleMute,
    handleToggleVibration,
    handleToggleAmbient,
    handleSelectTheme,
    handleSelectCardBack,
  } = useTablePreferences({ isMatchActive: match.phase !== 'GAME_OVER' });

  const [historyOpen, setHistoryOpen] = useState(false);
  const [activeMilestone, setActiveMilestone] = useState<{
    newElo: number;
    reachedMilestoneElo: number | null;
    unlockedTitleCode: PirateTitleCode | null;
  } | null>(null);
  const shownMilestoneKeyRef = useRef<string | null>(null);
  const [pendingAceCardId, setPendingAceCardId] = useState<string | null>(null);

  useEffect(() => {
    if (!isOnline || !isRankedMatch || match.phase !== 'GAME_OVER') {
      setActiveMilestone(null);
      return;
    }
    const delta = matchEloUpdates?.[humanId];
    if (!delta) return;
    const unlockedTitleCode = delta.unlockedTitleCode ?? null;
    const reachedMilestoneElo =
      typeof delta.reachedMilestoneElo === 'number' ? delta.reachedMilestoneElo : null;
    if (!unlockedTitleCode && !reachedMilestoneElo) return;
    const key = `${roomCode ?? 'online'}:${delta.newElo}:${unlockedTitleCode ?? ''}:${reachedMilestoneElo ?? ''}`;
    if (shownMilestoneKeyRef.current === key) return;
    shownMilestoneKeyRef.current = key;
    setActiveMilestone({
      newElo: delta.newElo,
      reachedMilestoneElo,
      unlockedTitleCode,
    });
  }, [isOnline, isRankedMatch, match.phase, matchEloUpdates, humanId, roomCode]);
  const [activeAwardPopover, setActiveAwardPopover] =
    useState<ActiveStandingsAwardPopover | null>(null);
  useEffect(() => {
    if (match.phase !== 'GAME_OVER') {
      setActiveAwardPopover(null);
    }
  }, [match.phase]);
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
  const [isSimulatingToEnd, setIsSimulatingToEnd] = useState(false);
  const [driverRetryTick, setDriverRetryTick] = useState(0);
  const [beersCycleTick, setBeersCycleTick] = useState(0);
  const [selectedCardId, setSelectedCardId] = useState<string | null>(null);
  const [keyboardBidDraft, setKeyboardBidDraft] = useState<number | null>(null);
  const [aceDraftChoice, setAceDraftChoice] = useState<AceDenariChoice | null>(null);
  const [ghostViewEnabled, setGhostViewEnabled] = useState(false);
  const prevHumanEliminatedRef = useRef<boolean>(false);
  const [sortMode, setSortMode] = useState<HandSortMode>('deal');
  const [confirmBotId, setConfirmBotId] = useState<string | null>(null);
  const [botMenuOppId, setBotMenuOppId] = useState<string | null>(null);
  const [pendingAbandonTarget, setPendingAbandonTarget] = useState<{
    id: string;
    name: string;
  } | null>(null);
  const [confirmLeaveOpen, setConfirmLeaveOpen] = useState(false);
  const soloAbandonStatus = useMemo(() => {
    if (!isOnline || !isRankedMatch || !isHost || match.phase === 'GAME_OVER') {
      return { isPenalizable: false as const, reason: undefined };
    }
    const humanPlayers = match.players.filter((p) => !p.isBot);
    const botPlayers = match.players.filter((p) => p.isBot);
    if (humanPlayers.length !== 1 || humanPlayers[0].id !== humanId) {
      return { isPenalizable: false as const, reason: undefined };
    }
    if (botPlayers.length < RANKED_SOLO_MIN_BOTS) {
      return { isPenalizable: false as const, reason: undefined };
    }
    return evaluateBiscaSoloAbandonStatus(match, humanId);
  }, [isOnline, isRankedMatch, isHost, match, humanId]);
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
    { kind: 'attonnato' | 'piccionato' | 'serpente' | 'marraffa'; playerName: string }[]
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
  const [completedIvanOverlayKey, setCompletedIvanOverlayKey] = useState<string | null>(null);
  const [bidBalanceBanner, setBidBalanceBanner] = useState<
    (BidBalanceInfo & { roundIndex: number; expiresAt: number }) | null
  >(null);
  const playedIvanSoundRoundRef = useRef<number | null>(null);
  const playedBlindBonusSoundRoundRef = useRef<number | null>(null);
  const initializedFreshMatchRef = useRef<boolean>(false);
  const prevBidDeclsRef = useRef<Record<string, number | null>>({});
  const prevBidRoundRef = useRef<number | null>(null);
  const spokenBidKeysRef = useRef<Set<string>>(new Set());
  const lastBotImpatientTurnKeyRef = useRef<string>('');
  const lastBotTrickReactionKeyRef = useRef<string>('');
  const lastManualRoundByBotRef = useRef<Record<string, number>>({});
  const lastShuffledRoundKeyRef = useRef<string>('');
  const pendingBotTimersRef = useRef<Set<ReturnType<typeof setTimeout>>>(new Set());
  const unmountedRef = useRef<boolean>(false);
  const latestPlayersRef = useRef(match.players);
  latestPlayersRef.current = match.players;
  const prevMatchRef = useRef<BiscaMatchState>(match);
  const prevPhaseForBidBannerRef = useRef<{
    phase: BiscaMatchState['phase'];
    roundIndex: number;
  }>({ phase: match.phase, roundIndex: match.roundIndex });
  const prevAwardCountRef = useRef(
    (match.awardEvents ?? []).filter(
      (ev) =>
        ev.kind === 'attonnato' ||
        ev.kind === 'piccionato' ||
        ev.kind === 'serpente' ||
        ev.kind === 'marraffa'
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
  const [expiredTurnKey, setExpiredTurnKey] = useState<string | null>(null);
  const seatRefs = useRef<Map<string, HTMLDivElement | null>>(new Map());
  const seatRectsCacheRef = useRef<Map<string, BoxRectLike>>(new Map());
  const trickCenterRef = useRef<HTMLDivElement | null>(null);
  const trickCenterRectCacheRef = useRef<BoxRectLike | null>(null);
  const [trickCollectVector, setTrickCollectVector] = useState<Point2D | null>(null);
  const [cardDragState, setCardDragState] = useState<{
    dragging: boolean;
    readyToPlay: boolean;
  }>({ dragging: false, readyToPlay: false });
  const handleCardDragStateChange = useCallback(
    (next: { dragging: boolean; readyToPlay: boolean }) => {
      setCardDragState((prev) =>
        prev.dragging === next.dragging && prev.readyToPlay === next.readyToPlay ? prev : next
      );
    },
    []
  );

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

  const perpetualIvanRevivedIds = useMemo(() => {
    const map = new Map<string, boolean>();
    for (const entry of match.history) {
      for (const r of entry.results) {
        if (r.revivedByLeggeIvan) {
          map.set(r.playerId, Boolean(entry.leggeIvanPerpetualTriggered));
        }
      }
    }
    return map;
  }, [match.history]);

  const forbiddenBid =
    !isMissingOnlineSeat && match.phase === 'BIDDING' && activePlayer?.id === humanPlayer.id
      ? getForbiddenDeclaration(match, match.turnIndex)
      : null;

  const activePlayersForRound = match.players.filter((p) => !p.eliminated);
  const aliveCheerTargets = useMemo(
    () => getAliveCheerTargets(match.players, humanPlayer.id),
    [match.players, humanPlayer.id]
  );
  const [preferredCheerTargetId, setPreferredCheerTargetId] = useState<string | null>(null);
  const selectedCheerTargetId = resolveCheerTargetId(aliveCheerTargets, preferredCheerTargetId);
  const selectedCheerTarget =
    aliveCheerTargets.find((p) => p.id === selectedCheerTargetId) ?? null;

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
  const isBidPauseActiveRef = useRef(isBidPauseActive);
  isBidPauseActiveRef.current = isBidPauseActive;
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
    (match.phase === 'TRICK_COMPLETE' ||
      activePlayer?.id !== humanPlayer.id ||
      isBidPauseActive) &&
    humanPlayer.hand.length > 1 &&
    !humanLockedPremove;

  const legalHumanCards = useMemo(() => {
    if (!canHumanPlayNow) {
      return new Set<string>();
    }
    return new Set(getLegalCardsForPlay(humanPlayer.hand).map((c) => c.id));
  }, [canHumanPlayNow, humanPlayer.hand]);

  useEffect(() => {
    if (!canHumanPlayNow && !canHumanPremoveNow) {
      setCardDragState((prev) =>
        prev.dragging || prev.readyToPlay ? { dragging: false, readyToPlay: false } : prev
      );
    }
  }, [canHumanPlayNow, canHumanPremoveNow]);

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
  const currentReactionHandKey = getBiscaHandReactionKey(match);

  const isWaitingOtherHumanOnline = Boolean(
    isOnline &&
      onNudgeTurn &&
      (match.phase === 'BIDDING' || (match.phase === 'PLAYING' && !isBidPauseActive)) &&
      activePlayer &&
      !activePlayer.isBot &&
      !activePlayer.eliminated &&
      activePlayer.id !== humanPlayer.id
  );

  const {
    reactionsOpen,
    setReactionsOpen,
    hasVisibleBubbles,
    remainingReactionsThisHand,
    reactionLockedThisHand,
    maxReactionsPerHand,
    handlePickReaction,
    getActiveReaction,
    scheduleReactionBubble,
    getBotReactionCountsForRound,
    consumeBotReactionForRound,
    pruneExpiredBubbles,
    resetReactionsState,
  } = useTableReactions({
    isOnline,
    humanId: humanPlayer.id,
    handKey: currentReactionHandKey,
    reactions,
    botReaction,
    reactionCountsThisHand,
    serverClockOffsetMs,
    onSendReaction,
    unmountedRef,
    pendingTimersRef: pendingBotTimersRef,
  });

  const {
    nudgeBanner,
    nudgeBellFlash,
    showShipBellButton,
    nudgeCooldownSecLeft,
    handleRingShipBell,
    resetNudgeState,
  } = useShipBellNudge({
    humanId: humanPlayer.id,
    turnKey,
    isWaitingOtherHumanOnline,
    turnStartedAt,
    lastNudgeAt,
    serverClockOffsetMs,
    activeTurnNudge,
    vibrationEnabled,
    nowMs,
    onNudgeTurn,
  });

  useTurnAlert({
    isMyTurn:
      (match.phase === 'BIDDING' ||
        (match.phase === 'PLAYING' && !isBidPauseActive && !humanLockedPremove)) &&
      activePlayer?.id === humanPlayer.id,
    vibrationEnabled,
  });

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

  // Offline-only capture of player's own declarations & non-forced plays for optional post-round Analisi Maestro
  const { savedReviewMatchId } = useMatchReviewRecorder({
    gameType: 'bisca',
    match,
    humanId: humanPlayer.id,
    humanName: humanPlayer.name,
    isOnline,
    onMatchSaved: onMatchReviewSaved,
  });

  const roundDecisionsRef = useRef<BiscaRoundDecisionsRecord>({
    roundIndex: -1,
    roundNumber: 0,
    humanId: humanPlayer.id,
    plays: [],
  });
  const [maestroAnalysisOpen, setMaestroAnalysisOpen] = useState(false);
  const [maestroReview, setMaestroReview] = useState<MaestroHandReviewSummary | null>(null);

  useEffect(() => {
    setMaestroAnalysisOpen(false);
    setMaestroReview(null);
  }, [match.phase, match.roundIndex]);

  const recordOfflineHumanBid = useCallback(
    (stateBefore: BiscaMatchState, actorId: string, chosenBid: number) => {
      if (isOnline || actorId !== humanPlayer.id) return;
      if (roundDecisionsRef.current.roundIndex !== stateBefore.roundIndex) {
        roundDecisionsRef.current = {
          roundIndex: stateBefore.roundIndex,
          roundNumber: stateBefore.roundIndex + 1,
          humanId: actorId,
          plays: [],
        };
      }
      roundDecisionsRef.current.declaration = {
        stateBefore: structuredClone(stateBefore),
        chosenBid,
      };
    },
    [isOnline, humanPlayer.id]
  );

  const recordOfflineHumanPlay = useCallback(
    (
      stateBefore: BiscaMatchState,
      actorId: string,
      cardId: string,
      aceChoice?: AceDenariChoice
    ) => {
      if (isOnline || actorId !== humanPlayer.id) return;
      const actor = stateBefore.players.find((p) => p.id === actorId);
      const chosenCard = actor?.hand.find((c) => c.id === cardId);
      if (!actor || !chosenCard) return;
      if (actor.hand.length <= 1 && !isAceOfDenari(chosenCard)) return;
      if (roundDecisionsRef.current.roundIndex !== stateBefore.roundIndex) {
        roundDecisionsRef.current = {
          roundIndex: stateBefore.roundIndex,
          roundNumber: stateBefore.roundIndex + 1,
          humanId: actorId,
          plays: [],
        };
      }
      const trickNumber = (stateBefore.roundTrickHistory?.length ?? 0) + 1;
      if (roundDecisionsRef.current.plays.some((p) => p.trickNumber === trickNumber)) return;
      roundDecisionsRef.current.plays.push({
        trickNumber,
        stateBefore: structuredClone(stateBefore),
        chosenCard,
        ...(aceChoice ? { chosenAceChoice: aceChoice } : {}),
      });
    },
    [isOnline, humanPlayer.id]
  );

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
        spokenBidKeysRef.current = new Set();
        lastBotImpatientTurnKeyRef.current = '';
        lastBotTrickReactionKeyRef.current = '';
        lastManualRoundByBotRef.current = {};
        lastShuffledRoundKeyRef.current = '';
        prevBidDeclsRef.current = {};
        prevBidRoundRef.current = null;
        piccionatoFlightSigRef.current = null;
        setPiccionatoParrotFlight(null);
        resetReactionsState();
        resetNudgeState();
      }
    } else {
      initializedFreshMatchRef.current = false;
    }
  }, [isAtFreshMatchStart, resetReactionsState, resetNudgeState]);

  // Trigger SFX on incoming server match deltas
  useEffect(() => {
    const prev = prevMatchRef.current;
    prevMatchRef.current = match;
    if (prev === match || !isOnline) return;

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
  }, [match, isOnline, humanPlayer.id]);

  // Periodic clock ONLY when actually needed (5s bid pause, active reaction bubbles, or online bell eligibility/cooldown)
  useEffect(() => {
    if (!hasVisibleBubbles && !isBidPauseActive && !isWaitingOtherHumanOnline) return;
    const tickMs = isBidPauseActive || hasVisibleBubbles ? 500 : 1000;
    const interval = setInterval(() => {
      const now = Date.now();
      if (isBidPauseActive || isWaitingOtherHumanOnline) {
        setNowMs(now);
      }
      if (hasVisibleBubbles) {
        pruneExpiredBubbles(now);
      }
    }, tickMs);
    return () => clearInterval(interval);
  }, [hasVisibleBubbles, isBidPauseActive, isWaitingOtherHumanOnline, pruneExpiredBubbles]);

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
        if (activeMilestone) {
          setActiveMilestone(null);
          return;
        }
        if (activeAwardPopover) {
          setActiveAwardPopover(null);
          return;
        }
        if (pendingAbandonTarget) return;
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
  }, [activeAwardPopover, activeMilestone, isActiveHumanSingleAceChoice, pendingAbandonTarget]);

  const tableBackActionRef = useRef<() => TableBackResult>(() => 'opened_confirm');
  tableBackActionRef.current = () => {
    if (activeMilestone) {
      setActiveMilestone(null);
      return 'closed_overlay';
    }
    if (confirmLeaveOpen) {
      setConfirmLeaveOpen(false);
      return 'closed_overlay';
    }
    if (pendingAbandonTarget) {
      setPendingAbandonTarget(null);
      return 'closed_overlay';
    }
    if (pendingAceCardId && !isActiveHumanSingleAceChoice) {
      setPendingAceCardId(null);
      return 'closed_overlay';
    }
    if (pendingPremoveCardId) {
      setPendingPremoveCardId(null);
      return 'closed_overlay';
    }
    if (confirmBotId || botMenuOppId) {
      setConfirmBotId(null);
      setBotMenuOppId(null);
      return 'closed_overlay';
    }
    if (historyOpen) {
      setHistoryOpen(false);
      return 'closed_overlay';
    }
    if (showLastTrick) {
      setShowLastTrick(false);
      return 'closed_overlay';
    }
    if (themeMenuOpen) {
      setThemeMenuOpen(false);
      return 'closed_overlay';
    }
    if (audioMenuOpen) {
      setAudioMenuOpen(false);
      return 'closed_overlay';
    }
    if (reactionsOpen) {
      setReactionsOpen(false);
      return 'closed_overlay';
    }
    if (activeAwardPopover) {
      setActiveAwardPopover(null);
      return 'closed_overlay';
    }
    if (match.phase === 'GAME_OVER') {
      onLeave();
      return isOnline && !isHost ? 'left_to_title' : 'left_to_lobby';
    }
    setConfirmLeaveOpen(true);
    return 'opened_confirm';
  };

  useEffect(() => {
    if (!onRegisterBackHandler) return;
    onRegisterBackHandler(() => tableBackActionRef.current());
    return () => {
      onRegisterBackHandler(null);
    };
  }, [onRegisterBackHandler]);

  // Clear pending abandon verdict modal if the match ends or target was already replaced/eliminated
  useEffect(() => {
    if (!pendingAbandonTarget) return;
    const seat = match.players.find((p) => p.id === pendingAbandonTarget.id);
    if (!isOnline || !isHost || match.phase === 'GAME_OVER' || !seat || seat.isBot || seat.eliminated) {
      setPendingAbandonTarget(null);
    }
  }, [pendingAbandonTarget, isOnline, isHost, match.phase, match.players]);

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
        (ev) =>
          ev.kind === 'attonnato' ||
          ev.kind === 'piccionato' ||
          ev.kind === 'serpente' ||
          ev.kind === 'marraffa'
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
    const ivanImg = new Image();
    ivanImg.src = LEGGE_IVAN_PIRATE_SPRITE;
    void ivanImg.decode?.().catch(() => {});
    preloadedParrotAssetsRef.current = [withParrotImg, baseImg, parrotImg, ivanImg];
  }, []);

  useEffect(() => {
    if (match.history.length === 0) {
      setCompletedIvanOverlayKey(null);
    }
  }, [match.history.length]);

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

  const scheduleBotReaction = (
    botId: string,
    emoji: string,
    text: string,
    delayMs: number
  ) => {
    scheduleReactionBubble(botId, emoji, text, 'bot', delayMs);
  };

  const scheduleLocalBidReaction = (
    playerId: string,
    emoji: string,
    text: string,
    delayMs: number
  ) => {
    scheduleReactionBubble(playerId, emoji, text, 'bid', delayMs);
  };

  // Soft shuffle & sequential deal SFX once per freshly dealt round
  useEffect(() => {
    if (match.phase !== 'BIDDING') return;
    if (match.tableTrick.length > 0 || match.players.some((p) => p.tricksWon > 0)) return;
    const dealKey = `${roomCode ?? 'offline'}-${match.roundIndex}-${match.history.length}`;
    if (lastShuffledRoundKeyRef.current === dealKey) return;
    lastShuffledRoundKeyRef.current = dealKey;
    soundFx.playCardShuffle(humanPlayer.hand.length || cardsCount, 115);
  }, [
    roomCode,
    match.phase,
    match.roundIndex,
    match.history.length,
    match.tableTrick.length,
    match.players,
    humanPlayer.hand.length,
    cardsCount,
  ]);

  // Universal automatic bid phrases for BOTH bots and human players (does NOT consume manual phrase cooldown):
  // 0 -> Tarallo, 1 -> Mezzo Soldato, 2 -> Soldato Desmond, 3 -> Famiglia Desmond
  useEffect(() => {
    // Use a deterministic PRNG seeded from the room/round/declaration snapshot so all
    // online clients agree on personality chatter rolls (e.g. Cotton staying silent).
    const seedText = `${roomCode ?? 'offline'}|${match.roundIndex}|${match.players
      .map((p) => `${p.id}=${p.declaration ?? '-'}`)
      .join(',')}`;
    let state = 2166136261;
    for (let i = 0; i < seedText.length; i++) {
      state ^= seedText.charCodeAt(i);
      state = Math.imul(state, 16777619);
    }
    const seededRng = () => {
      state = (state + 0x6d2b79f5) | 0;
      let t = Math.imul(state ^ (state >>> 15), 1 | state);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };

    const { events, nextDeclarations, nextRoundIndex } = collectAutoBidReactions({
      phase: match.phase,
      roundIndex: match.roundIndex,
      players: match.players,
      prevDeclarations: prevBidDeclsRef.current,
      prevRoundIndex: prevBidRoundRef.current,
      spokenBidKeys: spokenBidKeysRef.current,
      botPersonalities: Boolean(match.rules.botPersonalities),
      rng: seededRng,
    });
    prevBidDeclsRef.current = nextDeclarations;
    prevBidRoundRef.current = nextRoundIndex;

    events.forEach((ev, idx) => {
      scheduleLocalBidReaction(ev.playerId, ev.reaction.emoji, ev.reaction.text, 160 + idx * 320);
    });
  }, [match.phase, match.roundIndex, match.players, match.rules.botPersonalities, roomCode]);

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
    const expectedRound = match.roundIndex;
    const expectedRoundKey = String(expectedRound);
    const targetPlayerId = activePlayerId;

    const timer = setTimeout(() => {
      if (unmountedRef.current || lastBotImpatientTurnKeyRef.current === expectedTurnKey) return;
      const picked = chooseImpatientBotReaction({
        players: latestPlayersRef.current,
        activePlayerId: targetPlayerId,
        botPersonalities: Boolean(match.rules.botPersonalities),
        reactionCountsThisRound: getBotReactionCountsForRound(expectedRoundKey),
      });
      if (!picked) return;
      if (!consumeBotReactionForRound(expectedRoundKey, picked.botId)) return;
      lastBotImpatientTurnKeyRef.current = expectedTurnKey;
      lastManualRoundByBotRef.current[picked.botId] = expectedRound;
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
    match.rules.botPersonalities,
    isBidPauseActive,
    activePlayerId,
    activePlayerIsBot,
    getBotReactionCountsForRound,
    consumeBotReactionForRound,
  ]);

  // Bot anytime casual "Beers?" reactions at random moments during BIDDING/PLAYING (offline only; server handles online)
  // Stays armed across TRICK_COMPLETE so rapid tricks do not cancel the timer before it fires.
  const isOfflineBeersWindowActive =
    !isOnline &&
    (match.phase === 'BIDDING' || match.phase === 'PLAYING' || match.phase === 'TRICK_COMPLETE');

  useEffect(() => {
    if (!isOfflineBeersWindowActive) return;

    const delayMs = 2400 + Math.round(Math.random() * 9100);
    const expectedRound = match.roundIndex;
    const expectedRoundKey = String(expectedRound);

    const timer = setTimeout(() => {
      if (unmountedRef.current) return;
      if (matchRef.current.phase !== 'BIDDING' && matchRef.current.phase !== 'PLAYING') {
        setBeersCycleTick((t) => t + 1);
        return;
      }
      const decision = chooseAnytimeBeersBotReaction({
        players: latestPlayersRef.current,
        roundIndex: expectedRound,
        lastManualRoundByBot: lastManualRoundByBotRef.current,
        botPersonalities: Boolean(match.rules.botPersonalities),
        reactionCountsThisRound: getBotReactionCountsForRound(expectedRoundKey),
      });
      if (!decision) return;
      if (!consumeBotReactionForRound(expectedRoundKey, decision.botId)) return;
      lastManualRoundByBotRef.current[decision.botId] = expectedRound;
      scheduleBotReaction(decision.botId, decision.reaction.emoji, decision.reaction.text, 0);
      setBeersCycleTick((t) => t + 1);
    }, delayMs);

    return () => clearTimeout(timer);
  }, [
    isOfflineBeersWindowActive,
    isHost,
    match.roundIndex,
    match.rules.botPersonalities,
    beersCycleTick,
    getBotReactionCountsForRound,
    consumeBotReactionForRound,
  ]);

  // Bot trick reactions: Attonnato/Piccionato/Serpiente context phrases (offline only; server handles online)
  useEffect(() => {
    if (isOnline) return;
    if (match.phase !== 'TRICK_COMPLETE') return;
    if (lastBotTrickReactionKeyRef.current === currentTrickKey) return;
    lastBotTrickReactionKeyRef.current = currentTrickKey;

    const roundKey = String(match.roundIndex);
    const decision = evaluateBotTrickReaction({
      trickAwards: trickAddedAwards,
      players: match.players,
      allowRandomBeers: false,
      botPersonalities: Boolean(match.rules.botPersonalities),
      reactionCountsThisRound: getBotReactionCountsForRound(roundKey),
    });
    if (!decision) return;
    if (!consumeBotReactionForRound(roundKey, decision.botId)) return;
    lastManualRoundByBotRef.current[decision.botId] = match.roundIndex;
    scheduleBotReaction(decision.botId, decision.reaction.emoji, decision.reaction.text, 320);
  }, [
    isOnline,
    isHost,
    match.phase,
    match.roundIndex,
    match.players,
    match.rules.botPersonalities,
    trickAddedAwards,
    currentTrickKey,
    getBotReactionCountsForRound,
    consumeBotReactionForRound,
  ]);

  const activePlayerHasPremove =
    match.phase === 'PLAYING' &&
    !isBlindRound &&
    !isActiveSingleCardHand &&
    Boolean(activePlayerId && (match.premoves ?? []).some((pm) => pm.playerId === activePlayerId));

  const isBidSubmitting =
    match.phase === 'BIDDING' && pendingBid !== null && pendingBid.turnKey === turnKey;

  const isTimerExpired =
    !isBidPauseActive &&
    !isBidSubmitting &&
    !isAutoLastCardTurn &&
    !activePlayerHasPremove &&
    match.rules.turnTimerSeconds > 0 &&
    expiredTurnKey === turnKey;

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
    if (!isMyTurn) return;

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
            recordOfflineHumanBid(current, targetId, autoBid);
            return submitDeclaration(current, targetId, autoBid);
          })
        ).then(handleTransitionDone, () => handleTransitionDone(false));
      } else if (expectedPhase === 'PLAYING') {
        const openAceId = pendingAceCardIdRef.current;
        if (openAceId) {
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
              recordOfflineHumanPlay(current, targetId, openAceId, 'max');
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
            recordOfflineHumanPlay(current, targetId, move.cardId, move.aceChoice);
            return playCard(current, targetId, move.cardId, move.aceChoice);
          })
        ).then(handleTransitionDone, () => handleTransitionDone(false));
      } else {
        if (timeoutInFlightTurnKeyRef.current === dispatchedTurnKey) {
          timeoutInFlightTurnKeyRef.current = null;
        }
      }
    };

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
    onMatchTransition,
    driverRetryTick,
  ]);

  // Automated Bot Turn Driver, 1-card auto-play driver & Trick Clear Driver (offline only; Cloudflare server drives online)
  useEffect(() => {
    if (isOnline) return;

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
      }, advanceDelayMs);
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
      }, 650);
      return () => clearTimeout(timer);
    }
  }, [
    isOnline,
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
          recordOfflineHumanPlay(current, actorId, livePremove.cardId, livePremove.aceChoice);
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
        recordOfflineHumanBid(current, actorId, n);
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
      recordOfflineHumanPlay(current, actorId, cardId);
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
      recordOfflineHumanPlay(current, actorId, id, choice);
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
            allowActiveTurnPremove: isBidPauseActiveRef.current,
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

  // Ghost View always starts OFF when a player gets eliminated (or when a fresh match begins),
  // requiring an explicit click to activate peeking.
  useEffect(() => {
    const wasEliminated = prevHumanEliminatedRef.current;
    prevHumanEliminatedRef.current = humanPlayer.eliminated;
    if (!humanPlayer.eliminated) {
      setGhostViewEnabled(false);
    } else if (!wasEliminated && humanPlayer.eliminated) {
      setGhostViewEnabled(false);
    }
  }, [humanPlayer.eliminated, match.roundIndex === 0 && match.history.length === 0]);
  const bidPauseSecondsLeft = bidBalanceBanner
    ? Math.max(1, Math.min(5, Math.ceil((bidBalanceBanner.expiresAt - nowMs) / 1000)))
    : 0;
  const oppLayout = useMemo(
    () => getCounterClockwiseOpponentLayout(opponents.length),
    [opponents.length]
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
      Boolean(pendingAbandonTarget) ||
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

  const mobileFanMaxWidth = Math.min(540, Math.max(256, viewportWidth - 36));
  const mobileHandRows = useMemo(
    () => buildMobileHandRows(displayedHand, mobileFanMaxWidth),
    [displayedHand, mobileFanMaxWidth]
  );
  const desktopFanMetrics = useMemo(
    () => getDesktopFanMetrics(displayedHand.length),
    [displayedHand.length]
  );
  const isHumanOnline = resolveOnlinePlayerStatus({
    isOnline,
    isBot: false,
    playerId: humanPlayer.id,
    offlineUids,
    isLocalPlayerOffline: isOnline && !isLocalNetworkOnline,
  });
  const latestSummaryEntry =
    match.phase === 'ROUND_SUMMARY' ? match.history[match.history.length - 1] : undefined;
  const isRoundSummaryIvan = Boolean(latestSummaryEntry?.leggeIvanTriggered);
  const ivanOverlayKey = getLeggeIvanOverlayKey({
    phase: match.phase,
    roundIndex: match.roundIndex,
    latestEntry: latestSummaryEntry,
  });
  const isIvanOverlayBlocking = Boolean(
    ivanOverlayKey && completedIvanOverlayKey !== ivanOverlayKey
  );
  const isRoundSummaryBlindBonus = Boolean(latestSummaryEntry?.blindBonusTriggered);
  const canSimulateBotsOnlyToEnd = canSimulateBiscaBotsToEnd(match);

  useEffect(() => {
    if (match.phase !== 'ROUND_SUMMARY' || roomError) {
      setIsSimulatingToEnd(false);
    }
  }, [match.phase, match.roundIndex, roomError]);

  useEffect(() => {
    if (!isSimulatingToEnd || !isOnline) return;
    const safetyTimer = window.setTimeout(() => {
      if (!unmountedRef.current) {
        setIsSimulatingToEnd(false);
      }
    }, 6000);
    return () => window.clearTimeout(safetyTimer);
  }, [isSimulatingToEnd, isOnline]);

  const handleSimulateBotsToEnd = () => {
    if (isSimulatingToEnd || isIvanOverlayBlocking || !canSimulateBotsOnlyToEnd) return;
    const expectedRound = match.roundIndex;
    soundFx.playCardSelect();
    setIsSimulatingToEnd(true);
    if (isOnline && onlineActions) {
      const sent = onlineActions.simulateToEnd(expectedRound);
      if (!sent) {
        setIsSimulatingToEnd(false);
      }
      return;
    }
    window.setTimeout(() => {
      if (unmountedRef.current) return;
      void Promise.resolve(
        onMatchTransition((current) => {
          if (
            current.phase !== 'ROUND_SUMMARY' ||
            current.roundIndex !== expectedRound ||
            !canSimulateBiscaBotsToEnd(current)
          ) {
            return null;
          }
          return simulateBiscaBotsToEnd(current);
        })
      ).finally(() => {
        if (!unmountedRef.current) {
          setIsSimulatingToEnd(false);
        }
      });
    }, 30);
  };
  const centerDragUi = getCenterTrickDragUiState({
    isDragging: cardDragState.dragging,
    isReadyToPlay: cardDragState.readyToPlay,
    phase: match.phase,
    tableTrickLength: match.tableTrick.length,
    canPlayNow: canHumanPlayNow,
    canPremoveNow: canHumanPremoveNow,
  });

  useLayoutEffect(() => {
    const trickEl = trickCenterRef.current;
    const rawTrickRect = trickEl ? trickEl.getBoundingClientRect() : null;
    trickCenterRectCacheRef.current = rawTrickRect
      ? {
          left: rawTrickRect.left,
          top: rawTrickRect.top,
          width: rawTrickRect.width,
          height: rawTrickRect.height,
        }
      : null;

    const nextSeats = new Map<string, BoxRectLike>();
    seatRefs.current.forEach((el, id) => {
      if (!el) return;
      const r = el.getBoundingClientRect();
      nextSeats.set(id, { left: r.left, top: r.top, width: r.width, height: r.height });
    });
    seatRectsCacheRef.current = nextSeats;

    if (match.phase === 'TRICK_COMPLETE' && trickCollecting && resolvedTrickWinnerId) {
      const nextVec = computeTrickCollectionVector(
        nextSeats.get(resolvedTrickWinnerId),
        trickCenterRectCacheRef.current,
        resolvedTrickWinnerId === humanPlayer.id,
        viewportWidth < 640
      );
      setTrickCollectVector((prev) =>
        prev && prev.x === nextVec.x && prev.y === nextVec.y ? prev : nextVec
      );
    } else {
      setTrickCollectVector((prev) => (prev === null ? prev : null));
    }
  }, [
    match.phase,
    match.players.length,
    match.tableTrick.length,
    trickCollecting,
    resolvedTrickWinnerId,
    humanPlayer.id,
    viewportWidth,
  ]);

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
      <GameTableHeader
        isOnline={isOnline}
        chatOpen={chatOpen}
        chatUnreadCount={chatUnreadCount}
        chatUnreadMentioned={chatUnreadMentioned}
        onToggleChat={onToggleChat}
        onOpenHistory={() => setHistoryOpen(true)}
        onOpenRules={onOpenRules}
        themeMenuOpen={themeMenuOpen}
        onToggleThemeMenu={() => {
          setAudioMenuOpen(false);
          setThemeMenuOpen((v) => !v);
        }}
        tableThemeId={tableThemeId}
        onSelectTheme={handleSelectTheme}
        cardBackId={cardBackId}
        onSelectCardBack={handleSelectCardBack}
        audioMenuOpen={audioMenuOpen}
        onToggleAudioMenu={() => {
          setThemeMenuOpen(false);
          setAudioMenuOpen((v) => !v);
        }}
        muted={muted}
        onToggleMute={toggleMute}
        vibrationEnabled={vibrationEnabled}
        onToggleVibration={handleToggleVibration}
        ambientEnabled={ambientEnabled}
        onToggleAmbient={handleToggleAmbient}
        onRequestLeave={() => {
          if (match.phase === 'GAME_OVER') {
            onLeave();
          } else {
            setConfirmLeaveOpen(true);
          }
        }}
        roomError={roomError}
        onDismissRoomError={onDismissRoomError}
      />

      {/* Main Felt Table */}
      <main className="flex-1 flex flex-col justify-between p-2 sm:p-6 gap-2 sm:gap-4 max-w-7xl w-full mx-auto">
        {/* Mahogany + Dynamic Felt Arena */}
        <div className="relative flex-1 min-h-[215px] sm:min-h-[420px] rounded-[22px] sm:rounded-[36px] p-2 sm:p-3 mahogany-rim flex flex-col">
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
                  offlineUids,
                });
                const activeBubble = getActiveReaction(opp.id);
                const oppHasPremove =
                  !isBlindRound &&
                  (match.phase === 'PLAYING' || match.phase === 'TRICK_COMPLETE') &&
                  opp.hand.length > 1 &&
                  (match.premoves ?? []).some((pm) => pm.playerId === opp.id);
                const isGhostPeekingOpp = canHumanGhostPeek && ghostViewEnabled && !isBlindRound;
                const oppVisibleHand = getOpponentVisibleHand(opp.hand, isGhostPeekingOpp);
                const canManageOppBot = Boolean(
                  isOnline &&
                    isHost &&
                    !opp.isBot &&
                    !opp.eliminated &&
                    !isOppOnline &&
                    match.phase !== 'GAME_OVER' &&
                    onConvertPlayerToBot
                );
                const isBotMenuVisible =
                  canManageOppBot && (confirmBotId === opp.id || botMenuOppId === opp.id);
                return (
                  <div
                    key={opp.id}
                    ref={(el) => {
                      if (el) {
                        seatRefs.current.set(opp.id, el);
                      } else {
                        seatRefs.current.delete(opp.id);
                      }
                    }}
                    data-opponent-slot={oppIdx}
                    className={`relative flex flex-col items-center gap-1 sm:gap-2 min-w-0 ${slot.gridClass}`}
                  >
                    {activeBubble && (
                      <OpponentReactionBubble playerId={opp.id} bubble={activeBubble} />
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
                        className={getOpponentSeatBoxClass({
                          isTurn,
                          isOfflineHuman: Boolean(
                            isOnline && !opp.isBot && !isOppOnline && !opp.eliminated
                          ),
                          eliminated: opp.eliminated,
                          compactDesktop: oppLayout.compactDesktop,
                          clickable: canManageOppBot,
                          isCreator: !opp.isBot && creatorUidSet.has(opp.id),
                        })}
                      >
                        <div className="flex items-center justify-between gap-1.5">
                          <div className="flex items-center gap-1.5 min-w-0">
                            {isOnline && !opp.isBot && (
                              <OnlineStatusDot isOnline={isOppOnline} compact />
                            )}
                            {opp.isBot && isOnline && <SeatBotBadge />}
                            {!opp.isBot && (
                              <PlayerAvatar
                                avatarId={playerAvatarsByUid?.[opp.id]}
                                isCreator={creatorUidSet.has(opp.id)}
                                size="2xs"
                              />
                            )}
                            <span
                              className={`font-semibold truncate ${
                                !opp.isBot && creatorUidSet.has(opp.id)
                                  ? 'text-[#f5d078]'
                                  : isTurn
                                    ? 'text-[#fef3c7]'
                                    : 'text-[#fdf8ec]'
                              }`}
                            >
                              {opp.name}
                            </span>
                            {!opp.isBot &&
                              (creatorUidSet.has(opp.id) ||
                                playerTitlesByUid?.[opp.id] ||
                                verifiedAccountsByUid?.[opp.id]) &&
                              (verifiedAccountsByUid?.[opp.id] && onOpenPlayerProfile ? (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    onOpenPlayerProfile(verifiedAccountsByUid[opp.id]);
                                  }}
                                  aria-label={`Apri profilo di ${opp.name}`}
                                  className="inline-flex items-center shrink-0 hover:scale-110 transition-transform cursor-pointer"
                                >
                                  <PlayerIdentityBadge
                                    isCreator={creatorUidSet.has(opp.id)}
                                    hideCreatorEmblem
                                    titleCode={playerTitlesByUid?.[opp.id]}
                                    verified={Boolean(verifiedAccountsByUid?.[opp.id])}
                                    size="xs"
                                  />
                                </button>
                              ) : (
                                <PlayerIdentityBadge
                                  isCreator={creatorUidSet.has(opp.id)}
                                  hideCreatorEmblem
                                  titleCode={playerTitlesByUid?.[opp.id]}
                                  verified={Boolean(verifiedAccountsByUid?.[opp.id])}
                                  size="xs"
                                />
                              ))}
                            {isPerpetualLeggeIvanActiveForPlayer(match, opp.id) && (
                              <PerpetualIvanBadge playerId={opp.id} compact />
                            )}
                            {isTurn && <OpponentTurnBadge playerId={opp.id} />}
                          </div>
                          {isDealer && <DealerCompassBadge />}
                        </div>

                        <div className="flex items-center justify-between gap-1 sm:gap-2 mt-0.5 sm:mt-1 text-[10px] sm:text-[11px] font-mono-num">
                          {(() => {
                            const isIvanOne =
                              !opp.eliminated && opp.lives === 1 && ivanPlayerIds.has(opp.id);
                            return (
                              <AnimatedLivesBadge
                                lives={opp.lives}
                                isIvanOne={isIvanOne}
                                size="compact"
                                title={
                                  isIvanOne
                                    ? perpetualIvanRevivedIds.get(opp.id)
                                      ? 'Rientrato con Legge Ivan ∞+'
                                      : 'Rientrato con Legge Ivan'
                                    : undefined
                                }
                              />
                            );
                          })()}
                          <AnimatedTricksDeclaration
                            tricksWon={opp.tricksWon}
                            declaration={opp.declaration}
                            variant="opponent"
                          />
                        </div>
                      </div>

                      {canManageOppBot && (
                        <ConvertToBotPopover
                          mobilePopoverAlignClass={mobilePopoverAlignClass}
                          isMenuVisible={isBotMenuVisible}
                          isConfirming={confirmBotId === opp.id}
                          isOppOnline={isOppOnline}
                          onStartConfirm={() => {
                            setBotMenuOppId(opp.id);
                            setConfirmBotId(opp.id);
                          }}
                          onConfirm={() => {
                            setConfirmBotId(null);
                            setBotMenuOppId(null);
                            const requiresVerdict = Boolean(
                              isOnline &&
                                isRankedMatch &&
                                !opp.isBot &&
                                verifiedAccountsByUid?.[opp.id]
                            );
                            if (requiresVerdict) {
                              setPendingAbandonTarget({ id: opp.id, name: opp.name });
                              return;
                            }
                            onConvertPlayerToBot?.(opp.id);
                          }}
                          onCancel={() => {
                            setConfirmBotId(null);
                            setBotMenuOppId(null);
                          }}
                        />
                      )}
                    </div>

                    {/* Opponent cards: hidden in normal rounds, FACE-UP in blind 1-card round or Vista Fantasma spectator mode */}
                    {!opp.eliminated && oppVisibleHand.length > 0 && (
                      <>
                        <div
                          data-ghost-sorted={isGhostPeekingOpp ? 'true' : undefined}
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
                          {oppVisibleHand.map((card, cIdx) => (
                            <div
                              key={`${match.roundIndex}-${card.id}`}
                              className="animate-card-deal-opp"
                              style={{ animationDelay: `${180 + cIdx * 90}ms` }}
                            >
                              <PirateCard
                                suit={card.suit}
                                rank={card.rank}
                                size="xs"
                                faceDown={!isBlindRound && !(canHumanGhostPeek && ghostViewEnabled)}
                                className={
                                  isGhostPeekingOpp
                                    ? 'opacity-90'
                                    : ''
                                }
                              />
                            </div>
                          ))}
                        </div>
                        <div
                          data-ghost-sorted={isGhostPeekingOpp ? 'true' : undefined}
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
                          {oppVisibleHand.map((card, cIdx) => (
                            <div
                              key={`${match.roundIndex}-${card.id}`}
                              className="animate-card-deal-opp"
                              style={{ animationDelay: `${180 + cIdx * 90}ms` }}
                            >
                              <PirateCard
                                suit={card.suit}
                                rank={card.rank}
                                size="sm"
                                faceDown={!isBlindRound && !(canHumanGhostPeek && ghostViewEnabled)}
                                className={
                                  isGhostPeekingOpp
                                    ? 'opacity-90'
                                    : ''
                                }
                              />
                            </div>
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
            <div
              className={`my-auto py-1 sm:py-4 flex flex-col items-center justify-center gap-1.5 sm:gap-3 relative z-20 ${
                pendingAceCardId ? 'min-h-[126px] sm:min-h-[164px]' : ''
              }`}
            >
              {nudgeBanner && <TurnNudgeBanner banner={nudgeBanner} />}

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
                {match.phase === 'PLAYING' && !pendingAceCardId && (
                  <div className="flex flex-col items-center gap-1.5">
                    <div className="text-xs sm:text-base font-semibold text-[#fdf8ec] drop-shadow-[0_1px_3px_rgba(0,0,0,0.8)]">
                      {centerDragUi.isActive && centerDragUi.promptText ? (
                        <span
                          className={
                            cardDragState.readyToPlay ? 'text-[#f5d078]' : 'text-[#e7c97f]'
                          }
                        >
                          {centerDragUi.promptText}
                        </span>
                      ) : isBidPauseActive ? (
                        `Attendi ${bidPauseSecondsLeft}s · inizierà ${activePlayer?.name}`
                      ) : isAutoLastCardTurn ? (
                        `Giocata automatica di ${activePlayer?.name}...`
                      ) : isActiveHumanSingleAceChoice ? (
                        activePlayer?.id === humanPlayer.id ? (
                          'Scegli il valore dell’Asso di Denari'
                        ) : (
                          `${activePlayer?.name} sta scegliendo l’Asso di Denari...`
                        )
                      ) : canHumanPlayNow ? (
                        'Tocca a te giocare una carta'
                      ) : (
                        `Turno di ${activePlayer?.name}...`
                      )}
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
                  <ShipBellNudgeButton
                    targetPlayerName={activePlayer.name}
                    cooldownSecLeft={nudgeCooldownSecLeft}
                    onRing={handleRingShipBell}
                  />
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
                              ev.kind === 'marraffa'
                                ? 'bg-[#251b0c] border-[#f5d078]/80 text-[#fde68a]'
                                : ev.kind === 'serpente'
                                  ? 'bg-[#0f291c] border-[#34d399]/70 text-[#6ee7b7]'
                                  : 'bg-[#2c1210] border-[#f87171]/70 text-[#fca5a5]'
                            }`}
                          >
                            {ev.kind === 'attonnato'
                              ? '🐟 Attonnato!'
                              : ev.kind === 'piccionato'
                                ? '🐦 Piccionato!'
                                : ev.kind === 'marraffa'
                                  ? '🦅 Marraffa!'
                                  : '🐍 Serpiente!'}{' '}
                            {ev.playerName}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Played Cards on Felt (with directional trick collection & drag drop-zone glow) */}
              <div
                ref={trickCenterRef}
                data-testid="center-trick-zone"
                style={
                  trickCollectVector
                    ? ({
                        '--collect-x': `${trickCollectVector.x}px`,
                        '--collect-y': `${trickCollectVector.y}px`,
                      } as React.CSSProperties)
                    : undefined
                }
                className={`relative min-h-[84px] sm:min-h-[150px] flex flex-wrap items-center justify-center gap-2 sm:gap-4 px-3 sm:px-5 py-1.5 rounded-2xl transition-colors duration-150 ${
                  trickCollectVector ? 'animate-trick-collect-directional' : ''
                } ${
                  centerDragUi.highlightTarget === 'trick_zone'
                    ? cardDragState.readyToPlay
                      ? 'bg-[#d4a74a]/14 ring-1 ring-[#f5d078]/75 shadow-[0_0_24px_rgba(245,208,120,0.24)]'
                      : 'bg-[#d4a74a]/8 ring-1 ring-[#d4a74a]/45'
                    : ''
                }`}
              >
                {match.tableTrick.length === 0 ? (
                  <div
                    className={`w-20 h-20 sm:w-24 sm:h-36 rounded-xl flex items-center justify-center text-center text-[10px] sm:text-[11px] px-2 transition-colors duration-150 ${
                      centerDragUi.highlightTarget === 'empty_slot'
                        ? cardDragState.readyToPlay
                          ? 'border-2 border-solid border-[#f5d078] bg-[#d4a74a]/18 text-[#fef3c7] font-semibold shadow-[0_0_24px_rgba(245,208,120,0.34)]'
                          : 'border border-solid border-[#d4a74a]/70 bg-[#d4a74a]/10 text-[#f5ecd8] shadow-[0_0_16px_rgba(212,167,74,0.2)]'
                        : 'border border-dashed border-white/25 bg-black/15 text-[#fdf8ec]/80'
                    }`}
                  >
                    {match.phase === 'BIDDING'
                      ? 'Fase dichiarazioni'
                      : centerDragUi.highlightTarget === 'empty_slot'
                        ? cardDragState.readyToPlay
                          ? 'Rilascia qui'
                          : 'Trascina qui'
                        : 'Banco pronto'}
                  </div>
                ) : (
                  match.tableTrick.map((play) => {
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
                    const flightOrigin = getCardFlightOrigin(
                      seatRectsCacheRef.current.get(play.playerId),
                      trickCenterRectCacheRef.current,
                      play.playerId === humanPlayer.id,
                      viewportWidth < 640
                    );
                    return (
                      <div
                        key={play.card.id}
                        style={
                          {
                            '--flight-from-x': `${flightOrigin.x}px`,
                            '--flight-from-y': `${flightOrigin.y}px`,
                          } as React.CSSProperties
                        }
                        className={`animate-card-flight flex flex-col items-center gap-1 sm:gap-1.5 ${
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
                              flipOnReveal={isBlindRound}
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
                              flipOnReveal={isBlindRound}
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

              {/* Asso di Denari Choice Panel — anchored inside the colored felt center zone so all declarations stay visible */}
              {pendingAceCardId && (
                <div
                  className="absolute inset-x-0 top-1/2 -translate-y-1/2 z-30 flex items-center justify-center pointer-events-auto"
                  role="dialog"
                  aria-modal="true"
                  data-testid="ace-choice-modal"
                >
                  <div className="w-full max-w-[316px] sm:max-w-[384px] rounded-xl bg-[#19120d] border border-[#d4a74a]/75 shadow-[0_12px_32px_rgba(0,0,0,0.82)] px-3 py-2.5 sm:px-5 sm:py-4 text-center space-y-2 sm:space-y-3">
                    <h3 className="font-display text-sm sm:text-base font-bold text-[#fdf8ec] leading-tight">
                      Asso di Denari — Scelta Strategica
                    </h3>
                    <p className="text-[11px] sm:text-xs text-[#dfd3be] leading-snug">
                      {isBlindRound
                        ? 'Carta scoperta: hai pescato l’Asso di Denari! '
                        : isActiveSingleCardHand
                          ? 'Ultima carta in mano: '
                          : ''}
                      Vuoi che valga come carta più forte o più debole della presa?
                    </p>
                    <div className="grid grid-cols-2 gap-2 sm:gap-2.5 pt-0.5">
                      <button
                        type="button"
                        onClick={() => confirmAceChoice('max')}
                        className={`py-2 sm:py-2.5 px-2.5 sm:px-3.5 rounded-lg bg-[#d4a74a] text-[#140e09] font-semibold text-xs sm:text-sm hover:bg-[#e5b95f] cursor-pointer shadow-md whitespace-nowrap ${
                          aceDraftChoice === 'max' ? 'ring-2 ring-[#fdf8ec]' : ''
                        }`}
                      >
                        Massimo (Prende)
                      </button>
                      <button
                        type="button"
                        onClick={() => confirmAceChoice('min')}
                        className={`py-2 sm:py-2.5 px-2.5 sm:px-3.5 rounded-lg bg-[#271c15] border border-[#d4a74a]/45 text-[#fdf8ec] font-semibold text-xs sm:text-sm hover:bg-[#33241b] cursor-pointer shadow-md whitespace-nowrap ${
                          aceDraftChoice === 'min' ? 'ring-2 ring-[#fdf8ec]' : ''
                        }`}
                      >
                        Minimo (Lascia)
                      </button>
                    </div>
                  </div>
                </div>
              )}

            </div>
          </div>
        </div>

        {/* Bottom Player Dock */}
        <section
          className={getHumanDockClass({
            nudgeBellFlash,
            isMyTurn: isHumanTurnToBid || canHumanPlayNow,
          })}
        >
          {(() => {
            const myBubble = getActiveReaction(humanPlayer.id);
            return myBubble ? <SelfReactionBubble bubble={myBubble} /> : null;
          })()}

          {reactionsOpen && (
            <ReactionsDrawer
              remaining={remainingReactionsThisHand}
              maxPerHand={maxReactionsPerHand}
              onPick={handlePickReaction}
            />
          )}

          {/* Bidding Prompt Bar when it's player's turn to declare */}
          {isHumanTurnToBid && (
            <div className="flex flex-col sm:flex-row sm:flex-wrap sm:items-center sm:justify-between gap-2 sm:gap-3 rounded-xl bg-[#1f1610] border border-[#d4a74a]/35 px-2.5 py-2 sm:px-4 sm:py-3">
              <div>
                <div className="text-xs sm:text-sm font-semibold text-[#fdf8ec]">
                  Quante prese dichiari di fare?
                </div>
                <div className="text-[11px] sm:text-xs text-[#cbbba0]">
                  Scegli un numero esatto da 0 a {cardsCount}.
                </div>
              </div>
              <div
                data-testid="bid-buttons-row"
                className={`flex flex-nowrap items-center w-full sm:w-auto ${
                  cardsCount >= 7 ? 'gap-1' : 'gap-1.5'
                } sm:gap-2`}
              >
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
                      className={`flex-1 min-w-0 max-w-[42px] sm:flex-none sm:max-w-none h-9 sm:w-11 sm:h-11 rounded-lg font-mono-num font-bold text-xs sm:text-sm flex items-center justify-center transition-colors ${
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
                ref={(el) => {
                  if (el) {
                    seatRefs.current.set(humanPlayer.id, el);
                  } else {
                    seatRefs.current.delete(humanPlayer.id);
                  }
                }}
                data-testid="human-player-info-box"
                className={getHumanInfoBoxClass({
                  nudgeBellFlash,
                  isMyTurn: isHumanTurnToBid || canHumanPlayNow,
                  isCreator: !humanPlayer.isBot && creatorUidSet.has(humanPlayer.id),
                })}
              >
                <div className="min-w-0 flex-1 overflow-hidden">
                  <div className="font-semibold text-xs sm:text-sm text-[#fdf8ec] flex items-center gap-1 sm:gap-1.5 min-w-0">
                    {isOnline && <OnlineStatusDot isOnline={isHumanOnline} />}
                    {!humanPlayer.isBot && (
                      <PlayerAvatar
                        avatarId={playerAvatarsByUid?.[humanPlayer.id]}
                        isCreator={creatorUidSet.has(humanPlayer.id)}
                        size="xs"
                      />
                    )}
                    <span
                      className={`min-w-0 truncate sm:max-w-[180px] ${
                        !humanPlayer.isBot && creatorUidSet.has(humanPlayer.id)
                          ? 'text-[#f5d078]'
                          : ''
                      }`}
                    >
                      {humanPlayer.name}
                    </span>
                    {!humanPlayer.isBot &&
                      (creatorUidSet.has(humanPlayer.id) ||
                        playerTitlesByUid?.[humanPlayer.id] ||
                        verifiedAccountsByUid?.[humanPlayer.id]) &&
                      (verifiedAccountsByUid?.[humanPlayer.id] && onOpenPlayerProfile ? (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onOpenPlayerProfile(verifiedAccountsByUid[humanPlayer.id]);
                          }}
                          aria-label="Apri il tuo profilo"
                          className="inline-flex items-center shrink-0 hover:scale-110 transition-transform cursor-pointer"
                        >
                          <PlayerIdentityBadge
                            isCreator={creatorUidSet.has(humanPlayer.id)}
                            hideCreatorEmblem
                            titleCode={playerTitlesByUid?.[humanPlayer.id]}
                            verified={Boolean(verifiedAccountsByUid?.[humanPlayer.id])}
                            size="xs"
                          />
                        </button>
                      ) : (
                        <PlayerIdentityBadge
                          isCreator={creatorUidSet.has(humanPlayer.id)}
                          hideCreatorEmblem
                          titleCode={playerTitlesByUid?.[humanPlayer.id]}
                          verified={Boolean(verifiedAccountsByUid?.[humanPlayer.id])}
                          size="xs"
                        />
                      ))}
                    {isPerpetualLeggeIvanActiveForPlayer(match, humanPlayer.id) && (
                      <PerpetualIvanBadge playerId={humanPlayer.id} />
                    )}
                    {match.players[match.dealerIndex]?.id === humanPlayer.id && (
                      <DealerCompassBadge showLabel />
                    )}
                  </div>
                  {humanPlayer.eliminated && (
                    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 mt-0.5">
                      <span className="text-[11px] text-[#f87171]">Abbandonato sull&apos;isola</span>
                      {canHumanGhostPeek && (
                        <button
                          type="button"
                          data-testid="ghost-view-spectator-toggle"
                          aria-pressed={ghostViewEnabled}
                          title={ghostViewEnabled ? 'Disattiva Vista Fantasma' : 'Attiva Vista Fantasma'}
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
                              Vista Fantasma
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
                      <AnimatedLivesBadge
                        lives={humanPlayer.lives}
                        isIvanOne={isHumanIvanOne}
                        size="dock"
                        title={
                          isHumanIvanOne
                            ? perpetualIvanRevivedIds.get(humanPlayer.id)
                              ? 'Rientrato con Legge Ivan ∞+'
                              : 'Rientrato con Legge Ivan'
                            : undefined
                        }
                      />
                    );
                  })()}
                  <AnimatedTricksDeclaration
                    tricksWon={humanPlayer.tricksWon}
                    declaration={humanPlayer.declaration}
                    variant="dock"
                  />
                  <TurnTimerDisplay
                    turnKey={turnKey}
                    turnTimerSeconds={match.rules.turnTimerSeconds}
                    phase={match.phase}
                    isMyTurn={activePlayerId === humanPlayer.id}
                    isBidPauseActive={isBidPauseActive}
                    isAutoLastCardTurn={isAutoLastCardTurn}
                    isBidSubmitting={isBidSubmitting}
                    isOnline={isOnline}
                    turnDeadlineAt={turnDeadlineAt}
                    serverClockOffsetMs={serverClockOffsetMs}
                    onExpiredTurnKeyChange={setExpiredTurnKey}
                  />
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

              <ReactionsToggleButton
                open={reactionsOpen}
                locked={reactionLockedThisHand}
                remaining={remainingReactionsThisHand}
                maxPerHand={maxReactionsPerHand}
                onToggle={() => setReactionsOpen((v) => !v)}
              />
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

              {/* Mobile fan layout (1 row for <= 5 cards, 2 balanced overlapping curved rows for 6..8 cards) */}
              <div data-testid="mobile-hand" className="flex sm:hidden flex-col items-center justify-center w-full pt-2 pb-1">
                {mobileHandRows.map((row, rowIdx) => {
                  const rowOffset = mobileHandRows
                    .slice(0, rowIdx)
                    .reduce((sum, r) => sum + r.cards.length, 0);
                  const rowHasSelected = row.cards.some((c) => {
                    const interactive = canHumanPlayNow ? legalHumanCards.has(c.id) : canHumanPremoveNow;
                    return interactive && selectedCardId === c.id;
                  });
                  return (
                    <div
                      key={`mobile-row-${rowIdx}`}
                      className={`relative flex items-end justify-center w-full pt-1 ${
                        rowIdx > 0 ? '-mt-9' : ''
                      } ${rowHasSelected ? 'z-30' : rowIdx === 0 ? 'z-10' : 'z-20'}`}
                    >
                      {row.cards.map((card, idx) => {
                        const isInteractive = canHumanPlayNow
                          ? legalHumanCards.has(card.id)
                          : canHumanPremoveNow;
                        const isSelected = isInteractive && selectedCardId === card.id;
                        const isDimmed = canHumanPlayNow && !legalHumanCards.has(card.id);
                        const fan = row.metrics.items[idx] ?? {
                          overlapPx: 0,
                          rotateDeg: 0,
                          archPx: 0,
                        };
                        return (
                          <div
                            key={`${match.roundIndex}-${card.id}`}
                            className="transition-transform duration-150 origin-bottom"
                            style={{
                              marginLeft: idx === 0 ? 0 : `-${fan.overlapPx}px`,
                              transform: isSelected
                                ? 'translateY(-4px) rotate(0deg)'
                                : `rotate(${fan.rotateDeg}deg) translateY(${fan.archPx}px)`,
                              zIndex: isSelected ? 50 : idx + 1,
                            }}
                          >
                            <div
                              className="animate-card-deal"
                              style={
                                {
                                  animationDelay: `${180 + (rowOffset + idx) * 115}ms`,
                                  '--deal-from-x': `${Math.round(((row.cards.length - 1) / 2 - idx) * 26)}px`,
                                  '--deal-from-y': '-120px',
                                  '--deal-from-rot': `${Math.round((idx - (row.cards.length - 1) / 2) * -4)}deg`,
                                } as React.CSSProperties
                              }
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
                                onDragStateChange={handleCardDragStateChange}
                              />
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  );
                })}
              </div>

              {/* Desktop curved fan (2-5 cards) / clean grid (6-8 cards) layout */}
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
                  const fan = desktopFanMetrics[idx] ?? { rotateDeg: 0, archPx: 0, marginLeftPx: 0 };
                  const hasFanTilt = fan.rotateDeg !== 0 || fan.archPx !== 0;
                  return (
                    <div
                      key={`${match.roundIndex}-${card.id}`}
                      className="transition-transform duration-150 origin-bottom hover:z-30"
                      style={{
                        marginLeft: fan.marginLeftPx !== 0 ? `${fan.marginLeftPx}px` : undefined,
                        transform: hasFanTilt
                          ? isSelected
                            ? 'translateY(-4px) rotate(0deg)'
                            : `rotate(${fan.rotateDeg}deg) translateY(${fan.archPx}px)`
                          : undefined,
                        zIndex: isSelected ? 40 : idx + 1,
                      }}
                    >
                      <div
                        className="animate-card-deal"
                        style={
                          {
                            animationDelay: `${180 + idx * 115}ms`,
                            '--deal-from-x': `${Math.round(((displayedHand.length - 1) / 2 - idx) * 44)}px`,
                            '--deal-from-y': '-145px',
                            '--deal-from-rot': `${Math.round((idx - (displayedHand.length - 1) / 2) * -4)}deg`,
                          } as React.CSSProperties
                        }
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
                          onDragStateChange={handleCardDragStateChange}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>

              {displayedHand.length === 0 && !humanLockedPremove && !humanPlayer.eliminated && (
                <div className="text-xs text-[#9e8d73] py-3 sm:py-6">Mano completata</div>
              )}

              {humanPlayer.eliminated &&
                match.phase !== 'GAME_OVER' &&
                selectedCheerTarget && (
                  <div
                    data-testid="eliminated-cheer-bar"
                    className="flex flex-col items-center xl:items-end gap-2 w-full sm:w-auto py-1"
                  >
                    <button
                      type="button"
                      data-testid="cheer-player-btn"
                      disabled={reactionLockedThisHand}
                      onClick={() =>
                        handlePickReaction(
                          CHEER_REACTION_EMOJI,
                          buildCheerReactionText(selectedCheerTarget.name)
                        )
                      }
                      title={
                        reactionLockedThisHand
                          ? `Hai usato tutte le ${maxReactionsPerHand} frasi di questo round`
                          : `Fai il tifo per ${selectedCheerTarget.name} (${remainingReactionsThisHand}/${maxReactionsPerHand} rimaste questo round)`
                      }
                      className={`inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl border text-xs sm:text-sm font-semibold transition-colors max-w-full ${
                        reactionLockedThisHand
                          ? 'bg-[#1a130e] border-white/10 text-[#6d5f4b] cursor-not-allowed'
                          : 'bg-[#d4a74a] border-[#f5d078]/70 text-[#140e09] hover:bg-[#e5b95f] shadow-md cursor-pointer'
                      }`}
                    >
                      <Megaphone className="w-4 h-4 shrink-0" />
                      <span className="truncate">
                        {buildCheerReactionText(selectedCheerTarget.name)}
                      </span>
                    </button>

                    {aliveCheerTargets.length > 1 && (
                      <div
                        role="group"
                        aria-label="Scegli per chi tifare"
                        className="flex flex-wrap items-center justify-center xl:justify-end gap-1.5"
                      >
                        {aliveCheerTargets.map((target) => {
                          const isSelected = target.id === selectedCheerTarget.id;
                          return (
                            <button
                              key={target.id}
                              type="button"
                              aria-pressed={isSelected}
                              onClick={() => setPreferredCheerTargetId(target.id)}
                              className={`px-2.5 py-1 rounded-lg border text-[11px] font-medium transition-colors cursor-pointer max-w-[140px] truncate ${
                                isSelected
                                  ? 'bg-[#2b1e12] border-[#d4a74a] text-[#f5d078]'
                                  : 'bg-[#120d0a] border-white/12 text-[#cbbba0] hover:border-[#d4a74a]/45 hover:text-[#fdf8ec]'
                              }`}
                            >
                              {target.name}
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}
            </div>
          </div>
        </section>
      </main>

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
            className={`fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 animate-modal-backdrop ${
              isPendingAce ? 'bg-black/40 pb-20 sm:pb-4' : 'bg-black/75'
            }`}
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
              className={`w-full rounded-xl border border-[#d4a74a]/65 bg-[#19120d] text-center shadow-2xl animate-modal-panel ${
                isPendingAce
                  ? 'max-w-[316px] sm:max-w-sm p-3.5 sm:p-4 space-y-2.5 sm:space-y-3'
                  : 'max-w-sm p-4 sm:p-5 space-y-3.5'
              }`}
              onClick={(e) => e.stopPropagation()}
            >
              <div className={`flex flex-col items-center ${isPendingAce ? 'gap-1.5 sm:gap-2' : 'gap-2'}`}>
                <h3 className="font-display text-lg sm:text-xl font-bold text-[#fdf8ec] h-7 leading-7 whitespace-nowrap">
                  {isTurnAlreadyMine ? 'Tocca già a te!' : 'Conferma Premove'}
                </h3>
                <PirateCard suit={pendingCard.suit} rank={pendingCard.rank} size={isPendingAce ? 'xs' : 'sm'} className={isPendingAce ? 'sm:scale-110' : ''} />
                <div className={`${isPendingAce ? 'min-h-[2.25rem] sm:h-[3.5rem]' : 'h-[4.75rem]'} flex items-center justify-center px-1`}>
                  <p className="text-xs sm:text-sm leading-relaxed text-[#cbbba0]">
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
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 animate-modal-backdrop"
          role="dialog"
          aria-modal="true"
        >
          <div className="relative w-full max-w-xl rounded-xl animate-modal-panel">
            {(isRoundSummaryBlindBonus || isRoundSummaryIvan) && (
              <TableEventFlashOverlay
                variant={isRoundSummaryBlindBonus ? 'balu' : 'ivan'}
                roundedClass="rounded-xl"
                surface="modal"
              />
            )}
            <div
              className={`relative z-10 max-h-[90dvh] overflow-y-auto rounded-xl bg-[#19120d] border p-4 sm:p-6 space-y-4 ${
                isRoundSummaryBlindBonus
                  ? 'border-[#f87171]/85'
                  : isRoundSummaryIvan
                    ? 'border-[#34d399]/85'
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
                const latestRound = match.history[match.history.length - 1];
                const revived = latestRound.results.filter(
                  (r) => r.revivedByLeggeIvan
                );
                if (latestRound.leggeIvanPerpetualTriggered) {
                  return (
                    <div
                      data-testid="legge-ivan-perpetual-banner"
                      className="relative rounded-lg bg-[#0f2419] border border-[#34d399]/75 px-3.5 py-2.5 text-xs font-semibold text-[#6ee7b7]"
                    >
                      <TableEventFlashOverlay variant="ivan" roundedClass="rounded-lg" surface="banner" />
                      <span className="relative z-20 inline-flex items-center gap-1 align-baseline">
                        <span>Legge Ivan</span>
                        <InfinityPlusMark className="h-[0.68em] w-auto" />
                        <span>:</span>
                      </span>{' '}
                      <span className="relative z-20">
                        {revived[0]?.name ?? 'Ivan'} risorge, la Legge Ivan resta attiva!
                      </span>
                    </div>
                  );
                }
                return (
                  <div className="relative rounded-lg bg-[#0f2419] border border-[#34d399]/75 px-3.5 py-2.5 text-xs text-[#6ee7b7]">
                    <TableEventFlashOverlay variant="ivan" roundedClass="rounded-lg" surface="banner" />
                    <strong className="relative z-20">Legge Ivan attivata:</strong>{' '}
                    <span className="relative z-20">
                      {revived.map((r) => r.name).join(', ')}{' '}
                      {revived.length > 1
                        ? 'tornano in vita con una vita!'
                        : 'torna in vita con una vita!'}
                    </span>
                  </div>
                );
              })()}

              {match.history[match.history.length - 1]?.tiebreakReplayTriggered && (() => {
                const latestRound = match.history[match.history.length - 1];
                const survivors = latestRound.results.filter((r) => r.survivedByTiebreak);
                const signedLives = latestRound.tiebreakSignedLives;
                const signedLabel =
                  typeof signedLives === 'number'
                    ? ` (${signedLives} ${Math.abs(signedLives) === 1 ? 'vita' : 'vite'})`
                    : '';
                return (
                  <div
                    data-testid="tiebreak-replay-banner"
                    className="rounded-lg bg-[#271b0d] border border-[#d4a74a]/55 px-3.5 py-2.5 text-xs text-[#f5d078]"
                  >
                    <strong>Spareggio vite:</strong>{' '}
                    {survivors.map((r) => r.name).join(', ')} pareggiano in testa{signedLabel} e
                    rigiocano con 1 vita!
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
                    className="relative rounded-lg bg-[#3f161a] border border-[#f87171]/75 px-3.5 py-2.5 text-xs text-[#fecaca]"
                  >
                    <TableEventFlashOverlay variant="balu" roundedClass="rounded-lg" surface="banner" />
                    <strong className="relative z-20">Bonus Balù attivato:</strong>{' '}
                    <span className="relative z-20">
                      {winners.map((r) => r.name).join(', ')}{' '}
                      {winners.length > 1
                        ? 'recuperano una vita!'
                        : 'recupera una vita!'}
                    </span>
                  </div>
                );
              })()}

            {(() => {
              const summaryRows = computeRoundSummaryRows(
                match.history[match.history.length - 1]?.results ?? []
              );
              return (
                <div className="space-y-2">
                  {summaryRows.map(({ rank, result: r }) => {
                    const isRowCreator = creatorUidSet.has(r.playerId);
                    const hasRowStatus = Boolean(
                      r.revivedByLeggeIvan ||
                        r.survivedByTiebreak ||
                        r.bonusLifeByBlindWin ||
                        r.eliminatedNow
                    );
                    return (
                      <div
                        key={r.playerId}
                        className={`rounded-lg border px-3 sm:px-4 py-2.5 text-sm grid grid-cols-[minmax(0,1fr)_6.75rem_2.5rem] sm:grid-cols-[minmax(0,1fr)_8rem_3.25rem] gap-x-1.5 sm:gap-x-3 gap-y-1.5 items-center ${
                          isRowCreator
                            ? 'bg-gradient-to-r from-[#22170d] via-[#17100a] to-[#110c09] border-[#e7b952]/65'
                            : 'bg-[#110c09] border-white/10'
                        }`}
                      >
                        <div
                          className={`${
                            hasRowStatus ? 'col-start-1' : 'col-span-3'
                          } flex items-center gap-1.5 min-w-0`}
                        >
                          <span className="font-mono-num font-bold text-[#d4a74a] shrink-0">
                            #{rank}
                          </span>
                          {!match.players.find((p) => p.id === r.playerId)?.isBot && (
                            <PlayerAvatar
                              avatarId={playerAvatarsByUid?.[r.playerId]}
                              isCreator={isRowCreator}
                              size="xs"
                            />
                          )}
                          <span
                            className={`truncate ${
                              isRowCreator
                                ? 'font-semibold text-[#f5d078]'
                                : 'font-medium text-[#fdf8ec]'
                            }`}
                          >
                            {r.name}
                          </span>
                          {(isRowCreator ||
                            playerTitlesByUid?.[r.playerId] ||
                            verifiedAccountsByUid?.[r.playerId]) && (
                            <span className="shrink-0 inline-flex items-center">
                              <PlayerIdentityBadge
                                isCreator={isRowCreator}
                                hideCreatorEmblem
                                titleCode={playerTitlesByUid?.[r.playerId]}
                                verified={Boolean(verifiedAccountsByUid?.[r.playerId])}
                                size="xs"
                              />
                            </span>
                          )}
                          {isPerpetualLeggeIvanActiveForPlayer(match, r.playerId) && (
                            <PerpetualIvanBadge playerId={r.playerId} compact />
                          )}
                        </div>
                        {hasRowStatus && (
                          <div
                            data-testid={`round-summary-status-${r.playerId}`}
                            className="col-start-2 flex items-center justify-center text-center min-w-0 leading-none"
                          >
                            {r.revivedByLeggeIvan && (
                              <span
                                data-testid={`legge-ivan-label-${r.playerId}`}
                                className="text-[11px] sm:text-xs font-medium text-[#34d399] whitespace-nowrap inline-flex items-center gap-1"
                              >
                                {match.history[match.history.length - 1]?.leggeIvanPerpetualTriggered ? (
                                  <>
                                    <span>Legge Ivan</span>
                                    <InfinityPlusMark className="h-[0.66em] w-auto" />
                                  </>
                                ) : (
                                  'Legge Ivan'
                                )}
                              </span>
                            )}
                            {r.survivedByTiebreak && (
                              <span className="text-[11px] sm:text-xs font-medium text-[#f5d078] whitespace-nowrap">
                                Spareggio
                              </span>
                            )}
                            {r.bonusLifeByBlindWin && (
                              <span className="text-[11px] sm:text-xs font-medium text-[#f87171] whitespace-nowrap">
                                Bonus Balù · +1 ♥
                              </span>
                            )}
                            {r.eliminatedNow && (
                              <span className="text-[11px] sm:text-xs font-medium text-[#f87171] whitespace-nowrap">
                                Affondato
                              </span>
                            )}
                          </div>
                        )}
                        <span className="col-start-1 pl-6 font-mono-num text-xs text-[#cbbba0] whitespace-nowrap">
                          Prese {r.won}/{r.declared}
                        </span>
                        <span
                          className={`col-start-2 text-center font-mono-num text-xs whitespace-nowrap ${
                            r.livesDelta > 0 || r.bonusLifeByBlindWin
                              ? 'text-[#f87171] font-semibold'
                              : r.livesDelta < 0
                                ? 'text-[#f87171]'
                                : 'text-[#a6957a]'
                          }`}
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
                          className={`col-start-3 text-right font-mono-num text-xs whitespace-nowrap ${
                            r.bonusLifeByBlindWin
                              ? 'text-[#f87171] font-semibold'
                              : r.eliminatedNow &&
                                  typeof r.signedLivesAfter === 'number' &&
                                  r.signedLivesAfter < 0
                                ? 'text-[#f87171]'
                                : r.livesAfter === 1 && ivanPlayerIds.has(r.playerId)
                                  ? 'text-[#6ee7b7]'
                                  : 'text-[#f5d078]'
                          }`}
                        >
                          {r.eliminatedNow &&
                          typeof r.signedLivesAfter === 'number' &&
                          r.signedLivesAfter < 0
                            ? r.signedLivesAfter
                            : r.livesAfter}{' '}
                          ♥
                        </span>
                      </div>
                    );
                  })}
                </div>
              );
            })()}

            {!isOnline &&
              roundDecisionsRef.current.roundIndex === match.roundIndex &&
              (Boolean(roundDecisionsRef.current.declaration) ||
                roundDecisionsRef.current.plays.length > 0) && (
                <MaestroAnalysisPanel
                  testIdPrefix="bisca-maestro-analysis"
                  open={maestroAnalysisOpen}
                  review={maestroReview}
                  onToggle={() => {
                    if (maestroAnalysisOpen) {
                      setMaestroAnalysisOpen(false);
                      return;
                    }
                    const rec = roundDecisionsRef.current;
                    if (!maestroReview || maestroReview.handNumber !== rec.roundNumber) {
                      setMaestroReview(analyzeBiscaRoundWithMaestro(rec));
                    }
                    setMaestroAnalysisOpen(true);
                  }}
                />
              )}

            {!isOnline || isHost ? (
              <div className="space-y-2">
                {canSimulateBotsOnlyToEnd && (
                  <p className="text-[11px] sm:text-xs text-[#cbbba0] text-center">
                    Restano in vita solo bot: puoi simulare subito il finale.
                  </p>
                )}
                <div
                  className={
                    canSimulateBotsOnlyToEnd ? 'flex flex-col sm:grid sm:grid-cols-2 gap-2.5' : ''
                  }
                >
                  <button
                    type="button"
                    disabled={isSimulatingToEnd || isIvanOverlayBlocking}
                    onClick={() => {
                      if (isIvanOverlayBlocking) return;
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
                    className="w-full py-3 px-3 rounded-lg bg-[#d4a74a] text-[#140e09] font-semibold text-sm hover:bg-[#e5b95f] disabled:opacity-60 disabled:cursor-not-allowed cursor-pointer touch-manipulation"
                  >
                    Prossimo Round
                  </button>
                  {canSimulateBotsOnlyToEnd && (
                    <button
                      type="button"
                      data-testid="simulate-to-end-btn"
                      disabled={isSimulatingToEnd || isIvanOverlayBlocking}
                      onClick={handleSimulateBotsToEnd}
                      className="w-full py-3 px-3 rounded-lg border border-[#d4a74a]/60 bg-[#251a10] text-[#f5d078] font-semibold text-sm hover:bg-[#332315] hover:border-[#f5d078] disabled:opacity-60 disabled:cursor-not-allowed cursor-pointer touch-manipulation inline-flex items-center justify-center gap-1.5 min-w-0"
                    >
                      <FastForward className="w-4 h-4 shrink-0" />
                      <span className="truncate">
                        {isSimulatingToEnd ? 'Simulazione...' : 'Simula fino alla fine'}
                      </span>
                    </button>
                  )}
                </div>
              </div>
            ) : (
              <div className="w-full rounded-lg border border-[#d4a74a]/30 bg-[#110c09] py-3 px-4 text-center text-xs text-[#e7c97f]">
                {canSimulateBotsOnlyToEnd
                  ? 'Restano solo bot in gara: in attesa del capitano...'
                  : 'In attesa che il capitano avvii il prossimo round...'}
              </div>
            )}
            </div>
          </div>
        </div>
      )}

      {/* Game Over Modal with Final Crew Standings & Pirate Titles */}
      {match.phase === 'GAME_OVER' && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 animate-modal-backdrop"
          role="dialog"
          aria-modal="true"
        >
          <div className="relative z-50 w-full max-w-xl max-h-[90dvh] overflow-y-auto rounded-xl bg-[#19120d] border border-[#d4a74a]/50 p-5 sm:p-6 text-center space-y-4 animate-modal-panel">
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
                {match.winnerIds.length > 1 ? 'Vincitori:' : 'Vincitore:'}{' '}
                <strong className="text-[#f5d078]">
                  {match.players
                    .filter((p) => match.winnerIds.includes(p.id))
                    .map((p) => p.name)
                    .join(', ')}
                </strong>
              </p>
            </div>

            <OnlineRematchControls
              isOnline={isOnline}
              isHost={isHost}
              humanId={humanPlayer.id}
              hostUid={hostUid}
              players={match.players}
              offlineUids={offlineUids}
              rematchReadyUids={rematchReadyUids}
              onToggleRematchReady={onToggleRematchReady}
              onRestartMatch={onRestartMatch}
              onLeave={onLeave}
              onOpenMatchReview={
                !isOnline && savedReviewMatchId && onOpenMatchReview
                  ? () => onOpenMatchReview(savedReviewMatchId)
                  : undefined
              }
              savedForLaterReview={isOnline && Boolean(savedReviewMatchId)}
            />

            {/* Standings & Pirate Badges */}
            <div className="text-left space-y-2">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-[#d4a74a]">
                  <Award className="w-3.5 h-3.5" />
                  Classifica
                </div>
                {isOnline && isRankedMatch && (
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-[#e7c97f]/85">
                    Classificata · ELO
                  </span>
                )}
              </div>
              <div className="space-y-1.5">
                {standings.map((s, sIdx) => {
                  const isStandingCreator = !s.isBot && creatorUidSet.has(s.playerId);
                  return (
                  <div
                    key={s.playerId}
                    className={`rounded-xl border px-3 py-2.5 text-xs ${
                      isStandingCreator
                        ? 'bg-gradient-to-r from-[#24190d] via-[#1b130a] to-[#110c09] border-[#e7b952]/70 shadow-[0_0_14px_rgba(212,167,74,0.12)]'
                        : s.isWinner
                          ? 'bg-[#1c1a0f] border-[#d4a74a]/50'
                          : 'bg-[#110c09] border-white/10'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2.5">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="font-mono-num font-bold text-[#d4a74a]">#{s.rank}</span>
                        {!s.isBot && (
                          <PlayerAvatar
                            avatarId={playerAvatarsByUid?.[s.playerId]}
                            isCreator={isStandingCreator}
                            size="xs"
                          />
                        )}
                        <span
                          className={`font-semibold truncate ${
                            isStandingCreator ? 'text-[#f5d078]' : 'text-[#fdf8ec]'
                          }`}
                        >
                          {s.name}
                        </span>
                        {!s.isBot &&
                          (isStandingCreator ||
                            playerTitlesByUid?.[s.playerId] ||
                            verifiedAccountsByUid?.[s.playerId]) &&
                          (verifiedAccountsByUid?.[s.playerId] && onOpenPlayerProfile ? (
                            <button
                              type="button"
                              onClick={() => onOpenPlayerProfile(verifiedAccountsByUid[s.playerId])}
                              aria-label={`Apri profilo di ${s.name}`}
                              className="inline-flex items-center shrink-0 hover:scale-110 transition-transform cursor-pointer"
                            >
                              <PlayerIdentityBadge
                                isCreator={isStandingCreator}
                                hideCreatorEmblem
                                titleCode={playerTitlesByUid?.[s.playerId]}
                                verified={Boolean(verifiedAccountsByUid?.[s.playerId])}
                                size="xs"
                              />
                            </button>
                          ) : (
                            <PlayerIdentityBadge
                              isCreator={isStandingCreator}
                              hideCreatorEmblem
                              titleCode={playerTitlesByUid?.[s.playerId]}
                              verified={Boolean(verifiedAccountsByUid?.[s.playerId])}
                              size="xs"
                            />
                          ))}
                        {s.isBot && (
                          <span className="text-[10px] text-[#9e8d73]">Bot</span>
                        )}
                      </div>
                      {(() => {
                        const formattedElo =
                          isOnline && isRankedMatch
                            ? formatMatchEloDelta(matchEloUpdates?.[s.playerId])
                            : null;
                        if (!formattedElo) {
                          return null;
                        }
                        const eloPlaqueStyles =
                          formattedElo.tone === 'positive'
                            ? {
                                frame:
                                  'bg-gradient-to-b from-[#132920] to-[#0a1712] border-[#34d399]/35 shadow-[inset_0_1px_0_rgba(110,231,183,0.18)]',
                                icon: 'text-[#34d399]',
                                value: 'text-[#6ee7b7]',
                                Icon: TrendingUp,
                              }
                            : formattedElo.tone === 'negative'
                              ? {
                                  frame:
                                    'bg-gradient-to-b from-[#231919] to-[#150f0f] border-[#9c6966]/35 shadow-[inset_0_1px_0_rgba(216,162,158,0.12)]',
                                  icon: 'text-[#bd827e]',
                                  value: 'text-[#d8a5a1]',
                                  Icon: TrendingDown,
                                }
                              : {
                                  frame:
                                    'bg-gradient-to-b from-[#221c15] to-[#15110c] border-[#d4a74a]/30 shadow-[inset_0_1px_0_rgba(245,208,120,0.12)]',
                                  icon: 'text-[#cbbba0]',
                                  value: 'text-[#e7dac2]',
                                  Icon: Minus,
                                };
                        const EloIcon = eloPlaqueStyles.Icon;
                        return (
                          <span
                            aria-label={formattedElo.ariaLabel}
                            data-testid={`final-elo-delta-${s.playerId}`}
                            className={`inline-flex items-center justify-center gap-1 min-w-[3.45rem] sm:min-w-[3.8rem] rounded-md border px-2 py-[3px] font-mono-num tabular-nums shrink-0 ${eloPlaqueStyles.frame}`}
                          >
                            <EloIcon
                              className={`w-3 h-3 stroke-[2.3] shrink-0 ${eloPlaqueStyles.icon}`}
                              aria-hidden="true"
                            />
                            <span
                              className={`text-xs sm:text-[13px] font-bold leading-none tracking-tight ${eloPlaqueStyles.value}`}
                            >
                              {formattedElo.deltaText}
                            </span>
                          </span>
                        );
                      })()}
                    </div>
                    {s.awards.length > 0 && (
                      <div className="flex flex-wrap gap-1.5 mt-1.5">
                        {s.awards.map((award, aIdx) => {
                          const countSuffix = getFinalStandingsAwardSuffix(award);
                          return (
                            <StandingsBadgeButton
                              key={award.id}
                              playerId={s.playerId}
                              award={award}
                              definitions={PIRATE_AWARD_DEFINITIONS}
                              countSuffix={countSuffix}
                              animationDelayMs={140 + sIdx * 95 + aIdx * 75}
                              activePopover={activeAwardPopover}
                              onTogglePopover={setActiveAwardPopover}
                            />
                          );
                        })}
                      </div>
                    )}
                  </div>
                  );
                })}
              </div>
            </div>

            <StandingsAwardPopover
              active={activeAwardPopover}
              onClose={() => setActiveAwardPopover(null)}
            />
          </div>
        </div>
      )}

      <ConfirmLeaveModal
        isOpen={confirmLeaveOpen}
        isOnline={isOnline}
        isHost={isHost}
        soloAbandonPenaltyWarning={soloAbandonStatus.isPenalizable}
        soloAbandonEloLoss={soloAbandonEloLoss}
        soloAbandonReason={soloAbandonStatus.reason}
        onCancel={() => setConfirmLeaveOpen(false)}
        onConfirm={() => {
          setConfirmLeaveOpen(false);
          onLeave();
        }}
      />

      <AbandonVerdictModal
        playerName={pendingAbandonTarget?.name ?? null}
        onSelectVerdict={(verdict) => {
          const target = pendingAbandonTarget;
          setPendingAbandonTarget(null);
          if (target) {
            onConvertPlayerToBot?.(target.id, verdict);
          }
        }}
      />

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

      {isIvanOverlayBlocking && ivanOverlayKey && (
        <LeggeIvanPeekOverlay
          key={ivanOverlayKey}
          overlayKey={ivanOverlayKey}
          onComplete={(completedKey) => setCompletedIvanOverlayKey(completedKey)}
        />
      )}

      <EloMilestoneModal
        isOpen={Boolean(activeMilestone)}
        newElo={activeMilestone?.newElo ?? INITIAL_ELO}
        reachedMilestoneElo={activeMilestone?.reachedMilestoneElo ?? null}
        unlockedTitleCode={activeMilestone?.unlockedTitleCode ?? null}
        onClose={() => setActiveMilestone(null)}
      />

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
          verifiedAccountsByUid={verifiedAccountsByUid}
          creatorUids={creatorUids}
          playerTitlesByUid={playerTitlesByUid}
          playerAvatarsByUid={playerAvatarsByUid}
          onOpenPlayerProfile={onOpenPlayerProfile}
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

export const BiscaTable = GameTable;
export default BiscaTable;
