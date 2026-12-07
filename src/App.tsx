import { useCallback, useEffect, useRef, useState } from 'react';
import { BookOpen, Bot, Globe, LogOut, RotateCcw, X } from 'lucide-react';
import { onAuthStateChanged, signInAnonymously, signOut, type User } from 'firebase/auth';
import {
  BOT_CREW_ROSTER,
  buildRandomizedBotRoster,
  pickHomepageShowcaseCards,
  type BotCrewMember,
} from './data/deck';
import {
  convertPlayerToBot,
  createMatch,
  DEFAULT_BISCA_RULES,
  type BiscaMatchState,
  type BiscaRules,
} from './game/biscaEngine';
import { PirateCard, PirateCardBack } from './components/PirateCard';
import { PirateCompassIcon } from './components/PirateCompassIcon';
import { BiscaLobby, type LobbyPlayer } from './components/BiscaLobby';
import { GameTable } from './components/GameTable';
import { RulesModal } from './components/RulesModal';
import { PrivacyModal } from './components/PrivacyModal';
import { OfflineIndicator, PWAInstallButton } from './components/PWAInstallButton';
import { AppUpdateBanner } from './components/AppUpdateBanner';
import { LaunchSplash } from './components/LaunchSplash';
import { auth } from './firebase';
import { soundFx } from './utils/sound';
import {
  shouldPlayHomepageThemeMusic,
  shouldToggleMusicOnKeydown,
} from './utils/handHelpers';
import { extractRoomCodeFromUrl } from './utils/pwaHelpers';
import { installMobileKeyboardAutoScroll } from './utils/mobileKeyboard';
import {
  buildMatchStartNotificationPayload,
  getBrowserNotificationPermission,
  getSavedNotificationsEnabled,
  isPageCurrentlyHidden,
  shouldNotifyMatchStarted,
  showBrowserNotification,
} from './utils/notifications';
import {
  checkOnlineRoomMembership,
  checkQuickRejoinStatus,
  claimHostTakeover,
  createDebouncedNetworkMonitor,
  createOnlineRoom,
  estimateServerClockOffsetMs,
  FIREBASE_QUOTA_EXHAUSTED_MESSAGE,
  firestoreTimestampToMillis,
  GAME_HEARTBEAT_INTERVAL_MS,
  getHostFailoverTimeoutMs,
  getHostTakeoverCandidateRank,
  hostKickOnlinePlayer,
  hostUpdateOnlineRoom,
  isQuotaExceededError,
  isSavedRoomSessionFresh,
  isUserStillRoomMember,
  isValidRoomCode,
  joinOnlineRoom,
  leaveOnlineGame,
  leaveOnlineRoom,
  LOBBY_HEARTBEAT_INTERVAL_MS,
  markRoomMemberOffline,
  mergeEffectiveOfflineUids,
  mergeRoomPresence,
  NETWORK_OFFLINE_DEBOUNCE_MS,
  normalizePlayerNameKey,
  pingRoomPresence,
  RoomActionError,
  sanitizePlayerName,
  sanitizeRoomCode,
  SAVED_ROOM_TTL_MS,
  sendMatchPingFallback,
  sendRoomBotReaction,
  sendRoomReaction,
  submitOnlineMatchTransition,
  subscribeToOnlineRoom,
  subscribeToRoomPresence,
  toggleOnlineRematchReady,
  type NetworkDebounceController,
  type OnlineRoomDoc,
  type QuickRejoinEligibility,
  type RoomPresenceEntry,
} from './services/roomService';
import {
  isRtdbConfigured,
  markRtdbMemberOffline,
  pingRtdbRoomPresence,
  subscribeToRtdbChatMeta,
  subscribeToRtdbRoomPresence,
} from './services/rtdbService';
import { trackUnreadChatMeta } from './utils/liveChat';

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

