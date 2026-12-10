import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BookOpen, Bot, Globe, RotateCcw, Smartphone, Trophy, X } from 'lucide-react';
import {
  BOT_CREW_ROSTER,
  buildRandomizedBotRoster,
  pickHomepageShowcaseCards,
  type BotCrewMember,
} from './data/deck';
import {
  createMatch,
  DEFAULT_BISCA_RULES,
  type AceDenariChoice,
  type BiscaMatchState,
  type BiscaRules,
} from './games/bisca/biscaEngine';
import { buildBiscaMatchPlayerStats } from './games/elo';
import type { AbandonVerdict } from './services/accountProtocol';
import { submitOfflineMatchStats } from './services/accountService';
import { useAccountAuth } from './hooks/useAccountAuth';
import { GoogleGIcon, VerifiedAccountBadge } from './components/VerifiedAccountBadge';
import { GoogleSignInModal } from './components/GoogleSignInModal';
import { NicknameOnboardingModal } from './components/NicknameOnboardingModal';
import {
  getSavedLastGameType,
  isPlayableGameType,
  normalizeGameType,
  saveLastGameType,
  type GameType,
} from './games/gameTypes';
import { PirateCard, PirateCardBack } from './components/PirateCard';
import { PirateCompassIcon } from './components/PirateCompassIcon';
import { BiscaLobby, type LobbyPlayer } from './components/BiscaLobby';
import type { OnlineGameActions } from './games/bisca/BiscaTable';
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
import { installAndroidBackButtonHandler } from './utils/androidBackButton';
import {
  buildMatchStartNotificationPayload,
  buildTurnNotificationPayload,
  clearNativeBackgroundRoomAlert,
  getBrowserNotificationPermission,
  getNativeFcmPushToken,
  getSavedNotificationsEnabled,
  installFirstOpenNotificationPrompt,
  isPageCurrentlyHidden,
  NOTIFICATIONS_CHANGED_EVENT,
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
import { trackUnreadChatMeta, trackUnreadChatReaction } from './utils/liveChat';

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
  const [gameType, setGameType] = useState<GameType>(() => getSavedLastGameType());
  const [rules, setRules] = useState<BiscaRules>(DEFAULT_BISCA_RULES);
  const botLobbyQueueRef = useRef<BotCrewMember[]>(buildRandomizedBotRoster());
  const [lobbyPlayers, setLobbyPlayers] = useState<LobbyPlayer[]>(() => [
    { id: 'human-1', name: 'Pirata', isBot: false },
    ...botLobbyQueueRef.current.slice(0, 3).map((bot, idx) => ({
      id: `bot-${idx + 1}`,
      name: bot.name,
      isBot: true,
    })),
  ]);
  const [match, setMatch] = useState<BiscaMatchState | null>(null);
  const [rulesOpen, setRulesOpen] = useState(false);
  const [privacyOpen, setPrivacyOpen] = useState(false);
  const [leaderboardOpen, setLeaderboardOpen] = useState(false);
  const [profileModalUserId, setProfileModalUserId] = useState<string | null>(null);
  const accountAuth = useAccountAuth();
  const prevVerifiedNicknameRef = useRef<string | null>(null);
  const offlineMatchIdRef = useRef<number>(0);
  const reportedOfflineMatchIdRef = useRef<number>(0);
  const [homepageMusicOn, setHomepageMusicOn] = useState(
    () => soundFx.homepageMusicEnabled && !soundFx.muted
  );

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
  const [showcaseCards] = useState(() => pickHomepageShowcaseCards());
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
  const accountOverlayOpenRef = useRef(false);
  accountOverlayOpenRef.current = Boolean(
    accountAuth.webSignInModalOpen ||
      accountAuth.user?.needsNickname ||
      profileModalUserId ||
      leaderboardOpen
  );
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
    rules: BiscaRules;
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
    setScreen('TITLE');
    setRoomError(message);
  }, []);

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

  // Native Android Back button / gesture: ONLY closes open LiveChat (when keyboard is closed) or exits app on clean Homepage
  useEffect(
    () =>
      installAndroidBackButtonHandler({
        getState: () => ({
          screen: screenRef.current,
          chatOpen: Boolean(onlineRoomCodeRef.current) && chatOpenRef.current,
          hasBlockingOverlayOpen:
            rulesOpenRef.current ||
            privacyOpenRef.current ||
            accountOverlayOpenRef.current ||
            (typeof document !== 'undefined' && document.documentElement.dataset.apkDownloading === '1'),
        }),
        onCloseChat: handleCloseChat,
      }),
    [handleCloseChat]
  );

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
            ejectFromOnlineRoom('Sei stato rimosso dalla stanza dall’host.');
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
          if (pendingRules && pendingRules.roomCode === room.roomCode) {
            const sameRules =
              room.rules.initialLives === pendingRules.rules.initialLives &&
              room.rules.initialCards === pendingRules.rules.initialCards &&
              room.rules.turnTimerSeconds === pendingRules.rules.turnTimerSeconds &&
              room.rules.botDifficulty === pendingRules.rules.botDifficulty &&
              Boolean(room.rules.bonusLifeOnBlindWin) ===
                Boolean(pendingRules.rules.bonusLifeOnBlindWin) &&
              Boolean(room.rules.ghostViewOnEliminated) ===
                Boolean(pendingRules.rules.ghostViewOnEliminated);
            if (sameRules) {
              setOptimisticOnlineRules(null);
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
          ? 'Sei stato rimosso 3 volte dalla stanza dall’host e non puoi più rientrare.'
          : 'Sei stato rimosso dalla stanza dall’host.',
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
          (matchState.phase === 'BIDDING' || (matchState.phase === 'PLAYING' && !bidPauseActive)) &&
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

  const canStayInOnlineRoom =
    !isOnline || isUserStillRoomMember(onlineRoom, playerUid);
  const isHost = isOnline ? onlineRoom!.hostUid === playerUid : true;
  const activeRules = isOnline
    ? optimisticOnlineRules && optimisticOnlineRules.roomCode === onlineRoom!.roomCode
      ? optimisticOnlineRules.rules
      : { ...DEFAULT_BISCA_RULES, ...(onlineRoom!.rules ?? {}) }
    : rules;
  const activeLobbyPlayers = isOnline ? (onlineRoom!.lobbyPlayers ?? []) : lobbyPlayers;
  const activeMatch = isOnline ? (onlineRoom!.match ?? null) : match;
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

  // Report completed offline Bisca matches to server stats when logged in (once per match; silent offline)
  useEffect(() => {
    if (isOnline || !match || match.phase !== 'GAME_OVER') return;
    if (!accountAuth.user || accountAuth.user.needsNickname) return;
    const currentMatchId = offlineMatchIdRef.current;
    if (currentMatchId === 0 || reportedOfflineMatchIdRef.current === currentMatchId) return;
    const humanRow = buildBiscaMatchPlayerStats(match).find((row) => row.playerId === activeHumanId);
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
  useEffect(() => {
    soundFx.setHomepageActive(
      shouldPlayHomepageThemeMusic({ screen, matchPhase: activeMatch?.phase })
    );
    setHomepageMusicOn(soundFx.homepageMusicEnabled && !soundFx.muted);
  }, [screen, activeMatch?.phase]);

  useEffect(() => {
    return () => {
      soundFx.setHomepageActive(false);
    };
  }, []);

  const handleToggleHomepageMusic = useCallback(() => {
    if (soundFx.muted) {
      soundFx.setMuted(false);
      if (!soundFx.homepageMusicEnabled) {
        soundFx.toggleHomepageMusic();
      }
    } else {
      soundFx.toggleHomepageMusic();
    }
    setHomepageMusicOn(soundFx.homepageMusicEnabled && !soundFx.muted);
  }, []);

  // Spacebar toggles homepage/lobby music (ignored while typing or during a match)
  useEffect(() => {
    if (screen !== 'TITLE' && screen !== 'LOBBY') return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        !shouldToggleMusicOnKeydown({
          screen,
          key: e.key,
          code: e.code,
          repeat: e.repeat,
          metaKey: e.metaKey,
          ctrlKey: e.ctrlKey,
          altKey: e.altKey,
          targetTagName: target?.tagName,
          isContentEditable: Boolean(target?.isContentEditable),
        })
      ) {
        return;
      }
      e.preventDefault();
      handleToggleHomepageMusic();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [screen, handleToggleHomepageMusic]);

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
            ? { accountUserId: accountAuth.user.id }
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
        createMatch(crew, rules, Math.random, {
          randomizeSeating: true,
          randomizeDealer: true,
          ...(specialRules && specialRules.length > 0
            ? { specialRulesByPlayer: { 'human-1': specialRules } }
            : {}),
        })
      );
      setScreen('PLAYING');
    },
    [playerName, rules, accountAuth.user]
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
        const { roomCode: createdCode, room: createdRoom } = await createOnlineRoom(
          playerUid,
          trimmedName,
          rules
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
    setRoomCode(generateRoomCode());
    const randomizedRoster = buildRandomizedBotRoster();
    botLobbyQueueRef.current = randomizedRoster;
    setLobbyPlayers([
      {
        id: 'human-1',
        name: trimmedName,
        isBot: false,
        ...(accountAuth.user && !accountAuth.user.needsNickname
          ? { accountUserId: accountAuth.user.id }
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

  const activeGameType: GameType = isOnline
    ? normalizeGameType(onlineRoom?.gameType)
    : gameType;

  const handleSelectGameType = (nextGameType: GameType) => {
    if (!isPlayableGameType(nextGameType)) return;
    if (isOnline && onlineRoomCode) {
      if (!isHost) return;
      setRoomError(null);
      const ok = sendOnlineSetGameType(onlineRoomCode, nextGameType);
      if (!ok) {
        setRoomError('Connessione instabile: impossibile cambiare gioco ora.');
        return;
      }
      saveLastGameType(nextGameType);
      return;
    }
    setGameType(nextGameType);
    saveLastGameType(nextGameType);
  };

  const handleUpdateRules = (nextRules: BiscaRules) => {
    const normalizedRules: BiscaRules = {
      ...nextRules,
      bonusLifeOnBlindWin:
        nextRules.initialLives > 1 ? Boolean(nextRules.bonusLifeOnBlindWin) : false,
      ghostViewOnEliminated: Boolean(nextRules.ghostViewOnEliminated),
    };
    if (isOnline && onlineRoomCode) {
      if (!isHost) return;
      setRoomError(null);
      setOptimisticOnlineRules({
        roomCode: onlineRoomCode,
        rules: normalizedRules,
      });
      const ok = sendOnlineUpdateRules(onlineRoomCode, normalizedRules);
      if (!ok) {
        setOptimisticOnlineRules(null);
        setRoomError('Connessione instabile: impossibile aggiornare le opzioni ora.');
      }
      return;
    }
    setRules(normalizedRules);
  };

  const handleAddBot = () => {
    if (activeLobbyPlayers.length >= 8) return;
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
    if (next.length <= 5 && rules.initialCards === 6) {
      setRules((r) => (r.initialCards === 6 ? { ...r, initialCards: 8 } : r));
    }
  };

  const handleStartFromLobby = () => {
    if (activeLobbyPlayers.length < 2 || roomBusy) return;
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
    const localResolvedRules: BiscaRules =
      lobbyPlayers.length <= 2
        ? { ...rules, bonusLifeOnBlindWin: false }
        : rules;
    const localHumanId = lobbyPlayers[0]?.id ?? 'human-1';
    const localSpecialRules = accountAuth.user?.specialRules;
    offlineMatchIdRef.current += 1;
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

  const handleMatchTransition = useCallback(
    (updater: (current: BiscaMatchState) => BiscaMatchState | null): boolean => {
      if (isOnline) {
        return true;
      }
      setMatch((prev) => {
        if (!prev) return prev;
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
    const localResolvedRules: BiscaRules =
      lobbyPlayers.length <= 2
        ? { ...rules, bonusLifeOnBlindWin: false }
        : rules;
    const localHumanId = lobbyPlayers[0]?.id ?? 'human-1';
    const localSpecialRules = accountAuth.user?.specialRules;
    offlineMatchIdRef.current += 1;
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
    setScreen('TITLE');
  };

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
        setScreen('TITLE');
      }
      return;
    }
    setScreen('LOBBY');
  };

  return (
    <>
      <LaunchSplash />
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
              <div className="mobile-brand-container flex-1 min-w-0 pr-1 sm:flex-initial sm:pr-0">
                <span className="mobile-brand-text block font-mono-num uppercase tracking-[0.02em] sm:tracking-[0.2em] leading-tight text-[#d4a74a] whitespace-nowrap">
                  Pirates of the Technopole
                </span>
              </div>
            </div>

            <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
              <button
                type="button"
                onClick={handleToggleHomepageMusic}
                aria-pressed={homepageMusicOn}
                aria-label={homepageMusicOn ? 'Disattiva musica homepage' : 'Attiva musica homepage'}
                title={homepageMusicOn ? 'Tema pirata attivo (clicca per spegnere)' : 'Attiva tema pirata'}
                data-testid="homepage-music-toggle"
                className={`inline-flex items-center justify-center w-8 h-8 sm:w-9 sm:h-9 rounded-lg border transition-colors cursor-pointer shrink-0 ${
                  homepageMusicOn
                    ? 'border-[#d4a74a]/60 bg-[#231910] text-[#f5d078] hover:bg-[#2d2115]'
                    : 'border-white/15 bg-[#18110c]/85 text-[#d6cbb8] hover:text-white hover:bg-white/10'
                }`}
              >
                <svg
                  viewBox="0 0 24 24"
                  className={`w-4 h-4 sm:w-[18px] sm:h-[18px] transition-opacity ${homepageMusicOn ? 'opacity-100' : 'opacity-65'}`}
                  fill="none"
                  aria-hidden="true"
                >
                  {/* Cork stopper */}
                  <rect
                    x="9.5"
                    y="2"
                    width="5"
                    height="3"
                    rx="0.8"
                    fill={homepageMusicOn ? '#c07a38' : '#78716c'}
                    stroke="currentColor"
                    strokeWidth="1.2"
                  />
                  {/* Rum bottle neck & rounded pirate flask body */}
                  <path
                    d="M10 5h4v2.7c0 .6.3 1.1.8 1.5l1.6 1.2c1 .8 1.6 2 1.6 3.3V19a2.5 2.5 0 0 1-2.5 2.5h-7A2.5 2.5 0 0 1 6 19v-5.3c0-1.3.6-2.5 1.6-3.3l1.6-1.2c.5-.4.8-.9.8-1.5V5z"
                    fill={homepageMusicOn ? '#4a2511' : '#1f1814'}
                    stroke="currentColor"
                    strokeWidth="1.5"
                    strokeLinejoin="round"
                  />
                  {/* Bottle rim */}
                  <line x1="9" y1="5.2" x2="15" y2="5.2" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
                  {/* Parchment label */}
                  <rect
                    x="8.2"
                    y="13"
                    width="7.6"
                    height="5.2"
                    rx="0.8"
                    fill={homepageMusicOn ? '#f5d078' : '#a8a29e'}
                    fillOpacity={homepageMusicOn ? '0.92' : '0.45'}
                  />
                  {/* Pirate 'X' rum mark on label */}
                  <path
                    d="M10.6 14.3l2.8 2.6m0-2.6l-2.8 2.6"
                    stroke={homepageMusicOn ? '#3b1d0a' : '#1c1917'}
                    strokeWidth="1.3"
                    strokeLinecap="round"
                  />
                  {/* Mute diagonal slash when turned off */}
                  {!homepageMusicOn && (
                    <>
                      <line x1="4" y1="20" x2="20" y2="4" stroke="#18110c" strokeWidth="3.2" strokeLinecap="round" />
                      <line x1="4" y1="20" x2="20" y2="4" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
                    </>
                  )}
                </svg>
              </button>
              <button
                type="button"
                onClick={() => setRulesOpen(true)}
                className="inline-flex items-center justify-center gap-1 sm:gap-2 h-8 sm:h-9 px-2 sm:px-3.5 rounded-lg border border-white/15 bg-[#18110c]/85 text-[11px] sm:text-xs font-medium text-[#d6cbb8] hover:text-white hover:bg-white/10 transition-colors cursor-pointer whitespace-nowrap shrink-0"
              >
                <BookOpen className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
                Regole
              </button>
              {accountAuth.isLoggedIn && accountAuth.user ? (
                <button
                  type="button"
                  data-testid="homepage-account-btn"
                  onClick={() => setProfileModalUserId(accountAuth.user!.id)}
                  title="Apri il tuo profilo"
                  className="inline-flex items-center justify-center gap-1.5 h-8 sm:h-9 px-2 sm:px-3 rounded-lg border border-[#d4a74a]/55 bg-[#231910] text-[11px] sm:text-xs font-semibold text-[#f5d078] hover:bg-[#2d2115] transition-colors cursor-pointer whitespace-nowrap shrink-0 max-w-[128px] sm:max-w-[176px]"
                >
                  <VerifiedAccountBadge size="xs" />
                  <span className="truncate">{accountAuth.user.nickname ?? 'Profilo'}</span>
                </button>
              ) : accountAuth.authConfig?.enabled !== false ? (
                <button
                  type="button"
                  data-testid="homepage-signin-btn"
                  disabled={accountAuth.busy}
                  onClick={() => void accountAuth.startSignIn()}
                  className="inline-flex items-center justify-center gap-1.5 h-8 sm:h-9 px-2 sm:px-3 rounded-lg border border-[#d4a74a]/45 bg-[#18110c]/90 text-[11px] sm:text-xs font-semibold text-[#fdf8ec] hover:bg-[#241a12] hover:border-[#d4a74a]/80 disabled:opacity-50 transition-colors cursor-pointer whitespace-nowrap shrink-0"
                >
                  <GoogleGIcon className="w-3.5 h-3.5" />
                  <span>{accountAuth.busy ? '...' : 'Accedi'}</span>
                </button>
              ) : null}
            </div>
          </header>

          <main className="relative z-10 flex-1 max-w-6xl w-full mx-auto px-4 py-2 sm:px-6 sm:py-6 flex items-center justify-center">
            <div className="w-full grid grid-cols-1 lg:grid-cols-12 gap-4 sm:gap-6 lg:gap-10 items-center">
              {/* Left column: Title lockup + Entry Controls */}
              <div className="lg:col-span-6 lg:pr-6 space-y-4 sm:space-y-6">
                <div className="space-y-2 sm:space-y-3">
                  <h1 className="font-display text-[2rem] sm:text-5xl font-bold tracking-tight text-[#fdf8ec] leading-[1.08] sm:leading-[1.1] [text-wrap:balance]">
                    BiscaHub: la maledizione del piccione fantasma
                  </h1>
                  <p className="text-sm sm:text-base text-[#cbbba0] max-w-md leading-relaxed">
                    Raduna la ciurma, versa il rum e sfida gli altri corsari tra bluff e vigliaccate.
                    Segui sempre il codice dei pirati: attonnare il serpiente, ad ogni costo.
                  </p>
                </div>

                {/* Quick Rejoin Banner: shown only when the saved room is verified active for this user */}
                {savedSession && verifiedRejoin && (
                  <div
                    data-testid="quick-rejoin-banner"
                    className="rounded-xl bg-[#152018] border border-[#34d399]/35 px-4 py-3 max-w-md flex items-center justify-between gap-3 shadow-lg"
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
                <div className="rounded-xl bg-[#18110c] border border-[#d4a74a]/30 p-5 space-y-4 max-w-md shadow-2xl">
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
                  <div className="flex items-center justify-between gap-2">
                    <label htmlFor="player-name-input" className="block text-xs font-medium text-[#cbbba0]">
                      Il tuo nome, pirata?
                    </label>
                    {accountAuth.user?.nickname && (
                      <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[#f5d078]">
                        <VerifiedAccountBadge size="xs" />
                        Verificato
                      </span>
                    )}
                  </div>
                  <input
                    id="player-name-input"
                    type="text"
                    value={playerName}
                    readOnly={Boolean(accountAuth.user?.nickname)}
                    onChange={(e) => {
                      if (accountAuth.user?.nickname) return;
                      setPlayerName(e.target.value);
                      if (roomError) setRoomError(null);
                    }}
                    placeholder="Inserisci il tuo nome"
                    maxLength={24}
                    className={`w-full rounded-lg bg-[#100b08] border px-3.5 py-2.5 text-base sm:text-sm text-[#fdf8ec] placeholder:text-[#7c6d56] focus:outline-none ${
                      accountAuth.user?.nickname
                        ? 'border-[#d4a74a]/45 text-[#f5d078] font-medium cursor-default'
                        : 'border-white/15 focus:border-[#d4a74a]'
                    }`}
                  />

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
                </div>
              </div>

              {/* Right column: Interactive Centerpiece Showcase of the New Deck */}
              <div className="lg:col-span-6 flex flex-col items-center justify-center">
                {/* Mobile compact fan so all 4 cards remain completely visible inside narrow viewports */}
                <div className="relative flex sm:hidden items-center justify-center py-1">
                  {showcaseCards.map((item, idx) => {
                    const fanClasses = [
                      '-rotate-12 -mr-6 transition-transform duration-200 hover:-translate-y-2',
                      '-rotate-3 -mr-6 z-10 transition-transform duration-200 hover:-translate-y-3',
                      'rotate-6 -mr-6 z-20 transition-transform duration-200 hover:-translate-y-3',
                      'rotate-12 z-30 transition-transform duration-200 hover:-translate-y-3',
                    ];
                    return (
                      <div key={item.key} className={fanClasses[idx]}>
                        {item.kind === 'back' ? (
                          <PirateCardBack size="md" />
                        ) : (
                          <PirateCard suit={item.suit} rank={item.rank} size="md" />
                        )}
                      </div>
                    );
                  })}
                </div>

                {/* Desktop / Tablet original XL fan */}
                <div className="relative hidden sm:flex items-center justify-center py-8">
                  {showcaseCards.map((item, idx) => {
                    const fanClasses = [
                      '-rotate-12 -mr-4 transition-transform duration-200 hover:-translate-y-2',
                      '-rotate-3 -mr-5 z-10 transition-transform duration-200 hover:-translate-y-3',
                      'rotate-6 -mr-5 z-20 transition-transform duration-200 hover:-translate-y-3',
                      'rotate-12 z-30 transition-transform duration-200 hover:-translate-y-3',
                    ];
                    return (
                      <div key={item.key} className={fanClasses[idx]}>
                        {item.kind === 'back' ? (
                          <PirateCardBack size="xl" />
                        ) : (
                          <PirateCard suit={item.suit} rank={item.rank} size="xl" />
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          </main>

          <footer className="relative z-10 px-4 sm:px-6 py-2.5 flex flex-wrap items-center justify-center gap-x-2.5 gap-y-1 text-center">
            <button
              type="button"
              onClick={() => setPrivacyOpen(true)}
              className="text-xs text-[#d4a74a] hover:text-[#f5d078] underline underline-offset-4 decoration-[#d4a74a]/45 hover:decoration-[#f5d078]/80 transition-colors cursor-pointer"
            >
              Informativa Privacy
            </button>
            <PWAInstallButton />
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
          onOpenPlayerProfile={(accountId) => setProfileModalUserId(accountId)}
          serverClockOffsetMs={serverClockOffsetMs}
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
          onLeave={handleLeaveLobby}
        />
      )}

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
            verifiedAccountsByUid={activeVerifiedAccountsByUid}
            onOpenPlayerProfile={(accountId) => setProfileModalUserId(accountId)}
            serverClockOffsetMs={serverClockOffsetMs}
            turnStartedAt={onlineRoom?.turnStartedAt ?? null}
            turnDeadlineAt={onlineRoom?.turnDeadlineAt ?? null}
            bidPauseUntil={onlineRoom?.bidPauseUntil ?? null}
            lastNudgeAt={onlineRoom?.lastNudgeAt ?? null}
            reactionCountsThisRound={onlineRoom?.reactionCountsThisRound}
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
            onMatchTransition={handleMatchTransition}
            onRestartMatch={handleRestartMatch}
            onOpenRules={() => setRulesOpen(true)}
            onLeave={handleLeaveGame}
          />
        </Suspense>
      )}

      {rulesOpen && (
        <RulesModal
          isOpen={rulesOpen}
          onClose={() => setRulesOpen(false)}
          rules={activeRules}
          playerCount={activeLobbyPlayers.length}
        />
      )}

      {privacyOpen && (
        <PrivacyModal isOpen={privacyOpen} onClose={() => setPrivacyOpen(false)} />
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

      {/* Temporary minimal holders for Tappa 6 Profile & Leaderboard modals */}
      {profileModalUserId && (
        <div
          className="fixed inset-0 z-[65] flex items-center justify-center bg-black/75 p-4"
          role="dialog"
          aria-modal="true"
          onClick={(e) => {
            if (e.target === e.currentTarget) setProfileModalUserId(null);
          }}
        >
          <div className="w-full max-w-sm rounded-xl bg-[#19120d] border border-[#d4a74a]/45 p-5 text-[#f5ecd8] space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-lg font-bold text-[#fdf8ec]">
                Profilo Giocatore
              </h2>
              <button
                type="button"
                onClick={() => setProfileModalUserId(null)}
                aria-label="Chiudi profilo"
                className="p-1.5 rounded-lg text-[#cbbba0] hover:text-white hover:bg-white/10 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-[#cbbba0]">
              Schermata profilo completa in arrivo nella prossima tappa (Tappa 6).
            </p>
            {accountAuth.user && profileModalUserId === accountAuth.user.id && (
              <button
                type="button"
                disabled={accountAuth.busy}
                onClick={() => {
                  void accountAuth.logout().then(() => setProfileModalUserId(null));
                }}
                className="w-full py-2 rounded-lg border border-[#f87171]/45 text-xs font-semibold text-[#fca5a5] hover:bg-[#2a1212] cursor-pointer"
              >
                Esci dall’account
              </button>
            )}
          </div>
        </div>
      )}

      {leaderboardOpen && (
        <div
          className="fixed inset-0 z-[65] flex items-center justify-center bg-black/75 p-4"
          role="dialog"
          aria-modal="true"
          onClick={(e) => {
            if (e.target === e.currentTarget) setLeaderboardOpen(false);
          }}
        >
          <div className="w-full max-w-sm rounded-xl bg-[#19120d] border border-[#d4a74a]/45 p-5 text-[#f5ecd8] space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-lg font-bold text-[#fdf8ec]">
                Classifica Globale
              </h2>
              <button
                type="button"
                onClick={() => setLeaderboardOpen(false)}
                aria-label="Chiudi classifica"
                className="p-1.5 rounded-lg text-[#cbbba0] hover:text-white hover:bg-white/10 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-[#cbbba0]">
              Classifica completa in arrivo nella prossima tappa (Tappa 6).
            </p>
          </div>
        </div>
      )}

      <AppUpdateBanner />
      <OfflineIndicator />
    </>
  );
}
