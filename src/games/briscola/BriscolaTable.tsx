import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUpDown,
  Award,
  Check,
  Crown,
  Eye,
  Gavel,
  Lock,
  Minus,
  Plus,
  Sparkles,
  TrendingDown,
  TrendingUp,
} from 'lucide-react';
import { buildCardDef, SUIT_LABELS } from '../../data/deck';
import { PirateCard } from '../../components/PirateCard';
import { SuitEmblem } from '../../components/SuitArtwork';
import { TableFeltBackground } from '../../components/TableFeltBackground';
import { RoomLiveChat } from '../../components/RoomLiveChat';
import { EloMilestoneModal } from '../../components/EloMilestoneModal';
import { PlayerIdentityBadge } from '../../components/VerifiedAccountBadge';
import { PlayerAvatar } from '../../components/PlayerAvatar';
import { INITIAL_ELO, type PirateTitleCode } from '../elo';
import {
  RANKED_SOLO_MIN_BOTS,
  type AbandonVerdict,
  type AvatarId,
} from '../../services/accountProtocol';
import type { RealtimePlayerEloDelta } from '../../services/realtimeProtocol';
import type { TableBackResult } from '../../utils/androidBackButton';
import { formatMatchEloDelta } from '../../utils/eloDisplay';
import { evaluateBriscolaSoloAbandonStatus } from '../../utils/soloAbandonPenalty';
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
  BID_BALANCE_BANNER_DURATION_MS,
  BRISCOLA_QUICK_REACTIONS,
  computeTrickCollectionVector,
  getCardFlightOrigin,
  getCenterTrickDragUiState,
  getCounterClockwiseOpponentLayout,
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
import type { EngineSuit } from '../bisca/biscaEngine';
import {
  advanceAfterBriscolaTrick,
  BRISCOLA_AWARD_DEFINITIONS,
  BRISCOLA_MAX_BID,
  BRISCOLA_MAX_REACTIONS_PER_TRICK,
  BRISCOLA_MIN_BID,
  BRISCOLA_TOTAL_HAND_POINTS,
  callBriscolaCard,
  canPassBriscolaAuction,
  canRevealBriscolaPartner,
  clearBriscolaPremove,
  computeBriscolaStandings,
  getBriscolaAuctionBidBounds,
  getBriscolaAuctionTimeoutAction,
  getBriscolaCardPoints,
  getBriscolaFinalStandingsAwardSuffix,
  getBriscolaPublicLivePoints,
  getBriscolaTrickPoints,
  getBriscolaTrickReactionKey,
  getExecutableBriscolaPremove,
  passBriscolaAuction,
  playBriscolaCard,
  resolveBriscolaTrickWinner,
  revealBriscolaPartner,
  startNextBriscolaHand,
  submitBriscolaBid,
  type BriscolaMatchState,
  type BriscolaPlayedCard,
  type BriscolaPremove,
} from './briscolaEngine';
import {
  chooseBriscolaBotAuctionAction,
  chooseBriscolaBotCalledCard,
  chooseBriscolaBotPlay,
  getBriscolaTimeoutDifficultyForElo,
  shouldBriscolaBotRevealPartner,
} from './briscolaAi';
import {
  BRISCOLA_BOT_PHRASE_PAUSE_MS,
  chooseBriscolaAnytimeBeersBotReaction,
  chooseBriscolaImpatientBotReaction,
  evaluateBriscolaBotHandSummaryReaction,
  evaluateBriscolaBotPrePlayReaction,
  evaluateBriscolaBotRevealReaction,
  evaluateBriscolaBotTrickReaction,
} from './briscolaBotReactions';
import { BriscolaHistoryDrawer } from './BriscolaHistoryDrawer';
import {
  analyzeBriscolaHandWithMaestro,
  type BriscolaInitialHandSnapshot,
  type BriscolaMaestroHandAnalysis,
  type BriscolaRecordedPlay,
} from './briscolaMaestroAnalysis';
import {
  BRISCOLA_CALL_RANKS,
  BRISCOLA_CALL_SUITS,
  BRISCOLA_REVEAL_PAUSE_DURATION_MS,
  buildBriscolaMobileHandRows,
  computeBriscolaHandSummaryRows,
  formatBriscolaCardFullLabel,
  formatBriscolaCardShortLabel,
  formatBriscolaRankButtonLabel,
  formatBriscolaRoleLabel,
  formatBriscolaSignedScore,
  getBriscolaAuctionSeatStatus,
  getBriscolaDefenderTargetPoints,
  getBriscolaDesktopHandLayout,
  getBriscolaHandOutcomeForViewer,
  getBriscolaOpponentDesktopOverlapClass,
  getBriscolaOpponentMobileOverlapClass,
  getBriscolaScoreTextClass,
  getBriscolaScoreTone,
  getBriscolaTrickTimings,
  getBriscolaViewerRoleTarget,
  getNextBriscolaSortMode,
  getPreferredBriscolaCallSuit,
  isBriscolaCaricoTrumpCut,
  resolveBriscolaPremoveConfirmationTransition,
  resolveBriscolaTableKeyAction,
  sortBriscolaDisplayHand,
  type BriscolaHandSortMode,
} from './briscolaUiHelpers';

export interface OnlineBriscolaActions {
  bid: (amount: number, roundIndex: number, turnIndex: number) => boolean;
  pass: (roundIndex: number, turnIndex: number) => boolean;
  callCard: (cardId: string, roundIndex: number) => boolean;
  revealPartner: (roundIndex: number) => boolean;
  playCard: (cardId: string, roundIndex: number, turnIndex: number) => boolean;
  setPremove: (cardId: string, roundIndex: number) => boolean;
  clearPremove: (roundIndex: number) => boolean;
  nextRound: (roundIndex: number) => boolean;
}

export interface BriscolaTableProps {
  match: BriscolaMatchState;
  humanId: string;
  humanName?: string;
  humanElo?: number | null;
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
  onlineActions?: OnlineBriscolaActions;
  onMatchTransition: (
    updater: (current: BriscolaMatchState) => BriscolaMatchState | null
  ) => Promise<boolean> | boolean | void;
  onRestartMatch: () => void;
  onOpenRules: () => void;
  onLeave: () => void;
  onOpenMatchReview?: (record: RecordedMatchForReview) => void;
  onRegisterBackHandler?: (handler: (() => TableBackResult) | null) => void;
}