export default function App() {
  const [screen, setScreen] = useState<ScreenMode>('TITLE');
  const [playerName, setPlayerName] = useState('');
  const [joinMode, setJoinMode] = useState<'create' | 'join'>('create');
  const [joinCode, setJoinCode] = useState('');
  const [roomCode, setRoomCode] = useState(() => generateRoomCode());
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
  const [homepageMusicOn, setHomepageMusicOn] = useState(
    () => soundFx.homepageMusicEnabled && !soundFx.muted
  );

  useEffect(() => installMobileKeyboardAutoScroll(), []);

  // Firebase Auth & Online Room state
  const [authUser, setAuthUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [onlineRoomCode, setOnlineRoomCode] = useState<string | null>(null);
  const [onlineRoom, setOnlineRoom] = useState<OnlineRoomDoc | null>(null);
  const [presenceDocs, setPresenceDocs] = useState<Record<string, RoomPresenceEntry>>({});
  const [rtdbPresenceDocs, setRtdbPresenceDocs] = useState<Record<string, RoomPresenceEntry>>({});
  const [rtdbFallback, setRtdbFallback] = useState(false);
  const [chatOpen, setChatOpen] = useState(false);
  const [chatUnreadCount, setChatUnreadCount] = useState(0);
  const [roomBusy, setRoomBusy] = useState(false);
  const [roomError, setRoomError] = useState<string | null>(null);
  const [serverClockOffsetMs, setServerClockOffsetMs] = useState(0);
  const [playingPingBlocked, setPlayingPingBlocked] = useState(false);
  const [isNetworkOnline, setIsNetworkOnline] = useState<boolean>(true);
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
  const chatOpenRef = useRef(chatOpen);
  chatOpenRef.current = chatOpen;
  const chatLastSeenAtRef = useRef<number>(Date.now());
  const rtdbFallbackRef = useRef(rtdbFallback);
  rtdbFallbackRef.current = rtdbFallback;
  const [optimisticOnlineRules, setOptimisticOnlineRules] = useState<{
    roomCode: string;
    rules: BiscaRules;
    seq: number;
  } | null>(null);
  const optimisticOnlineRulesRef = useRef(optimisticOnlineRules);
  optimisticOnlineRulesRef.current = optimisticOnlineRules;
  const rulesWriteSeqRef = useRef(0);
  const rulesWriteInFlightRef = useRef(0);
  const rulesWriteQueueRef = useRef<Promise<void>>(Promise.resolve());
  const lastMyPingMsRef = useRef<number | null>(null);
  const lastServerSnapshotAtRef = useRef<number>(0);
  const lastWatchdogReconnectAtRef = useRef<number>(0);
  const quotaBackoffUntilRef = useRef<number>(0);
  const [subReconnectNonce, setSubReconnectNonce] = useState(0);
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

  // Listen to Firebase Auth state (never pre-fill suggested names)
  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (user) => {
      setAuthUser(user);
      setAuthReady(true);
    });
    return () => unsub();
  }, []);

  // Verify saved room session live whenever user is on TITLE:
  // "Rientra" only stays active if the room still exists, match isn't GAME_OVER,
  // and user wasn't kicked or replaced by a bot.
  useEffect(() => {
    if (!authReady) return;
    if (!authUser) {
      if (savedSession) {
        clearRoomSession();
        setSavedSession(null);
      }
      setVerifiedRejoin(null);
      return;
    }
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
      void checkQuickRejoinStatus(savedSession.roomCode, authUser.uid).then((res) => {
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
      clearTimeout(expireTimer);
      window.removeEventListener('focus', onFocusOrOnline);
      window.removeEventListener('online', onFocusOrOnline);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [authReady, authUser, screen, savedSession]);

  const ejectFromOnlineRoom = useCallback((message: string) => {
    clearRoomSession();
    setSavedSession(null);
    setVerifiedRejoin(null);
    setOnlineRoom(null);
    setOnlineRoomCode(null);
    setChatOpen(false);
    setChatUnreadCount(0);
    setScreen('TITLE');
    setRoomError(message);
  }, []);

  useEffect(() => {
    setOptimisticOnlineRules(null);
    setPresenceDocs({});
    setRtdbPresenceDocs({});
    setRtdbFallback(false);
    setChatOpen(false);
    setChatUnreadCount(0);
    chatLastSeenAtRef.current = Date.now() + serverClockOffsetMs;
    quotaBackoffUntilRef.current = 0;
  }, [onlineRoomCode]);

  const handleToggleChat = useCallback(() => {
    setChatOpen((prev) => {
      const next = !prev;
      if (next) {
        setChatUnreadCount(0);
        chatLastSeenAtRef.current = Math.max(
          chatLastSeenAtRef.current,
          Date.now() + serverClockOffsetMs
        );
      }
      return next;
    });
  }, [serverClockOffsetMs]);

  // Subscribe to active online Firestore room document
  useEffect(() => {
    if (!authReady || !authUser || !onlineRoomCode) {
      lastMyPingMsRef.current = null;
      lastServerSnapshotAtRef.current = 0;
      return;
    }

    lastMyPingMsRef.current = null;
    lastServerSnapshotAtRef.current = Date.now();
    const unsubRoom = subscribeToOnlineRoom(
      onlineRoomCode,
      (room, meta) => {
        if (
          !isUserStillRoomMember(room, authUser.uid) &&
          (!meta.fromCache || Boolean(room.kickedUids?.includes(authUser.uid)))
        ) {
          ejectFromOnlineRoom('Sei stato rimosso dalla stanza dall’host.');
          return;
        }
        setOnlineRoom(room);
        const pendingRules = optimisticOnlineRulesRef.current;
        if (
          pendingRules &&
          pendingRules.roomCode === room.roomCode &&
          rulesWriteInFlightRef.current === 0 &&
          !meta.hasPendingWrites
        ) {
          const sameRules =
            room.rules.initialLives === pendingRules.rules.initialLives &&
            room.rules.initialCards === pendingRules.rules.initialCards &&
            room.rules.turnTimerSeconds === pendingRules.rules.turnTimerSeconds &&
            room.rules.botDifficulty === pendingRules.rules.botDifficulty &&
            Boolean(room.rules.bonusLifeOnBlindWin) ===
              Boolean(pendingRules.rules.bonusLifeOnBlindWin);
          if (sameRules) {
            setOptimisticOnlineRules(null);
          }
        }
        if (!meta.fromCache) {
          lastServerSnapshotAtRef.current = Date.now();
          networkMonitorRef.current?.handleOnlineSignal();
          setRoomError((prev) =>
            prev?.startsWith('Connessione instabile') ||
            prev?.startsWith('Sincronizzazione momentanea') ||
            prev === FIREBASE_QUOTA_EXHAUSTED_MESSAGE
              ? null
              : prev
          );
        }
        if (!meta.hasPendingWrites && !meta.fromCache) {
          const myPingMs = firestoreTimestampToMillis(room.playerPings?.[authUser.uid]);
          if (myPingMs !== null && myPingMs !== lastMyPingMsRef.current) {
            lastMyPingMsRef.current = myPingMs;
            setServerClockOffsetMs(myPingMs - Date.now());
          } else if (lastMyPingMsRef.current === null) {
            const fallbackOffset = estimateServerClockOffsetMs(room, authUser.uid);
            if (fallbackOffset !== null) {
              setServerClockOffsetMs(fallbackOffset);
            }
          }
        }
        const mySeatName =
          room.lobbyPlayers.find((p) => p.id === authUser.uid)?.name ??
          (playerNameRef.current.trim() || 'Pirata');
        if (mySeatName) {
          setSavedSession(saveRoomSession(room.roomCode, mySeatName));
        }
        if (room.status === 'LOBBY') {
          setScreen('LOBBY');
        } else if (room.status === 'PLAYING' && room.match) {
          setRoomError((prev) => (prev === FIREBASE_QUOTA_EXHAUSTED_MESSAGE ? prev : null));
          setScreen('PLAYING');
        }
      },
      () => {
        ejectFromOnlineRoom('La stanza è stata chiusa dall’host.');
      },
      (err) => {
        if (isQuotaExceededError(err)) {
          quotaBackoffUntilRef.current = Date.now() + 60_000;
          setRoomError(FIREBASE_QUOTA_EXHAUSTED_MESSAGE);
        } else {
          setRoomError('Connessione instabile con la stanza. Riconnessione in corso...');
        }
      }
    );

    return () => {
      unsubRoom();
    };
  }, [authReady, authUser, onlineRoomCode, subReconnectNonce, ejectFromOnlineRoom]);

  // Subscribe to zero-Firestore-quota RTDB presence (with automatic fallback to Firestore presence subcollection)
  useEffect(() => {
    if (!authReady || !authUser || !onlineRoomCode) {
      setPresenceDocs({});
      setRtdbPresenceDocs({});
      return;
    }

    const useRtdb = isRtdbConfigured() && !rtdbFallback;
    if (useRtdb) {
      setPresenceDocs({});
      const unsubRtdb = subscribeToRtdbRoomPresence({
        roomCode: onlineRoomCode,
        uid: authUser.uid,
        onPresence: (docs) => {
          setRtdbPresenceDocs(docs);
          lastServerSnapshotAtRef.current = Date.now();
          networkMonitorRef.current?.handleOnlineSignal();
          setPlayingPingBlocked(false);
          setRoomError((prev) =>
            prev?.startsWith('Connessione instabile') ||
            prev === FIREBASE_QUOTA_EXHAUSTED_MESSAGE
              ? null
              : prev
          );
        },
        onServerOffsetMs: (offset) => {
          setServerClockOffsetMs(offset);
        },
        onFallbackRequired: () => {
          setRtdbFallback(true);
        },
      });
      const unsubChatMeta = subscribeToRtdbChatMeta(onlineRoomCode, (meta) => {
        setChatUnreadCount((prevCount) => {
          const res = trackUnreadChatMeta({
            isOpen: chatOpenRef.current,
            meta,
            currentUserId: authUser.uid,
            lastSeenAtMs: chatLastSeenAtRef.current,
            prevCount,
          });
          chatLastSeenAtRef.current = res.nextLastSeenAtMs;
          return res.nextCount;
        });
      });
      return () => {
        unsubRtdb();
        unsubChatMeta();
      };
    }

    setRtdbPresenceDocs({});
    const unsubPresence = subscribeToRoomPresence(
      onlineRoomCode,
      (docs, meta) => {
        setPresenceDocs(docs);
        if (!meta.fromCache) {
          lastServerSnapshotAtRef.current = Date.now();
          networkMonitorRef.current?.handleOnlineSignal();
          setRoomError((prev) =>
            prev?.startsWith('Connessione instabile') ||
            prev === FIREBASE_QUOTA_EXHAUSTED_MESSAGE
              ? null
              : prev
          );
        }
        if (!meta.hasPendingWrites && !meta.fromCache) {
          const myPresenceMs = firestoreTimestampToMillis(docs[authUser.uid]?.lastPingAt);
          if (myPresenceMs !== null && myPresenceMs !== lastMyPingMsRef.current) {
            lastMyPingMsRef.current = myPresenceMs;
            setServerClockOffsetMs(myPresenceMs - Date.now());
          }
        }
      },
      (err) => {
        if (isQuotaExceededError(err)) {
          quotaBackoffUntilRef.current = Date.now() + 60_000;
          setRoomError(FIREBASE_QUOTA_EXHAUSTED_MESSAGE);
        }
      }
    );

    return () => {
      unsubPresence();
    };
  }, [authReady, authUser, onlineRoomCode, subReconnectNonce, rtdbFallback]);

  // Defensive ejection if onlineRoom state ever loses current user membership
  useEffect(() => {
    if (!onlineRoomCode || !onlineRoom || !authUser) return;
    if (!isUserStillRoomMember(onlineRoom, authUser.uid)) {
      ejectFromOnlineRoom('Sei stato rimosso dalla stanza dall’host.');
    }
  }, [onlineRoomCode, onlineRoom, authUser, ejectFromOnlineRoom]);

  const isOnline = Boolean(onlineRoomCode && onlineRoom && authUser);
  const prevOnlineRoomStatusRef = useRef<{ roomCode: string; status: 'LOBBY' | 'PLAYING' } | null>(null);
  useEffect(() => {
    if (!isOnline || !onlineRoom) {
      prevOnlineRoomStatusRef.current = null;
      return;
    }
    const prev = prevOnlineRoomStatusRef.current;
    prevOnlineRoomStatusRef.current = {
      roomCode: onlineRoom.roomCode,
      status: onlineRoom.status,
    };
    if (
      prev &&
      prev.roomCode === onlineRoom.roomCode &&
      shouldNotifyMatchStarted({
        isOnline: true,
        prevStatus: prev.status,
        nextStatus: onlineRoom.status,
        isPageHidden: isPageCurrentlyHidden(),
        permission: getBrowserNotificationPermission(),
        enabled: getSavedNotificationsEnabled(),
      })
    ) {
      void showBrowserNotification(buildMatchStartNotificationPayload(onlineRoom.roomCode));
    }
  }, [isOnline, onlineRoom]);
  const canStayInOnlineRoom =
    !isOnline || isUserStillRoomMember(onlineRoom, authUser?.uid);
  const isHost = isOnline ? onlineRoom!.hostUid === authUser!.uid : true;
  const activeRules = isOnline
    ? optimisticOnlineRules && optimisticOnlineRules.roomCode === onlineRoom!.roomCode
      ? optimisticOnlineRules.rules
      : { ...DEFAULT_BISCA_RULES, ...(onlineRoom!.rules ?? {}) }
    : rules;
  const activeLobbyPlayers = isOnline ? (onlineRoom!.lobbyPlayers ?? []) : lobbyPlayers;
  const activeMatch = isOnline ? (onlineRoom!.match ?? null) : match;
  const activeRoomCode = isOnline ? onlineRoom!.roomCode : roomCode;
  const activeHumanId = isOnline
    ? authUser!.uid
    : (lobbyPlayers[0]?.id ?? 'human-1');
  const activeHumanName = isOnline
    ? ((onlineRoom!.lobbyPlayers ?? []).find((p) => p.id === authUser!.uid)?.name ??
        (playerName.trim() || 'Pirata'))
    : (lobbyPlayers[0]?.name ?? 'Pirata');

  const mergedPresence = mergeRoomPresence({
    roomPings: onlineRoom?.playerPings,
    hostPingAt: onlineRoom?.hostPingAt,
    hostUid: onlineRoom?.hostUid,
    offlineUids: onlineRoom?.offlineUids,
    roomUpdatedAt: onlineRoom?.updatedAt,
    presenceDocs,
    rtdbPresenceDocs,
  });
  const mergedPresenceRef = useRef(mergedPresence);
  mergedPresenceRef.current = mergedPresence;

  // Presence heartbeat while connected to an online room (routes 3s pings to RTDB when active, Firestore fallback otherwise)
  const onlineStatus = onlineRoom?.status;
  useEffect(() => {
    if (!authReady || !authUser || !onlineRoomCode) {
      setPlayingPingBlocked(false);
      return;
    }
    if (onlineStatus !== 'PLAYING') {
      setPlayingPingBlocked(false);
    }
    const useRtdb = isRtdbConfigured() && !rtdbFallback;
    let lastMatchFallbackPingAt = onlineStatus === 'PLAYING' ? Date.now() : 0;
    let consecutivePingErrors = 0;
    const triggerMatchPingFallback = (force: boolean = false) => {
      if (onlineRoomRef.current?.status !== 'PLAYING') return;
      if (onlineRoomRef.current?.match?.phase === 'GAME_OVER') return;
      const now = Date.now();
      if (!force && now - lastMatchFallbackPingAt < 3_000) return;
      lastMatchFallbackPingAt = now;
      void sendMatchPingFallback(onlineRoomCode, authUser.uid);
    };

    const maybeRecoverStalledSnapshotStream = (maxStaleMs: number = 12_000) => {
      if (typeof navigator !== 'undefined' && !navigator.onLine) return;
      const now = Date.now();
      if (
        lastServerSnapshotAtRef.current > 0 &&
        now - lastServerSnapshotAtRef.current > maxStaleMs &&
        now - lastWatchdogReconnectAtRef.current > 10_000
      ) {
        lastWatchdogReconnectAtRef.current = now;
        setSubReconnectNonce((n) => n + 1);
      }
    };

    const sendPing = (forceClearOffline: boolean = false) => {
      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        networkMonitorRef.current?.handleOfflineSignal();
        return;
      }
      if (!forceClearOffline && Date.now() < quotaBackoffUntilRef.current) {
        return;
      }
      const isMarkedOfflineInRoom = Boolean(
        onlineRoomRef.current?.offlineUids?.includes(authUser.uid)
      );
      const isMarkedOffline = Boolean(mergedPresenceRef.current.offlineUids.includes(authUser.uid));
      const hasMatchOfflineMarker = Boolean(
        onlineRoomRef.current?.match?.awardEvents?.some(
          (ev) => ev.kind === 'offline' && ev.playerId === authUser.uid
        )
      );

      if (useRtdb) {
        void pingRtdbRoomPresence(onlineRoomCode, authUser.uid).then((rtdbRes) => {
          if (rtdbRes === 'fallback' || rtdbRes === 'unavailable') {
            setRtdbFallback(true);
            return;
          }
          if (rtdbRes === 'error') {
            consecutivePingErrors += 1;
            if (
              consecutivePingErrors >= 2 ||
              (typeof navigator !== 'undefined' && !navigator.onLine)
            ) {
              networkMonitorRef.current?.handleOfflineSignal(true);
            }
            return;
          }
          consecutivePingErrors = 0;
          setPlayingPingBlocked(false);
          networkMonitorRef.current?.handleOnlineSignal();
          setRoomError((prev) => (prev === FIREBASE_QUOTA_EXHAUSTED_MESSAGE ? null : prev));
          if (isMarkedOfflineInRoom) {
            void pingRoomPresence(onlineRoomCode, authUser.uid, isHost, true).catch(() => {});
          }
          if (hasMatchOfflineMarker) {
            triggerMatchPingFallback(true);
          }
        });
        return;
      }

      const shouldClearOffline = forceClearOffline || isMarkedOffline;
      void pingRoomPresence(onlineRoomCode, authUser.uid, isHost, shouldClearOffline).then(
        (result) => {
          if (result === 'quota-exceeded') {
            quotaBackoffUntilRef.current = Date.now() + 60_000;
            setRoomError(FIREBASE_QUOTA_EXHAUSTED_MESSAGE);
            return;
          }
          if (result === 'error') {
            consecutivePingErrors += 1;
            if (
              consecutivePingErrors >= 2 ||
              (typeof navigator !== 'undefined' && !navigator.onLine)
            ) {
              networkMonitorRef.current?.handleOfflineSignal(true);
            }
            return;
          }
          consecutivePingErrors = 0;
          quotaBackoffUntilRef.current = 0;
          if (result === 'permission-denied' || result === 'host-only') {
            if (onlineRoomRef.current?.status === 'PLAYING') {
              setPlayingPingBlocked(true);
            }
            if (result === 'host-only') {
              networkMonitorRef.current?.handleOnlineSignal();
            }
            if (result === 'permission-denied') {
              triggerMatchPingFallback(forceClearOffline || hasMatchOfflineMarker);
              void checkOnlineRoomMembership(onlineRoomCode, authUser.uid).then((status) => {
                if (status === 'member') {
                  networkMonitorRef.current?.handleOnlineSignal();
                } else if (status === 'kicked') {
                  ejectFromOnlineRoom('Sei stato rimosso dalla stanza dall’host.');
                } else if (status === 'missing') {
                  ejectFromOnlineRoom('La stanza è stata chiusa dall’host.');
                }
              });
            }
          } else if (result === 'ok') {
            setPlayingPingBlocked(false);
            networkMonitorRef.current?.handleOnlineSignal();
            setRoomError((prev) => (prev === FIREBASE_QUOTA_EXHAUSTED_MESSAGE ? null : prev));
            if (hasMatchOfflineMarker) {
              triggerMatchPingFallback(true);
            }
          }
        }
      );
    };
    sendPing();
    const heartbeatMs =
      onlineStatus === 'LOBBY' ? LOBBY_HEARTBEAT_INTERVAL_MS : GAME_HEARTBEAT_INTERVAL_MS;
    const interval = setInterval(() => {
      sendPing(false);
      maybeRecoverStalledSnapshotStream(12_000);
    }, heartbeatMs);
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        if (typeof navigator === 'undefined' || navigator.onLine) {
          networkMonitorRef.current?.handleOnlineSignal();
        }
        sendPing(true);
        maybeRecoverStalledSnapshotStream(6_000);
      }
    };
    const onResume = () => {
      if (typeof navigator === 'undefined' || navigator.onLine) {
        networkMonitorRef.current?.handleOnlineSignal();
      }
      sendPing(true);
      maybeRecoverStalledSnapshotStream(6_000);
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onResume);
    window.addEventListener('pageshow', onResume);
    window.addEventListener('online', onResume);
    return () => {
      clearInterval(interval);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onResume);
      window.removeEventListener('pageshow', onResume);
      window.removeEventListener('online', onResume);
    };
  }, [authReady, authUser, onlineRoomCode, isHost, onlineStatus, rtdbFallback, ejectFromOnlineRoom]);

  // Keep savedAt timestamp fresh while actively connected & signal offline on page close
  useEffect(() => {
    if (!isOnline || !onlineRoom || !authUser) return;
    const activeCode = onlineRoom.roomCode;
    const activeUid = authUser.uid;
    let lastUnloadOfflineAt = 0;
    const touchSavedSession = () => {
      const currentRoom = onlineRoomRef.current;
      if (!currentRoom) return;
      const mySeatName =
        currentRoom.lobbyPlayers.find((p) => p.id === activeUid)?.name ??
        (playerNameRef.current.trim() || 'Pirata');
      saveRoomSession(currentRoom.roomCode, mySeatName);
    };
    const refreshInterval = setInterval(touchSavedSession, 15_000);
    const onHide = () => {
      if (document.visibilityState === 'hidden') {
        touchSavedSession();
      }
    };
    const onPageShowReset = () => {
      lastUnloadOfflineAt = 0;
    };
    const onPageHide = () => {
      touchSavedSession();
      const now = Date.now();
      if (now - lastUnloadOfflineAt < 2_000) return;
      lastUnloadOfflineAt = now;
      if (typeof navigator === 'undefined' || navigator.onLine) {
        if (isRtdbConfigured() && !rtdbFallbackRef.current) {
          void markRtdbMemberOffline(activeCode, activeUid);
        } else {
          void markRoomMemberOffline(activeCode, activeUid);
        }
      }
    };
    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('beforeunload', onPageHide);
    window.addEventListener('pageshow', onPageShowReset);
    document.addEventListener('visibilitychange', onHide);
    return () => {
      clearInterval(refreshInterval);
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('beforeunload', onPageHide);
      window.removeEventListener('pageshow', onPageShowReset);
      document.removeEventListener('visibilitychange', onHide);
    };
  }, [isOnline, onlineRoom?.roomCode, authUser]);

  // Automatic Host failover (11s in Lobby, 12s in Game, accelerated on RTDB onDisconnect offline)
  const onlineHostUid = onlineRoom?.hostUid;
  const onlineHostPingMs = firestoreTimestampToMillis(mergedPresence.hostPingAt);
  const isHostFlaggedOffline = Boolean(
    onlineHostUid && mergedPresence.offlineUids.includes(onlineHostUid)
  );
  useEffect(() => {
    if (!isOnline || isHost || !onlineRoomCode || !onlineHostUid || !onlineStatus || !authUser) {
      return;
    }
    if (onlineHostPingMs === null) return;

    const uid = authUser.uid;
    let disposed = false;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let takeoverInFlight = false;

    const getThresholdMs = () => {
      const room = onlineRoomRef.current;
      if (!room) return Infinity;
      const serverNowMs = Date.now() + serverClockOffsetMs;
      const baseFailoverMs = getHostFailoverTimeoutMs(room.status);
      const rank = getHostTakeoverCandidateRank({
        memberUids: room.memberUids,
        hostUid: room.hostUid,
        candidateUid: uid,
        playerPings: mergedPresenceRef.current.playerPings,
        serverNowMs,
        status: room.status,
      });
      const staggerMs = room.status === 'LOBBY' ? 1_200 : 2_000;
      const normalThreshold = baseFailoverMs + rank * staggerMs;
      const isHostOffline = mergedPresenceRef.current.offlineUids.includes(room.hostUid);
      if (isHostOffline) {
        return Math.min(normalThreshold, 2_500 + rank * staggerMs);
      }
      return normalThreshold;
    };

    const checkHostTimeout = () => {
      if (disposed || takeoverInFlight) return;
      const room = onlineRoomRef.current;
      if (!room || room.hostUid === uid || !room.memberUids.includes(uid)) return;
      const currentHostPingMs = firestoreTimestampToMillis(mergedPresenceRef.current.hostPingAt);
      if (currentHostPingMs === null) return;

      const serverNowMs = Date.now() + serverClockOffsetMs;
      const isHostOffline = mergedPresenceRef.current.offlineUids.includes(room.hostUid);
      if (isHostOffline || serverNowMs - currentHostPingMs >= getThresholdMs()) {
        takeoverInFlight = true;
        void claimHostTakeover(
          onlineRoomCode,
          uid,
          playerNameRef.current || 'Capitano',
          serverClockOffsetMs
        ).then((succeeded) => {
          takeoverInFlight = false;
          if (!succeeded && !disposed) {
            if (retryTimer) clearTimeout(retryTimer);
            retryTimer = setTimeout(checkHostTimeout, 700);
          }
        });
      }
    };

    checkHostTimeout();
    const initialRemaining = Math.max(
      100,
      getThresholdMs() - (Date.now() + serverClockOffsetMs - onlineHostPingMs) + 40
    );
    const exactTimer = setTimeout(checkHostTimeout, initialRemaining);
    const checkPeriodMs = 3_000;
    const interval = setInterval(checkHostTimeout, checkPeriodMs);
    return () => {
      disposed = true;
      clearTimeout(exactTimer);
      clearInterval(interval);
      if (retryTimer) clearTimeout(retryTimer);
    };
  }, [
    isOnline,
    isHost,
    onlineRoomCode,
    onlineHostUid,
    onlineStatus,
    onlineHostPingMs,
    isHostFlaggedOffline,
    authUser,
    serverClockOffsetMs,
  ]);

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
      const cleanName = sanitizePlayerName(nameOverride ?? playerName, 'Pirata');
      const randomCrew = buildRandomizedBotRoster();
      const crew: LobbyPlayer[] = [
        { id: 'human-1', name: cleanName, isBot: false },
        ...randomCrew.slice(0, 3).map((b, i) => ({
          id: `bot-${i + 1}`,
          name: b.name,
          isBot: true,
        })),
      ];
      setOnlineRoomCode(null);
      setOnlineRoom(null);
      setLobbyPlayers(crew);
      setMatch(
        createMatch(crew, rules, Math.random, {
          randomizeSeating: true,
          randomizeDealer: true,
        })
      );
      setScreen('PLAYING');
    },
    [playerName, rules]
  );

  // Support ?autostart=1, ?room=CODE, and Capacitor Android App Links / deep links
  useEffect(() => {
    const applyDeepLinkUrl = (rawUrl: string) => {
      const code = extractRoomCodeFromUrl(rawUrl);
      if (!code) return;
      const clean = sanitizeRoomCode(code);
      if (!isValidRoomCode(clean)) return;
      setJoinMode('join');
      setJoinCode(clean);
    };

    applyDeepLinkUrl(window.location.href);
    const params = new URLSearchParams(window.location.search);
    if (params.get('autostart') === '1') {
      startQuickMatch('Pirata');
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

  const ensureRoomAuth = async (): Promise<User | null> => {
    if (auth.currentUser) {
      return auth.currentUser;
    }
    try {
      const cred = await signInAnonymously(auth);
      return cred.user;
    } catch {
      setRoomError(
        'Impossibile avviare la sessione anonima online. Verifica che il provider Anonimo sia salvato su Firebase.'
      );
      return null;
    }
  };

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
      const user = await ensureRoomAuth();
      if (!user) return;

      if (joinMode === 'create') {
        const createdCode = await createOnlineRoom(user.uid, trimmedName, rules);
        setSavedSession(saveRoomSession(createdCode, trimmedName));
        setOnlineRoomCode(createdCode);
        setScreen('LOBBY');
      } else {
        const cleanJoin = sanitizeRoomCode(joinCode);
        const joinedRoom = await joinOnlineRoom(cleanJoin, user.uid, trimmedName);
        setSavedSession(saveRoomSession(joinedRoom.roomCode, trimmedName));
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
      const user = await ensureRoomAuth();
      if (!user) return;
      const joinedRoom = await joinOnlineRoom(
        savedSession.roomCode,
        user.uid,
        savedSession.playerName
      );
      setSavedSession(saveRoomSession(joinedRoom.roomCode, savedSession.playerName));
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
      { id: 'human-1', name: trimmedName, isBot: false },
      ...randomizedRoster.slice(0, 3).map((bot, idx) => ({
        id: `bot-${idx + 1}`,
        name: bot.name,
        isBot: true,
      })),
    ]);
    setScreen('LOBBY');
  };

  const handleUpdateRules = async (nextRules: BiscaRules) => {
    const normalizedRules: BiscaRules = {
      ...nextRules,
      bonusLifeOnBlindWin:
        nextRules.initialLives > 1 ? Boolean(nextRules.bonusLifeOnBlindWin) : false,
      ghostViewOnEliminated: Boolean(nextRules.ghostViewOnEliminated),
    };
    if (isOnline && onlineRoomCode) {
      if (!isHost) return;
      const targetRoomCode = onlineRoomCode;
      const seq = ++rulesWriteSeqRef.current;
      rulesWriteInFlightRef.current += 1;
      setRoomError(null);
      setOptimisticOnlineRules({
        roomCode: targetRoomCode,
        rules: normalizedRules,
        seq,
      });

      const writeTask = rulesWriteQueueRef.current
        .catch(() => {})
        .then(async () => {
          try {
            await hostUpdateOnlineRoom(targetRoomCode, { rules: normalizedRules });
          } catch {
            if (rulesWriteSeqRef.current === seq) {
              setOptimisticOnlineRules(null);
              setRoomError('Impossibile aggiornare le opzioni della stanza. Riprova.');
            }
          } finally {
            rulesWriteInFlightRef.current = Math.max(0, rulesWriteInFlightRef.current - 1);
          }
        });
      rulesWriteQueueRef.current = writeTask;
      await writeTask;
      return;
    }
    setRules(normalizedRules);
  };

  const handleAddBot = async () => {
    if (activeLobbyPlayers.length >= 8) return;
    if (isOnline && !isHost) return;
    const preferredOrder = isOnline ? buildRandomizedBotRoster() : botLobbyQueueRef.current;
    const nextBot = pickNextCrewBot(activeLobbyPlayers, preferredOrder);
    const nextPlayers: LobbyPlayer[] = [
      ...activeLobbyPlayers,
      { id: `bot-${Date.now()}-${Math.floor(Math.random() * 1000)}`, name: nextBot.name, isBot: true },
    ];

    if (isOnline && onlineRoomCode) {
      setRoomError(null);
      try {
        await hostUpdateOnlineRoom(onlineRoomCode, { lobbyPlayers: nextPlayers });
      } catch {
        setRoomError('Impossibile aggiungere il bot nella stanza. Riprova.');
      }
      return;
    }
    setLobbyPlayers(nextPlayers);
  };

  const handleRemovePlayer = async (id: string) => {
    if (isOnline) {
      if (!isHost || !onlineRoomCode || !onlineRoom || onlineRoom.status !== 'LOBBY') return;
      if (id === onlineRoom.hostUid) return;
      setRoomError(null);
      try {
        await rulesWriteQueueRef.current.catch(() => {});
        setOptimisticOnlineRules(null);
        await hostKickOnlinePlayer(onlineRoomCode, id);
      } catch {
        setRoomError('Impossibile rimuovere il giocatore dalla stanza. Riprova.');
      }
      return;
    }
    setLobbyPlayers((prev) => {
      const next = prev.filter((p) => p.id !== id);
      if (next.length <= 5 && rules.initialCards === 6) {
        setRules((r) => (r.initialCards === 6 ? { ...r, initialCards: 8 } : r));
      }
      return next;
    });
  };

  // Normalize 6-card lobby rule to 8 if a 6th guest leaves cleanly on their own in an online lobby
  useEffect(() => {
    if (
      !isOnline ||
      !isHost ||
      !onlineRoomCode ||
      !onlineRoom ||
      onlineRoom.status !== 'LOBBY' ||
      optimisticOnlineRules
    ) {
      return;
    }
    if (onlineRoom.lobbyPlayers.length <= 5 && onlineRoom.rules.initialCards === 6) {
      void handleUpdateRules({ ...onlineRoom.rules, initialCards: 8 });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    isOnline,
    isHost,
    onlineRoomCode,
    onlineRoom?.status,
    onlineRoom?.lobbyPlayers.length,
    onlineRoom?.rules.initialCards,
    optimisticOnlineRules,
  ]);

  const handleStartFromLobby = async () => {
    if (activeLobbyPlayers.length < 2 || roomBusy) return;
    if (isOnline) {
      if (!isHost || !onlineRoomCode) return;
      setRoomError(null);
      setRoomBusy(true);
      try {
        await rulesWriteQueueRef.current.catch(() => {});
        const latestRoom = onlineRoomRef.current;
        const latestPlayers = latestRoom?.lobbyPlayers ?? activeLobbyPlayers;
        const pendingRules = optimisticOnlineRulesRef.current;
        const rawResolvedRules =
          pendingRules && pendingRules.roomCode === onlineRoomCode
            ? pendingRules.rules
            : latestRoom?.rules ?? activeRules;
        const resolvedRules: BiscaRules =
          latestPlayers.length <= 2
            ? { ...rawResolvedRules, bonusLifeOnBlindWin: false }
            : rawResolvedRules;
        const freshMatch = createMatch(latestPlayers, resolvedRules, Math.random, {
          randomizeSeating: true,
          randomizeDealer: true,
        });
        await hostUpdateOnlineRoom(onlineRoomCode, {
          status: 'PLAYING',
          match: freshMatch,
        });
      } catch (err) {
        if (
          err instanceof RoomActionError &&
          (err.code === 'QUOTA_EXCEEDED' || err.code === 'PERMISSION_DENIED')
        ) {
          setRoomError(err.message);
        } else {
          setRoomError('Impossibile avviare la partita online. Riprova tra un attimo.');
        }
      } finally {
        setRoomBusy(false);
      }
      return;
    }
    const localResolvedRules: BiscaRules =
      lobbyPlayers.length <= 2
        ? { ...rules, bonusLifeOnBlindWin: false }
        : rules;
    setMatch(
      createMatch(lobbyPlayers, localResolvedRules, Math.random, {
        randomizeSeating: true,
        randomizeDealer: true,
      })
    );
    setScreen('PLAYING');
  };

  const handleMatchTransition = useCallback(
    async (updater: (current: BiscaMatchState) => BiscaMatchState | null): Promise<boolean> => {
      if (isOnline && onlineRoomCode) {
        try {
          await submitOnlineMatchTransition(onlineRoomCode, updater, authUser?.uid);
          networkMonitorRef.current?.handleOnlineSignal();
          setRoomError((prev) =>
            prev?.startsWith('Sincronizzazione momentanea') ||
            prev === FIREBASE_QUOTA_EXHAUSTED_MESSAGE
              ? null
              : prev
          );
          return true;
        } catch (err) {
          if (err instanceof RoomActionError && err.code === 'QUOTA_EXCEEDED') {
            quotaBackoffUntilRef.current = Date.now() + 60_000;
            setRoomError(err.message);
          } else if (err instanceof RoomActionError && err.code === 'PERMISSION_DENIED') {
            setRoomError(err.message);
          } else {
            setRoomError('Sincronizzazione momentanea non riuscita. Riprova tra un attimo.');
          }
          return false;
        }
      }
      setMatch((prev) => {
        if (!prev) return prev;
        return updater(prev) ?? prev;
      });
      return true;
    },
    [isOnline, onlineRoomCode, authUser?.uid]
  );

  const handleSendReaction = useCallback(
    (emoji: string, text: string) => {
      if (!isOnline || !onlineRoomCode || !authUser) return;
      void sendRoomReaction(onlineRoomCode, authUser.uid, emoji, text);
    },
    [isOnline, onlineRoomCode, authUser]
  );

  const handleSendBotReaction = useCallback(
    (botId: string, emoji: string, text: string) => {
      if (!isOnline || !isHost || !onlineRoomCode) return;
      void sendRoomBotReaction(onlineRoomCode, botId, emoji, text);
    },
    [isOnline, isHost, onlineRoomCode]
  );

  const handleConvertPlayerToBot = useCallback(
    (targetPlayerId: string) => {
      if (!isOnline || !isHost || !onlineRoomCode || !authUser) return;
      void submitOnlineMatchTransition(
        onlineRoomCode,
        (current) => convertPlayerToBot(current, targetPlayerId),
        authUser.uid
      ).catch((err) => {
        if (err instanceof RoomActionError && err.code === 'QUOTA_EXCEEDED') {
          quotaBackoffUntilRef.current = Date.now() + 60_000;
          setRoomError(err.message);
        } else if (err instanceof RoomActionError && err.code === 'PERMISSION_DENIED') {
          setRoomError(err.message);
        } else {
          setRoomError('Impossibile affidare il posto al bot in questo momento. Riprova.');
        }
      });
    },
    [isOnline, isHost, onlineRoomCode, authUser]
  );

  const handleToggleRematchReady = useCallback(
    async (ready: boolean) => {
      if (!isOnline || !onlineRoomCode || !authUser) return;
      await toggleOnlineRematchReady(onlineRoomCode, authUser.uid, ready);
    },
    [isOnline, onlineRoomCode, authUser]
  );

  const handleRestartMatch = async () => {
    if (isOnline) {
      if (!isHost || !onlineRoomCode || roomBusy) return;
      setRoomError(null);
      setRoomBusy(true);
      try {
        await rulesWriteQueueRef.current.catch(() => {});
        const latestRoom = onlineRoomRef.current;
        const latestPlayers = latestRoom?.lobbyPlayers ?? activeLobbyPlayers;
        const pendingRules = optimisticOnlineRulesRef.current;
        const rawResolvedRules =
          pendingRules && pendingRules.roomCode === onlineRoomCode
            ? pendingRules.rules
            : latestRoom?.rules ?? activeRules;
        const resolvedRules: BiscaRules =
          latestPlayers.length <= 2
            ? { ...rawResolvedRules, bonusLifeOnBlindWin: false }
            : rawResolvedRules;
        const freshMatch = createMatch(latestPlayers, resolvedRules, Math.random, {
          randomizeSeating: true,
          randomizeDealer: true,
        });
        await hostUpdateOnlineRoom(onlineRoomCode, {
          status: 'PLAYING',
          match: freshMatch,
        });
      } catch (err) {
        if (
          err instanceof RoomActionError &&
          (err.code === 'QUOTA_EXCEEDED' || err.code === 'PERMISSION_DENIED')
        ) {
          setRoomError(err.message);
        } else {
          setRoomError('Impossibile avviare una nuova partita online. Riprova tra un attimo.');
        }
      } finally {
        setRoomBusy(false);
      }
      return;
    }
    const localResolvedRules: BiscaRules =
      lobbyPlayers.length <= 2
        ? { ...rules, bonusLifeOnBlindWin: false }
        : rules;
    setMatch(
      createMatch(lobbyPlayers, localResolvedRules, Math.random, {
        randomizeSeating: true,
        randomizeDealer: true,
      })
    );
  };

  const handleLeaveLobby = () => {
    if (isOnline && onlineRoomCode && authUser) {
      void leaveOnlineRoom(onlineRoomCode, authUser.uid).catch(() => {});
      clearRoomSession();
      setSavedSession(null);
      setVerifiedRejoin(null);
      setOnlineRoomCode(null);
      setOnlineRoom(null);
    }
    setScreen('TITLE');
  };

  const handleLeaveGame = async () => {
    if (isOnline && onlineRoomCode) {
      if (isHost) {
        if (roomBusy) return;
        setRoomError(null);
        setRoomBusy(true);
        try {
          await hostUpdateOnlineRoom(onlineRoomCode, {
            status: 'LOBBY',
            match: null,
            offlineUids: [],
          });
        } catch {
          setRoomError('Impossibile tornare in lobby in questo momento. Riprova tra un attimo.');
        } finally {
          setRoomBusy(false);
        }
      } else {
        const codeToLeave = onlineRoomCode;
        const uidToLeave = authUser?.uid;
        clearRoomSession();
        setSavedSession(null);
        setVerifiedRejoin(null);
        setOnlineRoomCode(null);
        setOnlineRoom(null);
        setScreen('TITLE');
        if (uidToLeave) {
          void leaveOnlineGame(codeToLeave, uidToLeave).catch(() => {});
        }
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
                  <div className="flex items-center justify-between gap-2">
                    <label htmlFor="player-name-input" className="block text-xs font-medium text-[#cbbba0]">
                      Il tuo nome, pirata?
                    </label>
                    {authUser && !authUser.isAnonymous && (
                      <div className="flex items-center gap-2 text-[11px] text-[#9e8d73]">
                        <span className="truncate max-w-[140px]">
                          {authUser.displayName ?? authUser.email}
                        </span>
                        <button
                          type="button"
                          onClick={() => void signOut(auth)}
                          title="Esci dall’account Google"
                          className="inline-flex items-center gap-1 text-[#d4a74a] hover:text-[#f5d078] cursor-pointer"
                        >
                          <LogOut className="w-3 h-3" />
                          Esci
                        </button>
                      </div>
                    )}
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
                    className="w-full rounded-lg bg-[#100b08] border border-white/15 px-3.5 py-2.5 text-base sm:text-sm text-[#fdf8ec] placeholder:text-[#7c6d56] focus:outline-none focus:border-[#d4a74a]"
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
          isLocalNetworkOnline={isNetworkOnline}
          hostUid={onlineRoom?.hostUid}
          hostPingAt={mergedPresence.hostPingAt}
          playerPings={mergedPresence.playerPings}
          offlineUids={mergedPresence.offlineUids}
          playingPingBlocked={false}
          serverClockOffsetMs={serverClockOffsetMs}
          players={activeLobbyPlayers}
          rules={activeRules}
          roomError={roomError}
          startBusy={roomBusy}
          chatOpen={isOnline && chatOpen}
          chatUnreadCount={isOnline ? chatUnreadCount : 0}
          onToggleChat={isOnline ? handleToggleChat : undefined}
          onCloseChat={() => setChatOpen(false)}
          onUpdateRules={(next) => void handleUpdateRules(next)}
          onAddBot={() => void handleAddBot()}
          onRemovePlayer={(id) => void handleRemovePlayer(id)}
          onStartMatch={() => void handleStartFromLobby()}
          onOpenRules={() => setRulesOpen(true)}
          onLeave={handleLeaveLobby}
        />
      )}

      {screen === 'PLAYING' && activeMatch && canStayInOnlineRoom && (
        <GameTable
          match={activeMatch}
          humanId={activeHumanId}
          humanName={activeHumanName}
          roomCode={activeRoomCode}
          isOnline={isOnline}
          isHost={isHost}
          isLocalNetworkOnline={isNetworkOnline}
          hostUid={onlineRoom?.hostUid}
          hostPingAt={mergedPresence.hostPingAt}
          playerPings={mergedPresence.playerPings}
          offlineUids={mergeEffectiveOfflineUids(
            mergedPresence.offlineUids,
            onlineRoom?.match?.awardEvents
          )}
          playingPingBlocked={playingPingBlocked}
          serverClockOffsetMs={serverClockOffsetMs}
          roomError={roomError}
          onDismissRoomError={() => setRoomError(null)}
          reactions={onlineRoom?.reactions}
          botReaction={onlineRoom?.botReaction}
          rematchReadyUids={onlineRoom?.rematchReadyUids}
          chatOpen={isOnline && chatOpen}
          chatUnreadCount={isOnline ? chatUnreadCount : 0}
          onToggleChat={isOnline ? handleToggleChat : undefined}
          onCloseChat={() => setChatOpen(false)}
          onSendReaction={handleSendReaction}
          onSendBotReaction={handleSendBotReaction}
          onConvertPlayerToBot={handleConvertPlayerToBot}
          onToggleRematchReady={handleToggleRematchReady}
          onMatchTransition={handleMatchTransition}
          onRestartMatch={handleRestartMatch}
          onOpenRules={() => setRulesOpen(true)}
          onLeave={handleLeaveGame}
        />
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

      <AppUpdateBanner />
      <OfflineIndicator />
    </>
  );
}
