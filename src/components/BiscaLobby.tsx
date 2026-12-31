import React, { useEffect, useRef, useState } from 'react';
import { AtSign, Bell, BellOff, BookOpen, Check, Copy, Info, LogOut, MessageSquare, Play, Send, Share2, Sparkles, Trash2, Trophy, UserPlus, Users, X } from 'lucide-react';
import {
  DEFAULT_BISCA_RULES,
  getEffectiveInitialCards,
  getLobbyCardOptions,
  getMaxCardsForCrew,
  type BiscaRules,
  type BotDifficulty,
} from '../games/bisca/biscaEngine';
import {
  DEFAULT_TRESSETTE_RULES,
  getTressetteDeckPlan,
  getTressetteLeggeIvanReviveScore,
  TRESSETTE_TARGET_SCORE_OPTIONS,
  type TressetteRules,
} from '../games/tressette/tressetteEngine';
import {
  BRISCOLA_TARGET_SCORE_OPTIONS,
  DEFAULT_BRISCOLA_RULES,
  type BriscolaRules,
} from '../games/briscola/briscolaEngine';
import { getBotLobbyRoleLabel } from '../games/bisca/botPersonalities';

import { resolveOnlinePlayerStatus } from '../services/roomService';
import { useNotificationControl } from '../hooks/useNotificationControl';
import { buildRoomInviteShareData } from '../utils/pwaHelpers';
import { shouldShowRoomLiveChat } from '../utils/liveChat';
import { evaluateLobbyRankedStatus } from '../utils/lobbyRankedStatus';
import {
  DEFAULT_GAME_TYPE,
  GAME_CATALOG,
  type GameType,
} from '../games/gameTypes';
import { LobbyGameSelector } from './LobbyGameSelector';
import { RoomLiveChat } from './RoomLiveChat';
import { PlayerIdentityBadge } from './VerifiedAccountBadge';
import { PlayerAvatar } from './PlayerAvatar';
import { OnlineStatusDot } from './table/SeatStatusBadges';
import type { PirateTitleCode } from '../games/elo';
import { getBotDifficultyElo, type AvatarId, type FriendEntry } from '../services/accountProtocol';
import { AccountApiError, inviteFriendToRoom } from '../services/accountService';

import {
  isBiscaRules,
  isBriscolaRules,
  isTressetteRules,
  type LobbyPlayer,
  type RealtimeGameRules,
} from '../services/realtimeProtocol';
export type { LobbyPlayer } from '../services/realtimeProtocol';

interface BiscaLobbyProps {
  roomCode: string;
  isOnline: boolean;
  isHost: boolean;
  currentUserId?: string;
  currentPlayerName?: string;
  isLocalNetworkOnline?: boolean;
  hostUid?: string;
  offlineUids?: readonly string[];
  verifiedAccountsByUid?: Record<string, string>;
  creatorUids?: readonly string[];
  playerTitlesByUid?: Record<string, PirateTitleCode>;
  playerAvatarsByUid?: Record<string, AvatarId>;
  onOpenPlayerProfile?: (accountUserId: string) => void;
  players: LobbyPlayer[];
  gameType?: GameType;
  rules: RealtimeGameRules;
  roomError?: string | null;
  startBusy?: boolean;
  chatOpen?: boolean;
  chatUnreadCount?: number;
  chatUnreadMentioned?: boolean;
  chatOpenUnreadCount?: number;
  onConsumeChatOpenUnread?: () => void;
  onToggleChat?: () => void;
  onCloseChat?: () => void;
  onSelectGameType?: (next: GameType) => void;
  onUpdateRules: (next: RealtimeGameRules) => void;
  onAddBot: () => void;
  onRemovePlayer: (id: string) => void;
  onStartMatch: () => void;
  onOpenRules: () => void;
  onLeave: () => void;
  savedReviewsCount?: number;
  onOpenMatchReviews?: () => void;
  isViewerLoggedIn?: boolean;
  friendsList?: readonly FriendEntry[];
  onRefreshFriends?: () => void;
  onInviteFriendsOpenChange?: (open: boolean) => void;
  inviteFriendsCloseSignal?: number;
}

const TIMER_OPTIONS: { value: number; label: string }[] = [
  { value: 15, label: '15s' },
  { value: 20, label: '20s' },
  { value: 30, label: '30s' },
  { value: 0, label: 'Illimitato' },
];

const DIFFICULTY_OPTIONS: { value: BotDifficulty; label: string }[] = [
  { value: 'principiante', label: 'Principiante' },
  { value: 'intermedio', label: 'Intermedio' },
  { value: 'difficile', label: 'Avanzato' },
  { value: 'maestro', label: 'Maestro' },
];