export const BriscolaTable: React.FC<BriscolaTableProps> = ({
  match,
  humanId,
  humanName,
  humanElo = null,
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
    premove: BriscolaPremove | null;
  } | null>(null);
  const premoveOpSeqRef = useRef(0);
  const cancelingPremoveRef = useRef(false);
  const [driverRetryTick, setDriverRetryTick] = useState(0);
  const [beersCycleTick, setBeersCycleTick] = useState(0);
  const [selectedCardId, setSelectedCardId] = useState<string | null>(null);
  const [sortMode, setSortMode] = useState<BriscolaHandSortMode>('deal');
  const [confirmBotId, setConfirmBotId] = useState<string | null>(null);
  const [botMenuOppId, setBotMenuOppId] = useState<string | null>(null);
  const [pendingAbandonTarget, setPendingAbandonTarget] = useState<{
    id: string;
    name: string;
  } | null>(null);
  const [confirmLeaveOpen, setConfirmLeaveOpen] = useState(false);

  // Auction & Call-Card local drafts
  const [bidDraft, setBidDraft] = useState<number>(BRISCOLA_MIN_BID);
  const [callSuitDraft, setCallSuitDraft] = useState<EngineSuit>('bastoni');
  const [callCardDraftId, setCallCardDraftId] = useState<string | null>(null);
  const [confirmRevealArmed, setConfirmRevealArmed] = useState(false);
  const bidHoldTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const bidHoldIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const bidPointerHandledRef = useRef(false);
  const bidBoundsRef = useRef<{ minBid: number; maxBid: number } | null>(null);
  type BriscolaDecisionBanner =
    | {
        kind: 'auction_won';
        key: string;
        callerName: string;
        auctionBid: number;
        isHumanCaller: boolean;
        expiresAt: number;
      }
    | {
        kind: 'card_called';
        key: string;
        callerName: string;
        auctionBid: number;
        calledCard: NonNullable<BriscolaMatchState['calledCard']>;
        briscolaSuit: EngineSuit;
        expiresAt: number;
      }
    | {
        kind: 'partner_revealed';
        key: string;
        text: string;
        isSolo: boolean;
        revealedBy: 'manual' | 'card_played' | null;
        expiresAt: number;
      };
  const [decisionBanner, setDecisionBanner] = useState<BriscolaDecisionBanner | null>(null);
  const [dismissedRevealKey, setDismissedRevealKey] = useState<string | null>(null);
  const prevDecisionStateRef = useRef<{
    phase: BriscolaMatchState['phase'];
    roundIndex: number;
    partnerRevealed: boolean;
  }>({
    phase: match.phase,
    roundIndex: match.roundIndex,
    partnerRevealed: match.partnerRevealed,
  });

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
    return evaluateBriscolaSoloAbandonStatus(match, humanId);
  }, [isOnline, isRankedMatch, isHost, match, humanId]);

  const [nowMs, setNowMs] = useState(() => Date.now());
  const [lastCompletedTrick, setLastCompletedTrick] = useState<{
    cards: BriscolaPlayedCard[];
    winnerId: string | null;
    winnerName: string;
    trickPoints: number;
    roundIndex: number;
  } | null>(null);
  const [showLastTrick, setShowLastTrick] = useState(false);
  const [trickCollecting, setTrickCollecting] = useState(false);
  const playedSummarySoundHandRef = useRef<number | null>(null);
  const initializedFreshMatchRef = useRef<boolean>(false);
  const lastBotImpatientTurnKeyRef = useRef<string>('');
  const lastBotPlayReactionKeyRef = useRef<string>('');
  const pendingBotPlayTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastBotTrickReactionKeyRef = useRef<string>('');
  const lastBotRevealReactionRoundRef = useRef<number | null>(null);
  const lastBotSummaryReactionHandRef = useRef<number | null>(null);
  const lastManualRoundByBotRef = useRef<Record<string, number>>({});
  const lastShuffledHandKeyRef = useRef<string>('');
  const pendingBotTimersRef = useRef<Set<ReturnType<typeof setTimeout>>>(new Set());
  const unmountedRef = useRef<boolean>(false);
  const latestPlayersRef = useRef(match.players);
  latestPlayersRef.current = match.players;
  const prevMatchRef = useRef<BriscolaMatchState>(match);
  const prevTrickCompleteSigRef = useRef<string>('');
  const prevRevealedKeyRef = useRef<string | null>(null);

  useEffect(() => {
    unmountedRef.current = false;
    const timers = pendingBotTimersRef.current;
    return () => {
      unmountedRef.current = true;
      if (pendingBotPlayTimerRef.current !== null) {
        clearTimeout(pendingBotPlayTimerRef.current);
        pendingBotPlayTimerRef.current = null;
      }
      timers.forEach(clearTimeout);
      timers.clear();
    };
  }, []);

  const turnKey = `${match.roundIndex}-${match.trickIndex}-${match.phase}-${match.turnIndex}-${match.auction.actions.length}-${match.tableTrick.length}`;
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

  // Strict viewer-safe role visibility (never leaks partner/solo pre-reveal, even offline!)
  const viewerIsCaller = match.callerId === humanPlayer.id;
  const viewerIsSecretPartner = Boolean(
    !match.isSoloCall &&
      match.partnerId === humanPlayer.id &&
      match.calledCard
  );
  const viewerKnowsSolo = Boolean(
    match.isSoloCall && (match.partnerRevealed || viewerIsCaller)
  );
  const publicPartnerId =
    match.partnerRevealed && !match.isSoloCall ? match.partnerId : null;
  const canHumanRevealNow =
    !isMissingOnlineSeat && canRevealBriscolaPartner(match, humanPlayer.id);

  const isHumanTurnAuction =
    !isMissingOnlineSeat &&
    match.phase === 'AUCTION' &&
    activePlayer?.id === humanPlayer.id;
  const isHumanTurnCallCard =
    !isMissingOnlineSeat &&
    match.phase === 'CALL_CARD' &&
    match.callerId === humanPlayer.id;

  const auctionBounds = useMemo(
    () => getBriscolaAuctionBidBounds(match.auction),
    [match.auction]
  );
  bidBoundsRef.current = auctionBounds;
  const canHumanPassAuction = useMemo(
    () => isHumanTurnAuction && canPassBriscolaAuction(match, humanPlayer.id),
    [isHumanTurnAuction, match, humanPlayer.id]
  );

  const stopBidHold = useCallback(() => {
    if (bidHoldTimeoutRef.current !== null) {
      clearTimeout(bidHoldTimeoutRef.current);
      bidHoldTimeoutRef.current = null;
    }
    if (bidHoldIntervalRef.current !== null) {
      clearInterval(bidHoldIntervalRef.current);
      bidHoldIntervalRef.current = null;
    }
  }, []);

  const stepBidDraft = useCallback((delta: number) => {
    const bounds = bidBoundsRef.current;
    if (!bounds) return;
    setBidDraft((v) => Math.max(bounds.minBid, Math.min(bounds.maxBid, v + delta)));
  }, []);

  const startBidHold = useCallback(
    (delta: number) => {
      stopBidHold();
      stepBidDraft(delta);
      bidHoldTimeoutRef.current = setTimeout(() => {
        bidHoldTimeoutRef.current = null;
        bidHoldIntervalRef.current = setInterval(() => {
          stepBidDraft(delta);
        }, 75);
      }, 380);
    },
    [stepBidDraft, stopBidHold]
  );

  useEffect(() => {
    if (!isHumanTurnAuction) {
      stopBidHold();
    }
  }, [isHumanTurnAuction, match.roundIndex, match.turnIndex, stopBidHold]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    window.addEventListener('pointerup', stopBidHold);
    window.addEventListener('pointercancel', stopBidHold);
    return () => {
      stopBidHold();
      window.removeEventListener('pointerup', stopBidHold);
      window.removeEventListener('pointercancel', stopBidHold);
    };
  }, [stopBidHold]);

  useEffect(() => {
    if (!canHumanRevealNow || !confirmRevealArmed) {
      if (!canHumanRevealNow && confirmRevealArmed) {
        setConfirmRevealArmed(false);
      }
      return;
    }
    const timer = setTimeout(() => setConfirmRevealArmed(false), 2500);
    return () => clearTimeout(timer);
  }, [confirmRevealArmed, canHumanRevealNow]);

  useEffect(() => {
    setConfirmRevealArmed(false);
  }, [match.phase, match.roundIndex]);

  // Sync bid draft to valid minBid whenever auction advances
  useEffect(() => {
    if (match.phase !== 'AUCTION' || !auctionBounds) return;
    setBidDraft(auctionBounds.minBid);
  }, [match.phase, match.roundIndex, auctionBounds?.minBid]);

  // Initialize Call-Card suit tab to the human's deepest suit when entering CALL_CARD
  useEffect(() => {
    if (!isHumanTurnCallCard) {
      setCallCardDraftId(null);
      return;
    }
    setCallSuitDraft(getPreferredBriscolaCallSuit(humanPlayer.hand));
    setCallCardDraftId(null);
  }, [isHumanTurnCallCard, match.roundIndex, humanPlayer.hand]);

  const humanHandCardIdSet = useMemo(
    () => new Set(humanPlayer.hand.map((c) => c.id)),
    [humanPlayer.hand]
  );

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

  const isDecisionPauseActive =
    Boolean(decisionBanner) && (match.phase === 'CALL_CARD' || match.phase === 'PLAYING');
  const isDecisionPauseActiveRef = useRef(isDecisionPauseActive);
  isDecisionPauseActiveRef.current = isDecisionPauseActive;
  const decisionPauseSecondsLeft = decisionBanner
    ? Math.max(1, Math.ceil((decisionBanner.expiresAt - nowMs) / 1000))
    : 0;

  const canHumanPlayNow =
    !isMissingOnlineSeat &&
    !isDecisionPauseActive &&
    match.phase === 'PLAYING' &&
    activePlayer?.id === humanPlayer.id &&
    !isActiveSingleCardHand;

  const canHumanPremoveNow =
    !isMissingOnlineSeat &&
    (match.phase === 'PLAYING' || match.phase === 'TRICK_COMPLETE') &&
    (match.phase === 'TRICK_COMPLETE' ||
      activePlayer?.id !== humanPlayer.id ||
      isDecisionPauseActive) &&
    humanPlayer.hand.length > 1 &&
    !humanLockedPremove;

  const isMyActiveTurnAnyPhase =
    isHumanTurnAuction || (isHumanTurnCallCard && !isDecisionPauseActive) || canHumanPlayNow;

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
  const currentReactionScopeKey = getBriscolaTrickReactionKey(match);

  const { savedToGameLog, completedMatchRecord } = useMatchReviewRecorder({
    gameType: 'briscola_chiamata',
    match,
    humanId: humanPlayer.id,
    humanName: humanPlayer.name,
    isOnline,
    isRankedMatch,
  });

  const initialHandSnapshotRef = useRef<BriscolaInitialHandSnapshot | null>(null);
  const humanPlaysRef = useRef<{ roundIndex: number; plays: BriscolaRecordedPlay[] }>({
    roundIndex: -1,
    plays: [],
  });
  const [maestroAnalysisOpen, setMaestroAnalysisOpen] = useState(false);
  const [maestroAnalysis, setMaestroAnalysis] = useState<BriscolaMaestroHandAnalysis | null>(
    null
  );

  const recordOfflineHumanPlay = useCallback(
    (stateBefore: BriscolaMatchState, actorId: string, cardId: string) => {
      if (isOnline || actorId !== humanPlayer.id) return;
      const actor = stateBefore.players.find((p) => p.id === actorId);
      const chosenCard = actor?.hand.find((c) => c.id === cardId);
      if (!actor || !chosenCard || actor.hand.length <= 1) return;
      if (humanPlaysRef.current.roundIndex !== stateBefore.roundIndex) {
        humanPlaysRef.current = { roundIndex: stateBefore.roundIndex, plays: [] };
      }
      const trickNumber = stateBefore.trickIndex + 1;
      if (humanPlaysRef.current.plays.some((p) => p.trickNumber === trickNumber)) return;
      humanPlaysRef.current.plays.push({
        trickNumber,
        stateBefore: structuredClone(stateBefore),
        chosenCard,
      });
    },
    [isOnline, humanPlayer.id]
  );

  // Offline-only capture of player's own initial 8 cards + auction choices for optional post-hand Maestro analysis
  useEffect(() => {
    if (isOnline) return;
    if (
      match.phase === 'AUCTION' &&
      match.auction.actions.length === 0 &&
      humanPlayer.hand.length === 8 &&
      initialHandSnapshotRef.current?.roundIndex !== match.roundIndex
    ) {
      initialHandSnapshotRef.current = {
        roundIndex: match.roundIndex,
        handNumber: match.roundIndex + 1,
        dealerIndex: match.dealerIndex,
        openerIndex: match.auction.openerIndex,
        humanId: humanPlayer.id,
        humanInitialHand: [...humanPlayer.hand],
        playersAtHandStart: match.players.map((p) => ({
          id: p.id,
          name: p.name,
          isBot: p.isBot,
          score: p.score,
        })),
        rules: match.rules,
        humanMaxBid: null,
        humanFolded: false,
        humanWonAuction: false,
        humanCalledCard: null,
        winningAuctionBid: null,
        winningCallerId: null,
      };
      return;
    }

    const snap = initialHandSnapshotRef.current;
    if (!snap || snap.roundIndex !== match.roundIndex) return;

    let humanMaxBid: number | null = snap.humanMaxBid;
    for (const act of match.auction.actions) {
      if (
        act.playerId === humanPlayer.id &&
        act.type === 'bid' &&
        typeof act.amount === 'number'
      ) {
        if (humanMaxBid === null || act.amount > humanMaxBid) {
          humanMaxBid = act.amount;
        }
      }
    }
    snap.humanMaxBid = humanMaxBid;
    snap.humanFolded = match.auction.passedPlayerIds.includes(humanPlayer.id);
    snap.winningAuctionBid = match.auctionBid ?? match.auction.highestBid;
    snap.winningCallerId = match.callerId ?? match.auction.highestBidderId;
    snap.humanWonAuction = match.callerId === humanPlayer.id;
    snap.humanCalledCard = match.callerId === humanPlayer.id ? match.calledCard : null;
  }, [
    isOnline,
    match.phase,
    match.roundIndex,
    match.dealerIndex,
    match.auction.openerIndex,
    match.auction.actions,
    match.auction.passedPlayerIds,
    match.auction.highestBid,
    match.auction.highestBidderId,
    match.auctionBid,
    match.callerId,
    match.calledCard,
    match.players,
    match.rules,
    humanPlayer.id,
    humanPlayer.hand,
  ]);

  useEffect(() => {
    setMaestroAnalysisOpen(false);
    setMaestroAnalysis(null);
  }, [match.phase, match.roundIndex]);

  const isWaitingOtherHumanOnline = Boolean(
    isOnline &&
      onNudgeTurn &&
      !isDecisionPauseActive &&
      (match.phase === 'AUCTION' || match.phase === 'CALL_CARD' || match.phase === 'PLAYING') &&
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
    handKey: currentReactionScopeKey,
    reactions,
    botReaction,
    reactionCountsThisHand,
    maxReactionsPerScope: BRISCOLA_MAX_REACTIONS_PER_TRICK,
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
    isMyTurn: isMyActiveTurnAnyPhase,
    vibrationEnabled,
  });

  const resolvedTrickWinnerId = useMemo(() => {
    if (match.lastTrickWinnerId) return match.lastTrickWinnerId;
    if (match.phase === 'TRICK_COMPLETE' && match.tableTrick.length > 0 && match.briscolaSuit) {
      return resolveBriscolaTrickWinner(match.tableTrick, match.briscolaSuit).playerId;
    }
    return null;
  }, [match.lastTrickWinnerId, match.phase, match.tableTrick, match.briscolaSuit]);

  const resolvedTrickMessage = useMemo(() => {
    if (match.lastTrickMessage) return match.lastTrickMessage;
    if (match.phase === 'TRICK_COMPLETE' && resolvedTrickWinnerId) {
      const winner = match.players.find((p) => p.id === resolvedTrickWinnerId);
      const pts = getBriscolaTrickPoints(match.tableTrick);
      if (!winner) return null;
      return pts > 0 ? `Prende ${winner.name}! (+${pts} pt)` : `Prende ${winner.name}!`;
    }
    return null;
  }, [match.lastTrickMessage, match.phase, resolvedTrickWinnerId, match.players, match.tableTrick]);

  const isFinalTrickOfHand =
    match.phase === 'TRICK_COMPLETE' && match.players.every((p) => p.hand.length === 0);

  const isRevealOnCompletedTrick =
    match.phase === 'TRICK_COMPLETE' &&
    match.partnerRevealed &&
    match.partnerRevealedBy === 'card_played' &&
    match.partnerRevealedTrickIndex === match.trickIndex &&
    (match.partnerRevealedTableLength ?? -1) === match.players.length - 1;

  const trickTimings = useMemo(
    () => getBriscolaTrickTimings(match.tableTrick, isFinalTrickOfHand, isRevealOnCompletedTrick),
    [match.tableTrick, isFinalTrickOfHand, isRevealOnCompletedTrick]
  );

  // Reset match-scoped trackers on a brand new match
  const isAtFreshMatchStart =
    match.history.length === 0 &&
    match.roundIndex === 0 &&
    match.trickIndex === 0 &&
    match.auction.actions.length === 0 &&
    match.phase === 'AUCTION';

  useEffect(() => {
    if (isAtFreshMatchStart) {
      if (!initializedFreshMatchRef.current) {
        initializedFreshMatchRef.current = true;
        lastBotImpatientTurnKeyRef.current = '';
        lastBotPlayReactionKeyRef.current = '';
        lastBotTrickReactionKeyRef.current = '';
        lastBotRevealReactionRoundRef.current = null;
        lastBotSummaryReactionHandRef.current = null;
        lastManualRoundByBotRef.current = {};
        lastShuffledHandKeyRef.current = '';
        playedSummarySoundHandRef.current = null;
        prevRevealedKeyRef.current = null;
        prevDecisionStateRef.current = {
          phase: match.phase,
          roundIndex: match.roundIndex,
          partnerRevealed: match.partnerRevealed,
        };
        setDecisionBanner(null);
        setDismissedRevealKey(null);
        resetReactionsState();
        resetNudgeState();
      }
    } else {
      initializedFreshMatchRef.current = false;
    }
  }, [isAtFreshMatchStart, resetReactionsState, resetNudgeState]);

  const scheduleBotReaction = useCallback(
    (botId: string, emoji: string, text: string, delayMs: number) => {
      scheduleReactionBubble(botId, emoji, text, 'bot', delayMs);
    },
    [scheduleReactionBubble]
  );

  // Reveal SFX, vibration & offline bot banter once per hand reveal (independent from banner timer)
  useEffect(() => {
    if (match.phase !== 'PLAYING' && match.phase !== 'TRICK_COMPLETE') return;
    if (!match.partnerRevealed || !match.callerId) return;
    const revKey = `${match.roundIndex}:${match.isSoloCall ? 'solo' : match.partnerId ?? 'unknown'}`;
    if (prevRevealedKeyRef.current === revKey) return;
    prevRevealedKeyRef.current = revKey;

    soundFx.playCrewRevealFanfare();
    if (vibrationEnabled) {
      triggerMobileVibration([35, 30, 55]);
    }

    if (!isOnline && lastBotRevealReactionRoundRef.current !== match.roundIndex) {
      lastBotRevealReactionRoundRef.current = match.roundIndex;
      const revealerId = match.isSoloCall ? match.callerId : match.partnerId ?? match.callerId;
      const scopeKey = getBriscolaTrickReactionKey(match);
      const decision = evaluateBriscolaBotRevealReaction({
        revealerId,
        isSoloCall: match.isSoloCall,
        players: match.players,
        botPersonalities: Boolean(match.rules.botPersonalities),
        reactionCountsThisRound: getBotReactionCountsForRound(scopeKey),
      });
      if (decision && consumeBotReactionForRound(scopeKey, decision.botId)) {
        lastManualRoundByBotRef.current[decision.botId] = match.roundIndex;
        scheduleBotReaction(decision.botId, decision.reaction.emoji, decision.reaction.text, 420);
      }
    }
  }, [
    match.phase,
    match.roundIndex,
    match.partnerRevealed,
    match.isSoloCall,
    match.callerId,
    match.partnerId,
    match.players,
    match.rules.botPersonalities,
    isOnline,
    vibrationEnabled,
    getBotReactionCountsForRound,
    consumeBotReactionForRound,
    scheduleBotReaction,
  ]);

  // 5s decision banners (auction won + bid, called card, partner/solo reveal) aligned with Bisca bid-balance timer
  useEffect(() => {
    const prev = prevDecisionStateRef.current;
    prevDecisionStateRef.current = {
      phase: match.phase,
      roundIndex: match.roundIndex,
      partnerRevealed: match.partnerRevealed,
    };

    const caller = match.players.find((p) => p.id === match.callerId);
    const callerName = caller?.name ?? 'Il chiamante';
    const buildRevealBanner = (expiresAt: number): BriscolaDecisionBanner => {
      const partner =
        !match.isSoloCall && match.partnerId
          ? match.players.find((p) => p.id === match.partnerId)
          : null;
      const text = match.isSoloCall
        ? `${callerName} gioca 1vsALL!`
        : `${partner?.name ?? 'Il socio'} è il Socio di ${callerName}!`;
      return {
        kind: 'partner_revealed',
        key: `reveal:${match.roundIndex}:${match.isSoloCall ? 'solo' : match.partnerId ?? 'unknown'}`,
        text,
        isSolo: match.isSoloCall,
        revealedBy: match.partnerRevealedBy ?? null,
        expiresAt,
      };
    };

    if (
      match.phase === 'AUCTION' ||
      match.phase === 'ROUND_SUMMARY' ||
      match.phase === 'GAME_OVER'
    ) {
      setDecisionBanner(null);
      setDismissedRevealKey(null);
      return;
    }

    if (isOnline) {
      if (bidPauseUntil === null) {
        setDecisionBanner(null);
        return;
      }
      const localExpiresAt = bidPauseUntil - serverClockOffsetMs;
      const now = Date.now();
      if (localExpiresAt <= now) {
        setDecisionBanner(null);
        return;
      }
      setNowMs(now);

      if (match.phase === 'CALL_CARD' && match.auctionBid !== null) {
        setDecisionBanner({
          kind: 'auction_won',
          key: `auction_won:${match.roundIndex}:${match.callerId ?? ''}:${match.auctionBid}`,
          callerName,
          auctionBid: match.auctionBid,
          isHumanCaller: match.callerId === humanPlayer.id,
          expiresAt: localExpiresAt,
        });
        return;
      }
      if ((match.phase === 'PLAYING' || match.phase === 'TRICK_COMPLETE') && match.partnerRevealed) {
        setDecisionBanner(buildRevealBanner(localExpiresAt));
        return;
      }
      if (match.phase === 'PLAYING' && match.calledCard && match.briscolaSuit && match.auctionBid !== null) {
        setDecisionBanner({
          kind: 'card_called',
          key: `card_called:${match.roundIndex}:${match.calledCard.id}`,
          callerName,
          auctionBid: match.auctionBid,
          calledCard: match.calledCard,
          briscolaSuit: match.briscolaSuit,
          expiresAt: localExpiresAt,
        });
        return;
      }
      setDecisionBanner(null);
      return;
    }

    // Offline transitions: exact 5s pause mirroring Bisca's BID_BALANCE_BANNER_DURATION_MS
    const now = Date.now();
    if (
      prev.phase === 'AUCTION' &&
      match.phase === 'CALL_CARD' &&
      prev.roundIndex === match.roundIndex &&
      match.auctionBid !== null
    ) {
      if (caller?.isBot) {
        setNowMs(now);
        setDecisionBanner({
          kind: 'auction_won',
          key: `auction_won:${match.roundIndex}:${match.callerId ?? ''}:${match.auctionBid}`,
          callerName,
          auctionBid: match.auctionBid,
          isHumanCaller: false,
          expiresAt: now + BID_BALANCE_BANNER_DURATION_MS,
        });
      } else {
        setDecisionBanner(null);
      }
      return;
    }

    if (
      prev.phase === 'CALL_CARD' &&
      match.phase === 'PLAYING' &&
      prev.roundIndex === match.roundIndex &&
      match.calledCard &&
      match.briscolaSuit &&
      match.auctionBid !== null
    ) {
      setNowMs(now);
      setDecisionBanner({
        kind: 'card_called',
        key: `card_called:${match.roundIndex}:${match.calledCard.id}`,
        callerName,
        auctionBid: match.auctionBid,
        calledCard: match.calledCard,
        briscolaSuit: match.briscolaSuit,
        expiresAt: now + BID_BALANCE_BANNER_DURATION_MS,
      });
      return;
    }

    if (
      (match.phase === 'PLAYING' || match.phase === 'TRICK_COMPLETE') &&
      prev.roundIndex === match.roundIndex &&
      !prev.partnerRevealed &&
      match.partnerRevealed
    ) {
      setNowMs(now);
      setDecisionBanner(buildRevealBanner(now + BRISCOLA_REVEAL_PAUSE_DURATION_MS));
    }
  }, [
    match.phase,
    match.roundIndex,
    match.callerId,
    match.partnerId,
    match.isSoloCall,
    match.partnerRevealed,
    match.auctionBid,
    match.calledCard,
    match.briscolaSuit,
    match.players,
    humanPlayer.id,
    isOnline,
    bidPauseUntil,
    serverClockOffsetMs,
  ]);

  useEffect(() => {
    if (!decisionBanner) return;
    const remaining = Math.max(0, decisionBanner.expiresAt - Date.now());
    const timer = setTimeout(() => {
      setDecisionBanner((curr) => (curr?.key === decisionBanner.key ? null : curr));
    }, remaining);
    return () => clearTimeout(timer);
  }, [decisionBanner]);

  // Trigger SFX on incoming online server deltas
  useEffect(() => {
    const prev = prevMatchRef.current;
    prevMatchRef.current = match;
    if (prev === match || !isOnline) return;

    if (prev.phase === 'CALL_CARD' && match.phase === 'PLAYING') {
      soundFx.playCrewFlipStep(1);
    } else if (
      prev.phase === 'AUCTION' &&
      match.phase === 'AUCTION' &&
      match.auction.actions.length > prev.auction.actions.length
    ) {
      const lastAct = match.auction.actions[match.auction.actions.length - 1];
      if (lastAct && lastAct.playerId !== humanPlayer.id) {
        soundFx.playCardSelect();
      }
    } else if (
      prev.phase === 'TRICK_COMPLETE' &&
      (match.phase === 'ROUND_SUMMARY' || match.phase === 'GAME_OVER')
    ) {
      const latestEntry = match.history[match.history.length - 1];
      const humanEntry = latestEntry?.results.find((r) => r.playerId === humanPlayer.id);
      if (
        match.phase === 'GAME_OVER' &&
        (latestEntry?.callerTeamPoints === BRISCOLA_TOTAL_HAND_POINTS ||
          latestEntry?.defenderTeamPoints === BRISCOLA_TOTAL_HAND_POINTS ||
          (latestEntry?.isSoloCall && latestEntry?.callerTeamWon))
      ) {
        soundFx.playCappottoFanfare();
      } else if (humanEntry && humanEntry.scoreDelta < 0 && match.phase === 'GAME_OVER') {
        soundFx.playLifeLost();
      } else if (match.phase !== 'ROUND_SUMMARY') {
        soundFx.playTrickWin();
      }
    } else if (prev.phase === 'PLAYING' && match.phase === 'TRICK_COMPLETE') {
      const lastPlayed = match.tableTrick[match.tableTrick.length - 1];
      const playedCaricoCut =
        lastPlayed &&
        isBriscolaCaricoTrumpCut(
          match.tableTrick.slice(0, -1),
          lastPlayed.card,
          match.briscolaSuit
        );
      if (playedCaricoCut) {
        soundFx.playBriscolaTrumpCut();
      }
      soundFx.playTrickWin();
    } else if (
      prev.roundIndex === match.roundIndex &&
      match.tableTrick.length > prev.tableTrick.length
    ) {
      const lastPlayed = match.tableTrick[match.tableTrick.length - 1];
      if (lastPlayed && lastPlayed.playerId !== humanPlayer.id) {
        const playedCaricoCut = isBriscolaCaricoTrumpCut(
          prev.tableTrick,
          lastPlayed.card,
          match.briscolaSuit
        );
        if (playedCaricoCut) {
          soundFx.playBriscolaTrumpCut();
        } else {
          soundFx.playCardSnap();
        }
      }
    }
  }, [match, isOnline, humanPlayer.id]);

  // Periodic clock ONLY when needed (decision pause countdown, reaction bubbles, or online bell cooldown)
  const hasDecisionBanner = Boolean(decisionBanner);
  useEffect(() => {
    if (!hasVisibleBubbles && !hasDecisionBanner && !isWaitingOtherHumanOnline) return;
    const tickMs = hasDecisionBanner ? 250 : hasVisibleBubbles ? 500 : 1000;
    const interval = setInterval(() => {
      const now = Date.now();
      if (hasDecisionBanner || isWaitingOtherHumanOnline) {
        setNowMs(now);
      }
      if (hasVisibleBubbles) {
        pruneExpiredBubbles(now);
      }
    }, tickMs);
    return () => clearInterval(interval);
  }, [hasVisibleBubbles, hasDecisionBanner, isWaitingOtherHumanOnline, pruneExpiredBubbles]);

  // Celebration sound on ROUND_SUMMARY (Cappotto 120, Solo win, or human win/loss)
  useEffect(() => {
    if (match.phase !== 'ROUND_SUMMARY') return;
    const latest = match.history[match.history.length - 1];
    if (!latest || playedSummarySoundHandRef.current === latest.handNumber) return;
    playedSummarySoundHandRef.current = latest.handNumber;

    const isCappotto120 =
      latest.callerTeamPoints === BRISCOLA_TOTAL_HAND_POINTS ||
      latest.defenderTeamPoints === BRISCOLA_TOTAL_HAND_POINTS;
    const outcome = getBriscolaHandOutcomeForViewer(latest, humanPlayer.id);

    if (
      (isCappotto120 || (latest.isSoloCall && latest.callerTeamWon)) &&
      outcome.viewerWon
    ) {
      soundFx.playCappottoFanfare();
      if (vibrationEnabled) {
        triggerMobileVibration([55, 45, 90]);
      }
    } else if (outcome.viewerWon) {
      soundFx.playBriscolaHandWin();
    } else {
      soundFx.playBriscolaHandLoss();
    }
  }, [match.phase, match.history, humanPlayer.id, vibrationEnabled]);

  useEffect(() => {
    if (!canHumanPlayNow && !canHumanPremoveNow) {
      setSelectedCardId(null);
    }
  }, [canHumanPlayNow, canHumanPremoveNow, match.roundIndex, match.turnIndex]);

  // Reconcile optimistic premove with server state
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
        if (decisionBanner?.kind === 'partner_revealed' && dismissedRevealKey !== decisionBanner.key) {
          setDismissedRevealKey(decisionBanner.key);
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
        setConfirmRevealArmed(false);
        setConfirmBotId(null);
        setBotMenuOppId(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    activeAwardPopover,
    activeMilestone,
    decisionBanner,
    dismissedRevealKey,
    pendingAbandonTarget,
    setAudioMenuOpen,
    setThemeMenuOpen,
  ]);

  const tableBackActionRef = useRef<() => TableBackResult>(() => 'opened_confirm');
  tableBackActionRef.current = () => {
    if (activeMilestone) {
      setActiveMilestone(null);
      return 'closed_overlay';
    }
    if (decisionBanner?.kind === 'partner_revealed' && dismissedRevealKey !== decisionBanner.key) {
      setDismissedRevealKey(decisionBanner.key);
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

  // Track last completed trick & trick collection flight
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
        trickPoints: getBriscolaTrickPoints(match.tableTrick),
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

  // Soft shuffle & sequential deal SFX once per freshly dealt hand
  useEffect(() => {
    if (match.phase !== 'AUCTION' || match.auction.actions.length > 0) return;
    const dealKey = `${roomCode ?? 'offline'}-${match.roundIndex}-${match.history.length}`;
    if (lastShuffledHandKeyRef.current === dealKey) return;
    lastShuffledHandKeyRef.current = dealKey;
    soundFx.playCardShuffle(humanPlayer.hand.length || 8, 95);
  }, [
    roomCode,
    match.phase,
    match.roundIndex,
    match.auction.actions.length,
    match.history.length,
    humanPlayer.hand.length,
  ]);

  // Offline bot impatient reaction when human stalls
  useEffect(() => {
    if (isOnline || isDecisionPauseActive) return;
    if (
      (match.phase !== 'AUCTION' && match.phase !== 'CALL_CARD' && match.phase !== 'PLAYING') ||
      !activePlayerId ||
      activePlayerIsBot
    ) {
      return;
    }
    if (isAutoLastCardTurn) return;

    const timerSec = match.rules.turnTimerSeconds;
    const delayMs =
      timerSec > 0 ? Math.min(11_000, Math.max(7_000, Math.round(timerSec * 550))) : 11_000;
    const expectedTurnKey = turnKey;
    const expectedRound = match.roundIndex;

    const timer = setTimeout(() => {
      if (unmountedRef.current || turnKeyRef.current !== expectedTurnKey) return;
      if (lastBotImpatientTurnKeyRef.current === expectedTurnKey) return;
      const liveScopeKey = getBriscolaTrickReactionKey(matchRef.current);
      const picked = chooseBriscolaImpatientBotReaction({
        players: latestPlayersRef.current,
        activePlayerId,
        botPersonalities: Boolean(match.rules.botPersonalities),
        reactionCountsThisRound: getBotReactionCountsForRound(liveScopeKey),
      });
      if (!picked) return;
      if (!consumeBotReactionForRound(liveScopeKey, picked.botId)) return;
      lastBotImpatientTurnKeyRef.current = expectedTurnKey;
      lastManualRoundByBotRef.current[picked.botId] = expectedRound;
      scheduleBotReaction(picked.botId, picked.reaction.emoji, picked.reaction.text, 0);
    }, delayMs);

    return () => clearTimeout(timer);
  }, [
    isOnline,
    isDecisionPauseActive,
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

  // Offline ambient "Beers?" bot reactions
  const isOfflineBeersWindowActive =
    !isOnline && (match.phase === 'PLAYING' || match.phase === 'TRICK_COMPLETE');

  useEffect(() => {
    if (!isOfflineBeersWindowActive) return;

    const delayMs = 2400 + Math.round(Math.random() * 9100);
    const expectedRound = match.roundIndex;

    const timer = setTimeout(() => {
      if (unmountedRef.current) return;
      if (matchRef.current.phase !== 'PLAYING') {
        setBeersCycleTick((t) => t + 1);
        return;
      }
      const liveScopeKey = getBriscolaTrickReactionKey(matchRef.current);
      const decision = chooseBriscolaAnytimeBeersBotReaction({
        players: latestPlayersRef.current,
        roundIndex: expectedRound,
        lastManualRoundByBot: lastManualRoundByBotRef.current,
        botPersonalities: Boolean(match.rules.botPersonalities),
        reactionCountsThisRound: getBotReactionCountsForRound(liveScopeKey),
      });
      if (!decision) return;
      if (!consumeBotReactionForRound(liveScopeKey, decision.botId)) return;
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

  // Offline waiting-bot pre-play `Carica!` reaction when it becomes the human's turn
  useEffect(() => {
    if (isOnline || isDecisionPauseActive) return;
    if (
      match.phase !== 'PLAYING' ||
      !match.briscolaSuit ||
      !activePlayerId ||
      activePlayerId !== humanPlayer.id ||
      isAutoLastCardTurn ||
      match.tableTrick.length >= match.players.length
    ) {
      return;
    }
    const turnPhraseKey = `pre:${match.roundIndex}-${match.trickIndex}-${match.tableTrick.length}-${activePlayerId}`;
    if (lastBotPlayReactionKeyRef.current === turnPhraseKey) return;
    lastBotPlayReactionKeyRef.current = turnPhraseKey;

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
      actorId: activePlayerId,
      plannedCard: null,
      botPersonalities: Boolean(match.rules.botPersonalities),
      reactionCountsThisRound: getBotReactionCountsForRound(scopeKey),
    });
    if (!decision) return;
    if (!consumeBotReactionForRound(scopeKey, decision.botId)) return;
    lastManualRoundByBotRef.current[decision.botId] = match.roundIndex;
    scheduleBotReaction(decision.botId, decision.reaction.emoji, decision.reaction.text, 220);
  }, [
    isOnline,
    isDecisionPauseActive,
    isAutoLastCardTurn,
    activePlayerId,
    humanPlayer.id,
    match.phase,
    match.roundIndex,
    match.trickIndex,
    match.tableTrick,
    match.playedInRound,
    match.briscolaSuit,
    match.calledCard,
    match.callerId,
    match.partnerId,
    match.isSoloCall,
    match.partnerRevealed,
    match.players,
    match.rules.botPersonalities,
    scheduleBotReaction,
    getBotReactionCountsForRound,
    consumeBotReactionForRound,
  ]);

  // Offline bot trick reaction (carico cuts, mystery partner banter)
  useEffect(() => {
    if (isOnline) return;
    if (match.phase !== 'TRICK_COMPLETE' || !resolvedTrickWinnerId || !match.briscolaSuit) return;
    if (lastBotTrickReactionKeyRef.current === currentTrickKey) return;
    lastBotTrickReactionKeyRef.current = currentTrickKey;

    const scopeKey = getBriscolaTrickReactionKey(match);
    const decision = evaluateBriscolaBotTrickReaction({
      completedTrick: match.tableTrick,
      trickWinnerId: resolvedTrickWinnerId,
      briscolaSuit: match.briscolaSuit,
      trickIndex: match.trickIndex,
      partnerRevealed: match.partnerRevealed,
      callerId: match.callerId,
      partnerId: match.partnerId,
      players: match.players,
      allowRandomBeers: false,
      botPersonalities: Boolean(match.rules.botPersonalities),
      reactionCountsThisRound: getBotReactionCountsForRound(scopeKey),
    });
    if (!decision) return;
    if (!consumeBotReactionForRound(scopeKey, decision.botId)) return;
    lastManualRoundByBotRef.current[decision.botId] = match.roundIndex;
    scheduleBotReaction(decision.botId, decision.reaction.emoji, decision.reaction.text, 320);
  }, [
    isOnline,
    match.phase,
    match.roundIndex,
    match.trickIndex,
    match.tableTrick,
    match.briscolaSuit,
    match.partnerRevealed,
    match.players,
    match.rules.botPersonalities,
    resolvedTrickWinnerId,
    currentTrickKey,
    scheduleBotReaction,
    getBotReactionCountsForRound,
    consumeBotReactionForRound,
  ]);

  // Offline bot hand summary reaction
  useEffect(() => {
    if (isOnline) return;
    if (match.phase !== 'ROUND_SUMMARY' && match.phase !== 'GAME_OVER') return;
    const latest = match.history[match.history.length - 1];
    if (!latest || lastBotSummaryReactionHandRef.current === latest.handNumber) return;
    lastBotSummaryReactionHandRef.current = latest.handNumber;

    const scopeKey = getBriscolaTrickReactionKey(match);
    const decision = evaluateBriscolaBotHandSummaryReaction({
      handEntry: latest,
      players: match.players,
      botPersonalities: Boolean(match.rules.botPersonalities),
      reactionCountsThisRound: getBotReactionCountsForRound(scopeKey),
    });
    if (!decision) return;
    if (!consumeBotReactionForRound(scopeKey, decision.botId)) return;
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
    Boolean(activePlayerId && getExecutableBriscolaPremove(match, activePlayerId));

  const isTimerExpired =
    !isDecisionPauseActive &&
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

  // Offline human timer expiration fallback (AUCTION: 61/Pass, CALL_CARD & PLAYING: ELO-nearest tier)
  useEffect(() => {
    if (isOnline) return;
    if (!isTimerExpired) return;
    if (!activePlayerId || activePlayerIsBot || activePlayerId !== humanPlayer.id) return;

    const expectedRound = match.roundIndex;
    const expectedTrick = match.trickIndex;
    const expectedTurn = match.turnIndex;
    const expectedPhase = match.phase;
    const expectedAuctionLen = match.auction.actions.length;
    const expectedTrickLen = match.tableTrick.length;
    const targetId = activePlayerId;
    const dispatchedTurnKey = turnKey;
    const timeoutDifficulty = getBriscolaTimeoutDifficultyForElo(humanElo);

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

    void Promise.resolve(
      onMatchTransition((current) => {
        if (
          current.phase !== expectedPhase ||
          current.roundIndex !== expectedRound ||
          current.trickIndex !== expectedTrick ||
          current.turnIndex !== expectedTurn ||
          current.auction.actions.length !== expectedAuctionLen ||
          current.tableTrick.length !== expectedTrickLen ||
          current.players[current.turnIndex]?.id !== targetId
        ) {
          return null;
        }
        if (current.phase === 'AUCTION') {
          const fallback = getBriscolaAuctionTimeoutAction(current, targetId);
          soundFx.playCardSelect();
          return fallback.type === 'bid'
            ? submitBriscolaBid(current, targetId, fallback.amount)
            : passBriscolaAuction(current, targetId);
        }
        if (current.phase === 'CALL_CARD') {
          const cardId = chooseBriscolaBotCalledCard(current, targetId, timeoutDifficulty);
          soundFx.playCrewFlipStep(1);
          return callBriscolaCard(current, targetId, cardId);
        }
        if (current.phase === 'PLAYING') {
          const card = chooseBriscolaBotPlay(current, targetId, timeoutDifficulty);
          if (isBriscolaCaricoTrumpCut(current.tableTrick, card, current.briscolaSuit)) {
            soundFx.playBriscolaTrumpCut();
          } else {
            soundFx.playCardSnap();
          }
          recordOfflineHumanPlay(current, targetId, card.id);
          const next = playBriscolaCard(current, targetId, card.id);
          if (next.phase === 'TRICK_COMPLETE') {
            soundFx.playTrickWin();
          }
          return next;
        }
        return null;
      })
    ).then(handleTransitionDone, () => handleTransitionDone(false));
  }, [
    turnKey,
    isTimerExpired,
    match.phase,
    match.roundIndex,
    match.trickIndex,
    match.turnIndex,
    match.auction.actions.length,
    match.tableTrick.length,
    activePlayerId,
    activePlayerIsBot,
    humanPlayer.id,
    humanElo,
    isOnline,
    onMatchTransition,
    driverRetryTick,
    scheduleDriverRetry,
  ]);

  // Offline Bot Turn Driver (AUCTION, CALL_CARD, PLAYING + tactical reveal, 1-card auto-play, TRICK_COMPLETE)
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
            const next = advanceAfterBriscolaTrick(current);
            if (next.phase === 'GAME_OVER') {
              const latestEntry = next.history[next.history.length - 1];
              const isBig =
                latestEntry?.callerTeamPoints === BRISCOLA_TOTAL_HAND_POINTS ||
                latestEntry?.defenderTeamPoints === BRISCOLA_TOTAL_HAND_POINTS ||
                Boolean(latestEntry?.isSoloCall && latestEntry?.callerTeamWon);
              if (isBig) {
                soundFx.playCappottoFanfare();
              } else if (next.winnerIds.includes(humanPlayer.id)) {
                soundFx.playTrickWin();
              } else {
                soundFx.playLifeLost();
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

    if (match.phase === 'AUCTION' && activePlayerId && activePlayerIsBot) {
      const expectedRound = match.roundIndex;
      const expectedTurn = match.turnIndex;
      const expectedAuctionLen = match.auction.actions.length;
      const actorId = activePlayerId;

      const timer = setTimeout(() => {
        void Promise.resolve(
          onMatchTransition((current) => {
            if (
              current.phase !== 'AUCTION' ||
              current.roundIndex !== expectedRound ||
              current.turnIndex !== expectedTurn ||
              current.auction.actions.length !== expectedAuctionLen ||
              current.players[current.turnIndex]?.id !== actorId
            ) {
              return null;
            }
            const action = chooseBriscolaBotAuctionAction(current, actorId);
            soundFx.playCardSelect();
            return action.type === 'bid'
              ? submitBriscolaBid(current, actorId, action.amount)
              : passBriscolaAuction(current, actorId);
          })
        ).then((ok) => {
          if (ok === false) scheduleDriverRetry();
        });
      }, 650);
      return () => clearTimeout(timer);
    }

    if (match.phase === 'CALL_CARD' && activePlayerId && activePlayerIsBot) {
      if (isDecisionPauseActive) return;
      const expectedRound = match.roundIndex;
      const actorId = activePlayerId;

      const timer = setTimeout(() => {
        void Promise.resolve(
          onMatchTransition((current) => {
            if (
              current.phase !== 'CALL_CARD' ||
              current.roundIndex !== expectedRound ||
              current.callerId !== actorId
            ) {
              return null;
            }
            const cardId = chooseBriscolaBotCalledCard(current, actorId);
            soundFx.playCrewFlipStep(1);
            return callBriscolaCard(current, actorId, cardId);
          })
        ).then((ok) => {
          if (ok === false) scheduleDriverRetry();
        });
      }, 750);
      return () => clearTimeout(timer);
    }

    const shouldDriverActPlay =
      !isDecisionPauseActive &&
      match.phase === 'PLAYING' &&
      Boolean(activePlayerId) &&
      (activePlayerIsBot || isAutoLastCardTurn);

    if (shouldDriverActPlay && activePlayerId) {
      const expectedRound = match.roundIndex;
      const expectedTrick = match.trickIndex;
      const expectedTurn = match.turnIndex;
      const expectedTrickLen = match.tableTrick.length;
      const actorId = activePlayerId;

      const timer = setTimeout(() => {
        if (pendingBotPlayTimerRef.current !== null) {
          clearTimeout(pendingBotPlayTimerRef.current);
          pendingBotPlayTimerRef.current = null;
        }
        let queuedPhraseCardId: string | null = null;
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

            // Tactical bot reveal runs alone first so the 3s reveal pause plays before the next card!
            if (!current.partnerRevealed) {
              for (const bot of current.players) {
                if (
                  bot.isBot &&
                  canRevealBriscolaPartner(current, bot.id) &&
                  shouldBriscolaBotRevealPartner(current, bot.id)
                ) {
                  return revealBriscolaPartner(current, bot.id);
                }
              }
            }

            const chosenCard =
              currentActor.hand.length === 1
                ? currentActor.hand[0]
                : chooseBriscolaBotPlay(current, actorId);

            // Calibrated pre-play bot phrase: emit bubble FIRST, pause 1.5s, then play the card!
            const turnPhraseKey = `pre:${current.roundIndex}-${current.trickIndex}-${current.tableTrick.length}-${actorId}`;
            if (
              activePlayerIsBot &&
              current.briscolaSuit &&
              lastBotPlayReactionKeyRef.current !== turnPhraseKey
            ) {
              lastBotPlayReactionKeyRef.current = turnPhraseKey;
              const scopeKey = getBriscolaTrickReactionKey(current);
              const decision = evaluateBriscolaBotPrePlayReaction({
                tableTrick: current.tableTrick,
                playedInRound: current.playedInRound,
                briscolaSuit: current.briscolaSuit,
                calledCard: current.calledCard,
                callerId: current.callerId,
                partnerId: current.partnerId,
                isSoloCall: current.isSoloCall,
                partnerRevealed: current.partnerRevealed,
                trickIndex: current.trickIndex,
                players: current.players,
                actorId,
                plannedCard: chosenCard,
                botPersonalities: Boolean(current.rules.botPersonalities),
                reactionCountsThisRound: getBotReactionCountsForRound(scopeKey),
              });
              if (decision && consumeBotReactionForRound(scopeKey, decision.botId)) {
                lastManualRoundByBotRef.current[decision.botId] = current.roundIndex;
                queuedPhraseCardId = chosenCard.id;
                scheduleBotReaction(
                  decision.botId,
                  decision.reaction.emoji,
                  decision.reaction.text,
                  0
                );
                return null;
              }
            }

            if (isBriscolaCaricoTrumpCut(current.tableTrick, chosenCard, current.briscolaSuit)) {
              soundFx.playBriscolaTrumpCut();
            } else {
              soundFx.playCardSnap();
            }
            const next = playBriscolaCard(current, actorId, chosenCard.id);
            if (next.phase === 'TRICK_COMPLETE') {
              soundFx.playTrickWin();
            }
            return next;
          })
        ).then((ok) => {
          if (queuedPhraseCardId) {
            const cardIdToPlay = queuedPhraseCardId;
            pendingBotPlayTimerRef.current = setTimeout(() => {
              pendingBotPlayTimerRef.current = null;
              if (unmountedRef.current) return;
              void Promise.resolve(
                onMatchTransition((curr) => {
                  if (
                    curr.phase !== 'PLAYING' ||
                    curr.roundIndex !== expectedRound ||
                    curr.trickIndex !== expectedTrick ||
                    curr.turnIndex !== expectedTurn ||
                    curr.tableTrick.length !== expectedTrickLen ||
                    curr.players[curr.turnIndex]?.id !== actorId
                  ) {
                    return null;
                  }
                  const actorSeat = curr.players[curr.turnIndex];
                  const cardToPlay = actorSeat?.hand.find((c) => c.id === cardIdToPlay);
                  if (!actorSeat || !cardToPlay) {
                    return null;
                  }
                  if (isBriscolaCaricoTrumpCut(curr.tableTrick, cardToPlay, curr.briscolaSuit)) {
                    soundFx.playBriscolaTrumpCut();
                  } else {
                    soundFx.playCardSnap();
                  }
                  const next = playBriscolaCard(curr, actorId, cardIdToPlay);
                  if (next.phase === 'TRICK_COMPLETE') {
                    soundFx.playTrickWin();
                  }
                  return next;
                })
              ).then((playOk) => {
                if (playOk === false) scheduleDriverRetry();
              });
            }, BRISCOLA_BOT_PHRASE_PAUSE_MS);
            return;
          }
          if (ok === false) scheduleDriverRetry();
        });
      }, 650);
      return () => {
        clearTimeout(timer);
      };
    }
  }, [
    isOnline,
    isDecisionPauseActive,
    isAutoLastCardTurn,
    match.phase,
    match.roundIndex,
    match.trickIndex,
    match.turnIndex,
    match.auction.actions.length,
    match.tableTrick.length,
    activePlayerId,
    activePlayerIsBot,
    trickTimings.advanceDelayMs,
    humanPlayer.id,
    onMatchTransition,
    driverRetryTick,
    scheduleDriverRetry,
  ]);

  // Offline premove executor
  useEffect(() => {
    if (isOnline || isDecisionPauseActive) return;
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
          const executable = getExecutableBriscolaPremove(current, actorId);
          if (!executable) {
            const cleared = clearBriscolaPremove(current, actorId);
            return cleared === current ? null : cleared;
          }
          const premoveCard = current.players[current.turnIndex]?.hand.find(
            (c) => c.id === executable.cardId
          );
          if (
            premoveCard &&
            isBriscolaCaricoTrumpCut(current.tableTrick, premoveCard, current.briscolaSuit)
          ) {
            soundFx.playBriscolaTrumpCut();
          } else {
            soundFx.playCardSnap();
          }
          recordOfflineHumanPlay(current, actorId, executable.cardId);
          const next = playBriscolaCard(current, actorId, executable.cardId);
          if (next.phase === 'TRICK_COMPLETE') {
            soundFx.playTrickWin();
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
    isDecisionPauseActive,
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
  ]);

  // Human action handlers: Auction, Call-Card, Reveal, Play, Premove
  const handleHumanSubmitBid = useCallback(
    (amount: number) => {
      if (!isHumanTurnAuction || !auctionBounds) return;
      const clamped = Math.max(auctionBounds.minBid, Math.min(auctionBounds.maxBid, Math.round(amount)));
      const actorId = humanPlayer.id;
      const expectedRound = match.roundIndex;
      const expectedTurn = match.turnIndex;

      soundFx.playCardSelect();
      if (isOnline && onlineActions) {
        onlineActions.bid(clamped, expectedRound, expectedTurn);
        return;
      }
      onMatchTransition((current) => {
        if (
          current.phase !== 'AUCTION' ||
          current.roundIndex !== expectedRound ||
          current.turnIndex !== expectedTurn ||
          current.players[current.turnIndex]?.id !== actorId
        ) {
          return null;
        }
        return submitBriscolaBid(current, actorId, clamped);
      });
    },
    [
      isHumanTurnAuction,
      auctionBounds,
      humanPlayer.id,
      match.roundIndex,
      match.turnIndex,
      isOnline,
      onlineActions,
      onMatchTransition,
    ]
  );

  const handleHumanPassAuction = useCallback(() => {
    if (!canHumanPassAuction) return;
    const actorId = humanPlayer.id;
    const expectedRound = match.roundIndex;
    const expectedTurn = match.turnIndex;

    soundFx.playCardSelect();
    if (isOnline && onlineActions) {
      onlineActions.pass(expectedRound, expectedTurn);
      return;
    }
    onMatchTransition((current) => {
      if (
        current.phase !== 'AUCTION' ||
        current.roundIndex !== expectedRound ||
        current.turnIndex !== expectedTurn ||
        current.players[current.turnIndex]?.id !== actorId
      ) {
        return null;
      }
      return passBriscolaAuction(current, actorId);
    });
  }, [
    canHumanPassAuction,
    humanPlayer.id,
    match.roundIndex,
    match.turnIndex,
    isOnline,
    onlineActions,
    onMatchTransition,
  ]);

  const handleHumanConfirmCallCard = useCallback(() => {
    if (!isHumanTurnCallCard || !callCardDraftId || isDecisionPauseActive) return;
    const cardId = callCardDraftId;
    const actorId = humanPlayer.id;
    const expectedRound = match.roundIndex;

    soundFx.playCrewFlipStep(1);
    setCallCardDraftId(null);
    if (isOnline && onlineActions) {
      onlineActions.callCard(cardId, expectedRound);
      return;
    }
    onMatchTransition((current) => {
      if (
        current.phase !== 'CALL_CARD' ||
        current.roundIndex !== expectedRound ||
        current.callerId !== actorId
      ) {
        return null;
      }
      return callBriscolaCard(current, actorId, cardId);
    });
  }, [
    isHumanTurnCallCard,
    callCardDraftId,
    isDecisionPauseActive,
    humanPlayer.id,
    match.roundIndex,
    isOnline,
    onlineActions,
    onMatchTransition,
  ]);

  const handleHumanRevealPartner = useCallback(() => {
    if (!canHumanRevealNow) return;
    const actorId = humanPlayer.id;
    const expectedRound = match.roundIndex;

    if (isOnline && onlineActions) {
      onlineActions.revealPartner(expectedRound);
      return;
    }
    onMatchTransition((current) => {
      if (
        current.phase !== 'PLAYING' ||
        current.roundIndex !== expectedRound ||
        !canRevealBriscolaPartner(current, actorId)
      ) {
        return null;
      }
      return revealBriscolaPartner(current, actorId);
    });
  }, [
    canHumanRevealNow,
    humanPlayer.id,
    match.roundIndex,
    isOnline,
    onlineActions,
    onMatchTransition,
  ]);

  const handleHumanPlayCard = useCallback(
    (cardId: string) => {
      if (!canHumanPlayNow) return;
      const actorId = humanPlayer.id;
      const expectedRound = match.roundIndex;
      const expectedTrick = match.trickIndex;
      const expectedTurn = match.turnIndex;

      const playedCardObj = humanPlayer.hand.find((c) => c.id === cardId);
      if (
        playedCardObj &&
        isBriscolaCaricoTrumpCut(match.tableTrick, playedCardObj, match.briscolaSuit)
      ) {
        soundFx.playBriscolaTrumpCut();
      } else {
        soundFx.playCardSnap();
      }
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
        const next = playBriscolaCard(current, actorId, cardId);
        if (next.phase === 'TRICK_COMPLETE') {
          soundFx.playTrickWin();
        }
        return next;
      });
    },
    [
      canHumanPlayNow,
      humanPlayer.id,
      humanPlayer.hand,
      match.roundIndex,
      match.trickIndex,
      match.turnIndex,
      match.tableTrick,
      match.briscolaSuit,
      isOnline,
      onlineActions,
      onMatchTransition,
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
        !isDecisionPauseActiveRef.current &&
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

      const pendingCardObj = actorSnapshot.hand.find((c) => c.id === id);
      const pendingIsCaricoCut = Boolean(
        turnIsMineNow &&
          pendingCardObj &&
          isBriscolaCaricoTrumpCut(
            matchSnapshot.tableTrick,
            pendingCardObj,
            matchSnapshot.briscolaSuit
          )
      );

      if (turnIsMineNow) {
        if (pendingIsCaricoCut) {
          soundFx.playBriscolaTrumpCut();
        } else {
          soundFx.playCardSnap();
        }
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
        let transitionNextPhase: BriscolaMatchState['phase'] | null = null;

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
            const resolved = resolveBriscolaPremoveConfirmationTransition({
              current,
              actorId,
              cardId: id,
              expectedRound,
              canceled: cancelingPremoveRef.current,
              playDirectlyIfMyTurn: true,
              isDecisionPauseActive: isDecisionPauseActiveRef.current,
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
            if (
              pendingCardObj &&
              isBriscolaCaricoTrumpCut(
                matchRef.current.tableTrick,
                pendingCardObj,
                matchRef.current.briscolaSuit
              )
            ) {
              soundFx.playBriscolaTrumpCut();
            } else {
              soundFx.playCardSnap();
            }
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
        const next = clearBriscolaPremove(current, actorId);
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
      selectedCardId,
      handleHumanPlayCard,
      openPremoveConfirmModal,
      vibrationEnabled,
    ]
  );

  const handleCardSwipe = useCallback(
    (cardId: string) => {
      if (canHumanPlayNow) {
        setSelectedCardId(null);
        handleHumanPlayCard(cardId);
        return;
      }
      if (canHumanPremoveNow) {
        setSelectedCardId(null);
        openPremoveConfirmModal(cardId);
      }
    },
    [canHumanPlayNow, canHumanPremoveNow, handleHumanPlayCard, openPremoveConfirmModal]
  );

  const standings = useMemo(
    () => (match.phase === 'GAME_OVER' ? computeBriscolaStandings(match) : []),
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
    return sortBriscolaDisplayHand(filtered, sortMode);
  }, [humanPlayer.hand, humanLockedPremove, match.phase, sortMode]);

  const interactiveCardIds = useMemo(() => {
    if (canHumanPlayNow || canHumanPremoveNow) {
      return displayedHand.map((c) => c.id);
    }
    return [];
  }, [canHumanPlayNow, canHumanPremoveNow, displayedHand]);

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

    const action = resolveBriscolaTableKeyAction({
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
      isHumanTurnAuction,
      canHumanPassAuction,
      isHumanTurnCallCard: isHumanTurnCallCard && !isDecisionPauseActive,
      canConfirmCallCard: Boolean(callCardDraftId && !isDecisionPauseActive),
    });

    if (action.type === 'noop') return;
    e.preventDefault();

    switch (action.type) {
      case 'auction_step_bid':
        stepBidDraft(action.delta);
        break;
      case 'auction_submit_bid':
        handleHumanSubmitBid(bidDraft);
        break;
      case 'auction_pass':
        handleHumanPassAuction();
        break;
      case 'call_cycle_suit': {
        const curIdx = BRISCOLA_CALL_SUITS.indexOf(callSuitDraft);
        const nextIdx =
          (curIdx + action.delta + BRISCOLA_CALL_SUITS.length) %
          BRISCOLA_CALL_SUITS.length;
        setCallSuitDraft(BRISCOLA_CALL_SUITS[nextIdx]);
        setCallCardDraftId(null);
        soundFx.playCardSelect();
        break;
      }
      case 'call_cycle_rank': {
        const allowedRanks = BRISCOLA_CALL_RANKS.filter(
          (r) =>
            match.rules.allowSelfCall || !humanHandCardIdSet.has(`${callSuitDraft}-${r}`)
        );
        if (allowedRanks.length === 0) break;
        const curRank = callCardDraftId?.startsWith(`${callSuitDraft}-`)
          ? Number(callCardDraftId.split('-')[1])
          : -1;
        const curIdx = allowedRanks.indexOf(curRank as (typeof BRISCOLA_CALL_RANKS)[number]);
        const nextIdx =
          curIdx === -1
            ? action.delta > 0
              ? 0
              : allowedRanks.length - 1
            : (curIdx + action.delta + allowedRanks.length) % allowedRanks.length;
        setCallCardDraftId(`${callSuitDraft}-${allowedRanks[nextIdx]}`);
        soundFx.playCardSelect();
        break;
      }
      case 'call_confirm':
        handleHumanConfirmCallCard();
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
    () => buildBriscolaMobileHandRows(displayedHand, mobileFanMaxWidth),
    [displayedHand, mobileFanMaxWidth]
  );
  const desktopHandLayout = useMemo(
    () => getBriscolaDesktopHandLayout(displayedHand.length),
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
  const isSummaryCappotto120 = Boolean(
    latestSummaryEntry &&
      (latestSummaryEntry.callerTeamPoints === BRISCOLA_TOTAL_HAND_POINTS ||
        latestSummaryEntry.defenderTeamPoints === BRISCOLA_TOTAL_HAND_POINTS)
  );
  const isSummarySoloWin = Boolean(
    latestSummaryEntry && latestSummaryEntry.isSoloCall && latestSummaryEntry.callerTeamWon
  );

  const publicLivePoints = useMemo(
    () => (match.rules.showLivePoints ? getBriscolaPublicLivePoints(match) : null),
    [match]
  );

  const viewerRoleTarget = useMemo(
    () =>
      match.auctionBid !== null
        ? getBriscolaViewerRoleTarget({
            viewerId: humanPlayer.id,
            callerId: match.callerId,
            partnerId: match.partnerId,
            isSoloCall: match.isSoloCall,
            partnerRevealed: match.partnerRevealed,
            auctionBid: match.auctionBid,
            showLivePoints: match.rules.showLivePoints,
            publicLivePoints,
          })
        : null,
    [
      match.auctionBid,
      match.callerId,
      match.partnerId,
      match.isSoloCall,
      match.partnerRevealed,
      match.rules.showLivePoints,
      humanPlayer.id,
      publicLivePoints,
    ]
  );

  const currentLeadingPlayId = useMemo(
    () =>
      match.phase === 'PLAYING' && match.tableTrick.length > 0 && match.briscolaSuit
        ? resolveBriscolaTrickWinner(match.tableTrick, match.briscolaSuit).playerId
        : null,
    [match.phase, match.tableTrick, match.briscolaSuit]
  );

  const callerPlayer = useMemo(
    () => (match.callerId ? match.players.find((p) => p.id === match.callerId) ?? null : null),
    [match.callerId, match.players]
  );

  const humanScoreTone = getBriscolaScoreTone(humanPlayer.score, match.rules.targetScore);
  const humanAuctionStatus = useMemo(
    () => (match.phase === 'AUCTION' ? getBriscolaAuctionSeatStatus(match, humanPlayer.id) : null),
    [match, humanPlayer.id]
  );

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

  const draftCallCardObj = useMemo(() => {
    if (!callCardDraftId) return null;
    const [suit, rankStr] = callCardDraftId.split('-');
    const rank = Number(rankStr);
    if (!suit || !Number.isInteger(rank)) return null;
    return {
      id: callCardDraftId,
      suit: suit as EngineSuit,
      rank: rank as 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10,
    };
  }, [callCardDraftId]);

  const draftCallIsSolo = Boolean(
    draftCallCardObj && humanHandCardIdSet.has(draftCallCardObj.id)
  );

  return (
    <div
      data-testid="briscola-table-root"
      className="min-h-[100dvh] flex flex-col bg-[#0d0907] text-[#f5ecd8]"
      onClick={() => {
        if (selectedCardId) setSelectedCardId(null);
        if (themeMenuOpen) setThemeMenuOpen(false);
        if (audioMenuOpen) setAudioMenuOpen(false);
        if (botMenuOppId) setBotMenuOppId(null);
        if (confirmBotId) setConfirmBotId(null);
        if (confirmRevealArmed) setConfirmRevealArmed(false);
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
        <div className="relative flex-1 min-h-[235px] sm:min-h-[430px] rounded-[22px] sm:rounded-[36px] p-2 sm:p-3 mahogany-rim flex flex-col">
          <div className="flex-1 rounded-[16px] sm:rounded-[26px] border border-[#d4a74a]/20 bg-[#0b1912] p-2 sm:p-6 pt-3 sm:pt-6 flex flex-col justify-between relative overflow-visible">
            <TableFeltBackground
              themeId={tableThemeId}
              feltBackground={activeTableTheme.feltBackground}
              backgroundImage={activeTableTheme.backgroundImage}
            />

            {/* Opponents Row (5-player horseshoe on mobile/tablet, single row on desktop) */}
            <div
              data-testid="opponents-grid"
              className={`relative z-10 grid ${oppLayout.gridColsClass} lg:max-w-none lg:flex lg:flex-nowrap items-start justify-center gap-1.5 ${
                oppLayout.compactDesktop ? 'lg:gap-3 xl:gap-5' : 'lg:gap-6 xl:gap-8'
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
                  (match.phase === 'AUCTION' ||
                    match.phase === 'CALL_CARD' ||
                    match.phase === 'PLAYING') &&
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
                const oppScoreTone = getBriscolaScoreTone(opp.score, match.rules.targetScore);
                const oppScoreClass = getBriscolaScoreTextClass(oppScoreTone);
                const oppAuctionStatus =
                  match.phase === 'AUCTION'
                    ? getBriscolaAuctionSeatStatus(match, opp.id)
                    : null;
                const isOppCaller =
                  match.phase !== 'AUCTION' && match.callerId === opp.id;
                const isOppPublicPartner =
                  match.phase !== 'AUCTION' && publicPartnerId === opp.id;
                const isOppRevealedSolo = Boolean(
                  isOppCaller && match.partnerRevealed && match.isSoloCall
                );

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
                          oppAuctionStatus?.kind === 'passed' ? 'opacity-65' : ''
                        }`}
                      >
                        <div className="flex items-center justify-between gap-1.5">
                          <div className="flex items-center gap-1 sm:gap-1.5 min-w-0 flex-1 overflow-hidden">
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
                              className={`min-w-0 font-semibold truncate ${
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
                          </div>
                          {match.phase === 'AUCTION' && isDealer && <DealerCompassBadge />}
                          {isOppCaller && (
                            <span
                              data-testid={`opp-role-caller-${opp.id}`}
                              title={isOppRevealedSolo ? '1vsALL' : 'Chiamante'}
                              className="inline-flex items-center justify-center rounded px-1.5 py-[1px] text-[9px] sm:text-[10px] font-bold border bg-[#271b0d] border-[#d4a74a]/60 text-[#f5d078] shrink-0 leading-none"
                            >
                              {isOppRevealedSolo ? (
                                <>
                                  <span className="sm:hidden">1v4</span>
                                  <span className="hidden sm:inline">1vsALL</span>
                                </>
                              ) : (
                                <>
                                  <span className="sm:hidden">C</span>
                                  <span className="hidden sm:inline">Chiamante</span>
                                </>
                              )}
                            </span>
                          )}
                          {isOppPublicPartner && (
                            <span
                              data-testid={`opp-role-partner-${opp.id}`}
                              title="Socio"
                              className="inline-flex items-center justify-center rounded px-1.5 py-[1px] text-[9px] sm:text-[10px] font-bold border bg-[#271b0d] border-[#d4a74a]/60 text-[#f5d078] shrink-0 leading-none"
                            >
                              <span className="sm:hidden">S</span>
                              <span className="hidden sm:inline">Socio</span>
                            </span>
                          )}
                        </div>

                        <div className="flex items-center justify-between gap-1 sm:gap-2 mt-0.5 sm:mt-1 text-[10px] sm:text-[11px] font-mono-num">
                          <span
                            title={`Punteggio partita: ${formatBriscolaSignedScore(opp.score)} / ${match.rules.targetScore}`}
                            className={`whitespace-nowrap ${oppScoreClass}`}
                          >
                            {formatBriscolaSignedScore(opp.score)}
                            <span className="text-[#8f7f67] font-normal">
                              /{match.rules.targetScore}
                            </span>
                          </span>

                          {match.phase === 'AUCTION' && oppAuctionStatus ? (
                            oppAuctionStatus.label ? (
                              <span
                                data-testid={`opp-auction-status-${opp.id}`}
                                className={`truncate text-[9.5px] sm:text-[10.5px] font-semibold ${
                                  oppAuctionStatus.kind === 'highest'
                                    ? 'text-[#f5d078]'
                                    : oppAuctionStatus.kind === 'bidding'
                                      ? 'text-[#6ee7b7]'
                                      : oppAuctionStatus.kind === 'passed'
                                        ? 'text-[#9e8d73] line-through'
                                        : 'text-[#cbbba0]'
                                }`}
                              >
                                {oppAuctionStatus.label}
                              </span>
                            ) : null
                          ) : match.rules.showLivePoints && publicLivePoints ? (
                            (() => {
                              const oppPts =
                                publicLivePoints.displayPointsByPlayerId[opp.id] ?? 0;
                              if (match.partnerRevealed && match.auctionBid !== null) {
                                const oppIsCallerSide = isOppCaller || isOppPublicPartner;
                                const oppTarget = oppIsCallerSide
                                  ? match.auctionBid
                                  : getBriscolaDefenderTargetPoints(match.auctionBid);
                                const otherPts = oppIsCallerSide
                                  ? (publicLivePoints.defenderTeamPoints ?? 0)
                                  : (publicLivePoints.callerTeamPoints ?? 0);
                                const otherTarget = oppIsCallerSide
                                  ? getBriscolaDefenderTargetPoints(match.auctionBid)
                                  : match.auctionBid;
                                const oppReached = oppPts >= oppTarget;
                                const oppFailed = !oppReached && otherPts >= otherTarget;
                                return (
                                  <span
                                    data-testid={`opp-live-points-${opp.id}`}
                                    title={
                                      oppIsCallerSide
                                        ? `Squadra Chiamante: ${oppPts}/${oppTarget} pt`
                                        : `Difesa: ${oppPts}/${oppTarget} pt`
                                    }
                                    className={`whitespace-nowrap font-sans text-[9.5px] sm:text-[10.5px] font-semibold ${
                                      oppReached
                                        ? 'text-[#34d399]'
                                        : oppFailed
                                          ? 'text-[#f87171]'
                                          : oppIsCallerSide
                                            ? 'text-[#f5d078]'
                                            : 'text-[#cbbba0]'
                                    }`}
                                  >
                                    <span className="font-mono-num">
                                      {oppPts}/{oppTarget}
                                    </span>
                                    <span className="hidden sm:inline"> pt</span>
                                    <span className="sm:hidden">p</span>
                                  </span>
                                );
                              }
                              return (
                                <span
                                  data-testid={`opp-live-points-${opp.id}`}
                                  title="Punti carte catturati in questa mano"
                                  className={`whitespace-nowrap font-sans text-[9.5px] sm:text-[10.5px] ${
                                    isOppCaller || isOppPublicPartner
                                      ? 'text-[#f5d078] font-semibold'
                                      : 'text-[#cbbba0] font-medium'
                                  }`}
                                >
                                  <span className="font-mono-num">{oppPts}</span> pt
                                </span>
                              );
                            })()
                          ) : (
                            (match.phase === 'PLAYING' || match.phase === 'TRICK_COMPLETE') && (
                              <span className="text-[#8f7f67] whitespace-nowrap">
                                {opp.tricksWon}p
                              </span>
                            )
                          )}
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

                    {/* Opponent hidden hand cards (1..8 cards cleanly) */}
                    {opp.hand.length > 0 && (
                      <>
                        <div
                          className={`${
                            oppLayout.compactDesktop ? 'flex lg:hidden' : 'flex sm:hidden'
                          } items-center justify-center max-w-full overflow-hidden ${getBriscolaOpponentMobileOverlapClass(
                            opp.hand.length
                          )}`}
                        >
                          {opp.hand.map((card, cIdx) => (
                            <div
                              key={`${match.roundIndex}-${card.id}`}
                              className="animate-card-deal-opp"
                              style={{ animationDelay: `${180 + cIdx * 75}ms` }}
                            >
                              <PirateCard suit={card.suit} rank={card.rank} size="xs" faceDown />
                            </div>
                          ))}
                        </div>
                        <div
                          className={`${
                            oppLayout.compactDesktop ? 'hidden lg:flex' : 'hidden sm:flex'
                          } items-center justify-center max-w-full ${getBriscolaOpponentDesktopOverlapClass(
                            opp.hand.length,
                            oppLayout.compactDesktop
                          )}`}
                        >
                          {opp.hand.map((card, cIdx) => (
                            <div
                              key={`${match.roundIndex}-${card.id}`}
                              className="animate-card-deal-opp"
                              style={{ animationDelay: `${180 + cIdx * 75}ms` }}
                            >
                              <PirateCard suit={card.suit} rank={card.rank} size="sm" faceDown />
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

            {/* Center Felt Zone: AUCTION / CALL_CARD / PLAYING / TRICK_COMPLETE */}
            <div className="my-auto py-1.5 sm:py-4 flex flex-col items-center justify-center gap-1.5 sm:gap-3 relative z-20">
              {nudgeBanner && <TurnNudgeBanner banner={nudgeBanner} />}

              {/* PHASE: AUCTION */}
              {match.phase === 'AUCTION' && (
                <div
                  data-testid="briscola-auction-panel"
                  className="w-full max-w-md rounded-2xl bg-[#140e0a]/92 border border-[#d4a74a]/45 p-3 sm:p-4 shadow-2xl space-y-2.5 text-center"
                  onClick={(e) => e.stopPropagation()}
                >
                  <div className="flex items-center justify-center gap-1.5 text-xs sm:text-sm font-display font-bold text-[#f5d078]">
                    <Gavel className="w-4 h-4 shrink-0" />
                    <span>Asta</span>
                  </div>

                  <div className="rounded-xl bg-[#1c140e] border border-white/10 px-3 py-2 flex items-center justify-between gap-2 text-xs">
                    <span className="text-[#cbbba0]">Offerta attuale</span>
                    {match.auction.highestBid !== null ? (
                      <span className="font-bold text-[#fdf8ec]">
                        <strong className="text-[#f5d078] text-sm">
                          <span className="font-mono-num">{match.auction.highestBid}</span> pt
                        </strong>{' '}
                        <span className="text-[#cbbba0] font-normal">
                          ·{' '}
                          {match.players.find((p) => p.id === match.auction.highestBidderId)
                            ?.name ?? 'Pirata'}
                        </span>
                      </span>
                    ) : (
                      <span className="font-semibold text-[#e7c97f]">
                        Apertura min. <span className="font-mono-num">{BRISCOLA_MIN_BID}</span> pt
                      </span>
                    )}
                  </div>

                  {isHumanTurnAuction && auctionBounds ? (
                    <div className="space-y-2.5">
                      <div className="text-[11px] sm:text-xs font-semibold text-[#6ee7b7]">
                        {canHumanPassAuction
                          ? 'Rilancia o folda'
                          : 'Apertura obbligatoria (min. 61)'}
                      </div>

                      {/* Stepper row with hold-to-repeat */}
                      <div className="flex items-center justify-center gap-2">
                        <button
                          type="button"
                          aria-label="Riduci offerta di 1"
                          disabled={bidDraft <= auctionBounds.minBid}
                          onPointerDown={(e) => {
                            if (e.button !== 0 && e.pointerType === 'mouse') return;
                            bidPointerHandledRef.current = true;
                            startBidHold(-1);
                          }}
                          onPointerLeave={stopBidHold}
                          onContextMenu={(e) => e.preventDefault()}
                          onClick={() => {
                            if (bidPointerHandledRef.current) {
                              bidPointerHandledRef.current = false;
                              return;
                            }
                            stepBidDraft(-1);
                          }}
                          className="w-10 h-10 rounded-xl border border-white/15 bg-[#1e1510] text-[#fdf8ec] flex items-center justify-center hover:border-[#d4a74a]/60 disabled:opacity-35 disabled:cursor-not-allowed cursor-pointer touch-manipulation select-none"
                        >
                          <Minus className="w-4 h-4" />
                        </button>
                        <div
                          data-testid="briscola-bid-draft"
                          className="min-w-[5.5rem] inline-flex items-baseline justify-center gap-1 rounded-xl bg-[#0f0a07] border border-[#d4a74a]/50 px-3 py-1.5 text-xl font-bold text-[#f5d078]"
                        >
                          <span className="font-mono-num">{bidDraft}</span>
                          <span className="text-xs font-normal text-[#cbbba0]">pt</span>
                        </div>
                        <button
                          type="button"
                          aria-label="Aumenta offerta di 1"
                          disabled={bidDraft >= auctionBounds.maxBid}
                          onPointerDown={(e) => {
                            if (e.button !== 0 && e.pointerType === 'mouse') return;
                            bidPointerHandledRef.current = true;
                            startBidHold(1);
                          }}
                          onPointerLeave={stopBidHold}
                          onContextMenu={(e) => e.preventDefault()}
                          onClick={() => {
                            if (bidPointerHandledRef.current) {
                              bidPointerHandledRef.current = false;
                              return;
                            }
                            stepBidDraft(1);
                          }}
                          className="w-10 h-10 rounded-xl border border-white/15 bg-[#1e1510] text-[#fdf8ec] flex items-center justify-center hover:border-[#d4a74a]/60 disabled:opacity-35 disabled:cursor-not-allowed cursor-pointer touch-manipulation select-none"
                        >
                          <Plus className="w-4 h-4" />
                        </button>
                      </div>

                      {/* Direct slider on >= sm screens */}
                      <div className="hidden sm:flex items-center gap-2 px-1">
                        <span className="text-[10px] font-mono-num text-[#9e8d73]">
                          {auctionBounds.minBid}
                        </span>
                        <input
                          type="range"
                          aria-label="Seleziona punti asta"
                          min={auctionBounds.minBid}
                          max={auctionBounds.maxBid}
                          value={bidDraft}
                          onChange={(e) => setBidDraft(Number(e.target.value))}
                          className="flex-1 accent-[#d4a74a] cursor-pointer"
                        />
                        <span className="text-[10px] font-mono-num text-[#9e8d73]">
                          {BRISCOLA_MAX_BID}
                        </span>
                      </div>

                      {/* Submit / Pass buttons */}
                      <div className="grid grid-cols-2 gap-2 pt-0.5">
                        <button
                          type="button"
                          data-testid="briscola-pass-btn"
                          disabled={!canHumanPassAuction}
                          onClick={handleHumanPassAuction}
                          title={
                            canHumanPassAuction
                              ? 'Esci dall’asta per questa mano'
                              : 'Il primo di mano deve aprire almeno a 61'
                          }
                          className="h-11 rounded-xl border border-white/15 bg-[#1b140f] text-xs sm:text-sm font-semibold text-[#e6dac3] hover:bg-white/10 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer touch-manipulation"
                        >
                          Folda
                        </button>
                        <button
                          type="button"
                          data-testid="briscola-bid-submit-btn"
                          onClick={() => handleHumanSubmitBid(bidDraft)}
                          className="h-11 rounded-xl bg-[#d4a74a] text-[#140e09] text-xs sm:text-sm font-bold hover:bg-[#e5b95f] cursor-pointer touch-manipulation shadow-lg"
                        >
                          Offri {bidDraft}
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="space-y-1.5 py-1">
                      <div className="text-xs sm:text-sm text-[#e7dac2]">
                        Tocca a{' '}
                        <strong className="text-[#f5d078]">{activePlayer?.name}</strong>
                      </div>
                      {showShipBellButton && activePlayer && (
                        <ShipBellNudgeButton
                          targetPlayerName={activePlayer.name}
                          cooldownSecLeft={nudgeCooldownSecLeft}
                          onRing={handleRingShipBell}
                        />
                      )}
                    </div>
                  )}
                </div>
              )}

              {/* PHASE: CALL_CARD */}
              {match.phase === 'CALL_CARD' && (
                isHumanTurnCallCard ? (
                  <div
                    data-testid="briscola-call-card-panel"
                    className="w-full max-w-lg rounded-2xl bg-[#140e0a]/95 border border-[#d4a74a]/55 p-3 sm:p-4 shadow-[0_18px_46px_rgba(0,0,0,0.85)] space-y-2.5 text-center relative overflow-hidden"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <div className="pointer-events-none absolute inset-x-8 top-0 h-px bg-gradient-to-r from-transparent via-[#f5d078]/75 to-transparent" />
                    <div className="inline-flex items-center justify-center gap-1.5 rounded-full bg-[#2a1d0d] border border-[#f5d078]/55 px-3 py-1 text-xs sm:text-sm font-display font-bold text-[#f5d078] shadow-inner">
                      <Crown className="w-4 h-4 shrink-0" />
                      <span>
                        Hai vinto l&apos;asta a{' '}
                        <span className="font-mono-num text-[#fde68a]">{match.auctionBid}</span> pt
                      </span>
                    </div>

                    <div className="space-y-2.5">
                      <p className="text-[11px] text-[#cbbba0]">
                        Scegli la carta da chiamare: il suo seme sarà{' '}
                        <strong className="text-[#f5d078]">Briscola</strong>.
                        {match.rules.allowSelfCall
                          ? ' Puoi chiamare una tua carta per giocare da solo.'
                          : ' Le carte in mano non sono chiamabili.'}
                      </p>

                      {/* 4 Suit tabs with count in human's hand */}
                      <div className="grid grid-cols-4 gap-1.5">
                        {BRISCOLA_CALL_SUITS.map((suit) => {
                          const ownCount = humanPlayer.hand.filter((c) => c.suit === suit).length;
                          const isActive = callSuitDraft === suit;
                          return (
                            <button
                              key={suit}
                              type="button"
                              data-testid={`call-suit-tab-${suit}`}
                              onClick={() => {
                                soundFx.playCardSelect();
                                setCallSuitDraft(suit);
                                setCallCardDraftId(null);
                              }}
                              className={`rounded-xl border px-1.5 py-1.5 flex flex-col sm:flex-row items-center justify-center gap-1 text-[10.5px] sm:text-xs font-semibold transition-colors cursor-pointer touch-manipulation ${
                                isActive
                                  ? 'bg-[#2c2010] border-[#f5d078] text-[#fdf8ec] shadow-[0_0_12px_rgba(212,167,74,0.25)]'
                                  : 'bg-[#1a130e] border-white/12 text-[#cbbba0] hover:border-[#d4a74a]/50'
                              }`}
                            >
                              <SuitEmblem suit={suit} className="w-3.5 h-3.5 shrink-0" />
                              <span className="truncate">{SUIT_LABELS[suit]}</span>
                              <span className="text-[9.5px] font-mono-num text-[#9e8d73]">
                                ({ownCount})
                              </span>
                            </button>
                          );
                        })}
                      </div>

                      {/* 10 Ranks grid (5x2) */}
                      <div className="grid grid-cols-5 gap-1.5">
                        {BRISCOLA_CALL_RANKS.map((rank) => {
                          const cardId = `${callSuitDraft}-${rank}`;
                          const inOwnHand = humanHandCardIdSet.has(cardId);
                          const isBlocked = inOwnHand && !match.rules.allowSelfCall;
                          const isSelected = callCardDraftId === cardId;
                          const cardPts = getBriscolaCardPoints({ rank });
                          return (
                            <button
                              key={cardId}
                              type="button"
                              data-testid={`call-rank-btn-${cardId}`}
                              disabled={isBlocked}
                              onClick={() => {
                                if (isBlocked) return;
                                soundFx.playCardSelect();
                                setCallCardDraftId(cardId);
                              }}
                              className={`rounded-lg border px-1 py-1.5 flex flex-col items-center justify-center leading-tight transition-colors touch-manipulation ${
                                isBlocked
                                  ? 'bg-[#120d0a] border-white/5 text-[#6d604d] opacity-45 cursor-not-allowed'
                                  : isSelected
                                    ? 'bg-[#36260f] border-[#f5d078] text-[#fdf8ec] ring-1 ring-[#f5d078]/70 cursor-pointer'
                                    : inOwnHand
                                      ? 'bg-[#21150c] border-[#f59e0b]/55 border-dashed text-[#fcd34d] hover:border-[#f5d078] cursor-pointer'
                                      : 'bg-[#1a130e] border-white/15 text-[#f5ecd8] hover:border-[#d4a74a]/65 cursor-pointer'
                              }`}
                            >
                              <span className="text-xs sm:text-sm font-bold">
                                {formatBriscolaRankButtonLabel(rank)}
                              </span>
                              <span className="text-[9px] text-[#a6957a] mt-0.5">
                                {inOwnHand ? (
                                  isBlocked ? (
                                    'In mano'
                                  ) : (
                                    'Da solo'
                                  )
                                ) : (
                                  <>
                                    <span className="font-mono-num">{cardPts}</span> pt
                                  </>
                                )}
                              </span>
                            </button>
                          );
                        })}
                      </div>

                      <button
                        type="button"
                        data-testid="briscola-confirm-call-btn"
                        disabled={!draftCallCardObj || isDecisionPauseActive}
                        onClick={handleHumanConfirmCallCard}
                        className="w-full h-11 rounded-xl bg-[#d4a74a] text-[#140e09] text-xs sm:text-sm font-bold hover:bg-[#e5b95f] disabled:bg-[#33271a] disabled:text-[#8f7f67] disabled:cursor-not-allowed cursor-pointer touch-manipulation flex items-center justify-center gap-1.5"
                      >
                        <Check className="w-4 h-4 shrink-0" />
                        <span>
                          {isDecisionPauseActive
                            ? `Chiamata attiva tra ${decisionPauseSecondsLeft}s`
                            : draftCallCardObj
                              ? `Chiama ${formatBriscolaCardFullLabel(draftCallCardObj)}${
                                  draftCallIsSolo ? ' · Da solo' : ''
                                }`
                              : 'Seleziona una carta'}
                        </span>
                      </button>
                    </div>
                  </div>
                ) : (
                  <div
                    data-testid="briscola-call-card-panel"
                    className="w-full max-w-sm sm:max-w-md rounded-2xl bg-gradient-to-b from-[#24190d]/96 via-[#17100b]/96 to-[#110c08]/96 border border-[#d4a74a]/70 p-4 sm:p-5 shadow-[0_18px_48px_rgba(0,0,0,0.88),0_0_28px_rgba(212,167,74,0.18)] text-center relative overflow-hidden animate-card-enter space-y-3"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <div className="pointer-events-none absolute inset-x-6 top-0 h-px bg-gradient-to-r from-transparent via-[#f5d078]/85 to-transparent" />
                    <div className="space-y-1.5">
                      <div className="w-10 h-10 sm:w-11 sm:h-11 rounded-full bg-[#2c1e0e] border border-[#f5d078]/75 shadow-[0_0_18px_rgba(245,208,120,0.28)] flex items-center justify-center mx-auto">
                        <Crown className="w-5 h-5 text-[#f5d078]" />
                      </div>
                      <div className="text-[10px] font-bold uppercase tracking-[0.18em] text-[#d4a74a]">
                        Asta vinta
                      </div>
                      <div className="font-display text-lg sm:text-xl font-bold text-[#fdf8ec] leading-tight truncate px-1">
                        {callerPlayer?.name ?? 'Il chiamante'}
                      </div>
                    </div>

                    <div className="inline-flex items-center justify-center gap-2 rounded-full bg-[#2a1d0d] border border-[#f5d078]/65 px-3.5 py-1 shadow-inner">
                      <Gavel className="w-3.5 h-3.5 text-[#d4a74a] shrink-0" />
                      <span className="text-[11px] uppercase tracking-wider text-[#cbbba0] font-semibold">
                        Obiettivo
                      </span>
                      <span className="font-mono-num text-sm sm:text-base font-bold text-[#fde68a]">
                        {match.auctionBid} pt
                      </span>
                    </div>

                    <div className="space-y-1.5 pt-0.5">
                      {isDecisionPauseActive ? (
                        <div
                          data-testid="briscola-auction-won-banner"
                          className="inline-flex items-center justify-center gap-1.5 rounded-full bg-black/35 border border-white/10 px-3 py-1 text-[11px] sm:text-xs text-[#e7dac2]"
                        >
                          Scelta della carta tra{' '}
                          <strong className="font-mono-num text-[#f5d078]">
                            {decisionPauseSecondsLeft}s
                          </strong>
                        </div>
                      ) : (
                        <p className="text-xs sm:text-sm text-[#e7dac2]">
                          Sta scegliendo la carta da chiamare…
                        </p>
                      )}
                      {showShipBellButton && activePlayer && (
                        <ShipBellNudgeButton
                          targetPlayerName={activePlayer.name}
                          cooldownSecLeft={nudgeCooldownSecLeft}
                          onRing={handleRingShipBell}
                        />
                      )}
                    </div>
                  </div>
                )
              )}

              {/* PHASE: PLAYING & TRICK_COMPLETE */}
              {(match.phase === 'PLAYING' || match.phase === 'TRICK_COMPLETE') && (
                <>
                  {/* Compact Briscola Info Pill Bar (100% Anti-Cheat Safe) */}
                  {match.calledCard && match.briscolaSuit && (
                    <div
                      data-testid="briscola-felt-hud"
                      className="flex flex-wrap items-center justify-center gap-1.5 text-[10px] sm:text-[11px] font-mono-num"
                    >
                      <span
                        data-testid="briscola-called-card-chip"
                        title={
                          viewerRoleTarget
                            ? `Asta ${match.auctionBid} · Obiettivo ${
                                viewerRoleTarget.roleSide === 'caller_team'
                                  ? 'Chiamata'
                                  : 'Difesa'
                              }: ${viewerRoleTarget.targetPoints} pt`
                            : undefined
                        }
                        className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 shadow-md transition-colors ${
                          match.rules.showLivePoints && viewerRoleTarget?.status === 'reached'
                            ? 'bg-[#0f2419]/95 border-[#34d399]/70 text-[#d1fae5]'
                            : match.rules.showLivePoints && viewerRoleTarget?.status === 'failed'
                              ? 'bg-[#281312]/95 border-[#f87171]/65 text-[#fecaca]'
                              : 'bg-[#120d0a]/90 border-[#d4a74a]/60 text-[#fdf8ec]'
                        }`}
                      >
                        <SuitEmblem suit={match.briscolaSuit} className="w-3.5 h-3.5 shrink-0" />
                        <span>
                          <strong
                            className={
                              match.rules.showLivePoints && viewerRoleTarget?.status === 'reached'
                                ? 'text-[#6ee7b7]'
                                : match.rules.showLivePoints &&
                                    viewerRoleTarget?.status === 'failed'
                                  ? 'text-[#fca5a5]'
                                  : 'text-[#f5d078]'
                            }
                          >
                            {formatBriscolaCardShortLabel(match.calledCard)}
                          </strong>
                          {' · '}
                          {viewerRoleTarget
                            ? `Ob. ${viewerRoleTarget.targetPoints}`
                            : `Asta ${match.auctionBid}`}
                        </span>
                      </span>
                    </div>
                  )}

                  {/* Turn / Trick Complete Status Label */}
                  <div
                    aria-live="polite"
                    className={`text-center space-y-1.5 ${
                      isLightTableTheme
                        ? 'rounded-xl bg-[#140e0a]/75 border border-[#d4a74a]/30 px-3 py-1.5 shadow-lg'
                        : ''
                    }`}
                  >
                    {match.phase === 'PLAYING' &&
                      (centerDragUi.isActive && centerDragUi.promptText ? (
                        <div className="text-xs sm:text-base font-semibold text-[#fdf8ec] drop-shadow-[0_1px_3px_rgba(0,0,0,0.8)]">
                          <span
                            className={
                              cardDragState.readyToPlay ? 'text-[#f5d078]' : 'text-[#e7c97f]'
                            }
                          >
                            {centerDragUi.promptText}
                          </span>
                        </div>
                      ) : isDecisionPauseActive &&
                        decisionBanner &&
                        (decisionBanner.kind !== 'partner_revealed' ||
                          dismissedRevealKey !== decisionBanner.key) ? null : (
                        <div className="text-xs sm:text-base font-semibold text-[#fdf8ec] drop-shadow-[0_1px_3px_rgba(0,0,0,0.8)]">
                          {isDecisionPauseActive
                            ? `Attendi ${decisionPauseSecondsLeft}s`
                            : isAutoLastCardTurn
                              ? `Giocata automatica di ${activePlayer?.name}...`
                              : canHumanPlayNow
                                ? 'Tocca a te'
                                : `Turno di ${activePlayer?.name}`}
                        </div>
                      ))}

                    {/* 5s Decision Pause Banner: Called Card */}
                    {decisionBanner?.kind === 'card_called' && (
                      <div
                        data-testid="briscola-called-card-banner"
                        className="pointer-events-none max-w-[calc(100vw-2rem)] sm:max-w-none animate-card-enter inline-flex flex-wrap items-center justify-center gap-1.5 sm:gap-2 rounded-xl bg-[#19120d] border border-[#d4a74a]/85 px-2.5 py-1.5 sm:px-3.5 sm:py-2 text-[11px] sm:text-xs shadow-[0_12px_32px_rgba(0,0,0,0.92)]"
                      >
                        <span className="text-[#fdf8ec] font-medium">
                          {decisionBanner.callerName} chiama
                        </span>
                        <span className="inline-flex items-center gap-1 font-bold px-2 py-0.5 rounded bg-[#2c2010] text-[#fde68a] border border-[#f5d078]/60">
                          <SuitEmblem suit={decisionBanner.briscolaSuit} className="w-3.5 h-3.5 shrink-0" />
                          <span>{formatBriscolaCardFullLabel(decisionBanner.calledCard)}</span>
                        </span>
                        <span className="text-[#e7c97f] font-mono-num font-semibold">
                          · {decisionPauseSecondsLeft}s
                        </span>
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
                      <div className="animate-winner-pulse text-sm sm:text-base font-display font-bold text-[#f5d078]">
                        {resolvedTrickMessage}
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
                        const isCalledOnFelt =
                          Boolean(match.calledCard) && play.card.id === match.calledCard!.id;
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
                              {isCalledOnFelt && (
                                <span
                                  data-testid="called-card-badge-on-felt"
                                  className="absolute -top-2 left-1/2 -translate-x-1/2 z-30 rounded-full bg-[#271b0d] border border-[#d4a74a] px-1.5 py-0.2 text-[8.5px] font-bold uppercase tracking-wider text-[#f5d078] whitespace-nowrap shadow-md"
                                >
                                  Chiamata!
                                </span>
                              )}
                              <div className="sm:hidden">
                                <PirateCard
                                  suit={play.card.suit}
                                  rank={play.card.rank}
                                  size="sm"
                                  highlight={isWinner ? 'winner' : 'none'}
                                  goldenBorder={!isWinner && currentLeadingPlayId === play.playerId}
                                />
                              </div>
                              <div className="hidden sm:block">
                                <PirateCard
                                  suit={play.card.suit}
                                  rank={play.card.rank}
                                  size="md"
                                  highlight={isWinner ? 'winner' : 'none'}
                                  goldenBorder={!isWinner && currentLeadingPlayId === play.playerId}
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
                            {lastCompletedTrick.trickPoints > 0 && (
                              <span className="text-[#f5d078]">
                                {' '}
                                (+<span className="font-mono-num">{lastCompletedTrick.trickPoints}</span> pt)
                              </span>
                            )}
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
                </>
              )}
            </div>
          </div>
        </div>

        {/* Bottom Player Dock */}
        <section
          className={getHumanDockClass({
            nudgeBellFlash,
            isMyTurn: isMyActiveTurnAnyPhase,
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
              scopeLabel="questa presa"
              reactions={BRISCOLA_QUICK_REACTIONS}
              onPick={handlePickReaction}
            />
          )}

          {/* Player Info + Always-Available Reveal Button + Cards */}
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
                    isMyTurn: isMyActiveTurnAnyPhase,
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
                        className={`min-w-0 truncate sm:max-w-[160px] ${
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
                      {match.phase !== 'AUCTION' && viewerIsCaller && (
                        <span
                          data-testid="human-role-badge"
                          title={
                            viewerKnowsSolo
                              ? match.partnerRevealed
                                ? '1vsALL'
                                : '1vsALL (coperto)'
                              : 'Chiamante'
                          }
                          className={`inline-flex items-center justify-center rounded px-1.5 py-[1px] text-[9px] sm:text-[10px] font-bold border bg-[#271b0d] text-[#f5d078] shrink-0 leading-none ${
                            viewerKnowsSolo && !match.partnerRevealed
                              ? 'border-dashed border-[#f5d078]/70'
                              : 'border-[#d4a74a]/60'
                          }`}
                        >
                          {viewerKnowsSolo ? (
                            <>
                              <span className="sm:hidden">1v4</span>
                              <span className="hidden sm:inline">1vsALL</span>
                            </>
                          ) : (
                            <>
                              <span className="sm:hidden">C</span>
                              <span className="hidden sm:inline">Chiamante</span>
                            </>
                          )}
                        </span>
                      )}
                      {match.phase !== 'AUCTION' && viewerIsSecretPartner && (
                        <span
                          data-testid="human-role-badge"
                          title={match.partnerRevealed ? 'Socio' : 'Socio segreto'}
                          className={`inline-flex items-center justify-center rounded px-1.5 py-[1px] text-[9px] sm:text-[10px] font-bold border bg-[#271b0d] text-[#f5d078] shrink-0 leading-none ${
                            !match.partnerRevealed
                              ? 'border-dashed border-[#f5d078]/70'
                              : 'border-[#d4a74a]/60'
                          }`}
                        >
                          <span className="sm:hidden">S</span>
                          <span className="hidden sm:inline">Socio</span>
                        </span>
                      )}
                      {match.phase === 'AUCTION' &&
                        match.players[match.dealerIndex]?.id === humanPlayer.id && (
                          <DealerCompassBadge showLabel />
                        )}
                    </div>
                  </div>

                  <div className="flex items-center gap-2 sm:gap-2.5 font-mono-num shrink-0">
                    <span
                      data-testid="human-briscola-score"
                      title={`Punteggio partita: ${formatBriscolaSignedScore(humanPlayer.score)} su ${match.rules.targetScore} pt`}
                      className={`whitespace-nowrap ${getBriscolaScoreTextClass(humanScoreTone)}`}
                    >
                      {formatBriscolaSignedScore(humanPlayer.score)}
                      <span className="text-[#8f7f67] font-normal">
                        /{match.rules.targetScore}
                      </span>
                    </span>

                    {match.phase === 'AUCTION' &&
                      humanAuctionStatus &&
                      humanAuctionStatus.kind !== 'bidding' && (
                        <span className="text-[10px] sm:text-xs font-semibold text-[#e7c97f] whitespace-nowrap">
                          {humanAuctionStatus.label}
                        </span>
                      )}

                    {(match.phase === 'PLAYING' || match.phase === 'TRICK_COMPLETE') &&
                      (match.rules.showLivePoints && publicLivePoints && viewerRoleTarget ? (
                        <span
                          data-testid="human-briscola-live-points"
                          title={
                            viewerRoleTarget.roleSide === 'caller_team'
                              ? `Obiettivo Chiamata: ${viewerRoleTarget.knownPoints ?? 0}/${viewerRoleTarget.targetPoints} pt`
                              : `Obiettivo Difesa: ${viewerRoleTarget.knownPoints ?? 0}/${viewerRoleTarget.targetPoints} pt`
                          }
                          className={`whitespace-nowrap font-sans text-[11px] sm:text-xs font-semibold ${
                            viewerRoleTarget.status === 'reached'
                              ? 'text-[#34d399]'
                              : viewerRoleTarget.status === 'failed'
                                ? 'text-[#f87171]'
                                : 'text-[#f5d078]'
                          }`}
                        >
                          <span className="font-mono-num">
                            {viewerRoleTarget.knownPoints ?? 0}/{viewerRoleTarget.targetPoints}
                          </span>{' '}
                          pt
                        </span>
                      ) : (
                        <span
                          title="Prese vinte nella mano corrente"
                          className="text-[#cbbba0] whitespace-nowrap text-[11px]"
                        >
                          {humanPlayer.tricksWon}p
                        </span>
                      ))}

                    <TurnTimerDisplay
                      turnKey={turnKey}
                      turnTimerSeconds={match.rules.turnTimerSeconds}
                      phase={match.phase}
                      isMyTurn={activePlayerId === humanPlayer.id}
                      isBidPauseActive={isDecisionPauseActive}
                      isAutoLastCardTurn={isAutoLastCardTurn}
                      isBidSubmitting={false}
                      isOnline={isOnline}
                      turnDeadlineAt={turnDeadlineAt}
                      serverClockOffsetMs={serverClockOffsetMs}
                      onExpiredTurnKeyChange={setExpiredTurnKey}
                    />
                  </div>
                </div>

                {canHumanRevealNow && (
                  <button
                    type="button"
                    data-testid="briscola-reveal-partner-btn-desktop"
                    onClick={(e) => {
                      e.stopPropagation();
                      if (!confirmRevealArmed) {
                        soundFx.playCardSelect();
                        setConfirmRevealArmed(true);
                        return;
                      }
                      setConfirmRevealArmed(false);
                      handleHumanRevealPartner();
                    }}
                    className={`hidden sm:inline-flex items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-bold shadow-md transition-all cursor-pointer touch-manipulation shrink-0 ${
                      confirmRevealArmed
                        ? 'bg-gradient-to-r from-[#dc2626] to-[#b91c1c] border-[#fca5a5] text-white ring-2 ring-[#fca5a5]/50'
                        : 'bg-gradient-to-r from-[#b45309] to-[#d97706] border-[#fcd34d] text-[#fffbeb] hover:brightness-110'
                    }`}
                  >
                    <Sparkles className="w-3.5 h-3.5 shrink-0" />
                    <span>
                      {confirmRevealArmed
                        ? 'Sicuro?'
                        : viewerKnowsSolo
                          ? '1vsALL!'
                          : 'Rivelati'}
                    </span>
                  </button>
                )}

                {displayedHand.length > 1 && (
                  <button
                    type="button"
                    data-testid="briscola-sort-btn"
                    onClick={() => {
                      soundFx.playCardSelect();
                      setSortMode((m) => getNextBriscolaSortMode(m));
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
                  scopeLabel="questa presa"
                  onToggle={() => setReactionsOpen((v) => !v)}
                />
              </div>

              {/* Mobile-only compact Reveal button (role badge now sits inline next to name above) */}
              {canHumanRevealNow && (
                <div
                  className="flex sm:hidden items-center justify-end px-0.5"
                  onClick={(e) => e.stopPropagation()}
                >
                  <button
                    type="button"
                    data-testid="briscola-reveal-partner-btn"
                    onClick={(e) => {
                      e.stopPropagation();
                      if (!confirmRevealArmed) {
                        soundFx.playCardSelect();
                        setConfirmRevealArmed(true);
                        return;
                      }
                      setConfirmRevealArmed(false);
                      handleHumanRevealPartner();
                    }}
                    className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-bold shadow-md transition-all cursor-pointer touch-manipulation ${
                      confirmRevealArmed
                        ? 'bg-gradient-to-r from-[#dc2626] to-[#b91c1c] border-[#fca5a5] text-white ring-2 ring-[#fca5a5]/50'
                        : 'bg-gradient-to-r from-[#b45309] to-[#d97706] border-[#fcd34d] text-[#fffbeb] hover:brightness-110'
                    }`}
                  >
                    <Sparkles className="w-3.5 h-3.5 shrink-0" />
                    <span>
                      {confirmRevealArmed
                        ? 'Sicuro?'
                        : viewerKnowsSolo
                          ? '1vsALL!'
                          : 'Rivelati'}
                    </span>
                  </button>
                </div>
              )}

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

            {/* Player Hand (1..8 cards: 1 row <=5, 2 balanced rows 6..8 on mobile; arc/grid on desktop) */}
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

              {/* Mobile Hand */}
              <div
                data-testid="mobile-hand"
                className="flex sm:hidden flex-col items-center justify-center w-full pt-2 pb-1"
              >
                {mobileHandRows.map((row, rowIdx) => {
                  const rowOffset = mobileHandRows
                    .slice(0, rowIdx)
                    .reduce((sum, r) => sum + r.cards.length, 0);
                  const rowHasSelected = row.cards.some(
                    (c) => (canHumanPlayNow || canHumanPremoveNow) && selectedCardId === c.id
                  );
                  return (
                    <div
                      key={`mobile-row-${rowIdx}`}
                      className={`relative flex items-end justify-center w-full pt-1 ${
                        rowIdx > 0 ? '-mt-9' : ''
                      } ${rowHasSelected ? 'z-30' : rowIdx === 0 ? 'z-10' : 'z-20'}`}
                    >
                      {row.cards.map((card, idx) => {
                        const isInteractive = canHumanPlayNow || canHumanPremoveNow;
                        const isSelected = isInteractive && selectedCardId === card.id;
                        const isOwnCalledCard =
                          Boolean(match.calledCard) && card.id === match.calledCard!.id;
                        const isTrumpCard =
                          match.briscolaSuit !== null && card.suit === match.briscolaSuit;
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
                              className="animate-card-deal relative"
                              style={
                                {
                                  animationDelay: `${180 + (rowOffset + idx) * 90}ms`,
                                  '--deal-from-x': `${Math.round(((row.cards.length - 1) / 2 - idx) * 24)}px`,
                                  '--deal-from-y': '-115px',
                                  '--deal-from-rot': `${Math.round((idx - (row.cards.length - 1) / 2) * -3.5)}deg`,
                                } as React.CSSProperties
                              }
                            >
                              {isOwnCalledCard && (
                                <span className="pointer-events-none absolute -top-2 left-1/2 -translate-x-1/2 z-40 rounded-full bg-[#271b0d] border border-[#d4a74a] px-1.5 py-0.2 text-[8px] font-bold uppercase tracking-wider text-[#f5d078] whitespace-nowrap shadow">
                                  Chiamata
                                </span>
                              )}
                              <PirateCard
                                suit={card.suit}
                                rank={card.rank}
                                size="md"
                                goldenBorder={isTrumpCard}
                                className={
                                  !isTrumpCard && match.briscolaSuit !== null
                                    ? isSelected
                                      ? '!ring-2 !ring-[#fdf8ec]'
                                      : isInteractive
                                        ? '!ring-1 !ring-white/25 hover:!ring-[#d4a74a]/75'
                                        : ''
                                    : ''
                                }
                                highlight={
                                  isSelected
                                    ? 'selected'
                                    : isInteractive
                                      ? 'playable'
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

              {/* Desktop Hand */}
              <div data-testid="desktop-hand" className={desktopHandLayout.containerClass}>
                {displayedHand.map((card, idx) => {
                  const isInteractive = canHumanPlayNow || canHumanPremoveNow;
                  const isSelected = isInteractive && selectedCardId === card.id;
                  const isOwnCalledCard =
                    Boolean(match.calledCard) && card.id === match.calledCard!.id;
                  const isTrumpCard =
                    match.briscolaSuit !== null && card.suit === match.briscolaSuit;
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
                        className="animate-card-deal relative"
                        style={
                          {
                            animationDelay: `${180 + idx * 90}ms`,
                            '--deal-from-x': `${Math.round(((displayedHand.length - 1) / 2 - idx) * 40)}px`,
                            '--deal-from-y': '-140px',
                            '--deal-from-rot': `${Math.round((idx - (displayedHand.length - 1) / 2) * -3.5)}deg`,
                          } as React.CSSProperties
                        }
                      >
                        {isOwnCalledCard && (
                          <span className="pointer-events-none absolute -top-2 left-1/2 -translate-x-1/2 z-40 rounded-full bg-[#271b0d] border border-[#d4a74a] px-1.5 py-0.2 text-[8.5px] font-bold uppercase tracking-wider text-[#f5d078] whitespace-nowrap shadow">
                            Chiamata
                          </span>
                        )}
                        <PirateCard
                          suit={card.suit}
                          rank={card.rank}
                          size={desktopHandLayout.cardSize}
                          goldenBorder={isTrumpCard}
                          className={
                            !isTrumpCard && match.briscolaSuit !== null
                              ? isSelected
                                ? '!ring-2 !ring-[#fdf8ec]'
                                : isInteractive
                                  ? '!ring-1 !ring-white/25 hover:!ring-[#d4a74a]/75'
                                  : ''
                              : ''
                          }
                          highlight={
                            isSelected ? 'selected' : isInteractive ? 'playable' : 'none'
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
                  <PirateCard suit={pendingCard.suit} rank={pendingCard.rank} size="sm" />
                  <p className="text-xs sm:text-sm leading-relaxed text-[#cbbba0] px-1">
                    {isTurnAlreadyMine
                      ? `È arrivato il tuo turno: vuoi giocare subito ${cardDef.label}?`
                      : `Vuoi preparare ${cardDef.label} in premove? Verrà giocata automaticamente non appena sarà il tuo turno.`}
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
              </div>
            </div>
          );
        })()}

      {/* Hand Summary Modal (ROUND_SUMMARY) */}
      {match.phase === 'ROUND_SUMMARY' &&
        latestSummaryEntry &&
        (() => {
          const viewerOutcome = getBriscolaHandOutcomeForViewer(
            latestSummaryEntry,
            humanPlayer.id
          );
          const isBigWinForViewer =
            (isSummaryCappotto120 || isSummarySoloWin) && viewerOutcome.viewerWon;
          return (
            <div
              className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 animate-modal-backdrop"
              role="dialog"
              aria-modal="true"
              data-testid="briscola-round-summary-modal"
            >
              <div className="relative w-full max-w-xl rounded-xl animate-modal-panel">
                {isBigWinForViewer && (
                  <TableEventFlashOverlay
                    variant="ivan"
                    roundedClass="rounded-xl"
                    surface="modal"
                  />
                )}
                <div
                  className={`relative z-10 max-h-[90dvh] overflow-y-auto rounded-xl bg-[#19120d] border p-4 sm:p-6 space-y-4 ${
                    isBigWinForViewer
                      ? 'border-[#34d399]/85'
                      : !viewerOutcome.viewerWon && (isSummaryCappotto120 || isSummarySoloWin)
                        ? 'border-[#f87171]/60'
                        : 'border-[#d4a74a]/40'
                  }`}
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <h2 className="font-display text-2xl font-bold text-[#fdf8ec]">
                        Riepilogo mano
                      </h2>
                      <p className="text-xs text-[#cbbba0] mt-0.5">
                        Mano {latestSummaryEntry.handNumber} · Obiettivo {match.rules.targetScore} pt
                      </p>
                    </div>
                    <span className="inline-flex items-center gap-1.5 rounded-md bg-[#120d0a] border border-[#d4a74a]/40 px-2.5 py-1 text-[11px] font-mono-num text-[#e7c97f]">
                      <SuitEmblem
                        suit={latestSummaryEntry.briscolaSuit}
                        className="w-3.5 h-3.5 shrink-0"
                      />
                      <span>
                        {formatBriscolaCardFullLabel(latestSummaryEntry.calledCard)} · Asta{' '}
                        {latestSummaryEntry.auctionBid}
                      </span>
                    </span>
                  </div>

                  {/* Outcome & 120-pt Team Breakdown (colored by viewer's role!) */}
                  {(() => {
                    const callerRow = latestSummaryEntry.results.find(
                      (r) => r.playerId === latestSummaryEntry.callerId
                    );
                    const partnerRow =
                      !latestSummaryEntry.isSoloCall && latestSummaryEntry.partnerId
                        ? latestSummaryEntry.results.find(
                            (r) => r.playerId === latestSummaryEntry.partnerId
                          )
                        : null;
                    const teamPct = Math.round(
                      (viewerOutcome.teamPoints / BRISCOLA_TOTAL_HAND_POINTS) * 100
                    );
                    const targetPct = Math.round(
                      (viewerOutcome.targetPoints / BRISCOLA_TOTAL_HAND_POINTS) * 100
                    );
                    return (
                      <div
                        data-testid="briscola-summary-outcome-banner"
                        className={`rounded-xl border p-3.5 space-y-2.5 text-xs ${
                          viewerOutcome.viewerWon
                            ? 'bg-[#0f2419] border-[#34d399]/65 text-[#d1fae5]'
                            : 'bg-[#281312] border-[#f87171]/55 text-[#fee2e2]'
                        }`}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5 font-display text-sm sm:text-base font-bold">
                            {isBigWinForViewer ? (
                              <Sparkles className="w-4 h-4 text-[#f5d078] shrink-0" />
                            ) : null}
                            <span>
                              {viewerOutcome.headline}
                              {isSummaryCappotto120 ? ' · Cappotto!' : ''}
                              {isSummarySoloWin ? ' · Lupo Solitario!' : ''}
                            </span>
                          </div>
                          <span className="text-xs sm:text-sm font-bold">
                            <span className="font-mono-num">
                              {viewerOutcome.teamPoints}/{viewerOutcome.targetPoints}
                            </span>{' '}
                            pt
                          </span>
                        </div>

                        <p className="text-[11.5px] opacity-90">
                          {latestSummaryEntry.isSoloCall ? (
                            <>
                              <strong className="text-white">{callerRow?.name ?? 'Chiamante'}</strong> ha
                              giocato da solo:{' '}
                              <strong>
                                <span className="font-mono-num">
                                  {latestSummaryEntry.callerTeamPoints}
                                </span>{' '}
                                pt
                              </strong>{' '}
                              contro{' '}
                              <strong>
                                <span className="font-mono-num">
                                  {latestSummaryEntry.defenderTeamPoints}
                                </span>{' '}
                                pt
                              </strong>{' '}
                              della Difesa.
                            </>
                          ) : (
                            <>
                              <strong className="text-white">{callerRow?.name ?? 'Chiamante'}</strong> +{' '}
                              <strong className="text-white">{partnerRow?.name ?? 'Socio'}</strong>:{' '}
                              <strong>
                                <span className="font-mono-num">
                                  {latestSummaryEntry.callerTeamPoints}
                                </span>{' '}
                                pt
                              </strong>{' '}
                              contro{' '}
                              <strong>
                                <span className="font-mono-num">
                                  {latestSummaryEntry.defenderTeamPoints}
                                </span>{' '}
                                pt
                              </strong>{' '}
                              della Difesa.
                            </>
                          )}
                        </p>

                        {/* 120-pt visual bar relative to viewer's role & target */}
                        <div className="relative h-2.5 w-full rounded-full bg-black/45 overflow-hidden border border-white/10">
                          <div
                            className={`h-full transition-all ${
                              viewerOutcome.viewerWon ? 'bg-[#34d399]' : 'bg-[#f87171]'
                            }`}
                            style={{ width: `${teamPct}%` }}
                          />
                          <div
                            title={`Obiettivo: ${viewerOutcome.targetPoints} pt`}
                            className="absolute top-0 bottom-0 w-0.5 bg-[#f5d078]"
                            style={{ left: `${targetPct}%` }}
                          />
                        </div>
                      </div>
                    );
                  })()}

              {/* Ranked Standings After Hand */}
              {(() => {
                const summaryRows = computeBriscolaHandSummaryRows(latestSummaryEntry);
                return (
                  <div className="space-y-2">
                    {summaryRows.map(({ rank, result: r }) => {
                      const isRowCreator = creatorUidSet.has(r.playerId);
                      const scoreTone = getBriscolaScoreTone(
                        r.totalScoreAfter,
                        match.rules.targetScore
                      );
                      const scoreClass = getBriscolaScoreTextClass(scoreTone);
                      const roleLabel = formatBriscolaRoleLabel(
                        r.role,
                        latestSummaryEntry.isSoloCall
                      );
                      const roleChipClass =
                        r.role === 'caller' || r.role === 'partner'
                          ? 'bg-[#2d210f] border-[#d4a74a]/60 text-[#f5d078]'
                          : 'bg-white/5 border-white/10 text-[#cbbba0]';
                      const rowBubble = getActiveReaction(r.playerId);
                      return (
                        <div
                          key={r.playerId}
                          className={`rounded-lg border px-3 sm:px-4 py-2.5 text-sm grid grid-cols-[minmax(0,1fr)_auto_3.25rem_3.25rem] gap-x-2 items-center ${
                            isRowCreator
                              ? 'bg-gradient-to-r from-[#22170d] via-[#17100a] to-[#110c09] border-[#e7b952]/65'
                              : 'bg-[#110c09] border-white/10'
                          }`}
                        >
                          <div className="flex items-center flex-wrap gap-1.5 min-w-0">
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
                            <span
                              className={`inline-flex items-center rounded border px-1.5 py-0.2 text-[10px] font-medium shrink-0 ${roleChipClass}`}
                            >
                              {roleLabel}
                            </span>
                          </div>

                          <span
                            title="Punti carte presi nella mano"
                            className="text-[11px] text-[#a6957a] whitespace-nowrap"
                          >
                            <span className="font-mono-num">{r.cardPoints}</span> pt
                          </span>

                          <span
                            className={`text-right font-mono-num text-xs font-bold whitespace-nowrap ${
                              r.scoreDelta > 0
                                ? 'text-[#6ee7b7]'
                                : r.scoreDelta < 0
                                  ? 'text-[#f87171]'
                                  : 'text-[#a6957a]'
                            }`}
                          >
                            {formatBriscolaSignedScore(r.scoreDelta)}
                          </span>

                          <span
                            className={`text-right font-mono-num text-xs whitespace-nowrap ${scoreClass}`}
                          >
                            {formatBriscolaSignedScore(r.totalScoreAfter)}
                          </span>

                          {rowBubble && (
                            <div
                              key={rowBubble.key}
                              data-testid={`round-summary-reaction-${r.playerId}`}
                              className="col-span-4 mt-1 flex items-center pl-6"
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
                latestSummaryEntry &&
                initialHandSnapshotRef.current?.handNumber === latestSummaryEntry.handNumber && (() => {
                  const snap = initialHandSnapshotRef.current!;
                  const handleToggleMaestroAnalysis = () => {
                    if (maestroAnalysisOpen) {
                      setMaestroAnalysisOpen(false);
                      return;
                    }
                    if (!maestroAnalysis || maestroAnalysis.handNumber !== snap.handNumber) {
                      const plays =
                        humanPlaysRef.current.roundIndex === snap.roundIndex
                          ? humanPlaysRef.current.plays
                          : [];
                      setMaestroAnalysis(
                        analyzeBriscolaHandWithMaestro({
                          ...snap,
                          humanPlays: plays,
                        })
                      );
                    }
                    setMaestroAnalysisOpen(true);
                  };
                  return (
                    <MaestroAnalysisPanel
                      testIdPrefix="briscola-maestro-analysis"
                      open={maestroAnalysisOpen}
                      review={maestroAnalysis?.review ?? null}
                      onToggle={handleToggleMaestroAnalysis}
                    />
                  );
                })()}

              {!isOnline || isHost ? (
                <button
                  type="button"
                  data-testid="briscola-next-hand-btn"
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
                      return startNextBriscolaHand(current);
                    });
                  }}
                  className="w-full py-3 rounded-lg bg-[#d4a74a] text-[#140e09] font-semibold text-sm hover:bg-[#e5b95f] cursor-pointer touch-manipulation"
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
          );
        })()}

      {/* Game Over Modal */}
      {match.phase === 'GAME_OVER' && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 animate-modal-backdrop"
          role="dialog"
          aria-modal="true"
          data-testid="briscola-game-over-modal"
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
              <div className="text-sm text-[#cbbba0] mt-1.5">
                <p>
                  {match.winnerIds.length > 1 ? 'Vincitori:' : 'Vincitore:'}{' '}
                  <strong className="text-[#f5d078]">
                    {match.players
                      .filter((p) => match.winnerIds.includes(p.id))
                      .map((p) => p.name)
                      .join(', ')}
                  </strong>
                </p>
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

            {/* Standings & 12 Pirate Badges */}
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
                            className={`tabular-nums font-bold min-w-[3.25rem] text-right ${
                              s.isWinner
                                ? 'text-[#34d399]'
                                : s.score < 0
                                  ? 'text-[#f87171]'
                                  : 'text-[#f5d078]'
                            }`}
                          >
                            <span className="font-mono-num">
                              {formatBriscolaSignedScore(s.score)}
                            </span>{' '}
                            pt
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
                            const countSuffix = getBriscolaFinalStandingsAwardSuffix(award);
                            return (
                              <StandingsBadgeButton
                                key={award.id}
                                playerId={s.playerId}
                                award={award}
                                definitions={BRISCOLA_AWARD_DEFINITIONS}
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

      {decisionBanner?.kind === 'partner_revealed' &&
        dismissedRevealKey !== decisionBanner.key && (
          <div
            data-testid="briscola-reveal-modal"
            role="dialog"
            aria-modal="true"
            onClick={() => setDismissedRevealKey(decisionBanner.key)}
            className="fixed inset-0 z-40 flex items-center justify-center p-4 bg-black/45 backdrop-blur-[2px] animate-modal-backdrop cursor-pointer"
          >
            <div
              onClick={() => setDismissedRevealKey(decisionBanner.key)}
              className="w-full max-w-xs sm:max-w-sm rounded-2xl bg-[#19120d]/96 border border-[#d4a74a]/85 p-4 sm:p-5 shadow-[0_18px_50px_rgba(0,0,0,0.92)] text-center space-y-2.5 animate-modal-panel"
            >
              <div className="inline-flex items-center justify-center gap-1.5 text-[11px] uppercase tracking-widest font-bold text-[#d4a74a]">
                <Sparkles className="w-3.5 h-3.5 shrink-0" />
                <span>
                  {decisionBanner.revealedBy === 'manual'
                    ? decisionBanner.isSolo
                      ? '1vsALL · Autorivelato'
                      : 'Socio autorivelato'
                    : decisionBanner.isSolo
                      ? '1vsALL · Carta chiamata'
                      : 'Carta chiamata giocata'}
                </span>
              </div>
              <div className="font-display text-lg sm:text-xl font-bold text-[#fdf8ec] leading-snug">
                {decisionBanner.text}
              </div>
              <p className="text-xs text-[#e7dac2] leading-snug">
                {decisionBanner.revealedBy === 'manual'
                  ? decisionBanner.isSolo
                    ? 'Si è dichiarato volontariamente prima di giocare la carta.'
                    : 'È uscito allo scoperto premendo "Rivelati".'
                  : 'Scoperto giocando la carta chiamata:'}
              </p>
              {match.calledCard && match.briscolaSuit && (
                <div className="inline-flex items-center justify-center gap-1.5 rounded-full bg-[#271b0d] border border-[#d4a74a]/60 px-3 py-1 text-xs font-semibold text-[#f5d078]">
                  <SuitEmblem suit={match.briscolaSuit} className="w-3.5 h-3.5 shrink-0" />
                  <span>{formatBriscolaCardFullLabel(match.calledCard)}</span>
                </div>
              )}
              <div className="text-[11px] text-[#cbbba0]">
                Si chiude in{' '}
                <span className="font-mono-num font-semibold text-[#f5d078]">
                  {decisionPauseSecondsLeft}s
                </span>{' '}
                · Tocca per chiudere
              </div>
            </div>
          </div>
        )}

      <BriscolaHistoryDrawer
        isOpen={historyOpen}
        onClose={() => setHistoryOpen(false)}
        history={match.history}
        targetScore={match.rules.targetScore}
        humanId={humanPlayer.id}
      />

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

export default BriscolaTable;
