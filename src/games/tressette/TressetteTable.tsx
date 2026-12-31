import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpDown,
  Award,
  Eye,
  Lock,
  Minus,
  Sparkles,
  TrendingDown,
  TrendingUp,
} from 'lucide-react';
import { buildCardDef, LEGGE_IVAN_PIRATE_SPRITE, SUIT_LABELS } from '../../data/deck';
import { PirateCard } from '../../components/PirateCard';
import { InfinityPlusMark } from '../../components/InfinityPlusMark';
import { LeggeIvanPeekOverlay } from '../../components/LeggeIvanPeekOverlay';
import { SuitEmblem } from '../../components/SuitArtwork';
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
import { evaluateTressetteSoloAbandonStatus } from '../../utils/soloAbandonPenalty';
import {
  AbandonVerdictModal,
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
  analyzeTressetteHandWithMaestro,
  type TressetteHandDecisionsRecord,
} from './tressetteMaestroAnalysis';
import type { MaestroHandReviewSummary } from '../maestroAnalysis';
import {
  computeTrickCollectionVector,
  getCardFlightOrigin,
  getCenterTrickDragUiState,
  getCounterClockwiseOpponentLayout,
  getLeggeIvanOverlayKey,
  TRESSETTE_QUICK_REACTIONS,
  triggerMobileVibration,
  type BoxRectLike,
  type Point2D,
} from '../../utils/handHelpers';
import {
  resolveOnlinePlayerStatus,
  type RoomBotReaction,
  type RoomReaction,
  type RoomTurnNudgePayload,
} from '../../services/roomService';
import { useTablePreferences } from '../../hooks/useTablePreferences';
import { useTurnAlert } from '../../hooks/useTurnAlert';
import { useShipBellNudge } from '../../hooks/useShipBellNudge';
import { useTableReactions } from '../../hooks/useTableReactions';
import { useMatchReviewRecorder } from '../../hooks/useMatchReviewRecorder';
import type { RecordedMatchForReview } from '../matchReview';
import {
  advanceAfterTressetteTrick,
  clearTressettePremove,
  computeTressetteStandings,
  getExecutableTressettePremove,
  getLegalCardsForTressettePlay,
  getTressetteFinalStandingsAwardSuffix,
  getTressetteHandReactionKey,
  getTressetteIntegerPoints,
  isAssoDiBastoni,
  isPerpetualLeggeIvanActiveForTressettePlayer,
  playTressetteCard,
  resolveTressetteTrickWinner,
  startNextTressetteHand,
  TRESSETTE_AWARD_DEFINITIONS,
  type TressetteMatchState,
  type TressettePlayedCard,
  type TressettePremove,
} from './tressetteEngine';
import { chooseTressetteBotPlay } from './tressetteAi';
import {
  chooseTressetteAnytimeBeersBotReaction,
  chooseTressetteImpatientBotReaction,
  collectTressetteAutoBussoReactions,
  evaluateTressetteBotHandSummaryReaction,
  evaluateTressetteBotTrickReaction,
} from './tressetteBotReactions';
import { TressetteHistoryDrawer } from './TressetteHistoryDrawer';
import {
  buildTressetteMobileHandRows,
  computeTressetteHandSummaryRows,
  getNextTressetteSortMode,
  getTressetteDesktopHandLayout,
  getTressetteOpponentDesktopOverlapClass,
  getTressetteOpponentMobileOverlapClass,
  getTressettePlayConstraintHint,
  getTressetteScoreTextClass,
  getTressetteScoreTone,
  getTressetteTrickTimings,
  resolveTressettePremoveConfirmationTransition,
  resolveTressetteTableKeyAction,
  sortTressetteDisplayHand,
  type TressetteHandSortMode,
} from './tressetteUiHelpers';

export interface OnlineTressetteActions {
  playCard: (cardId: string, roundIndex: number, turnIndex: number) => boolean;
  setPremove: (cardId: string, roundIndex: number) => boolean;
  clearPremove: (roundIndex: number) => boolean;
  nextRound: (roundIndex: number) => boolean;
}

export interface TressetteTableProps {
  match: TressetteMatchState;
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
  onlineActions?: OnlineTressetteActions;
  onMatchTransition: (
    updater: (current: TressetteMatchState) => TressetteMatchState | null
  ) => Promise<boolean> | boolean | void;
  onRestartMatch: () => void;
  onOpenRules: () => void;
  onLeave: () => void;
  onOpenMatchReview?: (record: RecordedMatchForReview) => void;
  onRegisterBackHandler?: (handler: (() => TableBackResult) | null) => void;
}