export const BiscaLobby: React.FC<BiscaLobbyProps> = ({
  roomCode,
  isOnline,
  isHost,
  currentUserId,
  currentPlayerName,
  isLocalNetworkOnline = true,
  hostUid,
  offlineUids,
  verifiedAccountsByUid,
  creatorUids,
  playerTitlesByUid,
  playerAvatarsByUid,
  onOpenPlayerProfile,
  players,
  gameType = DEFAULT_GAME_TYPE,
  rules,
  roomError,
  startBusy = false,
  chatOpen = false,
  chatUnreadCount = 0,
  chatUnreadMentioned = false,
  chatOpenUnreadCount = 0,
  onConsumeChatOpenUnread,
  onToggleChat,
  onCloseChat,
  onSelectGameType,
  onUpdateRules,
  onAddBot,
  onRemovePlayer,
  onStartMatch,
  onOpenRules,
  onLeave,
  savedReviewsCount = 0,
  onOpenMatchReviews,
  isViewerLoggedIn = false,
  friendsList = [],
  onRefreshFriends,
  onInviteFriendsOpenChange,
  inviteFriendsCloseSignal = 0,
}) => {
  const [inviteFeedback, setInviteFeedback] = useState<'code' | 'shared' | 'link' | null>(null);
  const [inviteFriendsOpen, setInviteFriendsOpen] = useState(false);
  const [inviteBusyUid, setInviteBusyUid] = useState<string | null>(null);
  const [inviteError, setInviteError] = useState<string | null>(null);
  const [invitedFriendState, setInvitedFriendState] = useState<
    Record<string, 'sent' | 'no_push' | 'cooldown'>
  >({});
  const prevInviteCloseSignalRef = useRef(inviteFriendsCloseSignal);
  const feedbackTimerRef = useRef<number | null>(null);
  const [glowingCreatorIds, setGlowingCreatorIds] = useState<string[]>([]);
  const seenCreatorIdsRef = useRef<Set<string>>(new Set());
  const glowTimersRef = useRef<Map<string, number>>(new Map());
  const canEdit = !isOnline || isHost;
  const hasBots = players.some((p) => p.isBot);
  const canEditBotDifficulty = canEdit && hasBots;
  const notif = useNotificationControl();

  const creatorUidSet = React.useMemo(() => new Set(creatorUids ?? []), [creatorUids]);

  useEffect(() => {
    const activeCreatorIds = players
      .filter((p) => !p.isBot && (p.isCreator || creatorUidSet.has(p.id)))
      .map((p) => p.id);
    const activeSet = new Set(activeCreatorIds);

    // Allow re-triggering if the Creator leaves and rejoins later
    for (const prevId of Array.from(seenCreatorIdsRef.current)) {
      if (!activeSet.has(prevId)) {
        seenCreatorIdsRef.current.delete(prevId);
      }
    }

    const newlyEntered = activeCreatorIds.filter((id) => !seenCreatorIdsRef.current.has(id));
    if (newlyEntered.length === 0) return;

    for (const id of newlyEntered) {
      seenCreatorIdsRef.current.add(id);
      const existingTimer = glowTimersRef.current.get(id);
      if (existingTimer !== undefined) {
        window.clearTimeout(existingTimer);
      }
      const timer = window.setTimeout(() => {
        glowTimersRef.current.delete(id);
        setGlowingCreatorIds((prev) => prev.filter((item) => item !== id));
      }, 1950);
      glowTimersRef.current.set(id, timer);
    }
    setGlowingCreatorIds((prev) => Array.from(new Set([...prev, ...newlyEntered])));
  }, [players, creatorUidSet]);

  useEffect(() => {
    return () => {
      if (feedbackTimerRef.current !== null) {
        window.clearTimeout(feedbackTimerRef.current);
      }
      for (const timer of glowTimersRef.current.values()) {
        window.clearTimeout(timer);
      }
      glowTimersRef.current.clear();
    };
  }, []);

  const showInviteFeedback = (type: 'code' | 'shared' | 'link') => {
    if (feedbackTimerRef.current !== null) {
      window.clearTimeout(feedbackTimerRef.current);
    }
    setInviteFeedback(type);
    feedbackTimerRef.current = window.setTimeout(() => {
      feedbackTimerRef.current = null;
      setInviteFeedback(null);
    }, 1800);
  };

  useEffect(() => {
    onInviteFriendsOpenChange?.(inviteFriendsOpen);
  }, [inviteFriendsOpen, onInviteFriendsOpenChange]);

  useEffect(() => {
    if (inviteFriendsCloseSignal !== prevInviteCloseSignalRef.current) {
      prevInviteCloseSignalRef.current = inviteFriendsCloseSignal;
      if (inviteFriendsOpen) {
        setInviteFriendsOpen(false);
      }
    }
  }, [inviteFriendsCloseSignal, inviteFriendsOpen]);

  useEffect(() => {
    if (!inviteFriendsOpen) {
      setInviteError(null);
      return;
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setInviteFriendsOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [inviteFriendsOpen]);

  const gameMeta = GAME_CATALOG[gameType] ?? GAME_CATALOG[DEFAULT_GAME_TYPE];
  const isTressette = gameType === 'tressette_perdere';
  const isBriscola = gameType === 'briscola_chiamata';
  const biscaRules: BiscaRules = isBiscaRules(rules) ? rules : DEFAULT_BISCA_RULES;
  const tressetteRules: TressetteRules = isTressetteRules(rules)
    ? rules
    : DEFAULT_TRESSETTE_RULES;
  const briscolaRules: BriscolaRules = isBriscolaRules(rules)
    ? rules
    : DEFAULT_BRISCOLA_RULES;
  const sharedRules = isTressette ? tressetteRules : isBriscola ? briscolaRules : biscaRules;
  const canStart = players.length >= gameMeta.minPlayers && players.length <= gameMeta.maxPlayers;
  const maxForCrew = getMaxCardsForCrew(players.length);
  const cardOptions = getLobbyCardOptions(players.length);
  const effectiveStart = getEffectiveInitialCards(biscaRules.initialCards, players.length);
  const tressetteDeckPlan =
    isTressette && players.length >= gameMeta.minPlayers && players.length <= gameMeta.maxPlayers
      ? getTressetteDeckPlan(players.length)
      : null;
  const rankedStatus = React.useMemo(
    () =>
      evaluateLobbyRankedStatus({
        isOnline,
        gameType,
        players,
        verifiedAccountsByUid,
        botDifficulty: sharedRules.botDifficulty,
        currentUserId,
      }),
    [isOnline, gameType, players, verifiedAccountsByUid, sharedRules.botDifficulty, currentUserId]
  );

  const copyCode = () => {
    navigator.clipboard?.writeText(roomCode).catch(() => {});
    showInviteFeedback('code');
  };

  const shareInviteLink = async () => {
    const shareData = buildRoomInviteShareData(window.location.origin, roomCode);

    // 1. Native Android APK share chooser (WhatsApp, Telegram, ecc.)
    try {
      const cap = (
        window as unknown as {
          Capacitor?: {
            isNativePlatform?: () => boolean;
            Plugins?: {
              BiscaUpdater?: {
                shareText?: (opts: { title: string; text: string; url: string }) => Promise<{ shared?: boolean }>;
              };
            };
          };
        }
      ).Capacitor;
      if (cap?.isNativePlatform?.() && cap.Plugins?.BiscaUpdater?.shareText) {
        await cap.Plugins.BiscaUpdater.shareText(shareData);
        showInviteFeedback('shared');
        return;
      }
    } catch {
      // Fall through to Web Share API / clipboard fallback
    }

    // 2. Web Share API (PWA, iOS Safari, Android Chrome)
    if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
      try {
        await navigator.share(shareData);
        showInviteFeedback('shared');
        return;
      } catch (err: unknown) {
        if ((err as { name?: string } | null)?.name === 'AbortError') {
          return;
        }
      }
    }

    // 3. Desktop fallback: copy clean invite link to clipboard
    navigator.clipboard?.writeText(shareData.url).catch(() => {});
    showInviteFeedback('link');
  };

  return (
    <div className="min-h-[100dvh] flex flex-col bg-[#0f0b08] text-[#f5ecd8]">
      {/* Compact Game Shell Header */}
      <header className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 sm:gap-4 px-3 sm:px-6 py-2.5 sm:py-3.5 border-b border-white/10 bg-[#140e0a]">
        <div className="flex items-center gap-1.5 sm:gap-2.5 min-w-0 w-full sm:w-auto sm:flex-1">
          <div className="flex items-center gap-1.5 sm:gap-2.5 shrink-0">
            <img
              src="/favicon.png"
              alt=""
              className="w-5 h-5 sm:w-6 sm:h-6 rounded-full shrink-0"
            />
            <span className="font-display text-base sm:text-lg font-bold text-[#fdf8ec] whitespace-nowrap">
              BiscaHub
            </span>
          </div>
          <span className="text-[#a6957a] shrink-0" aria-hidden="true">·</span>
          <div className="lobby-subtitle-container flex-1 min-w-0">
            <span className="lobby-subtitle-text block text-[#cbbba0] leading-tight whitespace-nowrap">
              Sala d’attesa, bevi rum per ingannare il tempo
            </span>
          </div>
        </div>
        <div className="lobby-actions-container w-full sm:w-auto sm:shrink-0">
          <div className="lobby-actions-row flex items-center justify-end w-full sm:w-auto">
            {shouldShowRoomLiveChat(isOnline) && onToggleChat && (
              <button
                type="button"
                onClick={onToggleChat}
                data-testid="lobby-live-chat-toggle"
                aria-pressed={chatOpen}
                aria-label={
                  chatOpen
                    ? 'Chiudi Live Chat'
                    : chatUnreadCount > 0
                      ? chatUnreadMentioned
                        ? `Apri Live Chat (${chatUnreadCount} nuovi messaggi, hai menzioni o risposte)`
                        : `Apri Live Chat (${chatUnreadCount} nuovi messaggi)`
                      : 'Apri Live Chat'
                }
                className={`lobby-action-btn relative inline-flex items-center rounded-lg border font-medium transition-all cursor-pointer whitespace-nowrap ${
                  chatOpen
                    ? 'border-[#d4a74a]/70 bg-[#231910] text-[#f5d078]'
                    : chatUnreadCount > 0
                      ? 'border-[#f5c451] bg-gradient-to-r from-[#452a0c] via-[#5c3911] to-[#452a0c] text-[#fef08a] shadow-[0_0_16px_rgba(245,196,81,0.45)] animate-chat-unread'
                      : 'border-white/15 text-[#d6cbb8] hover:text-white hover:bg-white/5'
                }`}
              >
                <MessageSquare className="lobby-action-icon" />
                <span>Chat</span>
                {!chatOpen && chatUnreadCount > 0 && (
                  <span className="absolute -top-2 -right-1.5 sm:static inline-flex items-center gap-0.5 shrink-0 pointer-events-none">
                    {chatUnreadMentioned && (
                      <span
                        data-testid="lobby-live-chat-mention"
                        aria-label="Menzione o risposta a un tuo messaggio"
                        className="inline-flex items-center justify-center w-[14px] h-[14px] sm:w-[16px] sm:h-[16px] rounded-full bg-[#fbbf24] text-[#140e09] shadow ring-1 ring-[#fef3c7]/60"
                      >
                        <AtSign
                          className="w-[10px] h-[10px] sm:w-[11px] sm:h-[11px] block"
                          strokeWidth={2.75}
                          aria-hidden="true"
                        />
                      </span>
                    )}
                    <span
                      data-testid="lobby-live-chat-unread"
                      className="inline-flex items-center justify-center min-w-[14px] h-[14px] sm:min-w-[16px] sm:h-[16px] px-1 rounded-full bg-[#fbbf24] text-[#140e09] text-[9px] sm:text-[10px] font-bold font-mono-num shadow ring-1 ring-[#fef3c7]/60"
                    >
                      {chatUnreadCount}
                    </span>
                  </span>
                )}
              </button>
            )}
            {isOnline && notif.supported && (
              <button
                type="button"
                data-testid="lobby-notifications-toggle"
                onClick={() => void notif.toggleNotifications()}
                aria-pressed={notif.isActive}
                aria-label={
                  notif.permission === 'denied'
                    ? 'Notifiche bloccate dal browser'
                    : notif.isActive
                      ? 'Disattiva notifiche partita e turno'
                      : 'Attiva notifiche partita e turno'
                }
                title={
                  notif.permission === 'denied'
                    ? 'Notifiche bloccate nelle impostazioni del browser'
                    : notif.isActive
                      ? 'Notifiche attive quando cambi scheda o app'
                      : 'Ricevi una notifica quando inizia la partita o tocca a te'
                }
                className={`lobby-action-btn inline-flex items-center rounded-lg border font-medium transition-colors cursor-pointer whitespace-nowrap ${
                  notif.isActive
                    ? 'border-[#d4a74a]/60 bg-[#231910] text-[#f5d078]'
                    : notif.permission === 'denied'
                      ? 'border-white/10 text-[#7e725f]'
                      : 'border-white/15 text-[#d6cbb8] hover:text-white hover:bg-white/5'
                }`}
              >
                {notif.isActive ? (
                  <Bell className="lobby-action-icon" />
                ) : (
                  <BellOff className="lobby-action-icon" />
                )}
                {notif.isNativeApp ? (
                  <span>Avvisi</span>
                ) : (
                  <>
                    <span className="sm:hidden">Avvisi</span>
                    <span className="hidden sm:inline">Notifiche</span>
                  </>
                )}
              </button>
            )}
            {!isOnline && onOpenMatchReviews && savedReviewsCount > 0 && (
              <button
                type="button"
                data-testid="lobby-match-reviews-btn"
                onClick={onOpenMatchReviews}
                className="lobby-action-btn inline-flex items-center rounded-lg border border-[#d4a74a]/40 bg-[#1c140e] font-medium text-[#f5d078] hover:bg-[#2a1d13] transition-colors cursor-pointer whitespace-nowrap"
              >
                <Sparkles className="lobby-action-icon shrink-0" />
                <span>Revisioni</span>
                <span className="ml-0.5 font-mono-num text-[10px] text-[#e7c97f]/85">
                  ({savedReviewsCount})
                </span>
              </button>
            )}
            <button
              type="button"
              onClick={onOpenRules}
              className="lobby-action-btn inline-flex items-center rounded-lg border border-white/15 font-medium text-[#d6cbb8] hover:text-white hover:bg-white/5 transition-colors cursor-pointer whitespace-nowrap"
            >
              <BookOpen className="lobby-action-icon" />
              <span>Regole</span>
            </button>
            <button
              type="button"
              onClick={onLeave}
              className="lobby-action-btn inline-flex items-center rounded-lg border border-white/15 font-medium text-[#d6cbb8] hover:text-white hover:bg-white/5 transition-colors cursor-pointer whitespace-nowrap"
            >
              <LogOut className="lobby-action-icon" />
              <span>Esci</span>
            </button>
          </div>
        </div>
      </header>

      <main className="flex-1 max-w-6xl w-full mx-auto px-4 sm:px-6 py-6 sm:py-8 grid grid-cols-1 lg:grid-cols-12 gap-5 sm:gap-6 items-start">
        {/* Left: Crew at the Table */}
        <section className="lg:col-span-6 min-w-0 rounded-xl bg-[#18110c] border border-[#d4a74a]/25 p-4 sm:p-6 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h1 className="font-display text-2xl font-bold text-[#fdf8ec]">
                Selezione della Ciurma
              </h1>
              <p className="text-xs text-[#b4a489] mt-0.5 font-mono-num">
                {players.length} / {gameMeta.maxPlayers} posti ·{' '}
                {gameMeta.minPlayers === gameMeta.maxPlayers
                  ? `esattamente ${gameMeta.minPlayers} per salpare`
                  : `minimo ${gameMeta.minPlayers} per salpare`}
              </p>
            </div>
            {canEdit && (
              <button
                type="button"
                onClick={onAddBot}
                disabled={players.length >= gameMeta.maxPlayers}
                className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg border border-[#d4a74a]/45 text-xs font-semibold text-[#f5d078] hover:bg-[#d4a74a]/15 disabled:opacity-40 transition-colors cursor-pointer whitespace-nowrap"
              >
                <UserPlus className="w-4 h-4" />
                Aggiungi Pirata Bot
              </button>
            )}
          </div>

          <div className="space-y-2.5">
            {players.map((p, idx) => {
              const isSeatHost = isOnline ? p.id === hostUid : idx === 0;
              const isSeatOnline = resolveOnlinePlayerStatus({
                isOnline,
                isBot: p.isBot,
                playerId: p.id,
                offlineUids,
                isLocalPlayerOffline:
                  isOnline && !p.isBot && Boolean(currentUserId) && p.id === currentUserId && !isLocalNetworkOnline,
              });
              const isSeatCreator = !p.isBot && Boolean(p.isCreator || creatorUidSet.has(p.id));
              const isCreatorEntering = isSeatCreator && glowingCreatorIds.includes(p.id);
              return (
                <div
                  key={p.id}
                  data-creator={isSeatCreator ? 'true' : undefined}
                  className={`relative overflow-hidden flex items-center justify-between gap-3 rounded-lg px-4 py-3 border transition-colors ${
                    isSeatCreator
                      ? 'bg-gradient-to-r from-[#22170d] via-[#17100a] to-[#110c09] border-[#e7b952]/70 shadow-[0_0_18px_rgba(212,167,74,0.14)]'
                      : 'bg-[#110c09] border-white/10'
                  }`}
                >
                  {isCreatorEntering && (
                    <>
                      <span
                        aria-hidden="true"
                        data-testid={`creator-entry-glow-${p.id}`}
                        className="pointer-events-none absolute inset-0 rounded-lg ring-1 ring-inset ring-[#fde047]/80 bg-[radial-gradient(ellipse_at_24%_50%,rgba(245,208,120,0.22),transparent_68%)] animate-creator-entry-halo"
                      />
                      <span
                        aria-hidden="true"
                        className="pointer-events-none absolute inset-y-0 -left-1/3 w-1/2 bg-gradient-to-r from-transparent via-[#fef08a]/25 to-transparent animate-creator-entry-sheen"
                      />
                    </>
                  )}
                  <div className="relative z-10 min-w-0">
                    <div className="flex items-center gap-1.5 min-w-0">
                      {(() => {
                        const accountId = !p.isBot
                          ? verifiedAccountsByUid?.[p.id] ?? p.accountUserId
                          : undefined;
                        const nameColorClass = isSeatCreator
                          ? 'text-[#f5d078] font-semibold'
                          : 'text-[#fdf8ec] font-medium';
                        const titleCode = !p.isBot
                          ? playerTitlesByUid !== undefined
                            ? (playerTitlesByUid[p.id] ?? null)
                            : (p.titleCode ?? null)
                          : null;
                        const avatarEl = !p.isBot ? (
                          <PlayerAvatar
                            avatarId={p.avatarId ?? playerAvatarsByUid?.[p.id]}
                            isCreator={isSeatCreator}
                            size="sm"
                          />
                        ) : null;
                        const badgeEl = (
                          <PlayerIdentityBadge
                            isCreator={isSeatCreator}
                            hideCreatorEmblem
                            titleCode={titleCode}
                            verified={Boolean(accountId)}
                            size={isSeatCreator ? 'sm' : 'xs'}
                          />
                        );
                        if (accountId && onOpenPlayerProfile) {
                          return (
                            <button
                              type="button"
                              onClick={() => onOpenPlayerProfile(accountId)}
                              className={`inline-flex items-center gap-1.5 min-w-0 text-sm hover:text-[#fef08a] transition-colors cursor-pointer ${nameColorClass}`}
                            >
                              {avatarEl}
                              <span className="truncate">{p.name}</span>
                              {badgeEl}
                            </button>
                          );
                        }
                        return (
                          <span className={`inline-flex items-center gap-1.5 min-w-0 text-sm ${nameColorClass}`}>
                            {avatarEl}
                            <span className="truncate">{p.name}</span>
                            {badgeEl}
                          </span>
                        );
                      })()}
                      {isSeatHost && (
                        <span className="text-[11px] font-mono-num text-[#d4a74a] shrink-0">Capitano</span>
                      )}
                      {isOnline && !p.isBot && (
                        <span
                          className={`inline-block w-2 h-2 rounded-full shrink-0 ${
                            isSeatOnline ? 'bg-[#34d399]' : 'bg-[#ef4444]'
                          }`}
                          title={isSeatOnline ? 'Online' : 'Offline'}
                        />
                      )}
                    </div>
                    <div className="text-[11px] text-[#9e8d73]">
                      {p.isBot
                        ? `Bot (${getBotLobbyRoleLabel(p.name, Boolean(sharedRules.botPersonalities))})`
                        : 'Human'}
                    </div>
                  </div>
                  {canEdit && !isSeatHost && (
                    <button
                      type="button"
                      onClick={() => onRemovePlayer(p.id)}
                      aria-label={`Rimuovi ${p.name}`}
                      className="relative z-10 p-2 rounded-lg text-[#9e8d73] hover:text-[#f87171] hover:bg-white/5 transition-colors cursor-pointer"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  )}
                </div>
              );
            })}
          </div>

          <div
            data-testid="lobby-ranked-status"
            data-ranked={rankedStatus.isRanked ? 'true' : 'false'}
            className={`rounded-lg px-3.5 py-2.5 border flex items-start gap-2.5 transition-colors ${
              rankedStatus.isRanked
                ? 'border-[#34d399]/35 bg-[#122019]/85'
                : 'border-white/10 bg-[#110c09]'
            }`}
          >
            {rankedStatus.isRanked ? (
              <Trophy className="w-4 h-4 text-[#34d399] shrink-0 mt-0.5" aria-hidden="true" />
            ) : (
              <Info className="w-4 h-4 text-[#a6957a] shrink-0 mt-0.5" aria-hidden="true" />
            )}
            <div className="min-w-0">
              <div
                className={`text-xs font-semibold leading-tight ${
                  rankedStatus.isRanked ? 'text-[#6ee7b7]' : 'text-[#d6cbb8]'
                }`}
              >
                {rankedStatus.label}
              </div>
              <p
                className={`text-[11px] leading-snug mt-0.5 ${
                  rankedStatus.isRanked ? 'text-[#b8d8c5]' : 'text-[#9e8d73]'
                }`}
              >
                {rankedStatus.detail}
              </p>
            </div>
          </div>

          {isOnline && (
            <p className="text-xs text-[#b4a489]">
              Condividi il codice o il link invito con i tuoi amici per farli salire a bordo dal loro dispositivo.
            </p>
          )}

          {!canStart && (
            <p className="text-xs text-[#e7c97f]">
              {(() => {
                const startGameTitle =
                  gameType === 'briscola_chiamata' ? gameMeta.label : gameMeta.fullTitle;
                if (players.length > gameMeta.maxPlayers) {
                  return `Massimo ${gameMeta.maxPlayers} giocatori o bot al tavolo per iniziare una partita di ${startGameTitle}.`;
                }
                if (gameMeta.minPlayers === gameMeta.maxPlayers) {
                  return `Servono esattamente ${gameMeta.minPlayers} giocatori o bot al tavolo per iniziare una partita di ${startGameTitle}.`;
                }
                return `Servono almeno ${gameMeta.minPlayers} giocatori o bot al tavolo per iniziare una partita di ${startGameTitle}.`;
              })()}
            </p>
          )}
        </section>

        {/* Right: Room Invite & Match Settings */}
        <aside className="lg:col-span-6 min-w-0 space-y-5">
          {/* Invite card (only for online multiplayer rooms) */}
          {isOnline && (
            <div
              data-testid="lobby-invite-card"
              className="rounded-xl p-4 sm:p-5 border border-[#d4a74a]/30 felt-surface space-y-3 overflow-hidden"
            >
              <div className="flex flex-col sm:flex-row sm:flex-wrap sm:items-center sm:justify-between gap-3 sm:gap-4">
                <div className="min-w-0">
                  <div className="text-xs text-[#b8d8c5]">Codice stanza</div>
                  <div className="font-mono-num text-xl sm:text-2xl font-bold tracking-[0.22em] text-[#fdf8ec] mt-0.5 break-all">
                    {roomCode}
                  </div>
                </div>
                <div className="grid grid-cols-1 sm:flex sm:flex-wrap gap-2 w-full sm:w-auto">
                  <button
                    type="button"
                    onClick={copyCode}
                    className="w-full sm:w-auto inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-black/35 border border-white/15 text-xs font-medium text-[#fdf8ec] hover:bg-black/50 cursor-pointer whitespace-nowrap"
                  >
                    {inviteFeedback === 'code' ? <Check className="w-3.5 h-3.5 text-[#34d399]" /> : <Copy className="w-3.5 h-3.5" />}
                    {inviteFeedback === 'code' ? 'Copiato' : 'Codice'}
                  </button>
                  <button
                    type="button"
                    onClick={() => void shareInviteLink()}
                    className="w-full sm:w-auto inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-[#d4a74a] text-[#140e09] text-xs font-semibold hover:bg-[#e5b95f] cursor-pointer whitespace-nowrap"
                  >
                    {inviteFeedback === 'shared' || inviteFeedback === 'link' ? (
                      <Check className="w-3.5 h-3.5" />
                    ) : (
                      <Share2 className="w-3.5 h-3.5" />
                    )}
                    {inviteFeedback === 'shared'
                      ? 'Condiviso'
                      : inviteFeedback === 'link'
                        ? 'Link copiato'
                        : 'Condividi link'}
                  </button>
                  {isViewerLoggedIn && players.length < gameMeta.maxPlayers && (
                    <button
                      type="button"
                      data-testid="lobby-invite-friends-btn"
                      onClick={() => {
                        setInviteFriendsOpen(true);
                        onRefreshFriends?.();
                      }}
                      className="w-full sm:w-auto inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-[#231910] border border-[#d4a74a]/50 text-xs font-semibold text-[#f5d078] hover:bg-[#2f2216] hover:border-[#f5d078]/80 cursor-pointer whitespace-nowrap"
                    >
                      <Users className="w-3.5 h-3.5" />
                      Invita amici
                    </button>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* Game Selector (hidden while only Bisca is playable) */}
          {onSelectGameType && (
            <LobbyGameSelector
              selectedGame={gameType}
              playerCount={players.length}
              humanCount={players.filter((p) => !p.isBot).length}
              botCount={players.filter((p) => p.isBot).length}
              canEdit={canEdit}
              onSelectGame={onSelectGameType}
            />
          )}

          {/* Match Options */}
          <div className="rounded-xl bg-[#18110c] border border-[#d4a74a]/25 p-4 sm:p-6 space-y-5">
            <div>
              <h2 className="font-display text-xl font-bold text-[#fdf8ec]">Opzioni Partita</h2>
              <p className="text-xs text-[#9e8d73] mt-0.5">
                {isTressette
                  ? 'Imposta tempo di scelta, soglia punti (31–101) e livello dei bot.'
                  : isBriscola
                    ? 'Imposta tempo di scelta, soglia vittoria (3–6 pt), opzioni di chiamata e livello dei bot.'
                    : 'Imposta tempo di scelta, vite iniziali, carte di partenza e livello dei bot.'}
              </p>
            </div>

            {/* Tempo per decidere quale carta giocare */}
            <div>
              <div className="flex justify-between text-xs mb-1.5">
                <span className="text-[#cbbba0]">Tempo per decidere</span>
                <span className="font-mono-num text-[#f5d078]">
                  {sharedRules.turnTimerSeconds === 0 ? 'Illimitato' : `${sharedRules.turnTimerSeconds} secondi`}
                </span>
              </div>
              <div className="grid grid-cols-4 gap-2">
                {TIMER_OPTIONS.map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    disabled={!canEdit}
                    onClick={() => onUpdateRules({ ...sharedRules, turnTimerSeconds: opt.value })}
                    className={`py-2 px-1 rounded-lg text-[11px] sm:text-xs font-mono-num font-semibold transition-colors whitespace-nowrap ${
                      sharedRules.turnTimerSeconds === opt.value
                        ? 'bg-[#d4a74a] text-[#140e09]'
                        : 'bg-[#110c09] border border-white/10 text-[#d6cbb8] hover:border-white/25'
                    } ${!canEdit ? 'opacity-75 cursor-default' : 'cursor-pointer'}`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            {isTressette ? (
              <div data-testid="tressette-target-score-options">
                <div className="flex justify-between text-xs mb-1.5">
                  <span className="text-[#cbbba0]">Soglia punti sconfitta</span>
                  <span className="font-mono-num text-[#f5d078]">
                    {tressetteRules.targetScore} punti
                  </span>
                </div>
                <div className="grid grid-cols-4 gap-2">
                  {TRESSETTE_TARGET_SCORE_OPTIONS.map((score) => (
                    <button
                      key={score}
                      type="button"
                      disabled={!canEdit}
                      onClick={() => onUpdateRules({ ...tressetteRules, targetScore: score })}
                      className={`py-2 rounded-lg text-xs font-mono-num font-semibold transition-colors ${
                        tressetteRules.targetScore === score
                          ? 'bg-[#d4a74a] text-[#140e09]'
                          : 'bg-[#110c09] border border-white/10 text-[#d6cbb8] hover:border-white/25'
                      } ${!canEdit ? 'opacity-75 cursor-default' : 'cursor-pointer'}`}
                    >
                      {score}
                    </button>
                  ))}
                </div>
                {tressetteDeckPlan ? (
                  <p className="text-[11px] text-[#e7c97f] mt-1.5 leading-snug">
                    Con {players.length} giocatori: {tressetteDeckPlan.cardsPerPlayer} carte a testa
                    {tressetteDeckPlan.removeAllFours && tressetteDeckPlan.removeRandomFive
                      ? ' (rimossi i quattro 4 e un 5 casuale mostrato a tutti).'
                      : tressetteDeckPlan.removeAllFours
                        ? ' (rimossi i quattro 4 dal mazzo).'
                        : ' (mazzo completo da 40 carte).'}
                  </p>
                ) : (
                  <p className="text-[11px] text-[#9e8d73] mt-1.5 leading-snug">
                    Perde chi supera la soglia per ultimo posto unico (vince chi ha meno punti).
                  </p>
                )}
              </div>
            ) : isBriscola ? (
              <div data-testid="briscola-target-score-options">
                <div className="flex justify-between text-xs mb-1.5">
                  <span className="text-[#cbbba0]">Soglia punti vittoria</span>
                  <span className="font-mono-num text-[#f5d078]">
                    {briscolaRules.targetScore} punti
                  </span>
                </div>
                <div className="grid grid-cols-4 gap-2">
                  {BRISCOLA_TARGET_SCORE_OPTIONS.map((score) => (
                    <button
                      key={score}
                      type="button"
                      disabled={!canEdit}
                      onClick={() => onUpdateRules({ ...briscolaRules, targetScore: score })}
                      className={`py-2 rounded-lg text-xs font-mono-num font-semibold transition-colors ${
                        briscolaRules.targetScore === score
                          ? 'bg-[#d4a74a] text-[#140e09]'
                          : 'bg-[#110c09] border border-white/10 text-[#d6cbb8] hover:border-white/25'
                      } ${!canEdit ? 'opacity-75 cursor-default' : 'cursor-pointer'}`}
                    >
                      {score}
                    </button>
                  ))}
                </div>
                <p className="text-[11px] text-[#9e8d73] mt-1.5 leading-snug">
                  Tavolo fisso a 5 giocatori (8 carte a testa). Vince chi raggiunge prima la soglia.
                </p>
              </div>
            ) : (
              <>
                {/* Numero di vite iniziali */}
                <div>
                  <div className="flex justify-between text-xs mb-1.5">
                    <span className="text-[#cbbba0]">Vite iniziali</span>
                    <span className="font-mono-num text-[#f5d078]">
                      {biscaRules.initialLives} {biscaRules.initialLives === 1 ? 'vita' : 'vite'}
                    </span>
                  </div>
                  <div className="grid grid-cols-4 gap-2">
                    {[1, 2, 3, 5].map((v) => (
                      <button
                        key={v}
                        type="button"
                        disabled={!canEdit}
                        onClick={() =>
                          onUpdateRules({
                            ...biscaRules,
                            initialLives: v,
                            ...(v === 1 ? { bonusLifeOnBlindWin: false } : {}),
                          })
                        }
                        className={`py-2 rounded-lg text-xs font-mono-num font-semibold transition-colors ${
                          biscaRules.initialLives === v
                            ? 'bg-[#d4a74a] text-[#140e09]'
                            : 'bg-[#110c09] border border-white/10 text-[#d6cbb8] hover:border-white/25'
                        } ${!canEdit ? 'opacity-75 cursor-default' : 'cursor-pointer'}`}
                      >
                        {v}
                      </button>
                    ))}
                  </div>
                  {biscaRules.initialLives === 1 && (
                    <p
                      data-testid="one-life-ivan-disclaimer"
                      className="text-[11px] text-[#e7c97f] mt-1.5"
                    >
                      Con una sola vita a testa la Legge Ivan non vale: chi sbaglia viene subito eliminato.
                    </p>
                  )}
                </div>

                {/* Numero di carte iniziali */}
                <div>
                  <div className="flex justify-between text-xs mb-1.5">
                    <span className="text-[#cbbba0]">Carte iniziali</span>
                    <span className="font-mono-num text-[#f5d078]">
                      {effectiveStart} {effectiveStart === 1 ? 'carta' : 'carte'}
                    </span>
                  </div>
                  <div className="grid grid-cols-4 gap-2">
                    {cardOptions.map((c) => {
                      const disabledByDeck = c > maxForCrew;
                      const isActiveOption = !disabledByDeck && effectiveStart === c;
                      return (
                        <button
                          key={c}
                          type="button"
                          disabled={!canEdit || disabledByDeck}
                          onClick={() => onUpdateRules({ ...biscaRules, initialCards: c })}
                          className={`py-2 rounded-lg text-xs font-mono-num font-semibold transition-colors ${
                            disabledByDeck
                              ? 'bg-[#110c09]/50 border border-white/5 text-[#5e5240] cursor-not-allowed'
                              : isActiveOption
                                ? 'bg-[#d4a74a] text-[#140e09]'
                                : 'bg-[#110c09] border border-white/10 text-[#d6cbb8] hover:border-white/25'
                          } ${!canEdit && !disabledByDeck ? 'opacity-75 cursor-default' : !disabledByDeck ? 'cursor-pointer' : ''}`}
                        >
                          {c}
                        </button>
                      );
                    })}
                  </div>
                  {(players.length >= 6 || biscaRules.initialCards > maxForCrew) && (
                    <p
                      data-testid="max-cards-notice"
                      className="text-[11px] text-[#e7c97f] mt-1.5"
                    >
                      Con {players.length} giocatori sul ponte il massimo è {maxForCrew} carte a testa (mazzo da 40).
                    </p>
                  )}
                </div>
              </>
            )}

            {/* Difficoltà Pirati Bot */}
            <div className={!hasBots ? 'opacity-45 transition-opacity' : 'transition-opacity'}>
              <div className="flex justify-between text-xs mb-1.5">
                <span className="text-[#cbbba0]">Difficoltà Bot</span>
                <span className="font-mono-num text-[#f5d078]">
                  {!hasBots
                    ? 'Nessun bot'
                    : DIFFICULTY_OPTIONS.find((o) => o.value === sharedRules.botDifficulty)?.label ?? 'Intermedio'}
                </span>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                {DIFFICULTY_OPTIONS.map((opt) => {
                  const isSelected = hasBots && sharedRules.botDifficulty === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      data-testid={`bot-difficulty-${opt.value}`}
                      disabled={!canEditBotDifficulty}
                      onClick={() => onUpdateRules({ ...sharedRules, botDifficulty: opt.value })}
                      className={`py-1.5 sm:py-2 px-1 rounded-lg transition-colors flex flex-col items-center justify-center gap-0.5 whitespace-nowrap ${
                        !hasBots
                          ? 'bg-[#110c09]/50 border border-white/5 text-[#6f624e] cursor-not-allowed'
                          : isSelected
                            ? 'bg-[#d4a74a] text-[#140e09]'
                            : 'bg-[#110c09] border border-white/10 text-[#d6cbb8] hover:border-white/25'
                      } ${!canEdit && hasBots ? 'opacity-75 cursor-default' : canEditBotDifficulty ? 'cursor-pointer' : ''}`}
                    >
                      <span className="text-[11px] sm:text-xs font-semibold leading-tight">
                        {opt.label}
                      </span>
                      <span
                        className={`text-[9.5px] sm:text-[10px] font-mono-num leading-tight ${
                          !hasBots
                            ? 'text-[#5a4f3f]'
                            : isSelected
                              ? 'text-[#140e09]/80 font-semibold'
                              : 'text-[#9e8d73]'
                        }`}
                      >
                        {getBotDifficultyElo(opt.value, gameType)} ELO
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Opzione: Personalità Bot */}
            {(() => {
              const personalitiesActive = hasBots && Boolean(sharedRules.botPersonalities);
              const canTogglePersonalities = canEdit && hasBots;
              return (
                <div
                  className={`rounded-lg bg-[#110c09] border border-white/10 px-3.5 py-2.5 flex items-center justify-between gap-3 ${
                    !hasBots ? 'opacity-50' : ''
                  }`}
                >
                  <div className="min-w-0">
                    <div className="text-xs font-medium text-[#f5ecd8]">
                      Personalità Bot
                    </div>
                    <p className="text-[11px] text-[#9e8d73] leading-snug mt-0.5">
                      {!hasBots
                        ? 'Aggiungi almeno un bot per attivare gli stili di gioco.'
                        : isTressette
                          ? 'Ogni pirata bot segue il proprio stile su tagli, Asso di Bastoni e reazioni.'
                          : isBriscola
                            ? 'Ogni pirata bot segue il proprio stile su aste, carte chiamate, rivelazioni e tagli.'
                            : 'Ogni pirata bot segue il proprio stile su dichiarazioni e giocate.'}
                    </p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={personalitiesActive}
                    aria-label="Personalità Bot"
                    data-testid="bot-personalities-toggle"
                    disabled={!canTogglePersonalities}
                    onClick={() =>
                      onUpdateRules({
                        ...sharedRules,
                        botPersonalities: !Boolean(sharedRules.botPersonalities),
                      })
                    }
                    className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition-colors ${
                      personalitiesActive
                        ? 'bg-[#d4a74a] border-[#f5d078]'
                        : 'bg-[#1b140f] border-white/15'
                    } ${!canTogglePersonalities ? 'cursor-not-allowed' : 'cursor-pointer'}`}
                  >
                    <span
                      className={`inline-block h-4 w-4 transform rounded-full transition-transform ${
                        personalitiesActive
                          ? 'translate-x-5.5 bg-[#140e09]'
                          : 'translate-x-1 bg-[#cbbba0]'
                      }`}
                    />
                  </button>
                </div>
              );
            })()}

            {isTressette && (() => {
              const leggeIvanActive = Boolean(tressetteRules.leggeIvanEnabled);
              const reviveScore = getTressetteLeggeIvanReviveScore(tressetteRules.targetScore);
              return (
                <div className="rounded-lg bg-[#110c09] border border-white/10 px-3.5 py-2.5 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-xs font-medium text-[#f5ecd8]">Legge Ivan</div>
                    <p className="text-[11px] text-[#9e8d73] leading-snug mt-0.5">
                      Una sola volta per partita, chi raggiunge o supera per primo{' '}
                      {tressetteRules.targetScore} punti rientra in gioco a {reviveScore} punti.
                    </p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={leggeIvanActive}
                    aria-label="Legge Ivan"
                    data-testid="tressette-legge-ivan-toggle"
                    disabled={!canEdit}
                    onClick={() =>
                      onUpdateRules({
                        ...tressetteRules,
                        leggeIvanEnabled: !leggeIvanActive,
                      })
                    }
                    className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition-colors ${
                      leggeIvanActive
                        ? 'bg-[#d4a74a] border-[#f5d078]'
                        : 'bg-[#1b140f] border-white/15'
                    } ${!canEdit ? 'cursor-not-allowed opacity-70' : 'cursor-pointer'}`}
                  >
                    <span
                      className={`inline-block h-4 w-4 transform rounded-full transition-transform ${
                        leggeIvanActive
                          ? 'translate-x-5.5 bg-[#140e09]'
                          : 'translate-x-1 bg-[#cbbba0]'
                      }`}
                    />
                  </button>
                </div>
              );
            })()}

            {isBriscola && (
              <>
                <div className="rounded-lg bg-[#110c09] border border-white/10 px-3.5 py-2.5 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-xs font-medium text-[#f5ecd8]">
                      Chiamarsi da solo
                    </div>
                    <p className="text-[11px] text-[#9e8d73] leading-snug mt-0.5">
                      Consente al vincitore dell’asta di chiamare una propria carta per sfidare da solo i 4 avversari (±4 pt).
                    </p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={Boolean(briscolaRules.allowSelfCall)}
                    aria-label="Chiamarsi da solo"
                    data-testid="briscola-self-call-toggle"
                    disabled={!canEdit}
                    onClick={() =>
                      onUpdateRules({
                        ...briscolaRules,
                        allowSelfCall: !Boolean(briscolaRules.allowSelfCall),
                      })
                    }
                    className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition-colors ${
                      briscolaRules.allowSelfCall
                        ? 'bg-[#d4a74a] border-[#f5d078]'
                        : 'bg-[#1b140f] border-white/15'
                    } ${!canEdit ? 'cursor-not-allowed opacity-70' : 'cursor-pointer'}`}
                  >
                    <span
                      className={`inline-block h-4 w-4 transform rounded-full transition-transform ${
                        briscolaRules.allowSelfCall
                          ? 'translate-x-5.5 bg-[#140e09]'
                          : 'translate-x-1 bg-[#cbbba0]'
                      }`}
                    />
                  </button>
                </div>

                <div className="rounded-lg bg-[#110c09] border border-white/10 px-3.5 py-2.5 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-xs font-medium text-[#f5ecd8]">
                      Mostra punti live
                    </div>
                    <p className="text-[11px] text-[#9e8d73] leading-snug mt-0.5">
                      Mostra i punti ottenuti presa dopo presa.
                    </p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={Boolean(briscolaRules.showLivePoints)}
                    aria-label="Mostra punti live"
                    data-testid="briscola-live-points-toggle"
                    disabled={!canEdit}
                    onClick={() =>
                      onUpdateRules({
                        ...briscolaRules,
                        showLivePoints: !Boolean(briscolaRules.showLivePoints),
                      })
                    }
                    className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition-colors ${
                      briscolaRules.showLivePoints
                        ? 'bg-[#d4a74a] border-[#f5d078]'
                        : 'bg-[#1b140f] border-white/15'
                    } ${!canEdit ? 'cursor-not-allowed opacity-70' : 'cursor-pointer'}`}
                  >
                    <span
                      className={`inline-block h-4 w-4 transform rounded-full transition-transform ${
                        briscolaRules.showLivePoints
                          ? 'translate-x-5.5 bg-[#140e09]'
                          : 'translate-x-1 bg-[#cbbba0]'
                      }`}
                    />
                  </button>
                </div>
              </>
            )}

            {!isTressette && !isBriscola && (
              <>
                {/* Opzione: +1 vita nel round alla cieca */}
                {(() => {
                  const isOneLifeMode = biscaRules.initialLives === 1;
                  const isUnderFourPlayers = players.length < 4;
                  const isBonusDisabled = isOneLifeMode || isUnderFourPlayers;
                  const bonusActive = !isBonusDisabled && Boolean(biscaRules.bonusLifeOnBlindWin);
                  const canToggleBonus = canEdit && !isBonusDisabled;
                  return (
                    <div
                      className={`rounded-lg bg-[#110c09] border border-white/10 px-3.5 py-2.5 flex items-center justify-between gap-3 ${
                        isBonusDisabled ? 'opacity-50' : ''
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="text-xs font-medium text-[#f5ecd8]">
                          Bonus Balù
                        </div>
                        <p className="text-[11px] text-[#9e8d73] leading-snug mt-0.5">
                          {isOneLifeMode
                            ? 'Non disponibile con una sola vita iniziale.'
                            : isUnderFourPlayers
                              ? 'Non disponibile con meno di 4 giocatori.'
                              : 'Nel round alla cieca da una carta, con almeno 4 giocatori ancora in gioco, chi dichiara 1 e vince recupera una vita.'}
                        </p>
                      </div>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={bonusActive}
                        aria-label="Bonus Balù"
                        data-testid="bonus-blind-life-toggle"
                        disabled={!canToggleBonus}
                        onClick={() =>
                          onUpdateRules({
                            ...biscaRules,
                            bonusLifeOnBlindWin: !bonusActive,
                          })
                        }
                        className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition-colors ${
                          bonusActive
                            ? 'bg-[#d4a74a] border-[#f5d078]'
                            : 'bg-[#1b140f] border-white/15'
                        } ${!canToggleBonus ? 'cursor-not-allowed' : 'cursor-pointer'}`}
                      >
                        <span
                          className={`inline-block h-4 w-4 transform rounded-full transition-transform ${
                            bonusActive
                              ? 'translate-x-5.5 bg-[#140e09]'
                              : 'translate-x-1 bg-[#cbbba0]'
                          }`}
                        />
                      </button>
                    </div>
                  );
                })()}

                {/* Opzione: Vista Fantasma per giocatori eliminati */}
                {(() => {
                  const ghostActive = Boolean(biscaRules.ghostViewOnEliminated);
                  return (
                    <div className="rounded-lg bg-[#110c09] border border-white/10 px-3.5 py-2.5 flex items-center justify-between gap-3">
                      <div className="min-w-0">
                        <div className="text-xs font-medium text-[#f5ecd8]">
                          Vista Fantasma
                        </div>
                        <p className="text-[11px] text-[#9e8d73] leading-snug mt-0.5">
                          Se vieni abbandonato sull’isola puoi sbirciare le carte in mano agli avversari fino a fine partita.
                        </p>
                      </div>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={ghostActive}
                        aria-label="Vista Fantasma"
                        data-testid="ghost-view-toggle"
                        disabled={!canEdit}
                        onClick={() =>
                          onUpdateRules({
                            ...biscaRules,
                            ghostViewOnEliminated: !ghostActive,
                          })
                        }
                        className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition-colors ${
                          ghostActive
                            ? 'bg-[#d4a74a] border-[#f5d078]'
                            : 'bg-[#1b140f] border-white/15'
                        } ${!canEdit ? 'cursor-not-allowed opacity-70' : 'cursor-pointer'}`}
                      >
                        <span
                          className={`inline-block h-4 w-4 transform rounded-full transition-transform ${
                            ghostActive
                              ? 'translate-x-5.5 bg-[#140e09]'
                              : 'translate-x-1 bg-[#cbbba0]'
                          }`}
                        />
                      </button>
                    </div>
                  );
                })()}
              </>
            )}

            {roomError && (
              <div
                role="alert"
                className="rounded-lg bg-[#2a1212] border border-[#f87171]/40 px-3 py-2 text-xs text-[#fca5a5]"
              >
                {roomError}
              </div>
            )}

            {canEdit ? (
              <button
                type="button"
                disabled={!canStart || startBusy}
                onClick={onStartMatch}
                data-start="true"
                className="w-full inline-flex items-center justify-center gap-2 py-3 rounded-lg bg-[#d4a74a] text-[#140e09] font-semibold text-sm hover:bg-[#e5b95f] disabled:opacity-40 transition-colors cursor-pointer"
              >
                <Play className="w-4 h-4 fill-current" />
                {startBusy ? 'Avvio della partita...' : 'Inizia Partita'}
              </button>
            ) : (
              <div className="w-full rounded-lg border border-[#d4a74a]/30 bg-[#110c09] py-3 px-4 text-center text-xs text-[#e7c97f]">
                In attesa che il capitano avvii la partita...
              </div>
            )}
          </div>
        </aside>
      </main>

      {shouldShowRoomLiveChat(isOnline) && currentUserId && onCloseChat && (
        <RoomLiveChat
          isOpen={chatOpen}
          isOnline={isOnline}
          roomCode={roomCode}
          currentUserId={currentUserId}
          currentPlayerName={
            currentPlayerName ||
            players.find((p) => p.id === currentUserId)?.name ||
            'Pirata'
          }
          hostUid={hostUid}
          verifiedAccountsByUid={verifiedAccountsByUid}
          creatorUids={creatorUids}
          playerTitlesByUid={playerTitlesByUid}
          playerAvatarsByUid={playerAvatarsByUid}
          onOpenPlayerProfile={onOpenPlayerProfile}
          participants={players
            .filter((p) => !p.isBot)
            .map((p) => ({ id: p.id, name: p.name }))}
          initialUnreadCount={chatOpenUnreadCount}
          onConsumeInitialUnread={onConsumeChatOpenUnread}
          onClose={onCloseChat}
        />
      )}

      {inviteFriendsOpen && isOnline && isViewerLoggedIn && (() => {
        const seatedAccountIds = new Set<string>();
        for (const p of players) {
          const accId = verifiedAccountsByUid?.[p.id] ?? p.accountUserId;
          if (accId) seatedAccountIds.add(accId);
        }
        const invitableFriends = friendsList.filter((f) => !seatedAccountIds.has(f.userId));
        const handleSendInvite = async (friendUserId: string) => {
          setInviteBusyUid(friendUserId);
          setInviteError(null);
          try {
            const res = await inviteFriendToRoom(friendUserId, roomCode);
            setInvitedFriendState((prev) => ({
              ...prev,
              [friendUserId]: res.cooldown ? 'cooldown' : res.notified ? 'sent' : 'no_push',
            }));
          } catch (err) {
            setInviteError(
              err instanceof AccountApiError
                ? err.message
                : 'Impossibile inviare l’invito in questo momento. Riprova.'
            );
          } finally {
            setInviteBusyUid(null);
          }
        };
        return (
          <div
            className="fixed inset-0 z-[64] flex items-center justify-center bg-black/75 p-3 sm:p-4 animate-modal-backdrop"
            role="dialog"
            aria-modal="true"
            aria-label="Invita amici nella stanza"
            data-testid="lobby-invite-friends-modal"
            onClick={(e) => {
              if (e.target === e.currentTarget) setInviteFriendsOpen(false);
            }}
          >
            <div className="w-full max-w-sm max-h-[80dvh] flex flex-col rounded-xl bg-[#19120d] border border-[#d4a74a]/45 text-[#f5ecd8] shadow-2xl overflow-hidden animate-modal-panel">
              <div className="flex items-center justify-between gap-2 px-4 py-3 border-b border-white/10 bg-[#140e0a]">
                <div className="flex items-center gap-2 min-w-0">
                  <Users className="w-4 h-4 text-[#f5d078] shrink-0" />
                  <h2 className="font-display text-base font-bold text-[#fdf8ec] truncate">
                    Invita amici · {roomCode}
                  </h2>
                </div>
                <button
                  type="button"
                  onClick={() => setInviteFriendsOpen(false)}
                  aria-label="Chiudi invita amici"
                  className="p-1 rounded-lg text-[#cbbba0] hover:text-white hover:bg-white/10 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <div className="flex-1 overflow-y-auto p-4 space-y-2">
                {inviteError && (
                  <div
                    role="alert"
                    className="rounded-lg bg-[#2a1212] border border-[#f87171]/45 px-3 py-2 text-[11px] text-[#fca5a5]"
                  >
                    {inviteError}
                  </div>
                )}
                {invitableFriends.length === 0 ? (
                  <p className="text-xs text-[#9e8d73] text-center py-4 leading-relaxed">
                    {friendsList.length === 0
                      ? 'Non hai ancora amici in lista. Aggiungili aprendo il loro profilo dalla classifica o dal tavolo.'
                      : 'Tutti i tuoi amici sono già al tavolo!'}
                  </p>
                ) : (
                  invitableFriends.map((friend) => {
                    const st = invitedFriendState[friend.userId];
                    const isBusy = inviteBusyUid === friend.userId;
                    return (
                      <div
                        key={friend.userId}
                        className="rounded-lg bg-[#110c09] border border-white/10 px-3 py-2 flex items-center justify-between gap-2"
                      >
                        <div className="flex items-center gap-1.5 min-w-0">
                          <OnlineStatusDot isOnline={Boolean(friend.isOnline)} />
                          <PlayerAvatar
                            avatarId={friend.avatarId}
                            isCreator={friend.isCreator}
                            size="xs"
                          />
                          <span className="text-xs font-semibold text-[#fdf8ec] truncate">
                            {friend.nickname}
                          </span>
                          <PlayerIdentityBadge
                            isCreator={friend.isCreator}
                            hideCreatorEmblem
                            titleCode={friend.titleCode}
                            verified
                            size="xs"
                          />
                        </div>
                        <button
                          type="button"
                          disabled={isBusy || Boolean(st)}
                          onClick={() => void handleSendInvite(friend.userId)}
                          title={
                            st === 'no_push'
                              ? 'Questo amico non ha le notifiche push attive su app'
                              : st === 'cooldown'
                                ? 'Invito già inviato di recente'
                                : undefined
                          }
                          className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[11px] font-semibold transition-colors shrink-0 ${
                            st === 'no_push'
                              ? 'bg-[#2a2010] border border-[#f59e0b]/45 text-[#fcd34d] cursor-default'
                              : st
                                ? 'bg-[#0f291c] border border-[#34d399]/45 text-[#6ee7b7] cursor-default'
                                : 'bg-[#d4a74a] text-[#140e09] hover:bg-[#e5b95f] disabled:opacity-50 cursor-pointer'
                          }`}
                        >
                          {st === 'no_push' ? (
                            <>
                              <BellOff className="w-3 h-3" />
                              Senza push
                            </>
                          ) : st === 'cooldown' ? (
                            <>
                              <Check className="w-3 h-3" />
                              Già invitato
                            </>
                          ) : st === 'sent' ? (
                            <>
                              <Check className="w-3 h-3" />
                              Invitato
                            </>
                          ) : (
                            <>
                              <Send className="w-3 h-3" />
                              Invita
                            </>
                          )}
                        </button>
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          </div>
        );
      })()}
    </div>
  );
};
