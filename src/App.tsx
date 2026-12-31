import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BookOpen, Bot, ChevronRight, Globe, RotateCcw, Smartphone, Sparkles, Trophy, User, Users, X } from 'lucide-react';
import {
  BOT_CREW_ROSTER,
  buildRandomizedBotRoster,
  pickHomepageShowcaseCards,
  type BotCrewMember,
  type HomepageShowcaseItem,
} from './data/deck';
import {
  createMatch,
  DEFAULT_BISCA_RULES,
  type AceDenariChoice,
  type BiscaMatchState,
  type BiscaRules,
} from './games/bisca/biscaEngine';
import {
  buildTressetteMatchPlayerStats,
  createTressetteMatch,
  DEFAULT_TRESSETTE_RULES,
  normalizeTressetteRules,
  type TressetteMatchState,
  type TressetteRules,
} from './games/tressette/tressetteEngine';
import {
  buildBriscolaMatchPlayerStats,
  createBriscolaMatch,
  DEFAULT_BRISCOLA_RULES,
  normalizeBriscolaRules,
  type BriscolaMatchState,
  type BriscolaRules,
} from './games/briscola/briscolaEngine';
import { buildBiscaMatchPlayerStats, type PirateTitleCode } from './games/elo';
import type {
  AbandonVerdict,
  AvatarId,
  CreatorPublicIdentity,
  FriendsListResponse,
  HomepageCrewCardId,
} from './services/accountProtocol';
import {
  fetchFriendsList,
  registerAccountPushToken,
  sendAccountPresence,
  submitOfflineMatchStats,
  unregisterAccountPushToken,
} from './services/accountService';
import { useAccountAuth } from './hooks/useAccountAuth';
import {
  GoogleGIcon,
  PirateTitleTag,
  PlayerIdentityBadge,
} from './components/VerifiedAccountBadge';
import { GoogleSignInModal } from './components/GoogleSignInModal';
import { NicknameOnboardingModal } from './components/NicknameOnboardingModal';
import {
  DEFAULT_GAME_TYPE,
  GAME_CATALOG,
  isPlayableGameType,
  normalizeGameType,
  saveLastGameType,
  shouldShowGameSelector,
  type GameType,
} from './games/gameTypes';
import { HomepageCardFan } from './components/HomepageCardFan';
import { HomepageLegendComet } from './components/HomepageLegendComet';
import { PirateCompassIcon } from './components/PirateCompassIcon';
import { PlayerAvatar } from './components/PlayerAvatar';
import { BiscaLobby, type LobbyPlayer } from './components/BiscaLobby';
import { ConfirmLeaveModal } from './components/table/ConfirmLeaveModal';
import type { OnlineGameActions } from './games/bisca/BiscaTable';
import type { OnlineTressetteActions } from './games/tressette/TressetteTable';
import type { OnlineBriscolaActions } from './games/briscola/BriscolaTable';
import { RulesModal } from './components/RulesModal';
import { PrivacyModal } from './components/PrivacyModal';
import { OfflineIndicator, PWAInstallButton } from './components/PWAInstallButton';
import { AppUpdateBanner } from './components/AppUpdateBanner';
import { LaunchSplash } from './components/LaunchSplash';
import { getOrCreatePlayerUid } from './services/playerIdentity';
import { soundFx } from './utils/sound';
import {
  shouldPlayHomepageThemeMusic,
  shouldToggleMusicOnKeydown,
} from './utils/handHelpers';
import {
  buildAndroidAppIntentUrl,
  detectIsAndroidBrowser,
  extractRoomCodeFromUrl,
  resolveShareableOrigin,
} from './utils/pwaHelpers';
import { installMobileKeyboardAutoScroll } from './utils/mobileKeyboard';
import {
  hasInAppBackTarget,
  installMobileBackNavigationController,
  type MobileBackNavigationController,
  type TableBackResult,
} from './utils/androidBackButton';
import {
  buildChatMentionNotificationPayload,
  buildMatchStartNotificationPayload,
  buildTurnNotificationPayload,
  clearNativeBackgroundRoomAlert,
  getBrowserNotificationPermission,
  getNativeFcmPushToken,
  getSavedNotificationsEnabled,
  installFirstOpenNotificationPrompt,
  isPageCurrentlyHidden,
  NOTIFICATIONS_CHANGED_EVENT,
  shouldNotifyChatMention,
  shouldNotifyMatchStarted,
  shouldNotifyMyTurn,
  showBrowserNotification,
  subscribeNativeFcmPushToken,
  syncNativeBackgroundRoomAlert,
} from './utils/notifications';
import { getRealtimeBaseUrl } from './config/realtime';
import {
  checkQuickRejoinStatus,
  claimHostTakeover,
  clearRoomPushToken,
  createDebouncedNetworkMonitor,
  createOnlineRoom,
  getRoomSessionToken,
  isSavedRoomSessionFresh,
  isUserStillRoomMember,
  isValidRoomCode,
  joinOnlineRoom,
  leaveOnlineGame,
  leaveOnlineRoom,
  NETWORK_OFFLINE_DEBOUNCE_MS,
  normalizePlayerNameKey,
  registerRoomPushToken,
  RoomActionError,
  sanitizePlayerName,
  sanitizeRoomCode,
  SAVED_ROOM_TTL_MS,
  sendOnlineAddBot,
  sendOnlineBid,
  sendOnlineBriscolaBid,
  sendOnlineBriscolaCallCard,
  sendOnlineBriscolaPass,
  sendOnlineBriscolaRevealPartner,
  sendOnlineClearPremove,
  sendOnlineConvertPlayerToBot,
  sendOnlineNextRound,
  sendOnlineNudgeTurn,
  sendOnlinePlayCard,
  sendOnlineRemovePlayer,
  sendOnlineRestartMatch,
  sendOnlineReturnToLobby,
  sendOnlineSetGameType,
  sendOnlineSetPremove,
  sendOnlineSimulateToEnd,
  sendOnlineStartMatch,
  sendOnlineUpdateRules,
  sendRoomReaction,
  subscribeToOnlineRoom,
  toggleOnlineRematchReady,
  type NetworkDebounceController,
  type OnlineRoomDoc,
  type QuickRejoinEligibility,
  type RoomTurnNudgePayload,
} from './services/roomService';
import {
  isBiscaMatchState,
  isBiscaRules,
  isBriscolaMatchState,
  isBriscolaRules,
  isTressetteMatchState,
  isTressetteRules,
  type RealtimeGameRules,
  type RealtimeMatchState,
} from './services/realtimeProtocol';
import { trackUnreadChatMeta, trackUnreadChatReaction } from './utils/liveChat';
import { loadSavedMatchReviews } from './services/matchReviewStorage';

type ScreenMode = 'TITLE' | 'LOBBY' | 'PLAYING';

const ACTIVE_ROOM_STORAGE_KEY = 'biscahub_active_room_v1';

interface SavedRoomSession {
  roomCode: string;
  playerName: string;
  savedAt: number;
}

function loadSavedRoomSession(): SavedRoomSession | null {
  try {
    const raw = window.localStorage.getItem(ACTIVE_ROOM_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<SavedRoomSession>;
    if (
      typeof parsed.roomCode !== 'string' ||
      typeof parsed.playerName !== 'string' ||
      typeof parsed.savedAt !== 'number'
    ) {
      return null;
    }
    const cleanCode = sanitizeRoomCode(parsed.roomCode);
    const cleanName = parsed.playerName.trim().slice(0, 24);
    if (!isValidRoomCode(cleanCode) || !cleanName) return null;
    if (!isSavedRoomSessionFresh(parsed.savedAt)) {
      window.localStorage.removeItem(ACTIVE_ROOM_STORAGE_KEY);
      return null;
    }
    return { roomCode: cleanCode, playerName: cleanName, savedAt: parsed.savedAt };
  } catch {
    return null;
  }
}

function saveRoomSession(roomCode: string, playerName: string): SavedRoomSession {
  const entry: SavedRoomSession = {
    roomCode: sanitizeRoomCode(roomCode),
    playerName: sanitizePlayerName(playerName, 'Pirata'),
    savedAt: Date.now(),
  };
  try {
    window.localStorage.setItem(ACTIVE_ROOM_STORAGE_KEY, JSON.stringify(entry));
  } catch {
    // Ignore storage quota or private-mode errors
  }
  return entry;
}

function clearRoomSession(): void {
  try {
    window.localStorage.removeItem(ACTIVE_ROOM_STORAGE_KEY);
  } catch {
    // Ignore storage errors
  }
}

function generateRoomCode(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < 6; i++) {
    code += chars[Math.floor(Math.random() * chars.length)];
  }
  return code;
}

function pickNextCrewBot(
  existingPlayers: readonly LobbyPlayer[],
  preferredOrder: readonly BotCrewMember[]
): { name: string; avatarTitle: string } {
  const usedNames = new Set(existingPlayers.map((p) => normalizePlayerNameKey(p.name)));
  const hasPintel = usedNames.has(normalizePlayerNameKey('Pintel'));
  const hasRagetti = usedNames.has(normalizePlayerNameKey('Ragetti'));
  if (hasPintel && !hasRagetti) {
    return BOT_CREW_ROSTER.find((b) => b.name === 'Ragetti') ?? { name: 'Ragetti', avatarTitle: 'Occhio di Falco' };
  }
  if (hasRagetti && !hasPintel) {
    return BOT_CREW_ROSTER.find((b) => b.name === 'Pintel') ?? { name: 'Pintel', avatarTitle: 'Mozzo Panzone' };
  }

  const candidate = preferredOrder.find((b) => !usedNames.has(normalizePlayerNameKey(b.name)));
  if (candidate) return candidate;

  let counter = existingPlayers.length;
  let fallbackBotName = `Corsaro ${counter}`;
  while (usedNames.has(normalizePlayerNameKey(fallbackBotName))) {
    counter += 1;
    fallbackBotName = `Corsaro ${counter}`;
  }
  return { name: fallbackBotName, avatarTitle: 'Pirata' };
}

const loadBiscaTable = () => import('./games/bisca/BiscaTable');
const BiscaTable = lazy(loadBiscaTable);
const loadTressetteTable = () => import('./games/tressette/TressetteTable');
const TressetteTable = lazy(loadTressetteTable);
const loadBriscolaTable = () => import('./games/briscola/BriscolaTable');
const BriscolaTable = lazy(loadBriscolaTable);
const AccountProfileModal = lazy(() => import('./components/AccountProfileModal'));
const LeaderboardModal = lazy(() => import('./components/LeaderboardModal'));
const MatchReviewScreen = lazy(() => import('./components/MatchReviewScreen'));
const FriendsModal = lazy(() =>
  import('./components/FriendsModal').then((m) => ({ default: m.FriendsModal }))
);