export const TressetteTable: React.FC<TressetteTableProps> = ({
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
  const [completedIvanOverlayKey, setCompletedIvanOverlayKey] = useState<string | null>(null);
  const preloadedIvanSpriteRef = useRef<HTMLImageElement | null>(null);
  useEffect(() => {
    if (typeof Image === 'undefined') return;
    const ivanImg = new Image();
    ivanImg.src = LEGGE_IVAN_PIRATE_SPRITE;
    void ivanImg.decode?.().catch(() => {});
    preloadedIvanSpriteRef.current = ivanImg;
  }, []);
  useEffect(() => {
    if (match.history.length === 0) {
      setCompletedIvanOverlayKey(null);
    }
  }, [match.history.length]);
  const [activeMilestone, setActiveMilestone] = useState<{
    newElo: number;
    reachedMilestoneElo: number | null;
    unlockedTitleCode: PirateTitleCode | null;
  } | null>(null);
  const shownMilestoneKeyRef = useRef<string | null>(null);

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

  const timeoutInFlightTurnKeyRef = useRef<string | null>(null);
  const [pendingPremoveCardId, setPendingPremoveCardId] = useState<string | null>(null);
  const pendingPremoveCardIdRef = useRef<string | null>(pendingPremoveCardId);
  pendingPremoveCardIdRef.current = pendingPremoveCardId;
  const premoveModalOpenedAtRef = useRef(0);
  const [optimisticPremove, setOptimisticPremove] = useState<{
    opId: number;
    roundIndex: number;
    action: 'set' | 'clear';
    premove: TressettePremove | null;
  } | null>(null);
  const premoveOpSeqRef = useRef(0);
  const cancelingPremoveRef = useRef(false);
  const [driverRetryTick, setDriverRetryTick] = useState(0);
  const [beersCycleTick, setBeersCycleTick] = useState(0);
  const [selectedCardId, setSelectedCardId] = useState<string | null>(null);
  const [sortMode, setSortMode] = useState<TressetteHandSortMode>('deal');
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
    return evaluateTressetteSoloAbandonStatus(match, humanId);
  }, [isOnline, isRankedMatch, isHost, match, humanId]);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [lastCompletedTrick, setLastCompletedTrick] = useState<{
    cards: TressettePlayedCard[];
    winnerId: string | null;
    winnerName: string;
    roundIndex: number;
  } | null>(null);
  const [showLastTrick, setShowLastTrick] = useState(false);
  const [trickCollecting, setTrickCollecting] = useState(false);
  const playedSummarySoundHandRef = useRef<number | null>(null);
  const initializedFreshMatchRef = useRef<boolean>(false);
  const lastBotImpatientTurnKeyRef = useRef<string>('');
  const lastBotTrickReactionKeyRef = useRef<string>('');
  const lastBotSummaryReactionHandRef = useRef<number | null>(null);
  const lastManualRoundByBotRef = useRef<Record<string, number>>({});
  const prevBussoRoundRef = useRef<number | null>(null);
  const spokenBussoKeysRef = useRef<Set<string>>(new Set());
  const lastShuffledHandKeyRef = useRef<string>('');
  const pendingBotTimersRef = useRef<Set<ReturnType<typeof setTimeout>>>(new Set());
  const unmountedRef = useRef<boolean>(false);
  const latestPlayersRef = useRef(match.players);
  latestPlayersRef.current = match.players;
  const prevMatchRef = useRef<TressetteMatchState>(match);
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

  const turnKey = `${match.roundIndex}-${match.trickIndex}-${match.phase}-${match.turnIndex}-${match.tableTrick.length}`;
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

  const isActiveSingleCardHand =
    match.phase === 'PLAYING' && Boolean(activePlayer) && activePlayer.hand.length === 1;
  const isAutoLastCardTurn = isActiveSingleCardHand;

  const serverHumanPremove = useMemo(
    () => (match.premoves ?? []).find((pm) => pm.playerId === humanPlayer.id) ?? null,
    [match.premoves, humanPlayer.id]
  );
  const serverHumanPremoveRef = useRef(serverHumanPremove);
  serverHumanPremoveRef.current = serverHumanPremove;

  const humanLockedPremove = useMemo(() => {
    if (
      humanPlayer.hand.length <= 1 ||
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
  }, [humanPlayer.hand, match.phase, match.roundIndex, optimisticPremove, serverHumanPremove]);

  const canHumanPlayNow =
    !isMissingOnlineSeat &&
    match.phase === 'PLAYING' &&
    activePlayer?.id === humanPlayer.id &&
    !isActiveSingleCardHand;

  const canHumanPremoveNow =
    !isMissingOnlineSeat &&
    (match.phase === 'PLAYING' || match.phase === 'TRICK_COMPLETE') &&
    (match.phase === 'TRICK_COMPLETE' || activePlayer?.id !== humanPlayer.id) &&
    humanPlayer.hand.length > 1 &&
    !humanLockedPremove;

  const legalHumanCards = useMemo(() => {
    if (!canHumanPlayNow) {
      return new Set<string>();
    }
    return new Set(
      getLegalCardsForTressettePlay({
        hand: humanPlayer.hand,
        tableTrick: match.tableTrick,
        trickIndex: match.trickIndex,
      }).map((c) => c.id)
    );
  }, [canHumanPlayNow, humanPlayer.hand, match.tableTrick, match.trickIndex]);

  // On Trick 1 while waiting for turn, Bastoni cards are never legal if the player holds any other suit.
  const isBastoniBlockedForPremove = useMemo(() => {
    if (!canHumanPremoveNow || match.trickIndex !== 0) return false;
    return (
      humanPlayer.hand.some((c) => c.suit === 'bastoni') &&
      humanPlayer.hand.some((c) => c.suit !== 'bastoni')
    );
  }, [canHumanPremoveNow, match.trickIndex, humanPlayer.hand]);

  const playConstraintHint = useMemo(() => {
    if (!canHumanPlayNow) return null;
    return getTressettePlayConstraintHint({
      hand: humanPlayer.hand,
      tableTrick: match.tableTrick,
      trickIndex: match.trickIndex,
    });
  }, [canHumanPlayNow, humanPlayer.hand, match.tableTrick, match.trickIndex]);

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

  const currentTrickKey = `${match.roundIndex}-${match.trickIndex}`;
  const currentReactionHandKey = getTressetteHandReactionKey(match);

  const isWaitingOtherHumanOnline = Boolean(
    isOnline &&
      onNudgeTurn &&
      match.phase === 'PLAYING' &&
      activePlayer &&
      !activePlayer.isBot &&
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
    isMyTurn: canHumanPlayNow,
    vibrationEnabled,
  });

  const resolvedTrickWinnerId = useMemo(() => {
    if (match.lastTrickWinnerId) return match.lastTrickWinnerId;
    if (match.phase === 'TRICK_COMPLETE' && match.tableTrick.length > 0) {
      return resolveTressetteTrickWinner(match.tableTrick).playerId;
    }
    return null;
  }, [match.lastTrickWinnerId, match.phase, match.tableTrick]);

  const resolvedTrickMessage = useMemo(() => {
    if (match.lastTrickMessage) return match.lastTrickMessage;
    if (match.phase === 'TRICK_COMPLETE' && resolvedTrickWinnerId) {
      const winner = match.players.find((p) => p.id === resolvedTrickWinnerId);
      return winner ? `Prende ${winner.name}!` : null;
    }
    return null;
  }, [match.lastTrickMessage, match.phase, resolvedTrickWinnerId, match.players]);

  const isFinalTrickOfHand =
    match.phase === 'TRICK_COMPLETE' && match.players.every((p) => p.hand.length === 0);

  const assoTrickPlay =
    match.phase === 'TRICK_COMPLETE'
      ? match.tableTrick.find((t) => isAssoDiBastoni(t.card)) ?? null
      : null;
  const steccoVictimId = assoTrickPlay ? resolvedTrickWinnerId : null;

  const trickTimings = useMemo(
    () => getTressetteTrickTimings(match.tableTrick, isFinalTrickOfHand),
    [match.tableTrick, isFinalTrickOfHand]
  );

  const trickEvents = useMemo(() => {
    if (match.phase !== 'TRICK_COMPLETE') return [];
    const curHandNum = match.roundIndex + 1;
    const playerNameById = new Map(match.players.map((p) => [p.id, p.name]));
    return (match.awardEvents ?? [])
      .filter(
        (ev) =>
          ev.roundNumber === curHandNum &&
          ev.trickIndex === match.trickIndex &&
          (ev.kind === 'bastonato' || ev.kind === 'serpiente')
      )
      .map((ev) => ({
        kind: ev.kind as 'bastonato' | 'serpiente',
        playerName: playerNameById.get(ev.playerId) ?? 'Pirata',
      }));
  }, [match.phase, match.roundIndex, match.trickIndex, match.awardEvents, match.players]);

  // Capture player's own decisions for post-match Game Log (online ranked) / ephemeral offline review
  const { savedToGameLog, completedMatchRecord } = useMatchReviewRecorder({
    gameType: 'tressette_perdere',
    match,
    humanId: humanPlayer.id,
    humanName: humanPlayer.name,
    isOnline,
    isRankedMatch,
  });

  const handDecisionsRef = useRef<TressetteHandDecisionsRecord>({
    roundIndex: -1,
    handNumber: 0,
    humanId: humanPlayer.id,
    plays: [],
  });
  const [maestroAnalysisOpen, setMaestroAnalysisOpen] = useState(false);
  const [maestroReview, setMaestroReview] = useState<MaestroHandReviewSummary | null>(null);

  useEffect(() => {
    setMaestroAnalysisOpen(false);
    setMaestroReview(null);
  }, [match.phase, match.roundIndex]);

  const recordOfflineHumanPlay = useCallback(
    (stateBefore: TressetteMatchState, actorId: string, cardId: string) => {
      if (isOnline || actorId !== humanPlayer.id) return;
      const actor = stateBefore.players.find((p) => p.id === actorId);
      const chosenCard = actor?.hand.find((c) => c.id === cardId);
      if (!actor || !chosenCard) return;
      const legalCount = getLegalCardsForTressettePlay({
        hand: actor.hand,
        tableTrick: stateBefore.tableTrick,
        trickIndex: stateBefore.trickIndex,
      }).length;
      if (legalCount <= 1) return;
      if (handDecisionsRef.current.roundIndex !== stateBefore.roundIndex) {
        handDecisionsRef.current = {
          roundIndex: stateBefore.roundIndex,
          handNumber: stateBefore.roundIndex + 1,
          humanId: actorId,
          plays: [],
        };
      }
      const trickNumber = stateBefore.trickIndex + 1;
      if (handDecisionsRef.current.plays.some((p) => p.trickNumber === trickNumber)) return;
      handDecisionsRef.current.plays.push({
        trickNumber,
        stateBefore: structuredClone(stateBefore),
        chosenCard,
      });
    },
    [isOnline, humanPlayer.id]
  );

  // Reset match-scoped trackers when a fresh match starts
  const isAtFreshMatchStart =
    match.history.length === 0 &&
    match.roundIndex === 0 &&
    match.trickIndex === 0 &&
    match.tableTrick.length === 0 &&
    match.phase === 'PLAYING';

  useEffect(() => {
    if (isAtFreshMatchStart) {
      if (!initializedFreshMatchRef.current) {
        initializedFreshMatchRef.current = true;
        lastBotImpatientTurnKeyRef.current = '';
        lastBotTrickReactionKeyRef.current = '';
        lastBotSummaryReactionHandRef.current = null;
        lastManualRoundByBotRef.current = {};
        prevBussoRoundRef.current = null;
        spokenBussoKeysRef.current.clear();
        lastShuffledHandKeyRef.current = '';
        playedSummarySoundHandRef.current = null;
        resetReactionsState();
        resetNudgeState();
      }
    } else {
      initializedFreshMatchRef.current = false;
    }
  }, [isAtFreshMatchStart, resetReactionsState, resetNudgeState]);

  // Trigger SFX on incoming online server match deltas
  useEffect(() => {
    const prev = prevMatchRef.current;
    prevMatchRef.current = match;
    if (prev === match || !isOnline) return;

    if (
      prev.phase === 'TRICK_COMPLETE' &&
      (match.phase === 'ROUND_SUMMARY' || match.phase === 'GAME_OVER')
    ) {
      const latestEntry = match.history[match.history.length - 1];
      const humanEntry = latestEntry?.results.find((r) => r.playerId === humanPlayer.id);
      if (match.phase === 'GAME_OVER' && latestEntry?.cappottoPlayerId) {
        soundFx.playCappottoFanfare();
      } else if (humanEntry && humanEntry.pointsDelta >= 11 && match.phase === 'GAME_OVER') {
        soundFx.playLifeLost();
      } else if (match.phase !== 'ROUND_SUMMARY') {
        soundFx.playTrickWin();
      }
    } else if (prev.phase === 'PLAYING' && match.phase === 'TRICK_COMPLETE') {
      const hasAsso = match.tableTrick.some((t) => isAssoDiBastoni(t.card));
      if (hasAsso) {
        soundFx.playSteccoImpact();
        if (match.lastTrickWinnerId === humanPlayer.id && vibrationEnabled) {
          triggerMobileVibration([45, 35, 65]);
        }
      } else {
        soundFx.playTrickWin();
      }
    } else if (
      prev.roundIndex === match.roundIndex &&
      match.tableTrick.length > prev.tableTrick.length
    ) {
      const lastPlayed = match.tableTrick[match.tableTrick.length - 1];
      if (lastPlayed && lastPlayed.playerId !== humanPlayer.id) {
        soundFx.playCardSnap();
      }
    }
  }, [match, isOnline, humanPlayer.id]);

  // Periodic clock ONLY when actually needed (reaction bubbles or online bell eligibility/cooldown)
  useEffect(() => {
    if (!hasVisibleBubbles && !isWaitingOtherHumanOnline) return;
    const tickMs = hasVisibleBubbles ? 500 : 1000;
    const interval = setInterval(() => {
      const now = Date.now();
      if (isWaitingOtherHumanOnline) {
        setNowMs(now);
      }
      if (hasVisibleBubbles) {
        pruneExpiredBubbles(now);
      }
    }, tickMs);
    return () => clearInterval(interval);
  }, [hasVisibleBubbles, isWaitingOtherHumanOnline, pruneExpiredBubbles]);

  // Play celebration chime + haptic on Cappotto, Legge Ivan, or heavy Sciacquone in ROUND_SUMMARY
  useEffect(() => {
    if (match.phase !== 'ROUND_SUMMARY') return;
    const latest = match.history[match.history.length - 1];
    if (!latest || playedSummarySoundHandRef.current === latest.handNumber) return;
    const lastWinnerRow = latest.results.find((r) => r.wonLastTrick);
    const sciacquoneExtra = lastWinnerRow
      ? Math.max(0, latest.sciacquonePoints - lastWinnerRow.rawCardPoints)
      : 0;
    const isHeavySciac = !latest.cappottoPlayerId && sciacquoneExtra >= 4;

    if (latest.leggeIvanTriggered) {
      playedSummarySoundHandRef.current = latest.handNumber;
      soundFx.playLeggeIvan();
      if (vibrationEnabled) {
        triggerMobileVibration([55, 45, 90]);
      }
    } else if (latest.cappottoPlayerId) {
      playedSummarySoundHandRef.current = latest.handNumber;
      soundFx.playCappottoFanfare();
      if (vibrationEnabled) {
        triggerMobileVibration([55, 45, 90]);
      }
    } else if (isHeavySciac) {
      playedSummarySoundHandRef.current = latest.handNumber;
      soundFx.playSciacquoneWave();
    }
  }, [match.phase, match.history, humanPlayer.id, vibrationEnabled]);

  useEffect(() => {
    if (!canHumanPlayNow && !canHumanPremoveNow) {
      setSelectedCardId(null);
    }
  }, [canHumanPlayNow, canHumanPremoveNow, match.roundIndex, match.turnIndex]);

  // Reconcile optimistic premove with server state (also clears if turn arrived and server pruned it)
  useEffect(() => {
    if (!optimisticPremove) return;
    if (
      optimisticPremove.roundIndex !== match.roundIndex ||
      (match.phase !== 'PLAYING' && match.phase !== 'TRICK_COMPLETE') ||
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
      // If it is already our turn and the server cleared an illegal premove, clear optimistic state immediately
      if (match.phase === 'PLAYING' && activePlayerId === humanPlayer.id && !serverHumanPremove) {
        setOptimisticPremove(null);
        return;
      }
      if (serverHumanPremove && serverHumanPremove.cardId === target.cardId) {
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
    activePlayerId,
    humanPlayer.id,
    humanPlayer.hand,
  ]);

  useEffect(() => {
    if ((!canHumanPremoveNow && !canHumanPlayNow) || humanPlayer.hand.length <= 1) {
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
  }, [canHumanPremoveNow, canHumanPlayNow, humanPlayer.hand]);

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
  }, [activeAwardPopover, activeMilestone, pendingAbandonTarget, setAudioMenuOpen, setThemeMenuOpen]);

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

  useEffect(() => {
    if (!pendingAbandonTarget) return;
    const seat = match.players.find((p) => p.id === pendingAbandonTarget.id);
    if (!isOnline || !isHost || match.phase === 'GAME_OVER' || !seat || seat.isBot) {
      setPendingAbandonTarget(null);
    }
  }, [pendingAbandonTarget, isOnline, isHost, match.phase, match.players]);

  // Track last completed trick and trick collection flight animation
  useEffect(() => {
    if (lastCompletedTrick && lastCompletedTrick.roundIndex !== match.roundIndex) {
      setLastCompletedTrick(null);
      setShowLastTrick(false);
    }
  }, [match.roundIndex, lastCompletedTrick]);

  useEffect(() => {
    if (match.phase !== 'TRICK_COMPLETE') {
      setTrickCollecting(false);
      return;
    }

    const sig = `${match.roundIndex}-${match.trickIndex}-${match.tableTrick
      .map((t) => t.card.id)
      .join(',')}`;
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
    }

    const collectTimer = setTimeout(() => {
      setTrickCollecting(true);
    }, trickTimings.collectDelayMs);
    return () => clearTimeout(collectTimer);
  }, [
    match.phase,
    match.roundIndex,
    match.trickIndex,
    match.tableTrick,
    match.players,
    resolvedTrickWinnerId,
    trickTimings.collectDelayMs,
  ]);

  const scheduleBotReaction = useCallback(
    (botId: string, emoji: string, text: string, delayMs: number) => {
      scheduleReactionBubble(botId, emoji, text, 'bot', delayMs);
    },
    [scheduleReactionBubble]
  );

  const scheduleLocalBussoReaction = useCallback(
    (playerId: string, emoji: string, text: string, delayMs: number) => {
      scheduleReactionBubble(playerId, emoji, text, 'busso', delayMs);
    },
    [scheduleReactionBubble]
  );

  // Soft shuffle & sequential deal SFX once per freshly dealt hand (never replays on mid-hand rejoin)
  useEffect(() => {
    if (match.phase !== 'PLAYING' || match.trickIndex !== 0 || match.tableTrick.length > 0) return;
    const dealKey = `${roomCode ?? 'offline'}-${match.roundIndex}-${match.history.length}`;
    if (lastShuffledHandKeyRef.current === dealKey) return;
    lastShuffledHandKeyRef.current = dealKey;
    soundFx.playCardShuffle(humanPlayer.hand.length || match.cardsPerPlayer, 95);
  }, [
    roomCode,
    match.phase,
    match.roundIndex,
    match.trickIndex,
    match.tableTrick.length,
    match.history.length,
    humanPlayer.hand.length,
    match.cardsPerPlayer,
  ]);

  // Universal automatic "Busso" phrases for BOTH bots and human players at hand start
  // (does NOT consume manual reaction quota or block ambient "Beers?").
  useEffect(() => {
    const seedText = `${roomCode ?? 'offline'}|${match.roundIndex}|${(
      match.bussoPlayerIds ?? []
    ).join(',')}`;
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

    const { events, nextRoundIndex } = collectTressetteAutoBussoReactions({
      phase: match.phase,
      roundIndex: match.roundIndex,
      trickIndex: match.trickIndex,
      tableTrickLength: match.tableTrick.length,
      players: match.players,
      bussoPlayerIds: match.bussoPlayerIds,
      allowHandFallback: !isOnline,
      prevRoundIndex: prevBussoRoundRef.current,
      spokenBussoKeys: spokenBussoKeysRef.current,
      botPersonalities: Boolean(match.rules.botPersonalities),
      rng: seededRng,
    });
    prevBussoRoundRef.current = nextRoundIndex;

    const baseBussoDelayMs =
      match.tableTrick.length === 0
        ? Math.min(1180, 500 + Math.min(10, Math.max(5, match.cardsPerPlayer)) * 68)
        : 280;
    events.forEach((ev, idx) => {
      scheduleLocalBussoReaction(
        ev.playerId,
        ev.reaction.emoji,
        ev.reaction.text,
        baseBussoDelayMs + idx * 380
      );
    });
  }, [
    isOnline,
    roomCode,
    match.phase,
    match.roundIndex,
    match.trickIndex,
    match.tableTrick.length,
    match.cardsPerPlayer,
    match.players,
    match.bussoPlayerIds,
    match.rules.botPersonalities,
    scheduleLocalBussoReaction,
  ]);

  // Offline bot impatient reaction when human stalls
  useEffect(() => {
    if (isOnline) return;
    if (match.phase !== 'PLAYING' || !activePlayerId || activePlayerIsBot) return;
    if (isAutoLastCardTurn) return;

    const timerSec = match.rules.turnTimerSeconds;
    const delayMs =
      timerSec > 0 ? Math.min(11_000, Math.max(7_000, Math.round(timerSec * 550))) : 11_000;
    const expectedTurnKey = turnKey;
    const expectedRound = match.roundIndex;
    const expectedRoundKey = String(expectedRound);

    const timer = setTimeout(() => {
      if (unmountedRef.current || turnKeyRef.current !== expectedTurnKey) return;
      if (lastBotImpatientTurnKeyRef.current === expectedTurnKey) return;
      const picked = chooseTressetteImpatientBotReaction({
        players: latestPlayersRef.current,
        activePlayerId,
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
    turnKey,
    match.phase,
    match.roundIndex,
    match.rules.turnTimerSeconds,
    match.rules.botPersonalities,
    activePlayerId,
    activePlayerIsBot,
    isAutoLastCardTurn,
    scheduleBotReaction,
    getBotReactionCountsForRound,
    consumeBotReactionForRound,
  ]);

  // Offline ambient "Beers?" bot reactions (stays armed across TRICK_COMPLETE so fast tricks never cancel the timer)
  const isOfflineBeersWindowActive =
    !isOnline && (match.phase === 'PLAYING' || match.phase === 'TRICK_COMPLETE');

  useEffect(() => {
    if (!isOfflineBeersWindowActive) return;

    const delayMs = 2400 + Math.round(Math.random() * 9100);
    const expectedRound = match.roundIndex;
    const expectedRoundKey = String(expectedRound);

    const timer = setTimeout(() => {
      if (unmountedRef.current) return;
      if (matchRef.current.phase !== 'PLAYING') {
        setBeersCycleTick((t) => t + 1);
        return;
      }
      const decision = chooseTressetteAnytimeBeersBotReaction({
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
    match.roundIndex,
    match.rules.botPersonalities,
    beersCycleTick,
    scheduleBotReaction,
    getBotReactionCountsForRound,
    consumeBotReactionForRound,
  ]);

  // Offline bot trick reaction (Asso di Bastoni +11)
  useEffect(() => {
    if (isOnline) return;
    if (match.phase !== 'TRICK_COMPLETE' || !resolvedTrickWinnerId) return;
    if (lastBotTrickReactionKeyRef.current === currentTrickKey) return;
    lastBotTrickReactionKeyRef.current = currentTrickKey;

    const roundKey = String(match.roundIndex);
    const decision = evaluateTressetteBotTrickReaction({
      completedTrick: match.tableTrick,
      trickWinnerId: resolvedTrickWinnerId,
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
    match.phase,
    match.roundIndex,
    match.tableTrick,
    match.players,
    match.rules.botPersonalities,
    resolvedTrickWinnerId,
    currentTrickKey,
    scheduleBotReaction,
    getBotReactionCountsForRound,
    consumeBotReactionForRound,
  ]);

  // Offline bot hand summary reaction (Cappotto / Heavy Sciacquone)
  useEffect(() => {
    if (isOnline) return;
    if (match.phase !== 'ROUND_SUMMARY' && match.phase !== 'GAME_OVER') return;
    const latest = match.history[match.history.length - 1];
    if (!latest || lastBotSummaryReactionHandRef.current === latest.handNumber) return;
    lastBotSummaryReactionHandRef.current = latest.handNumber;

    const roundKey = String(match.roundIndex);
    const decision = evaluateTressetteBotHandSummaryReaction({
      handEntry: latest,
      players: match.players,
      botPersonalities: Boolean(match.rules.botPersonalities),
      reactionCountsThisRound: getBotReactionCountsForRound(roundKey),
    });
    if (!decision) return;
    if (!consumeBotReactionForRound(roundKey, decision.botId)) return;
    lastManualRoundByBotRef.current[decision.botId] = match.roundIndex;
    scheduleBotReaction(decision.botId, decision.reaction.emoji, decision.reaction.text, 350);
  }, [
    isOnline,
    match.phase,
    match.history,
    match.players,
    match.roundIndex,
    match.rules.botPersonalities,
    scheduleBotReaction,
    getBotReactionCountsForRound,
    consumeBotReactionForRound,
  ]);

  const activePlayerHasExecutablePremove =
    match.phase === 'PLAYING' &&
    !isActiveSingleCardHand &&
    Boolean(activePlayerId && getExecutableTressettePremove(match, activePlayerId));

  const isTimerExpired =
    !isAutoLastCardTurn &&
    !activePlayerHasExecutablePremove &&
    match.rules.turnTimerSeconds > 0 &&
    expiredTurnKey === turnKey;

  const scheduleDriverRetry = useCallback((delayMs: number = 750) => {
    const retryTimer = setTimeout(() => {
      pendingBotTimersRef.current.delete(retryTimer);
      if (!unmountedRef.current) {
        setDriverRetryTick((tick) => tick + 1);
      }
    }, delayMs);
    pendingBotTimersRef.current.add(retryTimer);
  }, []);

  // Offline human timer expiration fallback
  useEffect(() => {
    if (isOnline) return;
    if (!isTimerExpired) return;
    if (!activePlayerId || activePlayerIsBot || activePlayerId !== humanPlayer.id) return;

    const expectedRound = match.roundIndex;
    const expectedTrick = match.trickIndex;
    const expectedTurn = match.turnIndex;
    const expectedTrickLen = match.tableTrick.length;
    const targetId = activePlayerId;
    const dispatchedTurnKey = turnKey;

    if (timeoutInFlightTurnKeyRef.current === dispatchedTurnKey) return;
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

    soundFx.playCardSnap();
    void Promise.resolve(
      onMatchTransition((current) => {
        if (
          current.phase !== 'PLAYING' ||
          current.roundIndex !== expectedRound ||
          current.trickIndex !== expectedTrick ||
          current.turnIndex !== expectedTurn ||
          current.tableTrick.length !== expectedTrickLen ||
          current.players[current.turnIndex]?.id !== targetId
        ) {
          return null;
        }
        const move = chooseTressetteBotPlay(current, targetId);
        recordOfflineHumanPlay(current, targetId, move.id);
        const next = playTressetteCard(current, targetId, move.id);
        if (next.phase === 'TRICK_COMPLETE') {
          const hasAsso = next.tableTrick.some((t) => isAssoDiBastoni(t.card));
          if (hasAsso) {
            soundFx.playSteccoImpact();
            if (next.lastTrickWinnerId === humanPlayer.id && vibrationEnabled) {
              triggerMobileVibration([45, 35, 65]);
            }
          } else {
            soundFx.playTrickWin();
          }
        }
        return next;
      })
    ).then(handleTransitionDone, () => handleTransitionDone(false));
  }, [
    turnKey,
    isTimerExpired,
    match.roundIndex,
    match.trickIndex,
    match.turnIndex,
    match.tableTrick.length,
    activePlayerId,
    activePlayerIsBot,
    humanPlayer.id,
    isOnline,
    onMatchTransition,
    driverRetryTick,
    scheduleDriverRetry,
    vibrationEnabled,
  ]);

  // Offline Bot Turn Driver, 1-card auto-play driver & Trick Clear Driver
  useEffect(() => {
    if (isOnline) return;

    if (match.phase === 'TRICK_COMPLETE') {
      const expectedRound = match.roundIndex;
      const expectedTrick = match.trickIndex;
      const expectedTrickLen = match.tableTrick.length;
      const timer = setTimeout(() => {
        void Promise.resolve(
          onMatchTransition((current) => {
            if (
              current.phase !== 'TRICK_COMPLETE' ||
              current.roundIndex !== expectedRound ||
              current.trickIndex !== expectedTrick ||
              current.tableTrick.length !== expectedTrickLen
            ) {
              return null;
            }
            const next = advanceAfterTressetteTrick(current);
            if (next.phase === 'ROUND_SUMMARY' || next.phase === 'GAME_OVER') {
              const latestEntry = next.history[next.history.length - 1];
              const humanEntry = latestEntry?.results.find((r) => r.playerId === humanPlayer.id);
              if (next.phase === 'GAME_OVER' && latestEntry?.cappottoPlayerId) {
                soundFx.playCappottoFanfare();
              } else if (humanEntry && humanEntry.pointsDelta >= 11 && next.phase === 'GAME_OVER') {
                soundFx.playLifeLost();
              } else if (next.phase !== 'ROUND_SUMMARY') {
                soundFx.playTrickWin();
              }
            }
            return next;
          })
        ).then((ok) => {
          if (ok === false) scheduleDriverRetry();
        });
      }, trickTimings.advanceDelayMs);
      return () => clearTimeout(timer);
    }

    const shouldDriverAct =
      match.phase === 'PLAYING' &&
      Boolean(activePlayerId) &&
      (activePlayerIsBot || isAutoLastCardTurn);

    if (shouldDriverAct && activePlayerId) {
      const expectedRound = match.roundIndex;
      const expectedTrick = match.trickIndex;
      const expectedTurn = match.turnIndex;
      const expectedTrickLen = match.tableTrick.length;
      const actorId = activePlayerId;

      const timer = setTimeout(() => {
        void Promise.resolve(
          onMatchTransition((current) => {
            if (
              current.phase !== 'PLAYING' ||
              current.roundIndex !== expectedRound ||
              current.trickIndex !== expectedTrick ||
              current.turnIndex !== expectedTurn ||
              current.tableTrick.length !== expectedTrickLen ||
              current.players[current.turnIndex]?.id !== actorId
            ) {
              return null;
            }
            const currentActor = current.players[current.turnIndex];
            if (!currentActor || currentActor.hand.length === 0) return null;

            const chosenCard =
              currentActor.hand.length === 1
                ? currentActor.hand[0]
                : chooseTressetteBotPlay(current, actorId);

            soundFx.playCardSnap();
            const next = playTressetteCard(current, actorId, chosenCard.id);
            if (next.phase === 'TRICK_COMPLETE') {
              const hasAsso = next.tableTrick.some((t) => isAssoDiBastoni(t.card));
              if (hasAsso) {
                soundFx.playSteccoImpact();
                if (next.lastTrickWinnerId === humanPlayer.id && vibrationEnabled) {
                  triggerMobileVibration([45, 35, 65]);
                }
              } else {
                soundFx.playTrickWin();
              }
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
    isAutoLastCardTurn,
    match.phase,
    match.roundIndex,
    match.trickIndex,
    match.turnIndex,
    match.tableTrick.length,
    activePlayerId,
    activePlayerIsBot,
    trickTimings.advanceDelayMs,
    humanPlayer.id,
    onMatchTransition,
    driverRetryTick,
    scheduleDriverRetry,
  ]);

  // Offline premove executor (auto-clears premove gracefully if follow-suit / Trick-1 Bastoni invalidated it)
  useEffect(() => {
    if (isOnline) return;
    if (match.phase !== 'PLAYING' || !activePlayerId || activePlayerIsBot) return;
    if (activePlayerId === humanPlayer.id && cancelingPremoveRef.current) return;

    const rawPremove = (match.premoves ?? []).find((entry) => entry.playerId === activePlayerId);
    if (!rawPremove) return;

    const expectedRound = match.roundIndex;
    const expectedTrick = match.trickIndex;
    const expectedTurn = match.turnIndex;
    const expectedTrickLen = match.tableTrick.length;
    const actorId = activePlayerId;

    const timer = setTimeout(() => {
      if (actorId === humanPlayer.id && cancelingPremoveRef.current) return;
      void Promise.resolve(
        onMatchTransition((current) => {
          if (
            current.phase !== 'PLAYING' ||
            current.roundIndex !== expectedRound ||
            current.trickIndex !== expectedTrick ||
            current.turnIndex !== expectedTurn ||
            current.tableTrick.length !== expectedTrickLen ||
            current.players[current.turnIndex]?.id !== actorId
          ) {
            return null;
          }
          const executable = getExecutableTressettePremove(current, actorId);
          if (!executable) {
            const cleared = clearTressettePremove(current, actorId);
            return cleared === current ? null : cleared;
          }
          soundFx.playCardSnap();
          recordOfflineHumanPlay(current, actorId, executable.cardId);
          const next = playTressetteCard(current, actorId, executable.cardId);
          if (next.phase === 'TRICK_COMPLETE') {
            const hasAsso = next.tableTrick.some((t) => isAssoDiBastoni(t.card));
            if (hasAsso) {
              soundFx.playSteccoImpact();
              if (next.lastTrickWinnerId === humanPlayer.id && vibrationEnabled) {
                triggerMobileVibration([45, 35, 65]);
              }
            } else {
              soundFx.playTrickWin();
            }
          }
          return next;
        })
      ).then((ok) => {
        if (ok === false) scheduleDriverRetry();
      });
    }, 35);

    return () => clearTimeout(timer);
  }, [
    isOnline,
    match.phase,
    match.roundIndex,
    match.trickIndex,
    match.turnIndex,
    match.tableTrick.length,
    match.premoves,
    activePlayerId,
    activePlayerIsBot,
    humanPlayer.id,
    onMatchTransition,
    driverRetryTick,
    scheduleDriverRetry,
    vibrationEnabled,
  ]);

  const handleHumanPlayCard = useCallback(
    (cardId: string) => {
      if (!canHumanPlayNow) return;
      if (!legalHumanCards.has(cardId)) return;
      const actorId = humanPlayer.id;
      const expectedRound = match.roundIndex;
      const expectedTrick = match.trickIndex;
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
          current.trickIndex !== expectedTrick ||
          current.turnIndex !== expectedTurn ||
          current.players[current.turnIndex]?.id !== actorId
        ) {
          return null;
        }
        recordOfflineHumanPlay(current, actorId, cardId);
        const next = playTressetteCard(current, actorId, cardId);
        if (next.phase === 'TRICK_COMPLETE') {
          const hasAsso = next.tableTrick.some((t) => isAssoDiBastoni(t.card));
          if (hasAsso) {
            soundFx.playSteccoImpact();
            if (next.lastTrickWinnerId === actorId && vibrationEnabled) {
              triggerMobileVibration([45, 35, 65]);
            }
          } else {
            soundFx.playTrickWin();
          }
        }
        return next;
      });
    },
    [
      canHumanPlayNow,
      legalHumanCards,
      humanPlayer.id,
      match.roundIndex,
      match.trickIndex,
      match.turnIndex,
      isOnline,
      onlineActions,
      onMatchTransition,
      vibrationEnabled,
    ]
  );

  const openPremoveConfirmModal = useCallback((cardId: string) => {
    premoveModalOpenedAtRef.current = Date.now();
    pendingPremoveCardIdRef.current = cardId;
    setPendingPremoveCardId(cardId);
  }, []);

  const confirmPremove = useCallback(
    (explicitCardId?: string) => {
      if (!pendingPremoveCardIdRef.current) return;
      const id = explicitCardId ?? pendingPremoveCardIdRef.current;
      if (explicitCardId && pendingPremoveCardIdRef.current !== explicitCardId) return;
      const actorSnapshot = humanPlayerRef.current;
      const matchSnapshot = matchRef.current;
      if (!id || !actorSnapshot || !matchSnapshot) return;
      if (matchSnapshot.phase !== 'PLAYING' && matchSnapshot.phase !== 'TRICK_COMPLETE') return;
      if (!actorSnapshot.hand.some((c) => c.id === id)) {
        pendingPremoveCardIdRef.current = null;
        setPendingPremoveCardId(null);
        return;
      }

      const turnIsMineNow =
        canHumanPlayNowRef.current &&
        matchSnapshot.phase === 'PLAYING' &&
        activePlayerRef.current?.id === actorSnapshot.id;

      if (turnIsMineNow) {
        const legalNow = getLegalCardsForTressettePlay({
          hand: actorSnapshot.hand,
          tableTrick: matchSnapshot.tableTrick,
          trickIndex: matchSnapshot.trickIndex,
        });
        if (!legalNow.some((c) => c.id === id)) {
          pendingPremoveCardIdRef.current = null;
          setPendingPremoveCardId(null);
          setSelectedCardId(null);
          return;
        }
      } else if (actorSnapshot.hand.length <= 1) {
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
          premove: { playerId: actorId, cardId: id },
        });
        soundFx.playCardSelect();
      }

      if (isOnline && onlineActions) {
        if (turnIsMineNow) {
          onlineActions.playCard(id, expectedRound, expectedTurn);
        } else {
          const ok = onlineActions.setPremove(id, expectedRound);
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
        let transitionNextPhase: TressetteMatchState['phase'] | null = null;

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
            const resolved = resolveTressettePremoveConfirmationTransition({
              current,
              actorId,
              cardId: id,
              expectedRound,
              canceled: cancelingPremoveRef.current,
              playDirectlyIfMyTurn: true,
            });
            if (!resolved) return null;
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
    },
    [isOnline, onlineActions, onMatchTransition]
  );

  const cancelLockedPremove = useCallback(() => {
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
        if (premoveOpSeqRef.current !== opId) return null;
        if (
          (current.phase !== 'PLAYING' && current.phase !== 'TRICK_COMPLETE') ||
          current.roundIndex !== expectedRound
        ) {
          return null;
        }
        const next = clearTressettePremove(current, actorId);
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
  }, [isOnline, onlineActions, onMatchTransition]);

  const handleCardTap = useCallback(
    (cardId: string) => {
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
    },
    [
      canHumanPlayNow,
      canHumanPremoveNow,
      legalHumanCards,
      selectedCardId,
      handleHumanPlayCard,
      openPremoveConfirmModal,
      vibrationEnabled,
    ]
  );

  const handleCardSwipe = useCallback(
    (cardId: string) => {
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
    },
    [canHumanPlayNow, canHumanPremoveNow, legalHumanCards, handleHumanPlayCard, openPremoveConfirmModal]
  );

  const standings = useMemo(
    () => (match.phase === 'GAME_OVER' ? computeTressetteStandings(match) : []),
    [match]
  );

  const oppLayout = useMemo(
    () => getCounterClockwiseOpponentLayout(opponents.length),
    [opponents.length]
  );

  const displayedHand = useMemo(() => {
    const filtered =
      humanLockedPremove && (match.phase === 'PLAYING' || match.phase === 'TRICK_COMPLETE')
        ? humanPlayer.hand.filter((c) => c.id !== humanLockedPremove.cardId)
        : humanPlayer.hand;
    return sortTressetteDisplayHand(filtered, sortMode);
  }, [humanPlayer.hand, humanLockedPremove, match.phase, sortMode]);

  const interactiveCardIds = useMemo(() => {
    if (canHumanPlayNow) {
      return displayedHand.filter((c) => legalHumanCards.has(c.id)).map((c) => c.id);
    }
    if (canHumanPremoveNow) {
      return displayedHand
        .filter((c) => !(isBastoniBlockedForPremove && c.suit === 'bastoni'))
        .map((c) => c.id);
    }
    return [];
  }, [
    canHumanPlayNow,
    canHumanPremoveNow,
    displayedHand,
    legalHumanCards,
    isBastoniBlockedForPremove,
  ]);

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

    const action = resolveTressetteTableKeyAction({
      key: e.key,
      repeat: e.repeat,
      metaKey: e.metaKey,
      ctrlKey: e.ctrlKey,
      altKey: e.altKey,
      targetTagName: targetEl?.tagName ?? null,
      isContentEditable: Boolean(targetEl?.isContentEditable),
      modalBlocked,
      canPlayOrPremove: canHumanPlayNow || canHumanPremoveNow,
      interactiveCardIds,
      selectedCardId,
      reactionsOpen,
    });

    if (action.type === 'noop') return;
    e.preventDefault();

    switch (action.type) {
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
    () => buildTressetteMobileHandRows(displayedHand, mobileFanMaxWidth),
    [displayedHand, mobileFanMaxWidth]
  );
  const desktopHandLayout = useMemo(
    () => getTressetteDesktopHandLayout(displayedHand.length),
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
  const isRoundSummaryCappotto = Boolean(latestSummaryEntry?.cappottoPlayerId);
  const isRoundSummaryIvan = Boolean(latestSummaryEntry?.leggeIvanTriggered);
  const ivanOverlayKey = getLeggeIvanOverlayKey({
    phase: match.phase,
    roundIndex: match.roundIndex,
    latestEntry: latestSummaryEntry,
  });
  const isIvanOverlayBlocking = Boolean(
    ivanOverlayKey && completedIvanOverlayKey !== ivanOverlayKey
  );
  const leadSuit = match.tableTrick.length > 0 ? match.tableTrick[0].card.suit : null;
  const humanScoreTone = getTressetteScoreTone(humanPlayer.score, match.rules.targetScore);
  const humanHandPoints = getTressetteIntegerPoints(humanPlayer.handThirds);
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
      data-testid="tressette-table-root"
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
        <div className="relative flex-1 min-h-[215px] sm:min-h-[420px] rounded-[22px] sm:rounded-[36px] p-2 sm:p-3 mahogany-rim flex flex-col">
          <div className="flex-1 rounded-[16px] sm:rounded-[26px] border border-[#d4a74a]/20 bg-[#0b1912] p-2 sm:p-6 pt-3 sm:pt-6 flex flex-col justify-between relative overflow-visible">
            <TableFeltBackground
              themeId={tableThemeId}
              feltBackground={activeTableTheme.feltBackground}
              backgroundImage={activeTableTheme.backgroundImage}
            />

            {/* Opponents Row (counterclockwise perimeter horseshoe on mobile/tablet, single row on desktop) */}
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
                const isTurn = match.phase === 'PLAYING' && activePlayer?.id === opp.id;
                const isDealer = match.players[match.dealerIndex]?.id === opp.id;
                const isOppOnline = resolveOnlinePlayerStatus({
                  isOnline,
                  isBot: opp.isBot,
                  playerId: opp.id,
                  offlineUids,
                });
                const activeBubble = getActiveReaction(opp.id);
                const oppHasPremove =
                  (match.phase === 'PLAYING' || match.phase === 'TRICK_COMPLETE') &&
                  opp.hand.length > 1 &&
                  (match.premoves ?? []).some((pm) => pm.playerId === opp.id);
                const canManageOppBot = Boolean(
                  isOnline &&
                    isHost &&
                    !opp.isBot &&
                    !isOppOnline &&
                    match.phase !== 'GAME_OVER' &&
                    onConvertPlayerToBot
                );
                const isBotMenuVisible =
                  canManageOppBot && (confirmBotId === opp.id || botMenuOppId === opp.id);
                const oppScoreTone = getTressetteScoreTone(opp.score, match.rules.targetScore);
                const oppScoreClass = getTressetteScoreTextClass(oppScoreTone);
                const oppHandPts = getTressetteIntegerPoints(opp.handThirds);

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
                        className={`${getOpponentSeatBoxClass({
                          isTurn,
                          isOfflineHuman: Boolean(isOnline && !opp.isBot && !isOppOnline),
                          compactDesktop: oppLayout.compactDesktop,
                          clickable: canManageOppBot,
                          isCreator: !opp.isBot && creatorUidSet.has(opp.id),
                        })} ${
                          steccoVictimId === opp.id
                            ? 'animate-stecco-seat-shake ring-1 ring-[#f87171]/70'
                            : ''
                        }`}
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
                            {isPerpetualLeggeIvanActiveForTressettePlayer(match, opp.id) && (
                              <PerpetualIvanBadge playerId={opp.id} compact />
                            )}
                            {isTurn && <OpponentTurnBadge playerId={opp.id} />}
                          </div>
                          {isDealer && <DealerCompassBadge />}
                        </div>

                        <div className="flex items-center justify-between gap-1 sm:gap-2 mt-0.5 sm:mt-1 text-[10px] sm:text-[11px] font-mono-num">
                          <span
                            title={`Penalità accumulata: ${opp.score} su ${match.rules.targetScore} pt`}
                            className={`whitespace-nowrap ${oppScoreClass}`}
                          >
                            {opp.score}
                            <span className="text-[#8f7f67] font-normal">
                              /{match.rules.targetScore}
                            </span>
                          </span>
                          <span
                            title={`Punti interi nella mano corrente (${opp.tricksWon} prese)`}
                            className="text-[#cbbba0] whitespace-nowrap"
                          >
                            <span className={oppHandPts >= 11 ? 'text-[#f87171] font-semibold' : ''}>
                              +{oppHandPts}
                            </span>
                            <span className="hidden sm:inline text-[#8f7f67] ml-1">
                              ({opp.tricksWon}p)
                            </span>
                          </span>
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

                    {/* Opponent hidden hand cards (supports 1..10 cards cleanly) */}
                    {opp.hand.length > 0 && (
                      <>
                        <div
                          className={`${
                            oppLayout.compactDesktop ? 'flex lg:hidden' : 'flex sm:hidden'
                          } items-center justify-center max-w-full overflow-hidden ${getTressetteOpponentMobileOverlapClass(
                            opp.hand.length
                          )}`}
                        >
                          {opp.hand.map((card, cIdx) => (
                            <div
                              key={`${match.roundIndex}-${card.id}`}
                              className="animate-card-deal-opp"
                              style={{ animationDelay: `${180 + cIdx * 80}ms` }}
                            >
                              <PirateCard
                                suit={card.suit}
                                rank={card.rank}
                                size="xs"
                                faceDown
                              />
                            </div>
                          ))}
                        </div>
                        <div
                          className={`${
                            oppLayout.compactDesktop ? 'hidden lg:flex' : 'hidden sm:flex'
                          } items-center justify-center max-w-full ${getTressetteOpponentDesktopOverlapClass(
                            opp.hand.length,
                            oppLayout.compactDesktop
                          )}`}
                        >
                          {opp.hand.map((card, cIdx) => (
                            <div
                              key={`${match.roundIndex}-${card.id}`}
                              className="animate-card-deal-opp"
                              style={{ animationDelay: `${180 + cIdx * 80}ms` }}
                            >
                              <PirateCard
                                suit={card.suit}
                                rank={card.rank}
                                size="sm"
                                faceDown
                              />
                            </div>
                          ))}
                        </div>
                      </>
                    )}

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
              {/* Compact Tressette Active Lead Suit & 7p Exposed 5 Chips */}
              {(leadSuit || match.exposedRemovedCard) && (
                <div className="flex flex-wrap items-center justify-center gap-1.5 text-[10px] sm:text-[11px] font-mono-num">
                  {leadSuit && (
                    <span
                      data-testid="tressette-lead-suit-chip"
                      className="inline-flex items-center gap-1 rounded-full bg-[#120d0a]/85 border border-[#d4a74a]/45 px-2.5 py-0.5 text-[#fdf8ec]"
                    >
                      <SuitEmblem suit={leadSuit} className="w-3 h-3 shrink-0" />
                      <span>Seme: {SUIT_LABELS[leadSuit]}</span>
                    </span>
                  )}

                  {match.exposedRemovedCard && (
                    <span
                      data-testid="tressette-exposed-removed-card"
                      title="In 7 giocatori questo 5 viene rimosso dal mazzo e reso visibile a tutti"
                      className="inline-flex items-center gap-1 rounded-full bg-[#24180d]/90 border border-[#d4a74a]/60 px-2.5 py-0.5 text-[#f5d078]"
                    >
                      <SuitEmblem suit={match.exposedRemovedCard.suit} className="w-3 h-3 shrink-0" />
                      <span>5 di {SUIT_LABELS[match.exposedRemovedCard.suit]} escluso</span>
                    </span>
                  )}
                </div>
              )}

              {nudgeBanner && <TurnNudgeBanner banner={nudgeBanner} />}

              <div
                aria-live="polite"
                className={`text-center ${
                  isLightTableTheme
                    ? 'rounded-xl bg-[#140e0a]/75 border border-[#d4a74a]/30 px-3 py-1.5 shadow-lg'
                    : ''
                }`}
              >
                {match.phase === 'PLAYING' && (
                  <div className="flex flex-col items-center gap-1">
                    <div className="text-xs sm:text-base font-semibold text-[#fdf8ec] drop-shadow-[0_1px_3px_rgba(0,0,0,0.8)]">
                      {centerDragUi.isActive && centerDragUi.promptText ? (
                        <span
                          className={
                            cardDragState.readyToPlay ? 'text-[#f5d078]' : 'text-[#e7c97f]'
                          }
                        >
                          {centerDragUi.promptText}
                        </span>
                      ) : isAutoLastCardTurn ? (
                        `Giocata automatica di ${activePlayer?.name}...`
                      ) : canHumanPlayNow ? (
                        'Tocca a te giocare una carta'
                      ) : (
                        `Turno di ${activePlayer?.name}...`
                      )}
                    </div>

                    {playConstraintHint && (
                      <div
                        data-testid="tressette-constraint-hint"
                        className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[10px] sm:text-xs font-medium border shadow-md ${
                          playConstraintHint.kind === 'bastoni_blocked'
                            ? 'bg-[#2c1512]/90 border-[#f87171]/65 text-[#fecaca]'
                            : 'bg-[#271b0d]/90 border-[#d4a74a]/65 text-[#f5d078]'
                        }`}
                      >
                        <SuitEmblem suit={playConstraintHint.suit} className="w-3 h-3 shrink-0" />
                        <span>{playConstraintHint.text}</span>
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
                            data-testid={`tressette-${ev.kind}-stamp`}
                            className={`animate-event-stamp inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[10px] sm:text-xs font-bold border shadow-md ${
                              ev.kind === 'serpiente'
                                ? 'bg-[#0f291c] border-[#34d399]/70 text-[#6ee7b7]'
                                : 'bg-[#2c1210] border-[#f87171]/70 text-[#fca5a5]'
                            }`}
                          >
                            {ev.kind === 'serpiente' ? '🐍 Serpiente!' : '🪵 Bastonato!'}{' '}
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
                    {centerDragUi.highlightTarget === 'empty_slot'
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
                        <div className="relative inline-block">
                          {match.phase === 'TRICK_COMPLETE' && isAssoDiBastoni(play.card) && (
                            <div
                              aria-hidden="true"
                              data-testid="stecco-spark-burst"
                              className="pointer-events-none absolute inset-0 z-30 overflow-visible"
                            >
                              {[
                                { x: '-36px', y: '-34px', rot: '-35deg', w: 9, h: 3 },
                                { x: '34px', y: '-36px', rot: '42deg', w: 10, h: 3 },
                                { x: '-44px', y: '-4px', rot: '-12deg', w: 8, h: 2.5 },
                                { x: '44px', y: '-2px', rot: '18deg', w: 9, h: 2.5 },
                                { x: '-34px', y: '34px', rot: '28deg', w: 8, h: 3 },
                                { x: '36px', y: '32px', rot: '-40deg', w: 9, h: 3 },
                                { x: '-4px', y: '-44px', rot: '88deg', w: 8, h: 2.5 },
                                { x: '6px', y: '44px', rot: '82deg', w: 7, h: 2.5 },
                              ].map((sp, sIdx) => (
                                <span
                                  key={sIdx}
                                  className="absolute left-1/2 top-1/2 rounded-full animate-stecco-spark"
                                  style={
                                    {
                                      width: `${sp.w}px`,
                                      height: `${sp.h}px`,
                                      background:
                                        sIdx % 2 === 0
                                          ? 'linear-gradient(90deg, #fff5cc 0%, #f5b841 100%)'
                                          : 'linear-gradient(90deg, #f5d078 0%, #b4691e 100%)',
                                      boxShadow: '0 0 8px rgba(245,190,82,0.85)',
                                      '--spark-x': sp.x,
                                      '--spark-y': sp.y,
                                      '--spark-rot': sp.rot,
                                    } as React.CSSProperties
                                  }
                                />
                              ))}
                            </div>
                          )}
                          <div className="sm:hidden">
                            <PirateCard
                              suit={play.card.suit}
                              rank={play.card.rank}
                              size="sm"
                              highlight={isWinner ? 'winner' : 'none'}
                            />
                          </div>
                          <div className="hidden sm:block">
                            <PirateCard
                              suit={play.card.suit}
                              rank={play.card.rank}
                              size="md"
                              highlight={isWinner ? 'winner' : 'none'}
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

              {/* Last Trick Quick Reminder */}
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
          className={getHumanDockClass({
            nudgeBellFlash,
            isMyTurn: canHumanPlayNow,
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
              reactions={TRESSETTE_QUICK_REACTIONS}
              onPick={handlePickReaction}
            />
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
                  className={`${getHumanInfoBoxClass({
                    nudgeBellFlash,
                    isMyTurn: canHumanPlayNow,
                    isCreator: !humanPlayer.isBot && creatorUidSet.has(humanPlayer.id),
                  })} ${
                    steccoVictimId === humanPlayer.id
                      ? 'animate-stecco-seat-shake ring-1 ring-[#f87171]/70'
                      : ''
                  }`}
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
                        className={`min-w-0 truncate sm:max-w-[175px] ${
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
                      {isPerpetualLeggeIvanActiveForTressettePlayer(match, humanPlayer.id) && (
                        <PerpetualIvanBadge playerId={humanPlayer.id} />
                      )}
                      {match.players[match.dealerIndex]?.id === humanPlayer.id && (
                        <DealerCompassBadge showLabel />
                      )}
                    </div>
                  </div>

                  <div className="flex items-center gap-2 sm:gap-2.5 font-mono-num shrink-0">
                    <span
                      data-testid="human-tressette-score"
                      title={`Penalità accumulata: ${humanPlayer.score} su ${match.rules.targetScore} punti`}
                      className={`whitespace-nowrap ${getTressetteScoreTextClass(humanScoreTone)}`}
                    >
                      {humanPlayer.score}
                      <span className="text-[#8f7f67] font-normal">
                        /{match.rules.targetScore}
                      </span>
                    </span>
                    <span
                      data-testid="human-tressette-hand-points"
                      title={`Punti interi presi in questa mano (${humanPlayer.tricksWon} prese)`}
                      className="text-[#cbbba0] whitespace-nowrap"
                    >
                      <span className="hidden sm:inline">Mano: </span>
                      <strong className={humanHandPoints >= 11 ? 'text-[#f87171]' : 'text-[#fdf8ec]'}>
                        +{humanHandPoints}
                      </strong>
                      <span className="hidden min-[390px]:inline text-[#8f7f67] ml-1 text-[10px]">
                        ({humanPlayer.tricksWon}p)
                      </span>
                    </span>
                    <TurnTimerDisplay
                      turnKey={turnKey}
                      turnTimerSeconds={match.rules.turnTimerSeconds}
                      phase={match.phase}
                      isMyTurn={activePlayerId === humanPlayer.id}
                      isBidPauseActive={false}
                      isAutoLastCardTurn={isAutoLastCardTurn}
                      isBidSubmitting={false}
                      isOnline={isOnline}
                      turnDeadlineAt={turnDeadlineAt}
                      serverClockOffsetMs={serverClockOffsetMs}
                      onExpiredTurnKeyChange={setExpiredTurnKey}
                    />
                  </div>
                </div>

                {displayedHand.length > 1 && (
                  <button
                    type="button"
                    data-testid="tressette-sort-btn"
                    onClick={() => {
                      soundFx.playCardSelect();
                      setSortMode((m) => getNextTressetteSortMode(m));
                    }}
                    aria-label={
                      sortMode === 'suit' ? 'Ordine pescata' : 'Ordina per seme e forza'
                    }
                    title={sortMode === 'suit' ? 'Ordine pescata' : 'Ordina per seme e forza'}
                    className={`inline-flex items-center justify-center p-2 sm:p-2.5 rounded-xl border text-xs font-medium transition-colors shrink-0 touch-manipulation cursor-pointer ${
                      sortMode === 'suit'
                        ? 'bg-[#2a1d14] border-[#d4a74a] text-[#f5d078]'
                        : 'bg-[#110c09] border-white/12 text-[#cbbba0] hover:border-[#d4a74a]/50 hover:text-[#fdf8ec]'
                    }`}
                  >
                    <ArrowUpDown className="w-4 h-4 shrink-0" />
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
                (() => {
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
                        <span className="font-semibold text-[#fdf8ec]">{lockedLabel}</span>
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

            {/* Player Hand: 1..10 cards responsive mobile fan (2 rows on 9-10) & desktop fan/grid */}
            <div className="flex flex-col items-center xl:items-end gap-2 sm:gap-2.5 w-full xl:w-auto xl:min-w-0">
              {(canHumanPlayNow || canHumanPremoveNow) &&
                !humanLockedPremove &&
                displayedHand.length > 0 && (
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

              {/* Mobile Hand (1 row for <= 5 cards, 2 balanced overlapping curved rows for 6-10 cards) */}
              <div
                data-testid="mobile-hand"
                className="flex sm:hidden flex-col items-center justify-center w-full pt-2 pb-1"
              >
                {mobileHandRows.map((row, rowIdx) => {
                  const rowOffset = mobileHandRows
                    .slice(0, rowIdx)
                    .reduce((sum, r) => sum + r.cards.length, 0);
                  const rowHasSelected = row.cards.some(
                    (c) =>
                      (canHumanPlayNow
                        ? legalHumanCards.has(c.id)
                        : canHumanPremoveNow && !(isBastoniBlockedForPremove && c.suit === 'bastoni')) &&
                      selectedCardId === c.id
                  );
                  return (
                  <div
                    key={`mobile-row-${rowIdx}`}
                    className={`relative flex items-end justify-center w-full pt-1 ${
                      rowIdx > 0 ? '-mt-9' : ''
                    } ${rowHasSelected ? 'z-30' : rowIdx === 0 ? 'z-10' : 'z-20'}`}
                  >
                    {row.cards.map((card, idx) => {
                      const isLegalForTurn = legalHumanCards.has(card.id);
                      const isBlockedForPremove =
                        isBastoniBlockedForPremove && card.suit === 'bastoni';
                      const isInteractive = canHumanPlayNow
                        ? isLegalForTurn
                        : canHumanPremoveNow && !isBlockedForPremove;
                      const isSelected = isInteractive && selectedCardId === card.id;
                      const isDimmed =
                        (canHumanPlayNow && !isLegalForTurn) ||
                        (canHumanPremoveNow && isBlockedForPremove);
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
                                animationDelay: `${180 + (rowOffset + idx) * 95}ms`,
                                '--deal-from-x': `${Math.round(((row.cards.length - 1) / 2 - idx) * 24)}px`,
                                '--deal-from-y': '-115px',
                                '--deal-from-rot': `${Math.round((idx - (row.cards.length - 1) / 2) * -3.5)}deg`,
                              } as React.CSSProperties
                            }
                          >
                            <PirateCard
                              suit={card.suit}
                              rank={card.rank}
                              size="md"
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
                              onSwipePlay={
                                isInteractive ? () => handleCardSwipe(card.id) : undefined
                              }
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

              {/* Desktop Hand (curved arc 1-5, 3x2 for 6, 4x2 for 7-8, 5x2 compact for 9-10) */}
              <div data-testid="desktop-hand" className={desktopHandLayout.containerClass}>
                {displayedHand.map((card, idx) => {
                  const isLegalForTurn = legalHumanCards.has(card.id);
                  const isBlockedForPremove =
                    isBastoniBlockedForPremove && card.suit === 'bastoni';
                  const isInteractive = canHumanPlayNow
                    ? isLegalForTurn
                    : canHumanPremoveNow && !isBlockedForPremove;
                  const isSelected = isInteractive && selectedCardId === card.id;
                  const isDimmed =
                    (canHumanPlayNow && !isLegalForTurn) ||
                    (canHumanPremoveNow && isBlockedForPremove);
                  const fan = desktopHandLayout.fanMetrics[idx] ?? {
                    rotateDeg: 0,
                    archPx: 0,
                    marginLeftPx: 0,
                  };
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
                            animationDelay: `${180 + idx * 95}ms`,
                            '--deal-from-x': `${Math.round(((displayedHand.length - 1) / 2 - idx) * 40)}px`,
                            '--deal-from-y': '-140px',
                            '--deal-from-rot': `${Math.round((idx - (displayedHand.length - 1) / 2) * -3.5)}deg`,
                          } as React.CSSProperties
                        }
                      >
                        <PirateCard
                          suit={card.suit}
                          rank={card.rank}
                          size={desktopHandLayout.cardSize}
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

              {displayedHand.length === 0 && !humanLockedPremove && (
                <div className="text-xs text-[#9e8d73] py-3 sm:py-6">Mano completata</div>
              )}
            </div>
          </div>
        </section>
      </main>

      {/* Premove Confirmation Modal */}
      {pendingPremoveCardId &&
        (() => {
          const pendingCard = humanPlayer.hand.find((c) => c.id === pendingPremoveCardId);
          if (!pendingCard) return null;
          const cardDef = buildCardDef(pendingCard.suit, pendingCard.rank);
          const isTurnAlreadyMine =
            canHumanPlayNow && match.phase === 'PLAYING' && activePlayer?.id === humanPlayer.id;
          const isLegalRightNow = !isTurnAlreadyMine || legalHumanCards.has(pendingCard.id);
          return (
            <div
              className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-3 sm:p-4 animate-modal-backdrop"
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
                className="w-full max-w-sm rounded-xl border border-[#d4a74a]/65 bg-[#19120d] p-4 sm:p-5 text-center shadow-2xl space-y-3.5 animate-modal-panel"
                onClick={(e) => e.stopPropagation()}
              >
                <div className="flex flex-col items-center gap-2">
                  <h3 className="font-display text-lg sm:text-xl font-bold text-[#fdf8ec]">
                    {isTurnAlreadyMine ? 'Tocca già a te!' : 'Conferma Premove'}
                  </h3>
                  <PirateCard
                    suit={pendingCard.suit}
                    rank={pendingCard.rank}
                    size="sm"
                  />
                  <p className="text-xs sm:text-sm leading-relaxed text-[#cbbba0] px-1">
                    {isTurnAlreadyMine
                      ? isLegalRightNow
                        ? `È arrivato il tuo turno: vuoi giocare subito ${cardDef.label}?`
                        : `${cardDef.label} non è legale in questa presa (rispetta il seme di mano).`
                      : `Vuoi preparare ${cardDef.label} in premove? Verrà giocata al tuo turno se legale per il seme di mano, altrimenti annullata in automatico.`}
                  </p>
                </div>

                <div className="grid grid-cols-2 gap-2.5 pt-1">
                  <button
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
                    type="button"
                    disabled={!isLegalRightNow}
                    data-testid="confirm-premove-btn"
                    onPointerUp={(e) => {
                      if (e.pointerType !== 'touch' || !isLegalRightNow) return;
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
                      if (!isLegalRightNow) return;
                      e.stopPropagation();
                      confirmPremove(pendingCard.id);
                    }}
                    className="h-12 px-2 sm:px-3 rounded-lg bg-[#d4a74a] text-[#140e09] font-semibold text-[11px] sm:text-sm hover:bg-[#e5b95f] cursor-pointer disabled:bg-[#3a2c1c] disabled:text-[#9e8d73] disabled:cursor-not-allowed touch-manipulation select-none whitespace-nowrap flex items-center justify-center"
                  >
                    {isTurnAlreadyMine ? 'Gioca Subito' : 'Conferma Premove'}
                  </button>
                </div>
              </div>
            </div>
          );
        })()}

      {/* Hand Summary Modal (ROUND_SUMMARY) */}
      {match.phase === 'ROUND_SUMMARY' && latestSummaryEntry && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 animate-modal-backdrop"
          role="dialog"
          aria-modal="true"
          data-testid="tressette-round-summary-modal"
        >
          <div className="relative w-full max-w-xl rounded-xl animate-modal-panel">
            {(isRoundSummaryCappotto || isRoundSummaryIvan) && (
              <TableEventFlashOverlay
                variant="ivan"
                roundedClass="rounded-xl"
                surface="modal"
              />
            )}
            {/* Cappotto golden flash & embers (pinned to modal box, never scrolls off-screen) */}
            {isRoundSummaryCappotto && (
              <div
                aria-hidden="true"
                data-testid="tressette-cappotto-fx"
                className="pointer-events-none absolute inset-0 overflow-hidden rounded-xl z-20"
              >
                <div className="absolute inset-0 animate-cappotto-flash bg-[radial-gradient(circle_at_50%_22%,rgba(245,208,120,0.34)_0%,rgba(52,211,153,0.16)_38%,transparent_72%)]" />
                {[
                  { left: '8%', top: '76%', size: 4, delay: '0s', dur: '2.3s', dx: '-10px' },
                  { left: '16%', top: '64%', size: 3, delay: '0.35s', dur: '2.1s', dx: '12px' },
                  { left: '25%', top: '80%', size: 4.5, delay: '0.15s', dur: '2.5s', dx: '-6px' },
                  { left: '34%', top: '58%', size: 3, delay: '0.55s', dur: '2.2s', dx: '10px' },
                  { left: '43%', top: '72%', size: 3.5, delay: '0.25s', dur: '2.4s', dx: '-12px' },
                  { left: '52%', top: '68%', size: 4, delay: '0.45s', dur: '2.0s', dx: '8px' },
                  { left: '61%', top: '78%', size: 3.5, delay: '0.1s', dur: '2.6s', dx: '-8px' },
                  { left: '70%', top: '62%', size: 3, delay: '0.6s', dur: '2.1s', dx: '14px' },
                  { left: '78%', top: '74%', size: 4.5, delay: '0.3s', dur: '2.3s', dx: '-10px' },
                  { left: '86%', top: '66%', size: 3, delay: '0.5s', dur: '2.2s', dx: '8px' },
                  { left: '92%', top: '82%', size: 3.5, delay: '0.2s', dur: '2.4s', dx: '-12px' },
                  { left: '48%', top: '52%', size: 3, delay: '0.7s', dur: '2.0s', dx: '6px' },
                ].map((em, idx) => (
                  <span
                    key={idx}
                    className="absolute rounded-full animate-crew-ember"
                    style={
                      {
                        left: em.left,
                        top: em.top,
                        width: `${em.size}px`,
                        height: `${em.size}px`,
                        background:
                          'radial-gradient(circle, #fff6d6 0%, #f5b841 58%, rgba(212,135,40,0) 100%)',
                        boxShadow: '0 0 8px rgba(245,190,82,0.8)',
                        animationDelay: em.delay,
                        '--ember-dur': em.dur,
                        '--ember-dx': em.dx,
                        '--ember-op': 0.85,
                      } as React.CSSProperties
                    }
                  />
                ))}
              </div>
            )}
            {/* Heavy Sciacquone (>= 4 extra pts) sweeping sea-foam wave */}
            {!isRoundSummaryCappotto &&
              (() => {
                const lastWinnerRow = latestSummaryEntry.results.find((r) => r.wonLastTrick);
                const extraPts = lastWinnerRow
                  ? Math.max(0, latestSummaryEntry.sciacquonePoints - lastWinnerRow.rawCardPoints)
                  : 0;
                if (extraPts < 4) return null;
                return (
                  <div
                    aria-hidden="true"
                    data-testid="tressette-sciacquone-wave-fx"
                    className="pointer-events-none absolute inset-x-0 bottom-0 h-24 overflow-hidden rounded-b-xl z-20"
                  >
                    <svg
                      viewBox="0 0 600 90"
                      preserveAspectRatio="none"
                      className="w-[140%] h-full animate-sciacquone-wave"
                    >
                      <path
                        d="M0,46 C80,22 150,70 240,42 C320,16 400,66 490,38 C540,22 575,40 600,32 L600,90 L0,90 Z"
                        fill="rgba(56, 189, 248, 0.24)"
                      />
                      <path
                        d="M0,58 C95,36 175,78 270,50 C360,26 440,74 530,48 C565,38 585,46 600,44 L600,90 L0,90 Z"
                        fill="rgba(186, 230, 253, 0.22)"
                      />
                      <path
                        d="M0,46 C80,22 150,70 240,42 C320,16 400,66 490,38 C540,22 575,40 600,32"
                        fill="none"
                        stroke="rgba(224, 242, 254, 0.55)"
                        strokeWidth="2.5"
                      />
                    </svg>
                  </div>
                );
              })()}
            <div
              className={`relative z-10 max-h-[90dvh] overflow-y-auto rounded-xl bg-[#19120d] border p-4 sm:p-6 space-y-4 ${
                isRoundSummaryCappotto || isRoundSummaryIvan
                  ? 'border-[#34d399]/85'
                  : 'border-[#d4a74a]/40'
              }`}
            >
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <h2 className="font-display text-2xl font-bold text-[#fdf8ec]">
                    Riepilogo punti
                  </h2>
                  <p className="text-xs text-[#cbbba0] mt-0.5">
                    Mano {latestSummaryEntry.handNumber} · Soglia {match.rules.targetScore} pt
                  </p>
                </div>
                {latestSummaryEntry.exposedRemovedCard && (
                  <span className="inline-flex items-center gap-1 rounded-md bg-[#120d0a] border border-[#d4a74a]/40 px-2 py-1 text-[11px] font-mono-num text-[#e7c97f]">
                    <SuitEmblem
                      suit={latestSummaryEntry.exposedRemovedCard.suit}
                      className="w-3.5 h-3.5 shrink-0"
                    />
                    <span>
                      5 di {SUIT_LABELS[latestSummaryEntry.exposedRemovedCard.suit]} escluso
                    </span>
                  </span>
                )}
              </div>

              {/* Cappotto Banner */}
              {latestSummaryEntry.cappottoPlayerId &&
                (() => {
                  const maker = latestSummaryEntry.results.find(
                    (r) => r.playerId === latestSummaryEntry.cappottoPlayerId
                  );
                  return (
                    <div
                      data-testid="tressette-cappotto-banner"
                      className="relative rounded-lg bg-[#0f2419] border border-[#34d399]/75 px-3.5 py-2.5 text-xs text-[#6ee7b7]"
                    >
                      <TableEventFlashOverlay
                        variant="ivan"
                        roundedClass="rounded-lg"
                        surface="banner"
                      />
                      <div className="relative z-20 flex items-start gap-2">
                        <Sparkles className="w-4 h-4 shrink-0 mt-0.5 text-[#34d399]" />
                        <span>
                          <strong>Cappotto!</strong>{' '}
                          <strong className="text-[#fdf8ec]">{maker?.name ?? 'Un pirata'}</strong>{' '}
                          ha raggiunto 21 punti nella mano: prende <strong>0 pt</strong>, mentre
                          tutti gli altri subiscono <strong className="text-[#fca5a5]">+21 pt</strong>!
                        </span>
                      </div>
                    </div>
                  );
                })()}

              {/* Legge Ivan Banner */}
              {latestSummaryEntry.leggeIvanTriggered &&
                (() => {
                  const revived = latestSummaryEntry.results.filter((r) => r.revivedByLeggeIvan);
                  const revivePts = latestSummaryEntry.leggeIvanReviveScore;
                  if (latestSummaryEntry.leggeIvanPerpetualTriggered) {
                    return (
                      <div
                        data-testid="legge-ivan-perpetual-banner"
                        className="relative rounded-lg bg-[#0f2419] border border-[#34d399]/75 px-3.5 py-2.5 text-xs font-semibold text-[#6ee7b7]"
                      >
                        <TableEventFlashOverlay
                          variant="ivan"
                          roundedClass="rounded-lg"
                          surface="banner"
                        />
                        <span className="relative z-20 inline-flex items-center gap-1 align-baseline">
                          <span>Legge Ivan</span>
                          <InfinityPlusMark className="h-[0.68em] w-auto" />
                          <span>:</span>
                        </span>{' '}
                        <span className="relative z-20">
                          {revived[0]?.name ?? 'Ivan'} rientra in partita
                          {typeof revivePts === 'number' ? ` a ${revivePts} punti` : ''}, la Legge Ivan
                          resta attiva!
                        </span>
                      </div>
                    );
                  }
                  return (
                    <div
                      data-testid="tressette-legge-ivan-banner"
                      className="relative rounded-lg bg-[#0f2419] border border-[#34d399]/75 px-3.5 py-2.5 text-xs text-[#6ee7b7]"
                    >
                      <TableEventFlashOverlay
                        variant="ivan"
                        roundedClass="rounded-lg"
                        surface="banner"
                      />
                      <strong className="relative z-20">Legge Ivan attivata:</strong>{' '}
                      <span className="relative z-20">
                        {revived.map((r) => r.name).join(', ')}{' '}
                        {revived.length > 1 ? 'rientrano in partita' : 'rientra in partita'}
                        {typeof revivePts === 'number' ? ` a ${revivePts} punti` : ''}!
                      </span>
                    </div>
                  );
                })()}

              {/* Sciacquone Callout (when no Cappotto) */}
              {!latestSummaryEntry.cappottoPlayerId &&
                (() => {
                  const lastWinner = latestSummaryEntry.results.find((r) => r.wonLastTrick);
                  if (!lastWinner) return null;
                  const extraPts = Math.max(
                    0,
                    latestSummaryEntry.sciacquonePoints - lastWinner.rawCardPoints
                  );
                  const ptsWord = lastWinner.rawCardPoints === 1 ? 'punto' : 'punti';
                  const isHeavy = extraPts >= 4;
                  return (
                    <div
                      data-testid="tressette-sciacquone-banner"
                      className={`rounded-lg border px-3.5 py-2 text-xs ${
                        isHeavy
                          ? 'bg-[#0e202c] border-[#38bdf8]/55 text-[#e0f2fe]'
                          : 'bg-[#22180e] border-[#d4a74a]/45 text-[#e7dac2]'
                      }`}
                    >
                      <strong className={isHeavy ? 'text-[#7dd3fc]' : 'text-[#f5d078]'}>
                        {isHeavy ? '🌊 Sciacquone:' : 'Sciacquone:'}
                      </strong>{' '}
                      <strong className="text-[#fdf8ec]">{lastWinner.name}</strong> totalizza{' '}
                      <strong className="text-[#f5d078]">
                        <span className="font-mono-num">{lastWinner.rawCardPoints}</span> {ptsWord}
                      </strong>
                      {extraPts > 0 && (
                        <>
                          {' '}
                          + <strong className="font-mono-num text-[#f5d078]">{extraPts}</strong> di
                          resto
                        </>
                      )}
                      !
                    </div>
                  );
                })()}

              {/* Overtime Tiebreak Warning */}
              {latestSummaryEntry.tiebreakOvertimeTriggered &&
                (() => {
                  const tiedNames = (latestSummaryEntry.tiedWorstPlayerIds ?? [])
                    .map((id) => latestSummaryEntry.results.find((r) => r.playerId === id)?.name)
                    .filter((n): n is string => Boolean(n));
                  return (
                    <div
                      data-testid="tressette-overtime-banner"
                      className="rounded-lg bg-[#271b0d] border border-[#d4a74a]/55 px-3.5 py-2.5 text-xs text-[#f5d078] flex items-start gap-2"
                    >
                      <AlertTriangle className="w-4 h-4 text-[#d4a74a] shrink-0 mt-0.5" />
                      <span>
                        <strong>Spareggio al limite:</strong>{' '}
                        {tiedNames.length > 0 ? tiedNames.join(', ') : 'Più giocatori'} hanno
                        superato i {match.rules.targetScore} pt a pari merito — si gioca un&apos;altra
                        mano finché non emerge un unico perdente!
                      </span>
                    </div>
                  );
                })()}

              {/* Ranked Standings After Hand */}
              {(() => {
                const summaryRows = computeTressetteHandSummaryRows(latestSummaryEntry);
                return (
                  <div className="space-y-2">
                    {summaryRows.map(({ rank, result: r }) => {
                      const isRowCreator = creatorUidSet.has(r.playerId);
                      const scoreTone = getTressetteScoreTone(
                        r.totalScoreAfter,
                        match.rules.targetScore
                      );
                      const scoreClass = getTressetteScoreTextClass(scoreTone);
                      const hasRowStatus = Boolean(r.revivedByLeggeIvan || r.isCappottoMaker);
                      const rowBubble = getActiveReaction(r.playerId);
                      return (
                        <div
                          key={r.playerId}
                          className={`rounded-lg border px-3 sm:px-4 py-2.5 text-sm grid grid-cols-[minmax(0,1fr)_5.75rem_3.75rem] sm:grid-cols-[minmax(0,1fr)_7.5rem_4.25rem] gap-x-1.5 sm:gap-x-3 gap-y-1 items-center ${
                            isRowCreator
                              ? 'bg-gradient-to-r from-[#22170d] via-[#17100a] to-[#110c09] border-[#e7b952]/65'
                              : r.isCappottoMaker
                                ? 'bg-[#110c09] border-[#34d399]/60'
                                : 'bg-[#110c09] border-white/10'
                          }`}
                        >
                          <div className="col-start-1 flex items-center gap-1.5 min-w-0">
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
                            {isPerpetualLeggeIvanActiveForTressettePlayer(match, r.playerId) && (
                              <PerpetualIvanBadge playerId={r.playerId} compact />
                            )}
                          </div>

                          {hasRowStatus && (
                            <div
                              data-testid={`round-summary-status-${r.playerId}`}
                              className="col-start-2 flex flex-wrap items-center justify-center gap-x-1.5 text-center min-w-0 leading-none"
                            >
                              {r.revivedByLeggeIvan && (
                                <span
                                  data-testid={`legge-ivan-label-${r.playerId}`}
                                  className="text-[11px] sm:text-xs font-medium text-[#34d399] whitespace-nowrap inline-flex items-center gap-1"
                                >
                                  {latestSummaryEntry.leggeIvanPerpetualTriggered ? (
                                    <>
                                      <span>Legge Ivan</span>
                                      <InfinityPlusMark className="h-[0.66em] w-auto" />
                                    </>
                                  ) : (
                                    'Legge Ivan'
                                  )}
                                </span>
                              )}
                              {r.isCappottoMaker && (
                                <span className="text-[11px] sm:text-xs font-semibold text-[#6ee7b7] whitespace-nowrap">
                                  Cappotto!
                                </span>
                              )}
                            </div>
                          )}

                          {r.wonLastTrick && (
                            <span
                              className={`col-start-1 ${
                                hasRowStatus ? 'row-start-2' : ''
                              } pl-6 text-[11px] font-medium text-[#f5d078] whitespace-nowrap`}
                            >
                              Ultima presa
                            </span>
                          )}

                          <span
                            className={`col-start-2 ${
                              hasRowStatus ? 'row-start-2' : 'row-start-1'
                            } text-center font-mono-num text-xs whitespace-nowrap ${
                              r.isCappottoMaker
                                ? 'text-[#6ee7b7] font-semibold'
                                : r.pointsDelta === 0
                                  ? 'text-[#a6957a]'
                                  : r.pointsDelta >= 11
                                    ? 'text-[#f87171] font-semibold'
                                    : 'text-[#f87171]'
                            }`}
                          >
                            {r.pointsDelta} pt
                          </span>

                          <span
                            className={`col-start-3 ${
                              hasRowStatus ? 'row-start-2' : 'row-start-1'
                            } text-right font-mono-num text-xs whitespace-nowrap ${
                              r.revivedByLeggeIvan ? 'text-[#6ee7b7] font-semibold' : scoreClass
                            }`}
                          >
                            {r.totalScoreAfter} pt
                          </span>

                          {rowBubble && (
                            <div
                              key={rowBubble.key}
                              data-testid={`round-summary-reaction-${r.playerId}`}
                              className="col-span-3 mt-0.5 flex items-center pl-6"
                            >
                              <span className="animate-emote-pop inline-flex items-center gap-1 rounded-full bg-[#19120d] border border-[#d4a74a] px-2.5 py-0.5 text-[11px] font-semibold text-[#fdf8ec] shadow-md">
                                <span>{rowBubble.emoji}</span>
                                <span>{rowBubble.text}</span>
                              </span>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                );
              })()}

              {!isOnline &&
                handDecisionsRef.current.roundIndex === match.roundIndex &&
                handDecisionsRef.current.plays.length > 0 && (
                  <MaestroAnalysisPanel
                    testIdPrefix="tressette-maestro-analysis"
                    open={maestroAnalysisOpen}
                    review={maestroReview}
                    onToggle={() => {
                      if (maestroAnalysisOpen) {
                        setMaestroAnalysisOpen(false);
                        return;
                      }
                      const rec = handDecisionsRef.current;
                      if (!maestroReview || maestroReview.handNumber !== rec.handNumber) {
                        setMaestroReview(analyzeTressetteHandWithMaestro(rec));
                      }
                      setMaestroAnalysisOpen(true);
                    }}
                  />
                )}

              {!isOnline || isHost ? (
                <button
                  type="button"
                  data-testid="tressette-next-hand-btn"
                  disabled={isIvanOverlayBlocking}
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
                      return startNextTressetteHand(current);
                    });
                  }}
                  className="w-full py-3 rounded-lg bg-[#d4a74a] text-[#140e09] font-semibold text-sm hover:bg-[#e5b95f] disabled:opacity-60 disabled:cursor-not-allowed cursor-pointer touch-manipulation"
                >
                  Prossima Mano
                </button>
              ) : (
                <div className="w-full rounded-lg border border-[#d4a74a]/30 bg-[#110c09] py-3 px-4 text-center text-xs text-[#e7c97f]">
                  In attesa che il capitano avvii la prossima mano...
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Game Over Modal */}
      {match.phase === 'GAME_OVER' && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 animate-modal-backdrop"
          role="dialog"
          aria-modal="true"
          data-testid="tressette-game-over-modal"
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
              <div className="text-sm text-[#cbbba0] mt-1.5 space-y-0.5">
                <p>
                  {match.winnerIds.length > 1 ? 'Vincitori:' : 'Vincitore:'}{' '}
                  <strong className="text-[#f5d078]">
                    {match.players
                      .filter((p) => match.winnerIds.includes(p.id))
                      .map((p) => p.name)
                      .join(', ')}
                  </strong>
                </p>
                {match.loserId &&
                  (() => {
                    const loser = match.players.find((p) => p.id === match.loserId);
                    if (!loser) return null;
                    return (
                      <p className="text-xs text-[#fca5a5]">
                        Perdente: <strong>{loser.name}</strong>
                      </p>
                    );
                  })()}
              </div>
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
                !isOnline && completedMatchRecord && onOpenMatchReview
                  ? () => onOpenMatchReview(completedMatchRecord)
                  : undefined
              }
              savedForLaterReview={isOnline && savedToGameLog}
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
                  const standingBubble = getActiveReaction(s.playerId);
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
                                onClick={() =>
                                  onOpenPlayerProfile(verifiedAccountsByUid[s.playerId])
                                }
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
                          {s.isBot && <span className="text-[10px] text-[#9e8d73]">Bot</span>}
                        </div>

                        <div className="flex items-center gap-2 shrink-0">
                          {(() => {
                            const formattedElo =
                              isOnline && isRankedMatch
                                ? formatMatchEloDelta(matchEloUpdates?.[s.playerId])
                                : null;
                            if (!formattedElo) return null;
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

                          <span
                            data-testid={`final-score-${s.playerId}`}
                            className={`font-mono-num tabular-nums font-bold min-w-[3.25rem] text-right ${
                              s.isWinner
                                ? 'text-[#34d399]'
                                : s.isLast
                                  ? 'text-[#f87171]'
                                  : 'text-[#f5d078]'
                            }`}
                          >
                            {s.score} pt
                          </span>
                        </div>
                      </div>

                      {standingBubble && (
                        <div
                          key={standingBubble.key}
                          data-testid={`game-over-reaction-${s.playerId}`}
                          className="mt-1.5 flex items-center pl-6"
                        >
                          <span className="animate-emote-pop inline-flex items-center gap-1 rounded-full bg-[#19120d] border border-[#d4a74a] px-2.5 py-0.5 text-[11px] font-semibold text-[#fdf8ec] shadow-md">
                            <span>{standingBubble.emoji}</span>
                            <span>{standingBubble.text}</span>
                          </span>
                        </div>
                      )}

                      {s.awards.length > 0 && (
                        <div className="flex flex-wrap gap-1.5 mt-1.5">
                          {s.awards.map((award, aIdx) => {
                            const countSuffix = getTressetteFinalStandingsAwardSuffix(award);
                            return (
                              <StandingsBadgeButton
                                key={award.id}
                                playerId={s.playerId}
                                award={award}
                                definitions={TRESSETTE_AWARD_DEFINITIONS}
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

      <TressetteHistoryDrawer
        isOpen={historyOpen}
        onClose={() => setHistoryOpen(false)}
        history={match.history}
        targetScore={match.rules.targetScore}
      />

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
            humanName || match.players.find((p) => p.id === humanId)?.name || 'Pirata'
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

export default TressetteTable;