export default function App() {
  const [screen, setScreen] = useState<ScreenMode>('TITLE');

  useEffect(() => {
    if (screen === 'LOBBY') {
      void loadBiscaTable();
    }
  }, [screen]);
  const [playerName, setPlayerName] = useState('');
  const [joinMode, setJoinMode] = useState<'create' | 'join'>('create');
  const [joinCode, setJoinCode] = useState('');
  const [deepLinkedCode, setDeepLinkedCode] = useState<string | null>(null);
  const [roomCode, setRoomCode] = useState(() => generateRoomCode());
  const [gameType, setGameType] = useState<GameType>(DEFAULT_GAME_TYPE);
  const [biscaRules, setBiscaRules] = useState<BiscaRules>(DEFAULT_BISCA_RULES);
  const [tressetteRules, setTressetteRules] = useState<TressetteRules>(DEFAULT_TRESSETTE_RULES);
  const [briscolaRules, setBriscolaRules] = useState<BriscolaRules>(DEFAULT_BRISCOLA_RULES);
  const resetLobbySelectionToDefaults = useCallback(() => {
    setGameType(DEFAULT_GAME_TYPE);
    setBiscaRules(DEFAULT_BISCA_RULES);
    setTressetteRules(DEFAULT_TRESSETTE_RULES);
    setBriscolaRules(DEFAULT_BRISCOLA_RULES);
    setOptimisticOnlineRules(null);
    saveLastGameType(DEFAULT_GAME_TYPE);
  }, []);
  const botLobbyQueueRef = useRef<BotCrewMember[]>(buildRandomizedBotRoster());
  const [lobbyPlayers, setLobbyPlayers] = useState<LobbyPlayer[]>(() => [
    { id: 'human-1', name: 'Pirata', isBot: false },
    ...botLobbyQueueRef.current.slice(0, 3).map((bot, idx) => ({
      id: `bot-${idx + 1}`,
      name: bot.name,
      isBot: true,
    })),
  ]);
  const [match, setMatch] = useState<RealtimeMatchState | null>(null);
  const [rulesOpen, setRulesOpen] = useState(false);
  const [privacyOpen, setPrivacyOpen] = useState(false);
  const [leaderboardOpen, setLeaderboardOpen] = useState(false);
  const [reviewSession, setReviewSession] = useState<{
    mode: 'archive' | 'match';
    matchId?: string;
    returnTo: 'TITLE' | 'LOBBY';
  } | null>(null);
  const [savedReviewsCount, setSavedReviewsCount] = useState<number>(() =>
    loadSavedMatchReviews().length
  );
  const [profileModalUserId, setProfileModalUserId] = useState<string | null>(null);
  const [friendsOpen, setFriendsOpen] = useState(false);
  const [friendsData, setFriendsData] = useState<FriendsListResponse>({
    friends: [],
    incomingRequests: [],
    outgoingRequests: [],
  });
  const [confirmLeaveLobbyOpen, setConfirmLeaveLobbyOpen] = useState(false);
  const [lobbyInviteOpen, setLobbyInviteOpen] = useState(false);
  const [lobbyInviteCloseSignal, setLobbyInviteCloseSignal] = useState(0);
  const [downloadModalOpen, setDownloadModalOpen] = useState(false);
  const [downloadModalCloseSignal, setDownloadModalCloseSignal] = useState(0);
  const [crewSpotlightOpen, setCrewSpotlightOpen] = useState(false);
  const [crewSpotlightCloseSignal, setCrewSpotlightCloseSignal] = useState(0);
  const [splashDone, setSplashDone] = useState(false);
  const handleSplashDone = useCallback(() => setSplashDone(true), []);
  const [homepageCrewActive, setHomepageCrewActive] = useState(false);
  const [cometCycleSeq, setCometCycleSeq] = useState(0);
  const [cardGlintTriggerSeq, setCardGlintTriggerSeq] = useState(0);
  const legendRowRef = useRef<HTMLParagraphElement | null>(null);
  const legendStartStarRef = useRef<HTMLSpanElement | null>(null);
  const legendTextRef = useRef<HTMLSpanElement | null>(null);
  const legendEndStarRef = useRef<HTMLSpanElement | null>(null);
  const homepageCardsContainerRef = useRef<HTMLDivElement | null>(null);
  const handleCometArrive = useCallback(() => setCardGlintTriggerSeq((n) => n + 1), []);
  const accountAuth = useAccountAuth();
  const friendsRequestSeqRef = useRef(0);
  const lastFriendsFetchAtRef = useRef(0);
  const lastSyncedAccountFcmRef = useRef<{
    accountId: string;
    token: string;
    enabled: boolean;
  } | null>(null);

  const refreshFriendsList = useCallback(() => {
    const seq = ++friendsRequestSeqRef.current;
    const expectedUserId = accountAuth.user?.id ?? null;
    if (!accountAuth.isLoggedIn || !expectedUserId || accountAuth.user?.needsNickname) {
      setFriendsData({ friends: [], incomingRequests: [], outgoingRequests: [] });
      return;
    }
    lastFriendsFetchAtRef.current = Date.now();
    void fetchFriendsList()
      .then((res) => {
        if (friendsRequestSeqRef.current !== seq) return;
        setFriendsData(res);
      })
      .catch(() => {
        // Keep last cached list on transient network error
      });
  }, [accountAuth.isLoggedIn, accountAuth.user?.id, accountAuth.user?.needsNickname]);

  useEffect(() => {
    if (!accountAuth.isLoggedIn || !accountAuth.user?.id || accountAuth.user.needsNickname) {
      friendsRequestSeqRef.current += 1;
      setFriendsData({ friends: [], incomingRequests: [], outgoingRequests: [] });
      setFriendsOpen(false);
      return;
    }
    refreshFriendsList();
  }, [accountAuth.isLoggedIn, accountAuth.user?.id, accountAuth.user?.needsNickname, refreshFriendsList]);

  // Lightweight D1 presence heartbeat for friends online/offline dot (zero Durable Objects overhead)
  useEffect(() => {
    if (!accountAuth.isLoggedIn || !accountAuth.user?.id || accountAuth.user.needsNickname) return;
    if (typeof document === 'undefined' || typeof window === 'undefined') return;

    const PRESENCE_HEARTBEAT_MS = 300_000;
    if (!document.hidden) {
      void sendAccountPresence('online');
    }

    const intervalId = window.setInterval(() => {
      if (!document.hidden) {
        void sendAccountPresence('online');
      }
    }, PRESENCE_HEARTBEAT_MS);

    const onVisibilityChange = () => {
      if (document.hidden) {
        void sendAccountPresence('offline', { keepalive: true });
      } else {
        void sendAccountPresence('online');
      }
    };

    const onPageHide = () => {
      void sendAccountPresence('offline', { keepalive: true });
    };

    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('pagehide', onPageHide);
    return () => {
      window.clearInterval(intervalId);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('pagehide', onPageHide);
    };
  }, [accountAuth.isLoggedIn, accountAuth.user?.id, accountAuth.user?.needsNickname]);

  // Keep the homepage friends notification badge fresh when returning to TITLE or resuming the app
  useEffect(() => {
    if (!accountAuth.isLoggedIn || !accountAuth.user?.id || accountAuth.user.needsNickname) return;
    const maybeRefresh = () => {
      if (Date.now() - lastFriendsFetchAtRef.current >= 30_000) {
        refreshFriendsList();
      }
    };
    if (screen === 'TITLE') {
      maybeRefresh();
    }
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        maybeRefresh();
      }
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [
    screen,
    accountAuth.isLoggedIn,
    accountAuth.user?.id,
    accountAuth.user?.needsNickname,
    refreshFriendsList,
  ]);
  const prevVerifiedNicknameRef = useRef<string | null>(null);
  const offlineMatchIdRef = useRef<number>(0);
  const reportedOfflineMatchIdRef = useRef<number>(0);

  // Sync playerName with verified Google account nickname (clear on logout so guest never hits registered-nick conflict)
  const verifiedAccountNickname = accountAuth.user?.nickname ?? null;
  useEffect(() => {
    const prev = prevVerifiedNicknameRef.current;
    prevVerifiedNicknameRef.current = verifiedAccountNickname;
    if (verifiedAccountNickname) {
      setPlayerName(verifiedAccountNickname);
    } else if (prev) {
      setPlayerName((curr) => (curr === prev ? '' : curr));
    }
  }, [verifiedAccountNickname]);

  useEffect(() => installMobileKeyboardAutoScroll(), []);
  useEffect(() => installFirstOpenNotificationPrompt(), []);

  // Anonymous guest identity & Cloudflare Realtime Online Room state
  const [playerUid] = useState<string>(() => getOrCreatePlayerUid());
  const [onlineRoomCode, setOnlineRoomCode] = useState<string | null>(null);
  const [onlineRoom, setOnlineRoom] = useState<OnlineRoomDoc | null>(null);
  const [chatOpen, setChatOpen] = useState(false);
  const [chatOpenUnreadCount, setChatOpenUnreadCount] = useState(0);
  const [chatUnread, setChatUnread] = useState<{
    count: number;
    messageCount: number;
    mentioned: boolean;
  }>({
    count: 0,
    messageCount: 0,
    mentioned: false,
  });
  const [activeTurnNudge, setActiveTurnNudge] = useState<RoomTurnNudgePayload | null>(null);
  const nudgeClearTimerRef = useRef<number | null>(null);
  const [roomBusy, setRoomBusy] = useState(false);
  const [roomError, setRoomError] = useState<string | null>(null);
  const [serverClockOffsetMs, setServerClockOffsetMs] = useState(0);
  const [isNetworkOnline, setIsNetworkOnline] = useState<boolean>(true);
  const [isWsConnected, setIsWsConnected] = useState<boolean>(true);
  const prevWsRoomStatusRef = useRef<{ roomCode: string; status: 'LOBBY' | 'PLAYING' } | null>(null);
  const prevWsMyTurnRef = useRef<boolean>(false);
  const [savedSession, setSavedSession] = useState<SavedRoomSession | null>(() =>
    loadSavedRoomSession()
  );
  const [verifiedRejoin, setVerifiedRejoin] = useState<
    Extract<QuickRejoinEligibility, { eligible: true }> | null
  >(null);
  const [showcaseCards, setShowcaseCards] = useState<HomepageShowcaseItem[]>(() =>
    pickHomepageShowcaseCards()
  );
  const handleReplaceShowcaseCard = useCallback(
    (slotIndex: number, nextItem: HomepageShowcaseItem) => {
      setShowcaseCards((prev) =>
        prev.map((item, idx) => (idx === slotIndex ? nextItem : item))
      );
    },
    []
  );
  const playerNameRef = useRef(playerName);
  playerNameRef.current = playerName;
  const onlineRoomRef = useRef<OnlineRoomDoc | null>(onlineRoom);
  onlineRoomRef.current = onlineRoom;
  const screenRef = useRef(screen);
  screenRef.current = screen;
  const rulesOpenRef = useRef(rulesOpen);
  rulesOpenRef.current = rulesOpen;
  const privacyOpenRef = useRef(privacyOpen);
  privacyOpenRef.current = privacyOpen;
  const profileModalUserIdRef = useRef(profileModalUserId);
  profileModalUserIdRef.current = profileModalUserId;
  const friendsOpenRef = useRef(friendsOpen);
  friendsOpenRef.current = friendsOpen;
  const leaderboardOpenRef = useRef(leaderboardOpen);
  leaderboardOpenRef.current = leaderboardOpen;
  const reviewOpenRef = useRef(Boolean(reviewSession));
  reviewOpenRef.current = Boolean(reviewSession);
  const activeMatchPhaseRef = useRef<RealtimeMatchState['phase'] | null>(null);
  const signInOpenRef = useRef(accountAuth.webSignInModalOpen);
  signInOpenRef.current = accountAuth.webSignInModalOpen;
  const nicknameOnboardingOpenRef = useRef(Boolean(accountAuth.user?.needsNickname));
  nicknameOnboardingOpenRef.current = Boolean(accountAuth.user?.needsNickname);
  const confirmLeaveLobbyOpenRef = useRef(confirmLeaveLobbyOpen);
  confirmLeaveLobbyOpenRef.current = confirmLeaveLobbyOpen;
  const lobbyInviteOpenRef = useRef(lobbyInviteOpen);
  lobbyInviteOpenRef.current = lobbyInviteOpen;
  const downloadModalOpenRef = useRef(downloadModalOpen);
  downloadModalOpenRef.current = downloadModalOpen;
  const crewSpotlightOpenRef = useRef(crewSpotlightOpen);
  crewSpotlightOpenRef.current = crewSpotlightOpen;
  const tableBackHandlerRef = useRef<(() => TableBackResult) | null>(null);
  const mobileBackControllerRef = useRef<MobileBackNavigationController | null>(null);
  const onlineRoomCodeRef = useRef(onlineRoomCode);
  onlineRoomCodeRef.current = onlineRoomCode;
  const chatOpenRef = useRef(chatOpen);
  chatOpenRef.current = chatOpen;
  const chatUnreadRef = useRef(chatUnread);
  chatUnreadRef.current = chatUnread;
  const chatLastSeenAtRef = useRef<number>(Date.now());
  const chatLastReactionSeenAtRef = useRef<number>(Date.now());
  const [optimisticOnlineRules, setOptimisticOnlineRules] = useState<{
    roomCode: string;
    gameType: GameType;
    rules: RealtimeGameRules;
  } | null>(null);
  const optimisticOnlineRulesRef = useRef(optimisticOnlineRules);
  optimisticOnlineRulesRef.current = optimisticOnlineRules;
  const networkMonitorRef = useRef<NetworkDebounceController | null>(null);

  useEffect(() => {
    const monitor = createDebouncedNetworkMonitor({
      initialOnline: true,
      debounceMs: NETWORK_OFFLINE_DEBOUNCE_MS,
      checkNavigatorOnline: () => (typeof navigator !== 'undefined' ? navigator.onLine : true),
      onChange: (online) => setIsNetworkOnline(online),
    });
    networkMonitorRef.current = monitor;

    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      monitor.handleOfflineSignal();
    }

    const handleOnline = () => monitor.handleOnlineSignal();
    const handleOffline = () => monitor.handleOfflineSignal();
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      monitor.dispose();
      if (networkMonitorRef.current === monitor) {
        networkMonitorRef.current = null;
      }
    };
  }, []);

  // Verify saved room session live whenever user is on TITLE:
  // "Rientra" only stays active if the room still exists, match isn't GAME_OVER,
  // and user wasn't kicked or replaced by a bot.
  useEffect(() => {
    if (screen !== 'TITLE' || !savedSession) {
      setVerifiedRejoin(null);
      return;
    }

    let cancelled = false;
    const expireNow = () => {
      clearRoomSession();
      setSavedSession(null);
      setVerifiedRejoin(null);
    };

    const verifySession = () => {
      if (!isSavedRoomSessionFresh(savedSession.savedAt)) {
        expireNow();
        return;
      }
      void checkQuickRejoinStatus(savedSession.roomCode, playerUid).then((res) => {
        if (cancelled) return;
        if (!isSavedRoomSessionFresh(savedSession.savedAt)) {
          expireNow();
          return;
        }
        if (res.status === 'eligible') {
          setVerifiedRejoin(res.info);
        } else if (res.status === 'ineligible') {
          expireNow();
        }
      });
    };

    verifySession();
    // Quick follow-up check handles any brief delay right after leaving a lobby
    const followUpTimer = setTimeout(() => {
      if (!cancelled) {
        verifySession();
      }
    }, 400);
    const remainingTtlMs = Math.max(
      0,
      savedSession.savedAt + SAVED_ROOM_TTL_MS - Date.now()
    );
    const expireTimer = setTimeout(() => {
      if (!cancelled) {
        expireNow();
      }
    }, remainingTtlMs + 25);

    const onFocusOrOnline = () => verifySession();
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        verifySession();
      }
    };
    window.addEventListener('focus', onFocusOrOnline);
    window.addEventListener('online', onFocusOrOnline);
    document.addEventListener('visibilitychange', onVisible);

    return () => {
      cancelled = true;
      clearTimeout(followUpTimer);
      clearTimeout(expireTimer);
      window.removeEventListener('focus', onFocusOrOnline);
      window.removeEventListener('online', onFocusOrOnline);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [playerUid, screen, savedSession]);

  const ejectFromOnlineRoom = useCallback((message: string, preserveSession = false) => {
    if (!preserveSession) {
      clearRoomSession();
      setSavedSession(null);
      setVerifiedRejoin(null);
    }
    setOnlineRoom(null);
    setOnlineRoomCode(null);
    setChatOpen(false);
    setChatOpenUnreadCount(0);
    const clearedUnread = { count: 0, messageCount: 0, mentioned: false };
    chatUnreadRef.current = clearedUnread;
    setChatUnread(clearedUnread);
    if (nudgeClearTimerRef.current !== null) {
      window.clearTimeout(nudgeClearTimerRef.current);
      nudgeClearTimerRef.current = null;
    }
    setActiveTurnNudge(null);
    setRoomBusy(false);
    resetLobbySelectionToDefaults();
    setScreen('TITLE');
    setRoomError(message);
  }, [resetLobbySelectionToDefaults]);

  useEffect(() => {
    setOptimisticOnlineRules(null);
    setChatOpen(false);
    setChatOpenUnreadCount(0);
    const clearedUnread = { count: 0, messageCount: 0, mentioned: false };
    chatUnreadRef.current = clearedUnread;
    setChatUnread(clearedUnread);
    if (nudgeClearTimerRef.current !== null) {
      window.clearTimeout(nudgeClearTimerRef.current);
      nudgeClearTimerRef.current = null;
    }
    setActiveTurnNudge(null);
    const syncNow = Date.now() + serverClockOffsetMs;
    chatLastSeenAtRef.current = syncNow;
    chatLastReactionSeenAtRef.current = syncNow;
  }, [onlineRoomCode]);

  useEffect(() => {
    if (screen !== 'PLAYING') {
      if (nudgeClearTimerRef.current !== null) {
        window.clearTimeout(nudgeClearTimerRef.current);
        nudgeClearTimerRef.current = null;
      }
      setActiveTurnNudge(null);
    }
  }, [screen]);

  const handleToggleChat = useCallback(() => {
    const next = !chatOpenRef.current;
    chatOpenRef.current = next;
    setChatOpen(next);
    if (next) {
      const openingUnread = chatUnreadRef.current.messageCount;
      setChatOpenUnreadCount(openingUnread);
      const clearedUnread = { count: 0, messageCount: 0, mentioned: false };
      chatUnreadRef.current = clearedUnread;
      setChatUnread(clearedUnread);
      const seenNow = Date.now() + serverClockOffsetMs;
      chatLastSeenAtRef.current = Math.max(chatLastSeenAtRef.current, seenNow);
      chatLastReactionSeenAtRef.current = Math.max(chatLastReactionSeenAtRef.current, seenNow);
    } else {
      setChatOpenUnreadCount(0);
    }
  }, [serverClockOffsetMs]);

  const handleCloseChat = useCallback(() => {
    chatOpenRef.current = false;
    setChatOpen(false);
    setChatOpenUnreadCount(0);
  }, []);

  const handleConsumeChatOpenUnread = useCallback(() => {
    setChatOpenUnreadCount(0);
  }, []);

  // Reset Lobby overlays whenever leaving the LOBBY screen
  useEffect(() => {
    if (screen !== 'LOBBY') {
      if (confirmLeaveLobbyOpen) setConfirmLeaveLobbyOpen(false);
      if (lobbyInviteOpen) setLobbyInviteOpen(false);
    }
    if (screen !== 'TITLE' && crewSpotlightOpen) {
      setCrewSpotlightOpen(false);
    }
  }, [screen, confirmLeaveLobbyOpen, lobbyInviteOpen, crewSpotlightOpen]);

  const handleRegisterTableBackHandler = useCallback(
    (handler: (() => TableBackResult) | null) => {
      tableBackHandlerRef.current = handler;
    },
    []
  );

  // Unified native Back button / swipe navigation on mobile (both web/PWA and native Android/iOS apps)
  useEffect(() => {
    const controller = installMobileBackNavigationController({
      getState: () => ({
        screen: screenRef.current,
        chatOpen: Boolean(onlineRoomCodeRef.current) && chatOpenRef.current,
        confirmLeaveLobbyOpen:
          screenRef.current === 'LOBBY' && confirmLeaveLobbyOpenRef.current,
        lobbyInviteOpen: screenRef.current === 'LOBBY' && lobbyInviteOpenRef.current,
        crewSpotlightOpen: screenRef.current === 'TITLE' && crewSpotlightOpenRef.current,
        downloadModalOpen: downloadModalOpenRef.current,
        rulesOpen: rulesOpenRef.current,
        privacyOpen: privacyOpenRef.current,
        profileOpen: Boolean(profileModalUserIdRef.current),
        friendsOpen: friendsOpenRef.current,
        reviewOpen: reviewOpenRef.current,
        leaderboardOpen: leaderboardOpenRef.current,
        signInOpen: signInOpenRef.current,
        nicknameOnboardingOpen: nicknameOnboardingOpenRef.current,
        isApkDownloading:
          typeof document !== 'undefined' &&
          document.documentElement.dataset.apkDownloading === '1',
      }),
      onCloseConfirmLeaveLobby: () => setConfirmLeaveLobbyOpen(false),
      onCloseLobbyInvite: () => setLobbyInviteCloseSignal((n) => n + 1),
      onCloseCrewSpotlight: () => setCrewSpotlightCloseSignal((n) => n + 1),
      onOpenConfirmLeaveLobby: () => setConfirmLeaveLobbyOpen(true),
      onCloseDownloadModal: () => setDownloadModalCloseSignal((n) => n + 1),
      onCloseRules: () => setRulesOpen(false),
      onClosePrivacy: () => setPrivacyOpen(false),
      onCloseProfile: () => setProfileModalUserId(null),
      onCloseFriends: () => setFriendsOpen(false),
      onCloseReview: () => setReviewSession(null),
      onCloseLeaderboard: () => setLeaderboardOpen(false),
      onCloseSignIn: accountAuth.closeWebSignInModal,
      onCloseChat: handleCloseChat,
      onHandleTableBack: () => tableBackHandlerRef.current?.() ?? 'opened_confirm',
    });
    mobileBackControllerRef.current = controller;
    return () => {
      mobileBackControllerRef.current = null;
      controller.dispose();
    };
  }, [handleCloseChat, accountAuth.closeWebSignInModal]);

  const hasActiveMobileBackTarget = hasInAppBackTarget({
    screen,
    chatOpen: Boolean(onlineRoomCode) && chatOpen,
    confirmLeaveLobbyOpen: screen === 'LOBBY' && confirmLeaveLobbyOpen,
    lobbyInviteOpen: screen === 'LOBBY' && lobbyInviteOpen,
    crewSpotlightOpen: screen === 'TITLE' && crewSpotlightOpen,
    downloadModalOpen,
    rulesOpen,
    privacyOpen,
    profileOpen: Boolean(profileModalUserId),
    friendsOpen,
    reviewOpen: Boolean(reviewSession),
    leaderboardOpen,
    signInOpen: accountAuth.webSignInModalOpen,
    nicknameOnboardingOpen: Boolean(accountAuth.user?.needsNickname),
  });

  useEffect(() => {
    mobileBackControllerRef.current?.syncHistoryGuard(hasActiveMobileBackTarget);
  }, [hasActiveMobileBackTarget]);

  const canRunHomepageComet =
    screen === 'TITLE' &&
    splashDone &&
    !homepageCrewActive &&
    !rulesOpen &&
    !privacyOpen &&
    !leaderboardOpen &&
    !profileModalUserId &&
    !friendsOpen &&
    !reviewSession &&
    !downloadModalOpen &&
    !accountAuth.webSignInModalOpen &&
    !accountAuth.user?.needsNickname &&
    !crewSpotlightOpen;

  useEffect(() => {
    if (!canRunHomepageComet) return;
    const runCycle = () => {
      setCometCycleSeq((n) => n + 1);
    };
    const startTimer = window.setTimeout(runCycle, 900);
    const intervalId = window.setInterval(runCycle, 9000);
    return () => {
      window.clearTimeout(startTimer);
      window.clearInterval(intervalId);
    };
  }, [canRunHomepageComet]);

  useEffect(() => {
    if (screen !== 'TITLE') return;
    const textEl = legendTextRef.current;
    const rowEl = legendRowRef.current;
    if (!textEl || !rowEl || typeof document === 'undefined') return;

    const fitTextWidth = () => {
      textEl.style.width = '';
      textEl.style.maxWidth = '';
      const range = document.createRange();
      range.selectNodeContents(textEl);
      const rects = Array.from(range.getClientRects()).filter((r) => r.width > 0 && r.height > 0);
      if (rects.length === 0) return;
      let minLeft = Infinity;
      let maxRight = -Infinity;
      for (const r of rects) {
        if (r.left < minLeft) minLeft = r.left;
        if (r.right > maxRight) maxRight = r.right;
      }
      const tightWidth = Math.ceil(maxRight - minLeft) + 4; // +4px per inclinazione corsivo
      const parentWidth = rowEl.parentElement?.clientWidth ?? 0;
      const maxAllowed =
        parentWidth > 0 ? Math.max(80, Math.min(parentWidth, 448) - 34) : tightWidth;
      const finalWidth = Math.min(tightWidth, maxAllowed);
      if (finalWidth > 0) {
        textEl.style.width = `${finalWidth}px`;
      }
    };

    fitTextWidth();
    let cancelled = false;
    document.fonts?.ready?.then(() => {
      if (!cancelled) fitTextWidth();
    });
    const parentEl = rowEl.parentElement;
    let ro: ResizeObserver | null = null;
    if (parentEl && typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(() => fitTextWidth());
      ro.observe(parentEl);
    }
    return () => {
      cancelled = true;
      ro?.disconnect();
      textEl.style.width = '';
    };
  }, [screen]);

  // Silent PC keyboard shortcut: Spacebar toggles homepage/lobby/gameover music except while typing
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const targetRole =
        target && typeof target.getAttribute === 'function'
          ? target.getAttribute('role')
          : null;
      const isEditable = Boolean(
        target?.isContentEditable ||
          (target &&
            typeof target.closest === 'function' &&
            target.closest('[contenteditable="true"], [role="textbox"], [role="searchbox"]'))
      );
      const isMobileDevice =
        typeof window !== 'undefined' &&
        (Boolean(
          (
            window as unknown as {
              Capacitor?: { isNativePlatform?: () => boolean };
            }
          ).Capacitor?.isNativePlatform?.()
        ) ||
          /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(
            navigator.userAgent ?? ''
          ));
      const hasOpenDialog = Boolean(
        rulesOpenRef.current ||
          privacyOpenRef.current ||
          profileModalUserIdRef.current ||
          friendsOpenRef.current ||
          reviewOpenRef.current ||
          leaderboardOpenRef.current ||
          signInOpenRef.current ||
          nicknameOnboardingOpenRef.current ||
          confirmLeaveLobbyOpenRef.current ||
          lobbyInviteOpenRef.current ||
          downloadModalOpenRef.current ||
          (Boolean(onlineRoomCodeRef.current) && chatOpenRef.current) ||
          (target && typeof target.closest === 'function' && target.closest('[role="dialog"]'))
      );
      if (
        !shouldToggleMusicOnKeydown({
          screen: screenRef.current,
          matchPhase: activeMatchPhaseRef.current,
          key: e.key,
          code: e.code,
          repeat: e.repeat,
          metaKey: e.metaKey,
          ctrlKey: e.ctrlKey,
          altKey: e.altKey,
          targetTagName: target?.tagName,
          targetRole,
          isContentEditable: isEditable,
          isMobile: isMobileDevice,
          hasOpenDialog,
        })
      ) {
        return;
      }
      e.preventDefault();
      soundFx.toggleHomepageMusic();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, []);

  // Subscribe to active Cloudflare Durable Object room via single WebSocket (game + presence + chat)
  useEffect(() => {
    if (!onlineRoomCode) {
      setIsWsConnected(true);
      prevWsRoomStatusRef.current = null;
      prevWsMyTurnRef.current = false;
      return;
    }

    const unsubRoom = subscribeToOnlineRoom(
      onlineRoomCode,
      playerUid,
      playerNameRef.current || 'Pirata',
      {
        onState: (room, serverNowMs) => {
          if (!isUserStillRoomMember(room, playerUid)) {
            ejectFromOnlineRoom('Sei stato rimosso dalla stanza dal capitano.');
            return;
          }

          // Dispatch Android/Web background notifications IMMEDIATELY on WebSocket packet arrival
          // (never waits for throttled background React effects!)
          const prevStatus = prevWsRoomStatusRef.current;
          prevWsRoomStatusRef.current = { roomCode: room.roomCode, status: room.status };
          const isMatchStartTransition = Boolean(
            prevStatus &&
              prevStatus.roomCode === room.roomCode &&
              prevStatus.status === 'LOBBY' &&
              room.status === 'PLAYING'
          );
          const pageHidden = isPageCurrentlyHidden();
          const notifPerm = getBrowserNotificationPermission();
          const notifEnabled = getSavedNotificationsEnabled();

          if (
            isMatchStartTransition &&
            shouldNotifyMatchStarted({
              isOnline: true,
              prevStatus: prevStatus?.status,
              nextStatus: room.status,
              isPageHidden: pageHidden,
              permission: notifPerm,
              enabled: notifEnabled,
            })
          ) {
            void showBrowserNotification(buildMatchStartNotificationPayload(room.roomCode));
          }

          const matchState = room.status === 'PLAYING' ? room.match : null;
          const activeSeat = matchState ? matchState.players[matchState.turnIndex] : null;
          const bidPauseActive = Boolean(
            room.bidPauseUntil && serverNowMs < room.bidPauseUntil
          );
          const isMyTurnNow = Boolean(
            matchState &&
              (matchState.phase === 'BIDDING' ||
                matchState.phase === 'AUCTION' ||
                (matchState.phase === 'CALL_CARD' && !bidPauseActive) ||
                (matchState.phase === 'PLAYING' && !bidPauseActive)) &&
              activeSeat?.id === playerUid
          );
          const wasMyTurn = prevWsMyTurnRef.current;
          prevWsMyTurnRef.current = isMyTurnNow;
          if (
            matchState &&
            shouldNotifyMyTurn({
              isOnline: true,
              isMyTurn: isMyTurnNow,
              wasMyTurn,
              isPageHidden: pageHidden,
              permission: notifPerm,
              enabled: notifEnabled,
              isMatchStartTransition,
            })
          ) {
            const payload = buildTurnNotificationPayload({
              roomCode: room.roomCode,
              phase: matchState.phase,
              roundIndex: matchState.roundIndex,
              turnIndex: matchState.turnIndex,
              playedCount: matchState.playedInRound?.length ?? 0,
            });
            if (payload) {
              void showBrowserNotification(payload);
            }
          }

          setOnlineRoom(room);
          setIsWsConnected(true);
          setRoomBusy(false);
          networkMonitorRef.current?.handleOnlineSignal();
          setRoomError((prev) =>
            prev?.startsWith('Connessione instabile') ||
            prev?.startsWith('Sincronizzazione momentanea')
              ? null
              : prev
          );

          const pendingRules = optimisticOnlineRulesRef.current;
          const incomingGameType = normalizeGameType(room.gameType);
          if (pendingRules && pendingRules.roomCode === room.roomCode) {
            if (incomingGameType !== pendingRules.gameType) {
              setOptimisticOnlineRules(null);
            } else if (isBiscaRules(room.rules) && isBiscaRules(pendingRules.rules)) {
              const sameRules =
                room.rules.initialLives === pendingRules.rules.initialLives &&
                room.rules.initialCards === pendingRules.rules.initialCards &&
                room.rules.turnTimerSeconds === pendingRules.rules.turnTimerSeconds &&
                room.rules.botDifficulty === pendingRules.rules.botDifficulty &&
                Boolean(room.rules.bonusLifeOnBlindWin) ===
                  Boolean(pendingRules.rules.bonusLifeOnBlindWin) &&
                Boolean(room.rules.ghostViewOnEliminated) ===
                  Boolean(pendingRules.rules.ghostViewOnEliminated) &&
                Boolean(room.rules.botPersonalities) ===
                  Boolean(pendingRules.rules.botPersonalities);
              if (sameRules) {
                setOptimisticOnlineRules(null);
              }
            } else if (isTressetteRules(room.rules) && isTressetteRules(pendingRules.rules)) {
              const sameRules =
                room.rules.targetScore === pendingRules.rules.targetScore &&
                room.rules.turnTimerSeconds === pendingRules.rules.turnTimerSeconds &&
                room.rules.botDifficulty === pendingRules.rules.botDifficulty &&
                Boolean(room.rules.leggeIvanEnabled) ===
                  Boolean(pendingRules.rules.leggeIvanEnabled) &&
                Boolean(room.rules.botPersonalities) ===
                  Boolean(pendingRules.rules.botPersonalities);
              if (sameRules) {
                setOptimisticOnlineRules(null);
              }
            } else if (isBriscolaRules(room.rules) && isBriscolaRules(pendingRules.rules)) {
              const sameRules =
                room.rules.targetScore === pendingRules.rules.targetScore &&
                Boolean(room.rules.allowSelfCall) === Boolean(pendingRules.rules.allowSelfCall) &&
                Boolean(room.rules.showLivePoints) === Boolean(pendingRules.rules.showLivePoints) &&
                room.rules.turnTimerSeconds === pendingRules.rules.turnTimerSeconds &&
                room.rules.botDifficulty === pendingRules.rules.botDifficulty &&
                Boolean(room.rules.botPersonalities) ===
                  Boolean(pendingRules.rules.botPersonalities);
              if (sameRules) {
                setOptimisticOnlineRules(null);
              }
            }
          }

          const mySeatName =
            room.lobbyPlayers.find((p) => p.id === playerUid)?.name ??
            (playerNameRef.current.trim() || 'Pirata');
          if (mySeatName) {
            setSavedSession(saveRoomSession(room.roomCode, mySeatName));
          }
          if (room.status === 'LOBBY') {
            if (nudgeClearTimerRef.current !== null) {
              window.clearTimeout(nudgeClearTimerRef.current);
              nudgeClearTimerRef.current = null;
            }
            setActiveTurnNudge(null);
            setScreen('LOBBY');
          } else if (room.status === 'PLAYING' && room.match) {
            if (isMatchStartTransition) {
              if (nudgeClearTimerRef.current !== null) {
                window.clearTimeout(nudgeClearTimerRef.current);
                nudgeClearTimerRef.current = null;
              }
              setActiveTurnNudge(null);
            }
            setRoomError(null);
            setScreen('PLAYING');
          }
        },
        onChatMessage: (message, meta) => {
          if (
            shouldNotifyChatMention({
              isOnline: true,
              senderUid: message.senderUid,
              currentUserId: playerUid,
              mentionedUids: meta.mentionedUids,
              isPageHidden: isPageCurrentlyHidden(),
              permission: getBrowserNotificationPermission(),
              enabled: getSavedNotificationsEnabled(),
            })
          ) {
            void showBrowserNotification(
              buildChatMentionNotificationPayload({
                roomCode: onlineRoomCode,
                messageId: message.id,
                senderName: message.senderName,
                text: message.text,
              })
            );
          }
        },
        onChatMeta: (meta) => {
          const prevUnread = chatUnreadRef.current;
          const res = trackUnreadChatMeta({
            isOpen: chatOpenRef.current,
            meta,
            currentUserId: playerUid,
            lastSeenAtMs: chatLastSeenAtRef.current,
            prevCount: prevUnread.count,
            prevMentioned: prevUnread.mentioned,
          });
          chatLastSeenAtRef.current = res.nextLastSeenAtMs;
          const addedMessages = chatOpenRef.current ? 0 : Math.max(0, res.nextCount - prevUnread.count);
          const nextUnread = {
            count: res.nextCount,
            messageCount: chatOpenRef.current
              ? 0
              : Math.min(99, prevUnread.messageCount + addedMessages),
            mentioned: res.nextMentioned,
          };
          chatUnreadRef.current = nextUnread;
          setChatUnread(nextUnread);
        },
        onChatReaction: (reaction) => {
          const prevUnread = chatUnreadRef.current;
          const res = trackUnreadChatReaction({
            isOpen: chatOpenRef.current,
            reaction,
            currentUserId: playerUid,
            lastReactionSeenAtMs: chatLastReactionSeenAtRef.current,
            prevCount: prevUnread.count,
          });
          chatLastReactionSeenAtRef.current = res.nextLastReactionSeenAtMs;
          const nextUnread = {
            count: res.nextCount,
            messageCount: chatOpenRef.current ? 0 : prevUnread.messageCount,
            mentioned: chatOpenRef.current ? false : prevUnread.mentioned,
          };
          if (
            nextUnread.count !== prevUnread.count ||
            nextUnread.messageCount !== prevUnread.messageCount ||
            nextUnread.mentioned !== prevUnread.mentioned
          ) {
            chatUnreadRef.current = nextUnread;
            setChatUnread(nextUnread);
          }
        },
        onClockOffset: (offsetMs) => {
          setServerClockOffsetMs(offsetMs);
        },
        onConnectionChange: (connected) => {
          setIsWsConnected(connected);
          if (connected) {
            networkMonitorRef.current?.handleOnlineSignal();
            setRoomError((prev) =>
              prev?.startsWith('Connessione instabile') ? null : prev
            );
          } else {
            networkMonitorRef.current?.handleOfflineSignal(true);
            setRoomError('Connessione instabile con la stanza. Riconnessione in corso...');
          }
        },
        onKicked: (reason, canRejoin) => {
          ejectFromOnlineRoom(reason, Boolean(canRejoin));
        },
        onClosed: (reason) => {
          ejectFromOnlineRoom(reason, false);
        },
        onActionError: (_code, message) => {
          setRoomBusy(false);
          setOptimisticOnlineRules(null);
          if (message) {
            setRoomError(message);
          }
        },
        onTurnNudge: (nudge) => {
          if (nudgeClearTimerRef.current !== null) {
            window.clearTimeout(nudgeClearTimerRef.current);
          }
          setActiveTurnNudge(nudge);
          nudgeClearTimerRef.current = window.setTimeout(() => {
            nudgeClearTimerRef.current = null;
            setActiveTurnNudge((prev) => (prev?.sentAt === nudge.sentAt ? null : prev));
          }, 4500);
        },
      }
    );

    return () => {
      if (nudgeClearTimerRef.current !== null) {
        window.clearTimeout(nudgeClearTimerRef.current);
        nudgeClearTimerRef.current = null;
      }
      unsubRoom();
    };
  }, [playerUid, onlineRoomCode, ejectFromOnlineRoom]);

  // Defensive ejection if onlineRoom state ever loses current user membership
  useEffect(() => {
    if (!onlineRoomCode || !onlineRoom) return;
    if (!isUserStillRoomMember(onlineRoom, playerUid)) {
      const permanentlyBanned = onlineRoom.kickedUids.includes(playerUid);
      ejectFromOnlineRoom(
        permanentlyBanned
          ? 'Sei stato rimosso 3 volte dalla stanza dal capitano e non puoi più rientrare.'
          : 'Sei stato rimosso dalla stanza dal capitano.',
        !permanentlyBanned
      );
    }
  }, [onlineRoomCode, onlineRoom, playerUid, ejectFromOnlineRoom]);

  const isOnline = Boolean(onlineRoomCode && onlineRoom);

  // Keep Android native background alert service synced with live room state & notification toggle
  useEffect(() => {
    const pushToNative = () => {
      const currentRoom = onlineRoomRef.current;
      if (!isOnline || !currentRoom) {
        clearNativeBackgroundRoomAlert();
        return;
      }
      const token = getRoomSessionToken(currentRoom.roomCode);
      const matchState = currentRoom.status === 'PLAYING' ? currentRoom.match : null;
      const phase = matchState?.phase ?? '';
      if (!token || phase === 'GAME_OVER') {
        clearNativeBackgroundRoomAlert();
        return;
      }
      const activeSeat = matchState ? matchState.players[matchState.turnIndex] : null;
      const estServerNow = Date.now() + serverClockOffsetMs;
      const bidPauseActive = Boolean(
        currentRoom.bidPauseUntil && estServerNow < currentRoom.bidPauseUntil
      );
      const isMyTurn = Boolean(
        matchState &&
          (matchState.phase === 'BIDDING' ||
            matchState.phase === 'AUCTION' ||
            (matchState.phase === 'CALL_CARD' && !bidPauseActive) ||
            (matchState.phase === 'PLAYING' && !bidPauseActive)) &&
          activeSeat?.id === playerUid
      );
      syncNativeBackgroundRoomAlert({
        enabled: getSavedNotificationsEnabled(),
        apiBase: getRealtimeBaseUrl(),
        roomCode: currentRoom.roomCode,
        uid: playerUid,
        token,
        status: currentRoom.status,
        phase,
        isMyTurn,
      });
    };

    pushToNative();
    if (!isOnline) return;
    window.addEventListener(NOTIFICATIONS_CHANGED_EVENT, pushToNative);
    return () => {
      window.removeEventListener(NOTIFICATIONS_CHANGED_EVENT, pushToNative);
    };
  }, [isOnline, onlineRoom, playerUid, serverClockOffsetMs]);

  // Sync native Android Firebase (FCM) push token with the Cloudflare room so background push works with zero fixed notification
  useEffect(() => {
    if (!isOnline || !onlineRoomCode || !isWsConnected) return;
    let cancelled = false;

    const syncFcmToken = async () => {
      if (!getSavedNotificationsEnabled()) {
        clearRoomPushToken(onlineRoomCode);
        return;
      }
      const token = await getNativeFcmPushToken();
      if (!cancelled && token) {
        registerRoomPushToken(onlineRoomCode, token);
      }
    };

    void syncFcmToken();
    const unsubRefresh = subscribeNativeFcmPushToken((token) => {
      if (!cancelled && getSavedNotificationsEnabled()) {
        registerRoomPushToken(onlineRoomCode, token);
      }
    });
    const onNotifPrefChanged = () => {
      void syncFcmToken();
    };
    window.addEventListener(NOTIFICATIONS_CHANGED_EVENT, onNotifPrefChanged);
    return () => {
      cancelled = true;
      unsubRefresh();
      window.removeEventListener(NOTIFICATIONS_CHANGED_EVENT, onNotifPrefChanged);
    };
  }, [isOnline, onlineRoomCode, isWsConnected]);

  // Sync native Android FCM push token at account level so account push alerts (e.g. Creator beer button)
  // work WhatsApp-style even when the app is completely closed and the user is not in a room.
  useEffect(() => {
    const accountId = accountAuth.user?.id;
    if (!accountId) {
      lastSyncedAccountFcmRef.current = null;
      return;
    }
    let cancelled = false;

    const syncAccountFcmToken = async (tokenOverride?: string) => {
      const token = (tokenOverride ?? (await getNativeFcmPushToken()))?.trim() || null;
      if (cancelled || !token) return;
      const enabled = getSavedNotificationsEnabled();
      const prev = lastSyncedAccountFcmRef.current;
      if (prev && prev.accountId === accountId && prev.token === token && prev.enabled === enabled) {
        return;
      }
      if (!enabled) {
        await unregisterAccountPushToken(token);
        if (!cancelled) {
          lastSyncedAccountFcmRef.current = { accountId, token, enabled: false };
        }
        return;
      }
      const ok = await registerAccountPushToken(token);
      if (ok && !cancelled) {
        lastSyncedAccountFcmRef.current = { accountId, token, enabled: true };
      }
    };

    void syncAccountFcmToken();
    const unsubRefresh = subscribeNativeFcmPushToken((token) => {
      if (!cancelled) {
        void syncAccountFcmToken(token);
      }
    });
    const onNotifPrefChanged = () => {
      void syncAccountFcmToken();
    };
    const onVisibilityOrOnline = () => {
      if (document.visibilityState === 'visible') {
        void syncAccountFcmToken();
      }
    };
    window.addEventListener(NOTIFICATIONS_CHANGED_EVENT, onNotifPrefChanged);
    window.addEventListener('online', onNotifPrefChanged);
    document.addEventListener('visibilitychange', onVisibilityOrOnline);
    return () => {
      cancelled = true;
      unsubRefresh();
      window.removeEventListener(NOTIFICATIONS_CHANGED_EVENT, onNotifPrefChanged);
      window.removeEventListener('online', onNotifPrefChanged);
      document.removeEventListener('visibilitychange', onVisibilityOrOnline);
    };
  }, [accountAuth.user?.id]);

  const canStayInOnlineRoom =
    !isOnline || isUserStillRoomMember(onlineRoom, playerUid);
  const isHost = isOnline ? onlineRoom!.hostUid === playerUid : true;
  const activeGameType: GameType = isOnline
    ? normalizeGameType(onlineRoom?.gameType)
    : gameType;
  const activeRules: RealtimeGameRules = isOnline
    ? optimisticOnlineRules &&
      optimisticOnlineRules.roomCode === onlineRoom!.roomCode &&
      optimisticOnlineRules.gameType === activeGameType
      ? optimisticOnlineRules.rules
      : activeGameType === 'tressette_perdere'
        ? normalizeTressetteRules(isTressetteRules(onlineRoom!.rules) ? onlineRoom!.rules : undefined)
        : activeGameType === 'briscola_chiamata'
          ? normalizeBriscolaRules(isBriscolaRules(onlineRoom!.rules) ? onlineRoom!.rules : undefined)
          : isBiscaRules(onlineRoom!.rules)
            ? { ...DEFAULT_BISCA_RULES, ...onlineRoom!.rules }
            : DEFAULT_BISCA_RULES
    : activeGameType === 'tressette_perdere'
      ? tressetteRules
      : activeGameType === 'briscola_chiamata'
        ? briscolaRules
        : biscaRules;
  const activeLobbyPlayers = isOnline ? (onlineRoom!.lobbyPlayers ?? []) : lobbyPlayers;
  const activeMatch: RealtimeMatchState | null = isOnline
    ? (onlineRoom!.match ?? null)
    : match;

  useEffect(() => {
    if (screen !== 'LOBBY') return;
    if (activeGameType === 'tressette_perdere') {
      void loadTressetteTable();
    } else if (activeGameType === 'briscola_chiamata') {
      void loadBriscolaTable();
    } else {
      void loadBiscaTable();
    }
  }, [screen, activeGameType]);
  const activeRoomCode = isOnline ? onlineRoom!.roomCode : roomCode;
  const activeHumanId = isOnline
    ? playerUid
    : (lobbyPlayers[0]?.id ?? 'human-1');
  const activeHumanName = isOnline
    ? ((onlineRoom!.lobbyPlayers ?? []).find((p) => p.id === playerUid)?.name ??
        (playerName.trim() || 'Pirata'))
    : (lobbyPlayers[0]?.name ?? 'Pirata');

  const activeVerifiedAccountsByUid = useMemo<Record<string, string> | undefined>(() => {
    if (isOnline) {
      return onlineRoom?.verifiedAccountsByUid;
    }
    if (accountAuth.user && !accountAuth.user.needsNickname) {
      return { [activeHumanId]: accountAuth.user.id };
    }
    return undefined;
  }, [isOnline, onlineRoom?.verifiedAccountsByUid, accountAuth.user, activeHumanId]);

  const activeCreatorUids = useMemo<readonly string[] | undefined>(() => {
    if (isOnline) {
      return onlineRoom?.creatorUids;
    }
    if (accountAuth.user?.isCreator && !accountAuth.user.needsNickname) {
      return [activeHumanId];
    }
    return undefined;
  }, [isOnline, onlineRoom?.creatorUids, accountAuth.user, activeHumanId]);

  const activePlayerTitlesByUid = useMemo<Record<string, PirateTitleCode>>(() => {
    if (isOnline) {
      return onlineRoom?.playerTitlesByUid ?? {};
    }
    const gameTitle =
      accountAuth.user && !accountAuth.user.needsNickname
        ? accountAuth.user.titlesByGame?.[activeGameType] ?? null
        : null;
    return gameTitle ? { [activeHumanId]: gameTitle } : {};
  }, [isOnline, onlineRoom?.playerTitlesByUid, accountAuth.user, activeGameType, activeHumanId]);

  const activePlayerAvatarsByUid = useMemo<Record<string, AvatarId>>(() => {
    if (isOnline) {
      return onlineRoom?.playerAvatarsByUid ?? {};
    }
    const avatarId =
      accountAuth.user && !accountAuth.user.needsNickname
        ? accountAuth.user.avatarId ?? null
        : null;
    return avatarId ? { [activeHumanId]: avatarId } : {};
  }, [isOnline, onlineRoom?.playerAvatarsByUid, accountAuth.user, activeHumanId]);

  const lastTitleSyncKeyRef = useRef<string | null>(null);
  useEffect(() => {
    const unlockedTitle = onlineRoom?.matchEloUpdates?.[activeHumanId]?.unlockedTitleCode;
    if (!unlockedTitle || !accountAuth.user) return;
    if (accountAuth.user.titlesByGame?.[activeGameType] === unlockedTitle) return;
    const syncKey = `${onlineRoom?.roomCode ?? 'online'}:${activeGameType}:${unlockedTitle}:${onlineRoom?.matchEloUpdates?.[activeHumanId]?.newElo ?? ''}`;
    if (lastTitleSyncKeyRef.current === syncKey) return;
    lastTitleSyncKeyRef.current = syncKey;
    void accountAuth.refreshAccount();
  }, [
    onlineRoom?.roomCode,
    onlineRoom?.matchEloUpdates,
    activeGameType,
    activeHumanId,
    accountAuth.user,
    accountAuth.refreshAccount,
  ]);

  const creatorIdentity = useMemo<CreatorPublicIdentity | null>(() => {
    if (accountAuth.user?.isCreator && accountAuth.user.nickname) {
      return {
        userId: accountAuth.user.id,
        nickname: accountAuth.user.nickname,
      };
    }
    if (accountAuth.authConfig?.creator) {
      return accountAuth.authConfig.creator;
    }
    return null;
  }, [accountAuth.authConfig?.creator, accountAuth.user]);

  const homepageCrewNamesById = useMemo<Partial<Record<HomepageCrewCardId, string>>>(() => {
    const out: Partial<Record<HomepageCrewCardId, string>> = {};
    const members = accountAuth.authConfig?.crewMembers;
    if (members) {
      for (const [cardId, identity] of Object.entries(members) as Array<
        [HomepageCrewCardId, CreatorPublicIdentity | undefined]
      >) {
        if (!identity?.nickname) continue;
        out[cardId] =
          accountAuth.user?.nickname && identity.userId === accountAuth.user.id
            ? accountAuth.user.nickname
            : identity.nickname;
      }
    }
    if (!out.clod && creatorIdentity?.nickname) {
      out.clod = creatorIdentity.nickname;
    }
    return out;
  }, [accountAuth.authConfig?.crewMembers, accountAuth.user, creatorIdentity]);

  const perpetualIvanNickname = useMemo<string | null>(() => {
    if (
      accountAuth.user?.nickname &&
      accountAuth.user.specialRules.includes('legge_ivan_perpetua')
    ) {
      return accountAuth.user.nickname;
    }
    if (accountAuth.authConfig?.perpetualIvan?.nickname) {
      return accountAuth.authConfig.perpetualIvan.nickname;
    }
    if (
      activeMatch &&
      (isBiscaMatchState(activeMatch) || isTressetteMatchState(activeMatch)) &&
      activeMatch.specialRulesByPlayer
    ) {
      for (const [playerId, rulesList] of Object.entries(activeMatch.specialRulesByPlayer)) {
        if (rulesList.includes('legge_ivan_perpetua')) {
          const player = activeMatch.players.find((p) => p.id === playerId && !p.isBot);
          if (player?.name) return player.name;
        }
      }
    }
    return null;
  }, [accountAuth.authConfig?.perpetualIvan?.nickname, accountAuth.user, activeMatch]);

  // Report completed offline matches (Bisca & Tressette) to server stats when logged in (once per match; silent offline)
  useEffect(() => {
    if (isOnline || !match || match.phase !== 'GAME_OVER') return;
    if (!accountAuth.user || accountAuth.user.needsNickname) return;
    const currentMatchId = offlineMatchIdRef.current;
    if (currentMatchId === 0 || reportedOfflineMatchIdRef.current === currentMatchId) return;

    if (isTressetteMatchState(match)) {
      const humanRow = buildTressetteMatchPlayerStats(match).find(
        (row) => row.playerId === activeHumanId
      );
      if (!humanRow) return;
      reportedOfflineMatchIdRef.current = currentMatchId;
      void submitOfflineMatchStats({
        gameType: 'tressette_perdere',
        botDifficulty: match.rules.botDifficulty,
        won: humanRow.isWinner,
        tressette: humanRow.tressette,
        badges: humanRow.badges,
      });
      return;
    }

    if (isBriscolaMatchState(match)) {
      const humanRow = buildBriscolaMatchPlayerStats(match).find(
        (row) => row.playerId === activeHumanId
      );
      if (!humanRow) return;
      reportedOfflineMatchIdRef.current = currentMatchId;
      void submitOfflineMatchStats({
        gameType: 'briscola_chiamata',
        botDifficulty: match.rules.botDifficulty,
        won: humanRow.isWinner,
        briscola: humanRow.briscola,
        badges: humanRow.badges,
      });
      return;
    }

    if (isBiscaMatchState(match)) {
      const humanRow = buildBiscaMatchPlayerStats(match).find(
        (row) => row.playerId === activeHumanId
      );
      if (!humanRow) return;
      reportedOfflineMatchIdRef.current = currentMatchId;
      void submitOfflineMatchStats({
        gameType: 'bisca',
        botDifficulty: match.rules.botDifficulty,
        won: humanRow.isWinner,
        bisca: {
          roundsPlayed: humanRow.roundsPlayed,
          exactBids: humanRow.exactBids,
          livesLost: humanRow.livesLost,
        },
        badges: humanRow.badges,
      });
    }
  }, [isOnline, match, accountAuth.user, activeHumanId]);

  // Keep savedAt timestamp fresh while actively connected so 60s quick rejoin stays warm on accidental refresh
  useEffect(() => {
    if (!isOnline || !onlineRoom) return;
    const touchSavedSession = () => {
      const currentRoom = onlineRoomRef.current;
      if (!currentRoom) return;
      const mySeatName =
        currentRoom.lobbyPlayers.find((p) => p.id === playerUid)?.name ??
        (playerNameRef.current.trim() || 'Pirata');
      saveRoomSession(currentRoom.roomCode, mySeatName);
    };
    const refreshInterval = setInterval(touchSavedSession, 15_000);
    const onHide = () => {
      if (document.visibilityState === 'hidden') {
        touchSavedSession();
      }
    };
    window.addEventListener('pagehide', touchSavedSession);
    document.addEventListener('visibilitychange', onHide);
    return () => {
      clearInterval(refreshInterval);
      window.removeEventListener('pagehide', touchSavedSession);
      document.removeEventListener('visibilitychange', onHide);
    };
  }, [isOnline, onlineRoom?.roomCode, playerUid]);

  // Safety backup host claim if the host stays offline in lobby or match (server auto-transfers after 15s / 12+10s)
  const onlineHostUid = onlineRoom?.hostUid;
  const isHostFlaggedOffline = Boolean(
    onlineHostUid && onlineRoom?.offlineUids?.includes(onlineHostUid)
  );
  useEffect(() => {
    if (!isOnline || isHost || !onlineRoomCode || !isHostFlaggedOffline) {
      return;
    }
    const timer = setTimeout(() => {
      void claimHostTakeover(onlineRoomCode);
    }, 16_500);
    return () => clearTimeout(timer);
  }, [isOnline, isHost, onlineRoomCode, isHostFlaggedOffline]);

  // Sync body dataset state for testability and game shell conventions
  useEffect(() => {
    if (screen === 'TITLE') {
      document.body.dataset.state = 'title';
    } else if (screen === 'LOBBY') {
      document.body.dataset.state = 'lobby';
    } else if (activeMatch?.phase === 'GAME_OVER') {
      document.body.dataset.state = 'gameover';
    } else {
      document.body.dataset.state = 'playing';
    }
  }, [screen, activeMatch?.phase]);

  // Loop Pirates theme across homepage, lobby, and final standings (GAME_OVER), stopping when active play resumes
  activeMatchPhaseRef.current = activeMatch?.phase ?? null;
  useEffect(() => {
    soundFx.setHomepageActive(
      shouldPlayHomepageThemeMusic({ screen, matchPhase: activeMatch?.phase })
    );
  }, [screen, activeMatch?.phase]);

  useEffect(() => {
    return () => {
      soundFx.setHomepageActive(false);
    };
  }, []);

  const startQuickMatch = useCallback(
    (nameOverride?: string) => {
      const cleanName = sanitizePlayerName(
        nameOverride ?? accountAuth.user?.nickname ?? playerName,
        'Pirata'
      );
      const randomCrew = buildRandomizedBotRoster();
      const crew: LobbyPlayer[] = [
        {
          id: 'human-1',
          name: cleanName,
          isBot: false,
          ...(accountAuth.user && !accountAuth.user.needsNickname
            ? {
                accountUserId: accountAuth.user.id,
                ...(accountAuth.user.isCreator ? { isCreator: true } : {}),
                ...(accountAuth.user.titlesByGame?.bisca
                  ? { titleCode: accountAuth.user.titlesByGame.bisca }
                  : {}),
              }
            : {}),
        },
        ...randomCrew.slice(0, 3).map((b, i) => ({
          id: `bot-${i + 1}`,
          name: b.name,
          isBot: true,
        })),
      ];
      const specialRules = accountAuth.user?.specialRules;
      offlineMatchIdRef.current += 1;
      setOnlineRoomCode(null);
      setOnlineRoom(null);
      setLobbyPlayers(crew);
      setMatch(
        createMatch(crew, biscaRules, Math.random, {
          randomizeSeating: true,
          randomizeDealer: true,
          ...(specialRules && specialRules.length > 0
            ? { specialRulesByPlayer: { 'human-1': specialRules } }
            : {}),
        })
      );
      setScreen('PLAYING');
    },
    [playerName, biscaRules, accountAuth.user]
  );

  // Support ?autostart=1, ?room=CODE, PWA launchQueue, and Capacitor Android App Links / deep links
  useEffect(() => {
    const applyDeepLinkUrl = (rawUrl: string) => {
      const code = extractRoomCodeFromUrl(rawUrl);
      if (!code) return;
      const clean = sanitizeRoomCode(code);
      if (!isValidRoomCode(clean)) return;
      setJoinMode('join');
      setJoinCode(clean);
      setDeepLinkedCode(clean);
      setRoomError(null);
    };

    applyDeepLinkUrl(window.location.href);
    const params = new URLSearchParams(window.location.search);
    if (params.get('privacy') === '1' || params.get('termini') === '1') {
      setPrivacyOpen(true);
    }
    if (params.get('autostart') === '1') {
      startQuickMatch('Pirata');
    }

    // PWA Launch Handler API (captures links tapped while PWA is already open)
    try {
      const lq = (
        window as unknown as {
          launchQueue?: {
            setConsumer?: (cb: (launchParams: { targetURL?: string }) => void) => void;
          };
        }
      ).launchQueue;
      if (lq?.setConsumer) {
        lq.setConsumer((launchParams) => {
          if (launchParams?.targetURL) {
            applyDeepLinkUrl(launchParams.targetURL);
          }
        });
      }
    } catch {
      // Ignore browsers without launchQueue
    }

    type CapacitorAppPlugin = {
      getLaunchUrl?: () => Promise<{ url?: string } | undefined>;
      addListener?: (
        event: 'appUrlOpen',
        cb: (data: { url?: string }) => void
      ) => Promise<{ remove?: () => Promise<void> }>;
    };
    let appPlugin: CapacitorAppPlugin | undefined;
    try {
      appPlugin = (
        window as unknown as {
          Capacitor?: { Plugins?: { App?: CapacitorAppPlugin } };
        }
      ).Capacitor?.Plugins?.App;
    } catch {
      appPlugin = undefined;
    }

    let cancelled = false;
    let listenerHandle: { remove?: () => Promise<void> } | null = null;

    if (appPlugin?.getLaunchUrl) {
      try {
        void Promise.resolve(appPlugin.getLaunchUrl())
          .then((res) => {
            if (!cancelled && res?.url) {
              applyDeepLinkUrl(res.url);
            }
          })
          .catch(() => {});
      } catch {
        // Ignore synchronous Capacitor bridge errors
      }
    }

    if (appPlugin?.addListener) {
      try {
        void Promise.resolve(
          appPlugin.addListener('appUrlOpen', (data) => {
            if (!cancelled && data?.url) {
              applyDeepLinkUrl(data.url);
            }
          })
        )
          .then((handle) => {
            if (cancelled) {
              void handle?.remove?.().catch(() => {});
            } else {
              listenerHandle = handle ?? null;
            }
          })
          .catch(() => {});
      } catch {
        // Ignore synchronous Capacitor bridge listener errors
      }
    }

    return () => {
      cancelled = true;
      void listenerHandle?.remove?.().catch(() => {});
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleOnlineRoomAction = async () => {
    setRoomError(null);
    const trimmedName = playerName.trim().slice(0, 24);
    if (!trimmedName) {
      setRoomError('Inserisci il tuo nome, pirata, prima di continuare!');
      return;
    }
    setPlayerName(trimmedName);

    if (joinMode === 'join') {
      const cleanJoin = sanitizeRoomCode(joinCode);
      setJoinCode(cleanJoin);
      if (!isValidRoomCode(cleanJoin)) {
        setRoomError('Inserisci un codice stanza valido (4–12 lettere o numeri).');
        return;
      }
    }

    setRoomBusy(true);
    try {
      if (joinMode === 'create') {
        resetLobbySelectionToDefaults();
        const { roomCode: createdCode, room: createdRoom } = await createOnlineRoom(
          playerUid,
          trimmedName,
          DEFAULT_BISCA_RULES,
          DEFAULT_GAME_TYPE
        );
        setSavedSession(saveRoomSession(createdCode, trimmedName));
        prevWsRoomStatusRef.current = { roomCode: createdRoom.roomCode, status: createdRoom.status };
        setOnlineRoom(createdRoom);
        setOnlineRoomCode(createdCode);
        setScreen('LOBBY');
      } else {
        const cleanJoin = sanitizeRoomCode(joinCode);
        const joinedRoom = await joinOnlineRoom(cleanJoin, playerUid, trimmedName);
        setSavedSession(saveRoomSession(joinedRoom.roomCode, trimmedName));
        prevWsRoomStatusRef.current = { roomCode: joinedRoom.roomCode, status: joinedRoom.status };
        setOnlineRoom(joinedRoom);
        setOnlineRoomCode(joinedRoom.roomCode);
        setScreen(joinedRoom.status === 'PLAYING' && joinedRoom.match ? 'PLAYING' : 'LOBBY');
      }
    } catch (err) {
      if (err instanceof RoomActionError) {
        if (err.code === 'NOT_FOUND' || err.code === 'KICKED' || err.code === 'ALREADY_STARTED') {
          clearRoomSession();
          setSavedSession(null);
          setVerifiedRejoin(null);
        }
        setRoomError(err.message);
      } else {
        setRoomError('Errore di connessione alla stanza online. Riprova.');
      }
    } finally {
      setRoomBusy(false);
    }
  };

  const handleQuickRejoin = async () => {
    if (!savedSession || !verifiedRejoin) return;
    setRoomError(null);
    setPlayerName(savedSession.playerName);
    setJoinMode('join');
    setJoinCode(savedSession.roomCode);
    setRoomBusy(true);
    try {
      const joinedRoom = await joinOnlineRoom(
        savedSession.roomCode,
        playerUid,
        savedSession.playerName
      );
      setSavedSession(saveRoomSession(joinedRoom.roomCode, savedSession.playerName));
      prevWsRoomStatusRef.current = { roomCode: joinedRoom.roomCode, status: joinedRoom.status };
      setOnlineRoom(joinedRoom);
      setOnlineRoomCode(joinedRoom.roomCode);
      setScreen(joinedRoom.status === 'PLAYING' && joinedRoom.match ? 'PLAYING' : 'LOBBY');
    } catch (err) {
      if (
        err instanceof RoomActionError &&
        (err.code === 'NOT_FOUND' || err.code === 'KICKED' || err.code === 'ALREADY_STARTED')
      ) {
        clearRoomSession();
        setSavedSession(null);
        setVerifiedRejoin(null);
      }
      if (err instanceof RoomActionError) {
        setRoomError(err.message);
      } else {
        setRoomError('Impossibile rientrare nella stanza salvata.');
      }
    } finally {
      setRoomBusy(false);
    }
  };

  const handleEnterBotLobby = () => {
    setRoomError(null);
    const trimmedName = playerName.trim().slice(0, 24);
    if (!trimmedName) {
      setRoomError('Inserisci il tuo nome, pirata, prima di iniziare coi bot!');
      return;
    }
    const nameKey = normalizePlayerNameKey(trimmedName);
    if (BOT_CREW_ROSTER.some((b) => normalizePlayerNameKey(b.name) === nameKey)) {
      setRoomError(
        `Il nome "${trimmedName}" è già usato da un bot della ciurma! Scegli un altro nome da pirata.`
      );
      return;
    }

    setPlayerName(trimmedName);
    setOnlineRoomCode(null);
    setOnlineRoom(null);
    resetLobbySelectionToDefaults();
    setRoomCode(generateRoomCode());
    const randomizedRoster = buildRandomizedBotRoster();
    botLobbyQueueRef.current = randomizedRoster;
    setLobbyPlayers([
      {
        id: 'human-1',
        name: trimmedName,
        isBot: false,
        ...(accountAuth.user && !accountAuth.user.needsNickname
          ? {
              accountUserId: accountAuth.user.id,
              ...(accountAuth.user.isCreator ? { isCreator: true } : {}),
              ...(accountAuth.user.titlesByGame?.bisca
                ? { titleCode: accountAuth.user.titlesByGame.bisca }
                : {}),
            }
          : {}),
      },
      ...randomizedRoster.slice(0, 3).map((bot, idx) => ({
        id: `bot-${idx + 1}`,
        name: bot.name,
        isBot: true,
      })),
    ]);
    setScreen('LOBBY');
  };

  const handleSelectGameType = (nextGameType: GameType) => {
    if (!isPlayableGameType(nextGameType)) return;
    if (isOnline && onlineRoomCode) {
      if (!isHost || nextGameType === activeGameType) return;
      setRoomError(null);
      setOptimisticOnlineRules(null);
      const ok = sendOnlineSetGameType(onlineRoomCode, nextGameType);
      if (!ok) {
        setRoomError('Connessione instabile: impossibile cambiare gioco ora.');
      }
      return;
    }
    if (nextGameType === activeGameType) return;
    setBiscaRules(DEFAULT_BISCA_RULES);
    setTressetteRules(DEFAULT_TRESSETTE_RULES);
    setBriscolaRules(DEFAULT_BRISCOLA_RULES);
    setLobbyPlayers((prev) => {
      const humans = prev.filter((p) => !p.isBot);
      const existingBots = prev.filter((p) => p.isBot);
      const targetTotalPlayers = nextGameType === 'briscola_chiamata' ? 5 : 4;
      const targetBots = Math.max(0, targetTotalPlayers - humans.length);
      if (existingBots.length === targetBots) return prev;
      if (existingBots.length > targetBots) {
        return [...humans, ...existingBots.slice(0, targetBots)];
      }
      const nextList = [...humans, ...existingBots];
      const needed = targetBots - existingBots.length;
      for (let i = 0; i < needed; i++) {
        const nextBot = pickNextCrewBot(nextList, botLobbyQueueRef.current);
        nextList.push({
          id: `bot-${Date.now()}-${i}-${Math.floor(Math.random() * 1000)}`,
          name: nextBot.name,
          isBot: true,
        });
      }
      return nextList;
    });
    setGameType(nextGameType);
  };

  const handleUpdateRules = (nextRules: RealtimeGameRules) => {
    const normalizedRules: RealtimeGameRules =
      activeGameType === 'tressette_perdere' || isTressetteRules(nextRules)
        ? normalizeTressetteRules(nextRules as Partial<TressetteRules>)
        : activeGameType === 'briscola_chiamata' || isBriscolaRules(nextRules)
          ? normalizeBriscolaRules(nextRules as Partial<BriscolaRules>)
          : {
              ...(nextRules as BiscaRules),
              bonusLifeOnBlindWin:
                (nextRules as BiscaRules).initialLives > 1
                  ? Boolean((nextRules as BiscaRules).bonusLifeOnBlindWin)
                  : false,
              ghostViewOnEliminated: Boolean((nextRules as BiscaRules).ghostViewOnEliminated),
              botPersonalities: Boolean((nextRules as BiscaRules).botPersonalities),
            };
    if (isOnline && onlineRoomCode) {
      if (!isHost) return;
      setRoomError(null);
      setOptimisticOnlineRules({
        roomCode: onlineRoomCode,
        gameType: activeGameType,
        rules: normalizedRules,
      });
      const ok = sendOnlineUpdateRules(onlineRoomCode, normalizedRules);
      if (!ok) {
        setOptimisticOnlineRules(null);
        setRoomError('Connessione instabile: impossibile aggiornare le opzioni ora.');
      }
      return;
    }
    if (isTressetteRules(normalizedRules)) {
      setTressetteRules(normalizedRules);
    } else if (isBriscolaRules(normalizedRules)) {
      setBriscolaRules(normalizedRules);
    } else {
      setBiscaRules(normalizedRules);
    }
  };

  const handleAddBot = () => {
    const gameMeta = GAME_CATALOG[activeGameType] ?? GAME_CATALOG[DEFAULT_GAME_TYPE];
    if (activeLobbyPlayers.length >= gameMeta.maxPlayers) return;
    if (isOnline && !isHost) return;
    const preferredOrder = isOnline ? buildRandomizedBotRoster() : botLobbyQueueRef.current;
    const nextBot = pickNextCrewBot(activeLobbyPlayers, preferredOrder);

    if (isOnline && onlineRoomCode) {
      setRoomError(null);
      if (!sendOnlineAddBot(onlineRoomCode, nextBot.name)) {
        setRoomError('Impossibile aggiungere il bot nella stanza. Riprova.');
      }
      return;
    }
    setLobbyPlayers([
      ...activeLobbyPlayers,
      { id: `bot-${Date.now()}-${Math.floor(Math.random() * 1000)}`, name: nextBot.name, isBot: true },
    ]);
  };

  const handleRemovePlayer = (id: string) => {
    if (isOnline) {
      if (!isHost || !onlineRoomCode || !onlineRoom || onlineRoom.status !== 'LOBBY') return;
      if (id === onlineRoom.hostUid) return;
      setRoomError(null);
      setOptimisticOnlineRules(null);
      if (!sendOnlineRemovePlayer(onlineRoomCode, id)) {
        setRoomError('Impossibile rimuovere il giocatore dalla stanza. Riprova.');
      }
      return;
    }
    const next = lobbyPlayers.filter((p) => p.id !== id);
    setLobbyPlayers(next);
    if (next.length <= 5 && biscaRules.initialCards === 6) {
      setBiscaRules((r) => (r.initialCards === 6 ? { ...r, initialCards: 8 } : r));
    }
  };

  const handleStartFromLobby = () => {
    const gameMeta = GAME_CATALOG[activeGameType] ?? GAME_CATALOG[DEFAULT_GAME_TYPE];
    if (
      activeLobbyPlayers.length < gameMeta.minPlayers ||
      activeLobbyPlayers.length > gameMeta.maxPlayers ||
      roomBusy
    ) {
      return;
    }
    if (isOnline) {
      if (!isHost || !onlineRoomCode) return;
      setRoomError(null);
      setRoomBusy(true);
      if (!sendOnlineStartMatch(onlineRoomCode)) {
        setRoomBusy(false);
        setRoomError('Impossibile avviare la partita online. Riprova tra un attimo.');
      }
      return;
    }
    offlineMatchIdRef.current += 1;
    if (activeGameType === 'tressette_perdere') {
      const localHumanId = lobbyPlayers[0]?.id ?? 'human-1';
      const localSpecialRules = accountAuth.user?.specialRules;
      setMatch(
        createTressetteMatch(lobbyPlayers, tressetteRules, Math.random, {
          randomizeSeating: true,
          randomizeDealer: true,
          ...(localSpecialRules && localSpecialRules.length > 0
            ? { specialRulesByPlayer: { [localHumanId]: localSpecialRules } }
            : {}),
        })
      );
      setScreen('PLAYING');
      return;
    }
    if (activeGameType === 'briscola_chiamata') {
      setMatch(
        createBriscolaMatch(lobbyPlayers, briscolaRules, Math.random, {
          randomizeSeating: true,
          randomizeDealer: true,
        })
      );
      setScreen('PLAYING');
      return;
    }
    const localResolvedRules: BiscaRules =
      lobbyPlayers.length <= 2
        ? { ...biscaRules, bonusLifeOnBlindWin: false }
        : biscaRules;
    const localHumanId = lobbyPlayers[0]?.id ?? 'human-1';
    const localSpecialRules = accountAuth.user?.specialRules;
    setMatch(
      createMatch(lobbyPlayers, localResolvedRules, Math.random, {
        randomizeSeating: true,
        randomizeDealer: true,
        ...(localSpecialRules && localSpecialRules.length > 0
          ? { specialRulesByPlayer: { [localHumanId]: localSpecialRules } }
          : {}),
      })
    );
    setScreen('PLAYING');
  };

  const handleBiscaMatchTransition = useCallback(
    (updater: (current: BiscaMatchState) => BiscaMatchState | null): boolean => {
      if (isOnline) {
        return true;
      }
      setMatch((prev) => {
        if (!prev || !isBiscaMatchState(prev)) return prev;
        return updater(prev) ?? prev;
      });
      return true;
    },
    [isOnline]
  );

  const handleTressetteMatchTransition = useCallback(
    (updater: (current: TressetteMatchState) => TressetteMatchState | null): boolean => {
      if (isOnline) {
        return true;
      }
      setMatch((prev) => {
        if (!prev || !isTressetteMatchState(prev)) return prev;
        return updater(prev) ?? prev;
      });
      return true;
    },
    [isOnline]
  );

  const handleBriscolaMatchTransition = useCallback(
    (updater: (current: BriscolaMatchState) => BriscolaMatchState | null): boolean => {
      if (isOnline) {
        return true;
      }
      setMatch((prev) => {
        if (!prev || !isBriscolaMatchState(prev)) return prev;
        return updater(prev) ?? prev;
      });
      return true;
    },
    [isOnline]
  );

  const onlineGameActions = useMemo<OnlineGameActions | undefined>(() => {
    if (!isOnline || !onlineRoomCode) return undefined;
    return {
      bid: (value: number, roundIndex: number, turnIndex: number) =>
        sendOnlineBid(onlineRoomCode, value, roundIndex, turnIndex),
      playCard: (
        cardId: string,
        roundIndex: number,
        turnIndex: number,
        aceChoice?: AceDenariChoice
      ) => sendOnlinePlayCard(onlineRoomCode, cardId, roundIndex, turnIndex, aceChoice),
      setPremove: (cardId: string, roundIndex: number, aceChoice?: AceDenariChoice) =>
        sendOnlineSetPremove(onlineRoomCode, cardId, roundIndex, aceChoice),
      clearPremove: (roundIndex: number) => sendOnlineClearPremove(onlineRoomCode, roundIndex),
      nextRound: (roundIndex: number) => sendOnlineNextRound(onlineRoomCode, roundIndex),
      simulateToEnd: (roundIndex: number) => sendOnlineSimulateToEnd(onlineRoomCode, roundIndex),
    };
  }, [isOnline, onlineRoomCode]);

  const onlineTressetteActions = useMemo<OnlineTressetteActions | undefined>(() => {
    if (!isOnline || !onlineRoomCode) return undefined;
    return {
      playCard: (cardId: string, roundIndex: number, turnIndex: number) =>
        sendOnlinePlayCard(onlineRoomCode, cardId, roundIndex, turnIndex),
      setPremove: (cardId: string, roundIndex: number) =>
        sendOnlineSetPremove(onlineRoomCode, cardId, roundIndex),
      clearPremove: (roundIndex: number) => sendOnlineClearPremove(onlineRoomCode, roundIndex),
      nextRound: (roundIndex: number) => sendOnlineNextRound(onlineRoomCode, roundIndex),
    };
  }, [isOnline, onlineRoomCode]);

  const onlineBriscolaActions = useMemo<OnlineBriscolaActions | undefined>(() => {
    if (!isOnline || !onlineRoomCode) return undefined;
    return {
      bid: (amount: number, roundIndex: number, turnIndex: number) =>
        sendOnlineBriscolaBid(onlineRoomCode, amount, roundIndex, turnIndex),
      pass: (roundIndex: number, turnIndex: number) =>
        sendOnlineBriscolaPass(onlineRoomCode, roundIndex, turnIndex),
      callCard: (cardId: string, roundIndex: number) =>
        sendOnlineBriscolaCallCard(onlineRoomCode, cardId, roundIndex),
      revealPartner: (roundIndex: number) =>
        sendOnlineBriscolaRevealPartner(onlineRoomCode, roundIndex),
      playCard: (cardId: string, roundIndex: number, turnIndex: number) =>
        sendOnlinePlayCard(onlineRoomCode, cardId, roundIndex, turnIndex),
      setPremove: (cardId: string, roundIndex: number) =>
        sendOnlineSetPremove(onlineRoomCode, cardId, roundIndex),
      clearPremove: (roundIndex: number) => sendOnlineClearPremove(onlineRoomCode, roundIndex),
      nextRound: (roundIndex: number) => sendOnlineNextRound(onlineRoomCode, roundIndex),
    };
  }, [isOnline, onlineRoomCode]);

  const handleSendReaction = useCallback(
    (emoji: string, text: string) => {
      if (!isOnline || !onlineRoomCode) return;
      void sendRoomReaction(onlineRoomCode, playerUid, emoji, text);
    },
    [isOnline, onlineRoomCode, playerUid]
  );

  const handleConvertPlayerToBot = useCallback(
    (targetPlayerId: string, abandonVerdict?: AbandonVerdict) => {
      if (!isOnline || !isHost || !onlineRoomCode) return;
      if (!sendOnlineConvertPlayerToBot(onlineRoomCode, targetPlayerId, abandonVerdict)) {
        setRoomError('Impossibile affidare il posto al bot in questo momento. Riprova.');
      }
    },
    [isOnline, isHost, onlineRoomCode]
  );

  const handleToggleRematchReady = useCallback(
    async (ready: boolean) => {
      if (!isOnline || !onlineRoomCode) return;
      await toggleOnlineRematchReady(onlineRoomCode, playerUid, ready);
    },
    [isOnline, onlineRoomCode, playerUid]
  );

  const handleRestartMatch = () => {
    if (isOnline) {
      if (!isHost || !onlineRoomCode || roomBusy) return;
      setRoomError(null);
      setRoomBusy(true);
      if (!sendOnlineRestartMatch(onlineRoomCode)) {
        setRoomBusy(false);
        setRoomError('Impossibile avviare una nuova partita online. Riprova tra un attimo.');
      }
      return;
    }
    offlineMatchIdRef.current += 1;
    if (activeGameType === 'tressette_perdere') {
      const localHumanId = lobbyPlayers[0]?.id ?? 'human-1';
      const localSpecialRules = accountAuth.user?.specialRules;
      setMatch(
        createTressetteMatch(lobbyPlayers, tressetteRules, Math.random, {
          randomizeSeating: true,
          randomizeDealer: true,
          ...(localSpecialRules && localSpecialRules.length > 0
            ? { specialRulesByPlayer: { [localHumanId]: localSpecialRules } }
            : {}),
        })
      );
      return;
    }
    if (activeGameType === 'briscola_chiamata') {
      setMatch(
        createBriscolaMatch(lobbyPlayers, briscolaRules, Math.random, {
          randomizeSeating: true,
          randomizeDealer: true,
        })
      );
      return;
    }
    const localResolvedRules: BiscaRules =
      lobbyPlayers.length <= 2
        ? { ...biscaRules, bonusLifeOnBlindWin: false }
        : biscaRules;
    const localHumanId = lobbyPlayers[0]?.id ?? 'human-1';
    const localSpecialRules = accountAuth.user?.specialRules;
    setMatch(
      createMatch(lobbyPlayers, localResolvedRules, Math.random, {
        randomizeSeating: true,
        randomizeDealer: true,
        ...(localSpecialRules && localSpecialRules.length > 0
          ? { specialRulesByPlayer: { [localHumanId]: localSpecialRules } }
          : {}),
      })
    );
  };

  const handleLeaveLobby = () => {
    if (isOnline && onlineRoomCode) {
      void leaveOnlineRoom(onlineRoomCode, playerUid).catch(() => {});
      // Keep savedSession so "Rientra" stays available if the lobby is still active
      setOnlineRoomCode(null);
      setOnlineRoom(null);
    }
    resetLobbySelectionToDefaults();
    setScreen('TITLE');
  };

  const handleOpenMatchReviewFromTable = useCallback((matchId: string) => {
    setMatch(null);
    setScreen('LOBBY');
    setReviewSession({ mode: 'match', matchId, returnTo: 'LOBBY' });
  }, []);

  const handleMatchReviewSaved = useCallback(() => {
    setSavedReviewsCount(loadSavedMatchReviews().length);
  }, []);

  const handleLeaveGame = () => {
    if (isOnline && onlineRoomCode) {
      if (isHost) {
        if (roomBusy) return;
        setRoomError(null);
        setRoomBusy(true);
        if (!sendOnlineReturnToLobby(onlineRoomCode)) {
          setRoomBusy(false);
          setRoomError('Impossibile tornare in lobby in questo momento. Riprova tra un attimo.');
        }
      } else {
        const codeToLeave = onlineRoomCode;
        const mySeatName =
          onlineRoom?.lobbyPlayers.find((p) => p.id === playerUid)?.name ??
          onlineRoom?.match?.players.find((p) => p.id === playerUid)?.name ??
          (playerName.trim() || 'Pirata');
        clearNativeBackgroundRoomAlert();
        void leaveOnlineGame(codeToLeave, playerUid).catch(() => {});
        // Keep savedSession fresh so "Rientra" immediately appears if the match is still running
        setSavedSession(saveRoomSession(codeToLeave, mySeatName));
        setOnlineRoomCode(null);
        setOnlineRoom(null);
        resetLobbySelectionToDefaults();
        setScreen('TITLE');
      }
      return;
    }
    setScreen('LOBBY');
  };

  return (
    <>
      <LaunchSplash onDone={handleSplashDone} />
      {screen === 'TITLE' && (
        <div className="min-h-[100dvh] flex flex-col justify-between bg-[#0f0b08] text-[#f5ecd8] relative overflow-x-clip">
          {/* Subtle atmospheric mahogany & felt vignette anchored to viewport */}
          <div
            className="pointer-events-none fixed inset-0 bg-[#0f0b08]"
            style={{
              background:
                'radial-gradient(circle at 72% 38%, rgba(16, 78, 49, 0.35) 0%, rgba(15, 11, 8, 0.96) 62%)',
            }}
          />

          {/* Top row anchored outside justify-center so the compass logo never jumps after fonts or dynamic controls load */}
          <header className="relative z-10 max-w-6xl w-full mx-auto px-3 pt-3 pb-1 sm:px-6 sm:pt-6 sm:pb-2 flex items-center justify-between gap-2 sm:gap-4 shrink-0">
            <div className="flex flex-1 items-center gap-2 sm:flex-initial sm:gap-3 min-w-0">
              <PirateCompassIcon className="w-8 h-8 sm:w-11 sm:h-11 shrink-0" />
              <div className="mobile-brand-container flex-1 min-w-0 overflow-hidden pr-0.5 sm:flex-initial sm:overflow-visible sm:pr-0">
                <span className="mobile-brand-text block font-mono-num uppercase tracking-[0.01em] sm:tracking-[0.2em] leading-tight text-[#d4a74a] whitespace-nowrap">
                  Pirates of the Technopole
                </span>
              </div>
            </div>

            <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setRulesOpen(true)}
                aria-label="Regole"
                title="Regole"
                className="inline-flex items-center justify-center sm:gap-2 w-8 h-8 sm:w-auto sm:h-9 sm:px-3.5 rounded-lg border border-white/15 bg-[#18110c]/85 text-xs font-medium text-[#d6cbb8] hover:text-white hover:bg-white/10 transition-colors cursor-pointer whitespace-nowrap shrink-0"
              >
                <BookOpen className="w-4 h-4" />
                <span className="hidden sm:inline">Regole</span>
              </button>
              {accountAuth.isLoggedIn && accountAuth.user && !accountAuth.user.needsNickname ? (
                <>
                  <button
                    type="button"
                    data-testid="homepage-friends-btn"
                    onClick={() => setFriendsOpen(true)}
                    aria-label={
                      friendsData.incomingRequests.length > 0
                        ? `Lista amici (${friendsData.incomingRequests.length} richieste in attesa)`
                        : 'Lista amici'
                    }
                    title="Lista amici"
                    className="relative inline-flex items-center justify-center w-8 h-8 sm:w-9 sm:h-9 rounded-lg border border-white/15 bg-[#18110c]/85 text-[#d6cbb8] hover:text-[#f5d078] hover:border-[#d4a74a]/60 hover:bg-[#231910] transition-colors cursor-pointer shrink-0"
                  >
                    <Users className="w-4 h-4 sm:w-[18px] sm:h-[18px]" />
                    {friendsData.incomingRequests.length > 0 && (
                      <span
                        data-testid="homepage-friends-badge"
                        className="absolute -top-0.5 -right-0.5 w-2.5 h-2.5 rounded-full bg-[#f5d078] ring-2 ring-[#0f0b08]"
                      />
                    )}
                  </button>
                  <button
                    type="button"
                    data-testid="homepage-account-btn"
                    onClick={() => setProfileModalUserId(accountAuth.user!.id)}
                    aria-label="Apri il tuo profilo"
                    title={
                      accountAuth.user.nickname
                        ? `Profilo di ${accountAuth.user.nickname}`
                        : 'Apri il tuo profilo'
                    }
                    className="inline-flex items-center justify-center w-8 h-8 sm:w-9 sm:h-9 rounded-full overflow-hidden hover:scale-105 transition-transform cursor-pointer shrink-0"
                  >
                    <PlayerAvatar
                      avatarId={accountAuth.user.avatarId}
                      isCreator={accountAuth.user.isCreator}
                      size="sm"
                      className="w-full h-full"
                    />
                  </button>
                </>
              ) : accountAuth.authConfig?.enabled !== false ? (
                <button
                  type="button"
                  data-testid="homepage-signin-btn"
                  disabled={accountAuth.busy}
                  onClick={() => void accountAuth.startSignIn()}
                  aria-label="Accedi con Google"
                  title="Accedi con Google"
                  className="inline-flex items-center justify-center gap-1.5 h-8 sm:h-9 px-2 sm:px-3 rounded-lg border border-[#d4a74a]/45 bg-[#18110c]/90 text-[11px] sm:text-xs font-semibold text-[#fdf8ec] hover:bg-[#241a12] hover:border-[#d4a74a]/80 disabled:opacity-50 transition-colors cursor-pointer whitespace-nowrap shrink-0"
                >
                  <GoogleGIcon className="w-3.5 h-3.5 shrink-0" />
                  <span>{accountAuth.busy ? '...' : 'Accedi'}</span>
                </button>
              ) : null}
            </div>
          </header>

          <main className="relative z-10 flex-1 max-w-6xl w-full mx-auto px-4 py-2 sm:px-6 sm:py-6 flex items-center justify-center">
            <div className="w-full grid grid-cols-1 lg:grid-cols-12 gap-4 sm:gap-6 lg:gap-10 items-center">
              {/* Left column: Title lockup + Entry Controls */}
              <div className="lg:col-span-6 lg:pr-6 space-y-4 sm:space-y-6 flex flex-col items-center lg:items-start">
                <div className="space-y-2 sm:space-y-3 text-center lg:text-left flex flex-col items-center lg:items-start w-full">
                  <h1 className="font-display font-bold w-full">
                    <span className="homepage-title-lockup">
                      <span aria-hidden="true" className="homepage-title-aura" />
                      <span className="relative inline-block text-[2.65rem] min-[390px]:text-[2.95rem] sm:text-[4.25rem] leading-[1.02] tracking-[0.055em]">
                        <span aria-hidden="true" className="homepage-title-extrude">
                          BiscaHub
                        </span>
                        <span className="homepage-title-brand">
                          BiscaHub
                        </span>
                        <span aria-hidden="true" className="homepage-title-sheen">
                          BiscaHub
                        </span>
                      </span>
                      <span
                        aria-hidden="true"
                        className="mt-1.5 sm:mt-2 w-[88%] flex items-center justify-center gap-2 opacity-90"
                      >
                        <span className="h-[1px] flex-1 bg-gradient-to-r from-transparent via-[#d4a74a]/80 to-[#f5d078]" />
                        <span className="text-[9px] sm:text-[10px] leading-none text-[#f5d078] drop-shadow-[0_0_6px_rgba(245,208,120,0.65)]">
                          ◆
                        </span>
                        <span className="h-[1px] flex-1 bg-gradient-to-l from-transparent via-[#d4a74a]/80 to-[#f5d078]" />
                      </span>
                    </span>
                  </h1>
                  {shouldShowGameSelector() && (
                    <div
                      data-testid="homepage-multigame-subtitle"
                      className="homepage-games-container w-full max-w-md mx-auto lg:mx-0 text-[#d4a74a]"
                    >
                      <div className="homepage-games-row">
                        <div className="homepage-games-item">
                          <span className="homepage-games-main font-mono-num uppercase whitespace-nowrap">
                            Bisca
                          </span>
                        </div>
                        <span
                          aria-hidden="true"
                          className="homepage-games-dot font-mono-num text-[#d4a74a]/75 select-none shrink-0"
                        >
                          ·
                        </span>
                        <div className="homepage-games-item">
                          <span className="homepage-games-main font-mono-num uppercase whitespace-nowrap">
                            Tressette
                          </span>
                          <span className="homepage-games-sub font-mono-num uppercase whitespace-nowrap">
                            a perdere
                          </span>
                        </div>
                        <span
                          aria-hidden="true"
                          className="homepage-games-dot font-mono-num text-[#d4a74a]/75 select-none shrink-0"
                        >
                          ·
                        </span>
                        <div className="homepage-games-item">
                          <span className="homepage-games-main font-mono-num uppercase whitespace-nowrap">
                            Briscola
                          </span>
                          <span className="homepage-games-sub font-mono-num uppercase whitespace-nowrap">
                            a 5
                          </span>
                        </div>
                      </div>
                    </div>
                  )}
                  <p className="text-sm sm:text-base text-[#cbbba0] max-w-md mx-auto lg:mx-0 leading-relaxed [text-wrap:balance]">
                    Raduna la ciurma, versa il rum e segui il Codice dei Pirati: attonnare il serpiente, ad ogni costo.
                  </p>
                  <p
                    ref={legendRowRef}
                    data-testid="homepage-crew-legend"
                    className="mt-2 max-w-md mx-auto lg:mx-0 inline-flex items-center justify-center lg:justify-start gap-1.5 text-[13px] sm:text-sm italic leading-relaxed text-[#e5c476]/95 text-center lg:text-left"
                  >
                    <span
                      ref={legendStartStarRef}
                      aria-hidden="true"
                      className="homepage-legend-star not-italic text-[#f5d078] shrink-0 drop-shadow-[0_0_6px_rgba(245,208,120,0.55)]"
                    >
                      ✦
                    </span>
                    <span ref={legendTextRef} className="homepage-legend-text min-w-0 [text-wrap:balance]">
                      Leggenda narra che{' '}
                      <span className="font-semibold">
                        bussare tre volte sulle carte del porto
                      </span>{' '}
                      risvegli la ciurma originale…
                    </span>
                    <span
                      ref={legendEndStarRef}
                      aria-hidden="true"
                      className="homepage-legend-star not-italic text-[#f5d078] shrink-0 drop-shadow-[0_0_6px_rgba(245,208,120,0.55)]"
                    >
                      ✦
                    </span>
                  </p>
                </div>

                {/* Quick Rejoin Banner: shown only when the saved room is verified active for this user */}
                {savedSession && verifiedRejoin && (
                  <div
                    data-testid="quick-rejoin-banner"
                    className="w-full max-w-md mx-auto lg:mx-0 rounded-xl bg-[#152018] border border-[#34d399]/35 px-4 py-3 flex items-center justify-between gap-3 shadow-lg"
                  >
                    <div className="min-w-0">
                      <div className="text-[11px] font-mono-num uppercase tracking-wider text-[#6ee7b7]">
                        {verifiedRejoin.status === 'LOBBY'
                          ? `Sala d’attesa attiva · ${verifiedRejoin.playerCount}/8 pirati`
                          : `Partita in corso · Round ${verifiedRejoin.roundNumber}`}
                      </div>
                      <div className="text-xs text-[#fdf8ec] truncate mt-0.5">
                        Stanza <strong className="font-mono-num">{savedSession.roomCode}</strong> come{' '}
                        <span className="text-[#e7c97f]">{verifiedRejoin.playerName || savedSession.playerName}</span>
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        disabled={roomBusy}
                        onClick={() => void handleQuickRejoin()}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#d4a74a] text-[#140e09] text-xs font-semibold hover:bg-[#e5b95f] disabled:opacity-50 transition-colors cursor-pointer whitespace-nowrap"
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                        Rientra
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          clearRoomSession();
                          setSavedSession(null);
                          setVerifiedRejoin(null);
                        }}
                        aria-label="Chiudi promemoria stanza"
                        className="p-1.5 rounded-lg text-[#9e8d73] hover:text-white hover:bg-white/10 cursor-pointer"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                )}

                {/* Entry Card */}
                <div className="w-full max-w-md mx-auto lg:mx-0 rounded-xl bg-[#18110c] border border-[#d4a74a]/30 p-5 space-y-4 shadow-2xl">
                  {accountAuth.error && !accountAuth.webSignInModalOpen && (
                    <div
                      role="alert"
                      className="rounded-lg bg-[#2a1212] border border-[#f87171]/40 px-3 py-2 text-xs text-[#fca5a5] flex items-center justify-between gap-2"
                    >
                      <span>{accountAuth.error}</span>
                      <button
                        type="button"
                        onClick={accountAuth.clearError}
                        aria-label="Chiudi errore accesso"
                        className="p-0.5 text-[#fca5a5] hover:text-white cursor-pointer shrink-0"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  )}
                  {accountAuth.isLoggedIn && accountAuth.user?.nickname ? (
                    <button
                      type="button"
                      data-testid="homepage-logged-in-card"
                      data-creator={accountAuth.user.isCreator ? 'true' : undefined}
                      onClick={() => setProfileModalUserId(accountAuth.user!.id)}
                      className={`group w-full rounded-xl px-3.5 py-2.5 flex items-center gap-3 text-left transition-colors cursor-pointer border ${
                        accountAuth.user.isCreator
                          ? 'bg-gradient-to-r from-[#2b1e0f] via-[#1f150c] to-[#150f0a] border-[#f5d078]/70 hover:border-[#fde047]/90 shadow-[0_0_20px_rgba(212,167,74,0.18)]'
                          : 'bg-gradient-to-r from-[#231910] via-[#1c140d] to-[#150f0a] border-[#d4a74a]/35 hover:border-[#d4a74a]/70'
                      }`}
                    >
                      <PlayerAvatar
                        avatarId={accountAuth.user.avatarId}
                        isCreator={accountAuth.user.isCreator}
                        size="md"
                        className={
                          accountAuth.user.isCreator && !accountAuth.user.avatarId
                            ? 'border-[#f5d078]/75 shadow-[0_0_12px_rgba(245,208,120,0.28)]'
                            : ''
                        }
                      />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span
                            className={`font-display text-base font-bold truncate leading-tight ${
                              accountAuth.user.isCreator ? 'text-[#f5d078]' : 'text-[#fdf8ec]'
                            }`}
                          >
                            {accountAuth.user.nickname}
                          </span>
                          {accountAuth.user.isCreator ? (
                            accountAuth.user.titleCode ? (
                              <PirateTitleTag code={accountAuth.user.titleCode} size="xs" />
                            ) : null
                          ) : (
                            <PlayerIdentityBadge
                              titleCode={accountAuth.user.titleCode}
                              verified
                              size="xs"
                            />
                          )}
                        </div>
                        <div className="mt-0.5 text-[10px] uppercase tracking-[0.16em] leading-none whitespace-nowrap text-[#a6957a] font-medium">
                          A bordo
                        </div>
                      </div>
                      <span className="inline-flex items-center gap-0.5 text-xs font-semibold text-[#e7c97f] group-hover:text-[#fdf8ec] transition-colors shrink-0 whitespace-nowrap">
                        Profilo
                        <ChevronRight className="w-3.5 h-3.5" />
                      </span>
                    </button>
                  ) : (
                    <>
                      <div className="flex items-center justify-between gap-2">
                        <label htmlFor="player-name-input" className="block text-xs font-medium text-[#cbbba0]">
                          Il tuo nome, pirata?
                        </label>
                      </div>
                      <input
                        id="player-name-input"
                        type="text"
                        value={playerName}
                        onChange={(e) => {
                          setPlayerName(e.target.value);
                          if (roomError) setRoomError(null);
                        }}
                        placeholder="Inserisci il tuo nome"
                        maxLength={24}
                        className="w-full rounded-lg bg-[#100b08] border border-white/15 focus:border-[#d4a74a] px-3.5 py-2.5 text-base sm:text-sm text-[#fdf8ec] placeholder:text-[#7c6d56] focus:outline-none"
                      />
                    </>
                  )}

                  <div className="grid grid-cols-2 gap-1.5 p-1 rounded-lg bg-[#100b08] border border-white/10">
                    <button
                      type="button"
                      onClick={() => {
                        setJoinMode('create');
                        setRoomError(null);
                      }}
                      className={`py-2 rounded-md text-xs font-semibold transition-colors cursor-pointer ${
                        joinMode === 'create'
                          ? 'bg-[#d4a74a] text-[#140e09]'
                          : 'text-[#cbbba0] hover:text-white'
                      }`}
                    >
                      Nuova Stanza
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setJoinMode('join');
                        setRoomError(null);
                      }}
                      className={`py-2 rounded-md text-xs font-semibold transition-colors cursor-pointer ${
                        joinMode === 'join'
                          ? 'bg-[#d4a74a] text-[#140e09]'
                          : 'text-[#cbbba0] hover:text-white'
                      }`}
                    >
                      Entra con Codice
                    </button>
                  </div>

                  {joinMode === 'join' && (
                    <div className="space-y-2.5">
                      <div>
                        <label htmlFor="room-code-input" className="block text-xs text-[#cbbba0] mb-1">
                          Codice stanza
                        </label>
                        <input
                          id="room-code-input"
                          type="text"
                          value={joinCode}
                          onChange={(e) => {
                            setJoinCode(sanitizeRoomCode(e.target.value));
                            setRoomError(null);
                          }}
                          placeholder="Es. FAKERASCHIO"
                          maxLength={12}
                          className="w-full rounded-lg bg-[#100b08] border border-white/15 px-3.5 py-2 text-base sm:text-sm font-mono-num tracking-widest text-[#fdf8ec] focus:outline-none focus:border-[#d4a74a]"
                        />
                      </div>
                      {deepLinkedCode &&
                        joinCode === deepLinkedCode &&
                        (() => {
                          const isNative = Boolean(
                            typeof window !== 'undefined' &&
                              (
                                window as unknown as {
                                  Capacitor?: { isNativePlatform?: () => boolean };
                                }
                              ).Capacitor?.isNativePlatform?.()
                          );
                          const isStandalone = Boolean(
                            typeof window !== 'undefined' &&
                              (window.matchMedia?.('(display-mode: standalone)')?.matches ||
                                (navigator as unknown as { standalone?: boolean }).standalone)
                          );
                          const isAndroidWeb =
                            typeof navigator !== 'undefined' &&
                            detectIsAndroidBrowser(navigator.userAgent, isNative, isStandalone);
                          if (!isAndroidWeb) return null;
                          const fallbackUrl = `${resolveShareableOrigin(window.location.origin)}/?room=${encodeURIComponent(deepLinkedCode)}`;
                          return (
                            <a
                              href={buildAndroidAppIntentUrl(deepLinkedCode, fallbackUrl)}
                              className="w-full inline-flex items-center justify-center gap-2 py-2 px-3 rounded-lg bg-[#231910] border border-[#d4a74a]/45 text-xs font-semibold text-[#f5d078] hover:bg-[#2d2014] transition-colors"
                            >
                              <Smartphone className="w-3.5 h-3.5 shrink-0" />
                              Apri direttamente nell’app BiscaHub
                            </a>
                          );
                        })()}
                    </div>
                  )}

                  {roomError && (
                    <div
                      role="alert"
                      className="rounded-lg bg-[#2a1212] border border-[#f87171]/40 px-3 py-2 text-xs text-[#fca5a5]"
                    >
                      {roomError}
                    </div>
                  )}

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1">
                    <button
                      type="button"
                      disabled={roomBusy}
                      onClick={() => void handleOnlineRoomAction()}
                      className="inline-flex items-center justify-center gap-2 py-3 px-4 rounded-lg bg-[#d4a74a] text-[#140e09] font-semibold text-sm hover:bg-[#e5b95f] disabled:opacity-50 transition-colors cursor-pointer whitespace-nowrap"
                    >
                      <Globe className="w-4 h-4" />
                      {roomBusy ? 'Connessione...' : 'Gioca Online'}
                    </button>
                    <button
                      type="button"
                      onClick={handleEnterBotLobby}
                      className="inline-flex items-center justify-center gap-2 py-3 px-4 rounded-lg border border-[#d4a74a]/45 text-sm font-semibold text-[#f5d078] hover:bg-[#d4a74a]/10 transition-colors cursor-pointer whitespace-nowrap"
                    >
                      <Bot className="w-4 h-4" />
                      Gioca coi Bot
                    </button>
                  </div>

                  <button
                    type="button"
                    data-testid="homepage-leaderboard-btn"
                    onClick={() => setLeaderboardOpen(true)}
                    className="w-full inline-flex items-center justify-center gap-2 py-2.5 px-4 rounded-lg bg-[#120d09] border border-white/12 text-xs font-semibold text-[#e7c97f] hover:border-[#d4a74a]/55 hover:bg-[#1d150e] transition-colors cursor-pointer"
                  >
                    <Trophy className="w-3.5 h-3.5 text-[#d4a74a]" />
                    Classifica Globale
                  </button>
                  <button
                    type="button"
                    data-testid="homepage-match-reviews-btn"
                    onClick={() => {
                      setSavedReviewsCount(loadSavedMatchReviews().length);
                      setReviewSession({ mode: 'archive', returnTo: 'TITLE' });
                    }}
                    className="w-full inline-flex items-center justify-center gap-2 py-2.5 px-4 rounded-lg bg-[#120d09] border border-white/12 text-xs font-semibold text-[#6ee7b7] hover:border-[#34d399]/50 hover:bg-[#10251b] transition-colors cursor-pointer"
                  >
                    <Sparkles className="w-3.5 h-3.5 text-[#34d399]" />
                    <span>Revisione Partite</span>
                    {savedReviewsCount > 0 && (
                      <span className="px-1.5 py-0.5 rounded-full bg-[#102b1e] border border-[#34d399]/40 text-[10px] font-mono-num font-bold leading-none text-[#6ee7b7]">
                        {savedReviewsCount}
                      </span>
                    )}
                  </button>
                </div>
              </div>

              {/* Right column: Interactive Centerpiece Showcase of the Deck */}
              <HomepageCardFan
                cards={showcaseCards}
                onReplaceCard={handleReplaceShowcaseCard}
                crewNamesById={homepageCrewNamesById}
                readyForIntroGlint={splashDone}
                onSpotlightOpenChange={setCrewSpotlightOpen}
                spotlightCloseSignal={crewSpotlightCloseSignal}
                cardsContainerRef={homepageCardsContainerRef}
                externalGlintSeq={cardGlintTriggerSeq}
                onCrewModeActiveChange={setHomepageCrewActive}
              />
              <HomepageLegendComet
                cycleSeq={cometCycleSeq}
                legendStartStarRef={legendStartStarRef}
                legendTextRef={legendTextRef}
                legendEndStarRef={legendEndStarRef}
                targetContainerRef={homepageCardsContainerRef}
                active={canRunHomepageComet}
                onArrive={handleCometArrive}
              />
            </div>
          </main>

          <footer className="relative z-10 px-4 sm:px-6 py-2.5 flex flex-col items-center justify-center gap-1.5 text-center">
            <div className="flex flex-wrap items-center justify-center gap-x-2.5 gap-y-1">
              <button
                type="button"
                onClick={() => setPrivacyOpen(true)}
                className="text-xs text-[#d4a74a] hover:text-[#f5d078] underline underline-offset-4 decoration-[#d4a74a]/45 hover:decoration-[#f5d078]/80 transition-colors cursor-pointer"
              >
                Informativa Privacy
              </button>
              <PWAInstallButton
                onModalOpenChange={setDownloadModalOpen}
                closeSignal={downloadModalCloseSignal}
              />
            </div>
            {creatorIdentity && (
              <button
                type="button"
                data-testid="homepage-creator-signature"
                onClick={() => setProfileModalUserId(creatorIdentity.userId)}
                className="text-[10px] text-[#d4a74a] hover:text-[#f5d078] transition-colors cursor-pointer"
              >
                by{' '}
                <span className="underline underline-offset-4 decoration-[#d4a74a]/45 hover:decoration-[#f5d078]/80">
                  {creatorIdentity.nickname}
                </span>
              </button>
            )}
          </footer>
        </div>
      )}

      {screen === 'LOBBY' && canStayInOnlineRoom && (
        <BiscaLobby
          roomCode={activeRoomCode}
          isOnline={isOnline}
          isHost={isHost}
          currentUserId={activeHumanId}
          currentPlayerName={activeHumanName}
          isLocalNetworkOnline={isNetworkOnline && isWsConnected}
          hostUid={onlineRoom?.hostUid}
          offlineUids={onlineRoom?.offlineUids}
          verifiedAccountsByUid={activeVerifiedAccountsByUid}
          creatorUids={activeCreatorUids}
          playerTitlesByUid={activePlayerTitlesByUid}
          playerAvatarsByUid={activePlayerAvatarsByUid}
          onOpenPlayerProfile={(accountId) => setProfileModalUserId(accountId)}
          players={activeLobbyPlayers}
          gameType={activeGameType}
          rules={activeRules}
          roomError={roomError}
          startBusy={roomBusy}
          chatOpen={isOnline && chatOpen}
          chatUnreadCount={isOnline ? chatUnread.count : 0}
          chatUnreadMentioned={isOnline ? chatUnread.mentioned : false}
          chatOpenUnreadCount={isOnline ? chatOpenUnreadCount : 0}
          onConsumeChatOpenUnread={handleConsumeChatOpenUnread}
          onToggleChat={isOnline ? handleToggleChat : undefined}
          onCloseChat={handleCloseChat}
          onSelectGameType={handleSelectGameType}
          onUpdateRules={handleUpdateRules}
          onAddBot={handleAddBot}
          onRemovePlayer={handleRemovePlayer}
          onStartMatch={handleStartFromLobby}
          onOpenRules={() => setRulesOpen(true)}
          onLeave={() => setConfirmLeaveLobbyOpen(true)}
          savedReviewsCount={!isOnline ? savedReviewsCount : 0}
          onOpenMatchReviews={
            !isOnline
              ? () => {
                  setSavedReviewsCount(loadSavedMatchReviews().length);
                  setReviewSession({ mode: 'archive', returnTo: 'LOBBY' });
                }
              : undefined
          }
          isViewerLoggedIn={accountAuth.isLoggedIn && !accountAuth.user?.needsNickname}
          friendsList={friendsData.friends}
          onRefreshFriends={refreshFriendsList}
          onInviteFriendsOpenChange={setLobbyInviteOpen}
          inviteFriendsCloseSignal={lobbyInviteCloseSignal}
        />
      )}

      <ConfirmLeaveModal
        mode="lobby"
        isOpen={screen === 'LOBBY' && confirmLeaveLobbyOpen}
        isOnline={isOnline}
        isHost={isHost}
        onCancel={() => setConfirmLeaveLobbyOpen(false)}
        onConfirm={() => {
          setConfirmLeaveLobbyOpen(false);
          handleLeaveLobby();
        }}
      />

      {screen === 'PLAYING' && activeMatch && canStayInOnlineRoom && (
        <Suspense
          fallback={
            <div className="min-h-[100dvh] flex flex-col items-center justify-center gap-3 bg-[#0d0907] text-[#f5ecd8]">
              <PirateCompassIcon className="w-8 h-8 animate-spin text-[#d4a74a]" />
              <span className="font-display text-sm text-[#e7c97f] tracking-wide">
                Preparazione del tavolo...
              </span>
            </div>
          }
        >
          {isTressetteMatchState(activeMatch) ? (
            <TressetteTable
              match={activeMatch}
              humanId={activeHumanId}
              humanName={activeHumanName}
              roomCode={activeRoomCode}
              isOnline={isOnline}
              isHost={isHost}
              isLocalNetworkOnline={isNetworkOnline && isWsConnected}
              hostUid={onlineRoom?.hostUid}
              offlineUids={onlineRoom?.offlineUids}
              isRankedMatch={Boolean(onlineRoom?.isRankedMatch)}
              soloAbandonEloLoss={onlineRoom?.soloAbandonEloLoss}
              matchEloUpdates={onlineRoom?.matchEloUpdates}
              verifiedAccountsByUid={activeVerifiedAccountsByUid}
              creatorUids={activeCreatorUids}
              playerTitlesByUid={activePlayerTitlesByUid}
              playerAvatarsByUid={activePlayerAvatarsByUid}
              onOpenPlayerProfile={(accountId) => setProfileModalUserId(accountId)}
              serverClockOffsetMs={serverClockOffsetMs}
              turnStartedAt={onlineRoom?.turnStartedAt ?? null}
              turnDeadlineAt={onlineRoom?.turnDeadlineAt ?? null}
              lastNudgeAt={onlineRoom?.lastNudgeAt ?? null}
              reactionCountsThisHand={
                onlineRoom?.reactionCountsThisHand ?? onlineRoom?.reactionCountsThisRound
              }
              activeTurnNudge={activeTurnNudge}
              onNudgeTurn={
                isOnline && onlineRoomCode ? () => void sendOnlineNudgeTurn(onlineRoomCode) : undefined
              }
              rulesOpen={rulesOpen}
              roomError={roomError}
              onDismissRoomError={() => setRoomError(null)}
              reactions={onlineRoom?.reactions}
              botReaction={onlineRoom?.botReaction}
              rematchReadyUids={onlineRoom?.rematchReadyUids}
              chatOpen={isOnline && chatOpen}
              chatUnreadCount={isOnline ? chatUnread.count : 0}
              chatUnreadMentioned={isOnline ? chatUnread.mentioned : false}
              chatOpenUnreadCount={isOnline ? chatOpenUnreadCount : 0}
              onConsumeChatOpenUnread={handleConsumeChatOpenUnread}
              onToggleChat={isOnline ? handleToggleChat : undefined}
              onCloseChat={handleCloseChat}
              onSendReaction={handleSendReaction}
              onConvertPlayerToBot={handleConvertPlayerToBot}
              onToggleRematchReady={handleToggleRematchReady}
              onlineActions={onlineTressetteActions}
              onMatchTransition={handleTressetteMatchTransition}
              onRestartMatch={handleRestartMatch}
              onOpenRules={() => setRulesOpen(true)}
              onLeave={handleLeaveGame}
              onOpenMatchReview={handleOpenMatchReviewFromTable}
              onMatchReviewSaved={handleMatchReviewSaved}
              onRegisterBackHandler={handleRegisterTableBackHandler}
            />
          ) : isBriscolaMatchState(activeMatch) ? (
            <BriscolaTable
              match={activeMatch}
              humanId={activeHumanId}
              humanName={activeHumanName}
              roomCode={activeRoomCode}
              isOnline={isOnline}
              isHost={isHost}
              isLocalNetworkOnline={isNetworkOnline && isWsConnected}
              hostUid={onlineRoom?.hostUid}
              offlineUids={onlineRoom?.offlineUids}
              isRankedMatch={Boolean(onlineRoom?.isRankedMatch)}
              soloAbandonEloLoss={onlineRoom?.soloAbandonEloLoss}
              matchEloUpdates={onlineRoom?.matchEloUpdates}
              verifiedAccountsByUid={activeVerifiedAccountsByUid}
              creatorUids={activeCreatorUids}
              playerTitlesByUid={activePlayerTitlesByUid}
              playerAvatarsByUid={activePlayerAvatarsByUid}
              onOpenPlayerProfile={(accountId) => setProfileModalUserId(accountId)}
              serverClockOffsetMs={serverClockOffsetMs}
              turnStartedAt={onlineRoom?.turnStartedAt ?? null}
              turnDeadlineAt={onlineRoom?.turnDeadlineAt ?? null}
              bidPauseUntil={onlineRoom?.bidPauseUntil ?? null}
              lastNudgeAt={onlineRoom?.lastNudgeAt ?? null}
              reactionCountsThisHand={
                onlineRoom?.reactionCountsThisHand ?? onlineRoom?.reactionCountsThisRound
              }
              activeTurnNudge={activeTurnNudge}
              onNudgeTurn={
                isOnline && onlineRoomCode ? () => void sendOnlineNudgeTurn(onlineRoomCode) : undefined
              }
              rulesOpen={rulesOpen}
              roomError={roomError}
              onDismissRoomError={() => setRoomError(null)}
              reactions={onlineRoom?.reactions}
              botReaction={onlineRoom?.botReaction}
              rematchReadyUids={onlineRoom?.rematchReadyUids}
              chatOpen={isOnline && chatOpen}
              chatUnreadCount={isOnline ? chatUnread.count : 0}
              chatUnreadMentioned={isOnline ? chatUnread.mentioned : false}
              chatOpenUnreadCount={isOnline ? chatOpenUnreadCount : 0}
              onConsumeChatOpenUnread={handleConsumeChatOpenUnread}
              onToggleChat={isOnline ? handleToggleChat : undefined}
              onCloseChat={handleCloseChat}
              onSendReaction={handleSendReaction}
              onConvertPlayerToBot={handleConvertPlayerToBot}
              onToggleRematchReady={handleToggleRematchReady}
              onlineActions={onlineBriscolaActions}
              onMatchTransition={handleBriscolaMatchTransition}
              onRestartMatch={handleRestartMatch}
              onOpenRules={() => setRulesOpen(true)}
              onLeave={handleLeaveGame}
              onOpenMatchReview={handleOpenMatchReviewFromTable}
              onMatchReviewSaved={handleMatchReviewSaved}
              onRegisterBackHandler={handleRegisterTableBackHandler}
            />
          ) : isBiscaMatchState(activeMatch) ? (
            <BiscaTable
              match={activeMatch}
              humanId={activeHumanId}
              humanName={activeHumanName}
              roomCode={activeRoomCode}
              isOnline={isOnline}
              isHost={isHost}
              isLocalNetworkOnline={isNetworkOnline && isWsConnected}
              hostUid={onlineRoom?.hostUid}
              offlineUids={onlineRoom?.offlineUids}
              isRankedMatch={Boolean(onlineRoom?.isRankedMatch)}
              soloAbandonEloLoss={onlineRoom?.soloAbandonEloLoss}
              matchEloUpdates={onlineRoom?.matchEloUpdates}
              verifiedAccountsByUid={activeVerifiedAccountsByUid}
              creatorUids={activeCreatorUids}
              playerTitlesByUid={activePlayerTitlesByUid}
              playerAvatarsByUid={activePlayerAvatarsByUid}
              onOpenPlayerProfile={(accountId) => setProfileModalUserId(accountId)}
              serverClockOffsetMs={serverClockOffsetMs}
              turnStartedAt={onlineRoom?.turnStartedAt ?? null}
              turnDeadlineAt={onlineRoom?.turnDeadlineAt ?? null}
              bidPauseUntil={onlineRoom?.bidPauseUntil ?? null}
              lastNudgeAt={onlineRoom?.lastNudgeAt ?? null}
              reactionCountsThisHand={
                onlineRoom?.reactionCountsThisHand ?? onlineRoom?.reactionCountsThisRound
              }
              activeTurnNudge={activeTurnNudge}
              onNudgeTurn={
                isOnline && onlineRoomCode ? () => void sendOnlineNudgeTurn(onlineRoomCode) : undefined
              }
              rulesOpen={rulesOpen}
              roomError={roomError}
              onDismissRoomError={() => setRoomError(null)}
              reactions={onlineRoom?.reactions}
              botReaction={onlineRoom?.botReaction}
              rematchReadyUids={onlineRoom?.rematchReadyUids}
              chatOpen={isOnline && chatOpen}
              chatUnreadCount={isOnline ? chatUnread.count : 0}
              chatUnreadMentioned={isOnline ? chatUnread.mentioned : false}
              chatOpenUnreadCount={isOnline ? chatOpenUnreadCount : 0}
              onConsumeChatOpenUnread={handleConsumeChatOpenUnread}
              onToggleChat={isOnline ? handleToggleChat : undefined}
              onCloseChat={handleCloseChat}
              onSendReaction={handleSendReaction}
              onConvertPlayerToBot={handleConvertPlayerToBot}
              onToggleRematchReady={handleToggleRematchReady}
              onlineActions={onlineGameActions}
              onMatchTransition={handleBiscaMatchTransition}
              onRestartMatch={handleRestartMatch}
              onOpenRules={() => setRulesOpen(true)}
              onLeave={handleLeaveGame}
              onOpenMatchReview={handleOpenMatchReviewFromTable}
              onMatchReviewSaved={handleMatchReviewSaved}
              onRegisterBackHandler={handleRegisterTableBackHandler}
            />
          ) : null}
        </Suspense>
      )}

      {rulesOpen && (
        <RulesModal
          isOpen={rulesOpen}
          onClose={() => setRulesOpen(false)}
          initialGameType={activeGameType}
          rules={activeRules}
          playerCount={activeLobbyPlayers.length}
          perpetualIvanNickname={perpetualIvanNickname}
        />
      )}

      {privacyOpen && (
        <PrivacyModal
          isOpen={privacyOpen}
          onClose={() => setPrivacyOpen(false)}
          creator={creatorIdentity}
          onOpenCreatorProfile={(uid) => {
            setPrivacyOpen(false);
            setProfileModalUserId(uid);
          }}
        />
      )}

      <GoogleSignInModal
        isOpen={accountAuth.webSignInModalOpen}
        googleClientId={accountAuth.authConfig?.googleClientId ?? null}
        busy={accountAuth.busy}
        error={accountAuth.error}
        onIdToken={accountAuth.completeGoogleIdTokenLogin}
        onClose={accountAuth.closeWebSignInModal}
      />

      <NicknameOnboardingModal
        isOpen={Boolean(accountAuth.user?.needsNickname)}
        busy={accountAuth.busy}
        onSubmitNickname={accountAuth.saveNickname}
        onLogout={accountAuth.logout}
      />

      {profileModalUserId && (
        <Suspense fallback={null}>
          <AccountProfileModal
            userId={profileModalUserId}
            initialGameType={DEFAULT_GAME_TYPE}
            isSelfFallback={Boolean(accountAuth.user && profileModalUserId === accountAuth.user.id)}
            isInOnlineRoom={isOnline}
            isViewerLoggedIn={accountAuth.isLoggedIn}
            viewerGuestName={
              accountAuth.isLoggedIn
                ? null
                : isOnline
                  ? ((onlineRoom?.lobbyPlayers ?? []).find((p) => p.id === playerUid)?.name ??
                      playerName.trim()) ||
                    null
                  : playerName.trim() || null
            }
            busy={accountAuth.busy}
            onClose={() => setProfileModalUserId(null)}
            onSaveNickname={accountAuth.saveNickname}
            onSaveAvatar={accountAuth.saveAvatar}
            onLogout={accountAuth.logout}
            onDeleteAccount={accountAuth.deleteAccount}
            onFriendsChanged={refreshFriendsList}
          />
        </Suspense>
      )}

      {friendsOpen && accountAuth.isLoggedIn && (
        <Suspense fallback={null}>
          <FriendsModal
            isOpen={friendsOpen}
            onClose={() => setFriendsOpen(false)}
            onSelectPlayer={(uid) => {
              setFriendsOpen(false);
              setProfileModalUserId(uid);
            }}
            onFriendsUpdated={setFriendsData}
          />
        </Suspense>
      )}

      {leaderboardOpen && (
        <Suspense fallback={null}>
          <LeaderboardModal
            isOpen={leaderboardOpen}
            initialGameType={DEFAULT_GAME_TYPE}
            currentUserId={accountAuth.user?.id ?? null}
            isLoggedIn={accountAuth.isLoggedIn}
            onSignIn={() => {
              setLeaderboardOpen(false);
              void accountAuth.startSignIn();
            }}
            onSelectPlayer={(uid) => {
              setLeaderboardOpen(false);
              setProfileModalUserId(uid);
            }}
            onClose={() => setLeaderboardOpen(false)}
          />
        </Suspense>
      )}

      {reviewSession && (
        <Suspense
          fallback={
            <div className="fixed inset-0 z-[70] flex flex-col items-center justify-center gap-3 bg-[#0f0b08] text-[#f5ecd8]">
              <PirateCompassIcon className="w-8 h-8 animate-spin text-[#d4a74a]" />
              <span className="font-display text-sm text-[#e7c97f] tracking-wide">
                Apertura Revisione Partita...
              </span>
            </div>
          }
        >
          <MatchReviewScreen
            initialMode={reviewSession.mode}
            initialMatchId={reviewSession.matchId}
            returnLabel={
              reviewSession.returnTo === 'LOBBY' ? 'Torna in Lobby' : 'Torna alla Home'
            }
            onExit={() => setReviewSession(null)}
            onArchiveChanged={(count) => setSavedReviewsCount(count)}
          />
        </Suspense>
      )}

      <AppUpdateBanner />
      <OfflineIndicator />
    </>
  );
}
