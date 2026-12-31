import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Award,
  Bot,
  Clock,
  Edit3,
  Globe,
  LogOut,
  Minus,
  RefreshCw,
  ScrollText,
  Trash2,
  TrendingUp,
  Trophy,
  UserCheck,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import {
  PIRATE_AWARD_DEFINITIONS,
  type BotDifficulty,
} from '../games/bisca/biscaEngine';
import { TRESSETTE_AWARD_DEFINITIONS } from '../games/tressette/tressetteEngine';
import { BRISCOLA_AWARD_DEFINITIONS } from '../games/briscola/briscolaEngine';
import { getEloTier } from '../games/elo';
import { soundFx } from '../utils/sound';
import {
  fetchLatestApkRelease,
  formatAppDisplayVersion,
  isRemoteReleaseNewer,
  MANUAL_APP_UPDATE_CHECK_EVENT,
  type ManualAppUpdateEventDetail,
} from '../utils/appUpdate';
import {
  ALL_GAME_TYPES,
  GAME_CATALOG,
  isPlayableGameType,
  type GameType,
} from '../games/gameTypes';
import {
  AVATAR_CHANGE_MAX_PER_24H,
  LEADERBOARD_MIN_GAMES,
  NICKNAME_CHANGE_COOLDOWN_DAYS,
  NICKNAME_MAX_LENGTH,
  NICKNAME_MIN_LENGTH,
  validateNickname,
  type AuthUserSummary,
  type AvatarId,
  type CreatorBeerLedgerResponse,
  type FriendshipStatus,
  type PlayerProfileResponse,
} from '../services/accountProtocol';
import { AVATAR_CATALOG } from '../data/avatars';
import { PlayerAvatar } from './PlayerAvatar';
import {
  AccountApiError,
  decrementCreatorBeerLedger,
  fetchCreatorBeerLedger,
  fetchPlayerProfile,
  removeFriend,
  respondFriendRequest,
  sendFriendRequest,
  triggerCreatorBeer,
} from '../services/accountService';
import {
  buildEloChartModel,
  ELO_CHART_RANGES,
  findNearestEloChartNodeIndex,
  formatEloChartReadoutDate,
  getEloChartNodeTag,
  type EloChartRange,
} from '../utils/eloChart';
import {
  PirateTitleTag,
  PlayerIdentityBadge,
} from './VerifiedAccountBadge';

export interface AccountProfileModalProps {
  userId: string | null;
  initialGameType?: GameType;
  isSelfFallback?: boolean;
  isInOnlineRoom?: boolean;
  isViewerLoggedIn?: boolean;
  viewerGuestName?: string | null;
  busy: boolean;
  onClose: () => void;
  onSaveNickname: (
    nickname: string
  ) => Promise<{ ok: true; user: AuthUserSummary } | { ok: false; message: string }>;
  onSaveAvatar?: (
    avatarId: AvatarId | null
  ) => Promise<{ ok: true; user: AuthUserSummary } | { ok: false; message: string }>;
  onLogout: () => Promise<void>;
  onDeleteAccount: () => Promise<{ ok: true } | { ok: false; message: string }>;
  onFriendsChanged?: () => void;
}

const BOT_DIFFICULTY_ROWS: { key: BotDifficulty; label: string }[] = [
  { key: 'principiante', label: 'Principiante' },
  { key: 'intermedio', label: 'Intermedio' },
  { key: 'difficile', label: 'Avanzato' },
  { key: 'maestro', label: 'Maestro' },
];

function formatItalianDate(tsMs: number): string {
  try {
    return new Intl.DateTimeFormat('it-IT', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    }).format(new Date(tsMs));
  } catch {
    return new Date(tsMs).toLocaleDateString();
  }
}

export const AccountProfileModal: React.FC<AccountProfileModalProps> = ({
  userId,
  initialGameType = 'bisca',
  isSelfFallback = false,
  isInOnlineRoom = false,
  isViewerLoggedIn = false,
  viewerGuestName = null,
  busy,
  onClose,
  onSaveNickname,
  onSaveAvatar,
  onLogout,
  onDeleteAccount,
  onFriendsChanged,
}) => {
  const [profile, setProfile] = useState<PlayerProfileResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selectedGame, setSelectedGame] = useState<GameType>(() =>
    isPlayableGameType(initialGameType) ? initialGameType : 'bisca'
  );
  const initialGameTypeRef = useRef(initialGameType);
  initialGameTypeRef.current = initialGameType;
  const [badgeScope, setBadgeScope] = useState<'online' | 'offline'>('online');

  // Self-account management sub-states
  const [editingNick, setEditingNick] = useState(false);
  const [nickDraft, setNickDraft] = useState('');
  const [nickError, setNickError] = useState<string | null>(null);
  const [nickSuccess, setNickSuccess] = useState<string | null>(null);
  const [avatarPickerOpen, setAvatarPickerOpen] = useState(false);
  const [avatarSaving, setAvatarSaving] = useState(false);
  const [avatarError, setAvatarError] = useState<string | null>(null);
  const [avatarSuccess, setAvatarSuccess] = useState<string | null>(null);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [checkingUpdates, setCheckingUpdates] = useState(false);
  const [updateCheckFeedback, setUpdateCheckFeedback] = useState<{
    tone: 'ok' | 'info' | 'error';
    text: string;
  } | null>(null);

  // Creator profile visit beer popup state (auto-triggered for non-Creator visitors)
  const [beerPopupOpen, setBeerPopupOpen] = useState(false);
  const [beerStatus, setBeerStatus] = useState<
    'idle' | 'sending' | 'sent' | 'rate_limited' | 'error'
  >('idle');

  // Creator-only parchment beer ledger modal state
  const [ledgerOpen, setLedgerOpen] = useState(false);
  const [ledgerLoading, setLedgerLoading] = useState(false);
  const [ledgerError, setLedgerError] = useState<string | null>(null);
  const [ledgerData, setLedgerData] = useState<CreatorBeerLedgerResponse | null>(null);
  const [ledgerDecrementingKey, setLedgerDecrementingKey] = useState<string | null>(null);

  // Collapsible ELO trend chart state (hidden by default to keep profile uncluttered)
  const [eloChartOpen, setEloChartOpen] = useState(false);
  const [eloChartRange, setEloChartRange] = useState<EloChartRange>('7d');
  const [selectedChartIdx, setSelectedChartIdx] = useState<number | null>(null);

  // Compact header friend action state
  const [friendBusy, setFriendBusy] = useState(false);
  const [friendStatusOverride, setFriendStatusOverride] = useState<FriendshipStatus | null>(null);
  const [confirmUnfriend, setConfirmUnfriend] = useState(false);
  const [friendError, setFriendError] = useState<string | null>(null);
  const eloChartFillId = useId();

  const profileRequestSeqRef = useRef(0);
  const ledgerRequestSeqRef = useRef(0);
  const openVisitSeqRef = useRef(0);
  const autoBeerTriggeredVisitSeqRef = useRef(0);
  const isModalOpenRef = useRef(Boolean(userId));
  isModalOpenRef.current = Boolean(userId);

  const loadProfile = useCallback(async (targetId: string) => {
    const seq = ++profileRequestSeqRef.current;
    setLoading(true);
    setLoadError(null);
    try {
      const data = await fetchPlayerProfile(targetId);
      if (profileRequestSeqRef.current !== seq) return;
      setProfile(data);
    } catch (err) {
      if (profileRequestSeqRef.current !== seq) return;
      setProfile(null);
      setLoadError(
        err instanceof AccountApiError
          ? err.message
          : 'Impossibile caricare il profilo. Controlla la connessione.'
      );
    } finally {
      if (profileRequestSeqRef.current === seq) {
        setLoading(false);
      }
    }
  }, []);

  const loadBeerLedger = useCallback(async (creatorUserId: string) => {
    const seq = ++ledgerRequestSeqRef.current;
    setLedgerLoading(true);
    setLedgerError(null);
    try {
      const data = await fetchCreatorBeerLedger(creatorUserId);
      if (ledgerRequestSeqRef.current !== seq) return;
      setLedgerData(data);
    } catch (err) {
      if (ledgerRequestSeqRef.current !== seq) return;
      setLedgerError(
        err instanceof AccountApiError
          ? err.message
          : 'Impossibile caricare il registro delle birre.'
      );
    } finally {
      if (ledgerRequestSeqRef.current === seq) {
        setLedgerLoading(false);
      }
    }
  }, []);

  const handleDecrementBeerLedger = useCallback(
    async (creatorUserId: string, actorKey: string) => {
      if (!actorKey || ledgerDecrementingKey !== null) return;
      const seq = ++ledgerRequestSeqRef.current;
      setLedgerDecrementingKey(actorKey);
      setLedgerError(null);
      try {
        const updated = await decrementCreatorBeerLedger(creatorUserId, actorKey);
        if (ledgerRequestSeqRef.current !== seq) return;
        setLedgerData(updated);
      } catch (err) {
        if (ledgerRequestSeqRef.current !== seq) return;
        setLedgerError(
          err instanceof AccountApiError
            ? err.message
            : 'Impossibile aggiornare il registro delle birre.'
        );
      } finally {
        if (ledgerRequestSeqRef.current === seq) {
          setLedgerDecrementingKey(null);
        }
      }
    },
    [ledgerDecrementingKey]
  );

  useEffect(() => {
    openVisitSeqRef.current += 1;
    if (!userId) {
      profileRequestSeqRef.current += 1;
      ledgerRequestSeqRef.current += 1;
      setProfile(null);
      setLoading(false);
      setLoadError(null);
      setSelectedGame(isPlayableGameType(initialGameTypeRef.current) ? initialGameTypeRef.current : 'bisca');
      setBadgeScope('online');
      setEditingNick(false);
      setAvatarPickerOpen(false);
      setAvatarSaving(false);
      setAvatarError(null);
      setAvatarSuccess(null);
      setConfirmDeleteOpen(false);
      setNickError(null);
      setNickSuccess(null);
      setDeleteError(null);
      setCheckingUpdates(false);
      setUpdateCheckFeedback(null);
      setBeerPopupOpen(false);
      setBeerStatus('idle');
      setLedgerOpen(false);
      setLedgerLoading(false);
      setLedgerError(null);
      setLedgerData(null);
      setLedgerDecrementingKey(null);
      setEloChartOpen(false);
      setEloChartRange('7d');
      setSelectedChartIdx(null);
      setFriendBusy(false);
      setFriendStatusOverride(null);
      setConfirmUnfriend(false);
      setFriendError(null);
      return;
    }
    setProfile(null);
    setSelectedGame(isPlayableGameType(initialGameTypeRef.current) ? initialGameTypeRef.current : 'bisca');
    setBadgeScope('online');
    setEditingNick(false);
    setAvatarPickerOpen(false);
    setAvatarSaving(false);
    setAvatarError(null);
    setAvatarSuccess(null);
    setConfirmDeleteOpen(false);
    setNickError(null);
    setNickSuccess(null);
    setDeleteError(null);
    setBeerPopupOpen(false);
    setBeerStatus('idle');
    setLedgerOpen(false);
    setLedgerLoading(false);
    setLedgerError(null);
    setLedgerData(null);
    setLedgerDecrementingKey(null);
    setEloChartOpen(false);
    setEloChartRange('7d');
    setSelectedChartIdx(null);
    setFriendBusy(false);
    setFriendStatusOverride(null);
    setConfirmUnfriend(false);
    setFriendError(null);
    void loadProfile(userId);
    return () => {
      profileRequestSeqRef.current += 1;
      ledgerRequestSeqRef.current += 1;
    };
  }, [userId, loadProfile]);

  useEffect(() => {
    setSelectedChartIdx(null);
  }, [selectedGame, eloChartOpen, eloChartRange]);

  // Automatically trigger beer popup + push notification whenever someone other than the Creator opens the Creator's profile
  // (skipped for anonymous visitors who have not entered a username)
  useEffect(() => {
    if (!userId || !profile || profile.user.id !== userId) return;
    if (!profile.user.isCreator || profile.isSelf || isSelfFallback) return;
    const trimmedGuest = typeof viewerGuestName === 'string' ? viewerGuestName.trim() : '';
    if (!isViewerLoggedIn && !trimmedGuest) return;
    const visitSeq = openVisitSeqRef.current;
    if (autoBeerTriggeredVisitSeqRef.current === visitSeq) return;
    autoBeerTriggeredVisitSeqRef.current = visitSeq;

    let cancelled = false;
    setBeerPopupOpen(true);
    setBeerStatus('sending');
    void triggerCreatorBeer(profile.user.id, trimmedGuest || null)
      .then((res) => {
        if (!cancelled) {
          setBeerStatus(res.rateLimited ? 'rate_limited' : 'sent');
          if (!res.rateLimited) {
            soundFx.playBeerClink();
          }
        }
      })
      .catch(() => {
        if (!cancelled) {
          setBeerStatus('error');
        }
      });
    return () => {
      cancelled = true;
    };
  }, [userId, profile, isSelfFallback, isViewerLoggedIn, viewerGuestName]);

  useEffect(() => {
    if (!userId) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) {
        if (ledgerOpen) {
          setLedgerOpen(false);
          return;
        }
        if (beerPopupOpen) {
          setBeerPopupOpen(false);
          return;
        }
        if (confirmDeleteOpen) {
          setConfirmDeleteOpen(false);
          return;
        }
        if (confirmUnfriend) {
          setConfirmUnfriend(false);
          return;
        }
        if (avatarPickerOpen) {
          setAvatarPickerOpen(false);
          return;
        }
        if (editingNick) {
          setEditingNick(false);
          return;
        }
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [userId, busy, ledgerOpen, beerPopupOpen, confirmDeleteOpen, confirmUnfriend, avatarPickerOpen, editingNick, onClose]);

  const activeGameMeta = GAME_CATALOG[selectedGame];
  const isActiveGamePlayable = isPlayableGameType(selectedGame);
  const gameSection = profile?.games?.[selectedGame] ?? null;

  const chartModel = useMemo(() => {
    if (!eloChartOpen || !profile || !gameSection) return null;
    return buildEloChartModel({
      seedKey: `${profile.user.id}:${selectedGame}`,
      history: gameSection.online.eloHistory,
      currentElo: gameSection.online.elo,
      peakElo: gameSection.online.peakElo,
      gamesPlayed: gameSection.online.gamesPlayed,
      wins: gameSection.online.wins,
      range: eloChartRange,
      nowMs: Date.now(),
      allowEstimatedHistory: selectedGame === 'bisca',
      width: 320,
      height: 128,
    });
  }, [eloChartOpen, profile, selectedGame, gameSection, eloChartRange]);

  const handleCheckUpdates = async () => {
    if (checkingUpdates) return;
    const startedAt = Date.now();
    const visitSeq = openVisitSeqRef.current;
    setCheckingUpdates(true);
    setUpdateCheckFeedback(null);
    const buildVersion =
      typeof __BISCAHUB_VERSION__ === 'string' && __BISCAHUB_VERSION__ !== '0.0.0'
        ? __BISCAHUB_VERSION__
        : null;
    let feedback: { tone: 'ok' | 'info' | 'error'; text: string } = {
      tone: 'ok',
      text: `Versione web aggiornata (${formatAppDisplayVersion(buildVersion)}).`,
    };
    let pendingUpdateEvent: ManualAppUpdateEventDetail | null = null;
    try {
      const bridge =
        typeof window !== 'undefined'
          ? (
              window as unknown as {
                Capacitor?: {
                  isNativePlatform?: () => boolean;
                  Plugins?: {
                    App?: {
                      getInfo?: () => Promise<{ version?: string; build?: string }>;
                    };
                  };
                };
              }
            ).Capacitor
          : undefined;
      const isNativeCapacitor = Boolean(bridge?.isNativePlatform?.());

      if (isNativeCapacitor) {
        if (typeof navigator !== 'undefined' && !navigator.onLine) {
          feedback = {
            tone: 'error',
            text: 'Connessione assente: impossibile controllare gli aggiornamenti.',
          };
        } else {
          let currentVersion = buildVersion ?? '1.0.0';
          let currentBuildCode: number | null = null;
          if (bridge?.Plugins?.App?.getInfo) {
            try {
              const info = await bridge.Plugins.App.getInfo();
              if (typeof info?.version === 'string' && info.version.trim().length > 0) {
                currentVersion = info.version.trim();
              }
              const parsedBuild = Number(info?.build);
              if (Number.isInteger(parsedBuild) && parsedBuild > 0) {
                currentBuildCode = parsedBuild;
              }
            } catch {
              // Fallback to build-time version
            }
          }
          const remote = await fetchLatestApkRelease();
          if (!remote) {
            feedback = {
              tone: 'error',
              text: 'Impossibile contattare il server aggiornamenti. Riprova.',
            };
          } else if (isRemoteReleaseNewer(currentVersion, currentBuildCode, remote)) {
            try {
              sessionStorage.removeItem('biscahub_dismissed_update_v1');
            } catch {
              // Ignore storage errors
            }
            pendingUpdateEvent = { currentVersion, remote };
            feedback = {
              tone: 'info',
              text: `Disponibile v${remote.version}: apri il banner per aggiornare.`,
            };
          } else {
            feedback = {
              tone: 'ok',
              text: `App già aggiornata (${formatAppDisplayVersion(currentVersion)}).`,
            };
          }
        }
      } else if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
        // Web / PWA update check via Service Worker
        const reg = await navigator.serviceWorker.getRegistration();
        if (reg) {
          await reg.update();
          if (reg.waiting) {
            reg.waiting.postMessage({ type: 'SKIP_WAITING' });
            feedback = {
              tone: 'info',
              text: 'Aggiornamento trovato: ricarica la pagina per applicarlo.',
            };
          } else if (reg.installing) {
            feedback = {
              tone: 'info',
              text: 'Aggiornamento trovato: ricarica la pagina per applicarlo.',
            };
          }
        }
      }
    } catch {
      feedback = {
        tone: 'error',
        text: 'Errore durante il controllo aggiornamenti. Riprova.',
      };
    } finally {
      const remainingMs = 1000 - (Date.now() - startedAt);
      if (remainingMs > 0) {
        await new Promise<void>((resolve) => setTimeout(resolve, remainingMs));
      }
      if (isModalOpenRef.current && openVisitSeqRef.current === visitSeq) {
        if (pendingUpdateEvent) {
          window.dispatchEvent(
            new CustomEvent<ManualAppUpdateEventDetail>(MANUAL_APP_UPDATE_CHECK_EVENT, {
              detail: pendingUpdateEvent,
            })
          );
        }
        setUpdateCheckFeedback(feedback);
        setCheckingUpdates(false);
      }
    }
  };

  if (!userId) return null;

  const nextNickChangeAt = profile?.nextNicknameChangeAt ?? null;
  const nickCooldownActive = Boolean(nextNickChangeAt && nextNickChangeAt > Date.now());

  const handleSubmitNickname = async (e: React.FormEvent) => {
    e.preventDefault();
    const check = validateNickname(nickDraft);
    if (!check.ok) {
      setNickError(check.message);
      return;
    }
    setNickError(null);
    setNickSuccess(null);
    const res = await onSaveNickname(check.nickname);
    if (!res.ok) {
      setNickError(res.message);
      return;
    }
    setEditingNick(false);
    setNickSuccess('Nickname aggiornato!');
    if (userId) {
      void loadProfile(userId);
    }
  };

  const handleConfirmDelete = async () => {
    setDeleteError(null);
    const res = await onDeleteAccount();
    if (!res.ok) {
      setDeleteError(res.message);
      return;
    }
    setConfirmDeleteOpen(false);
    onClose();
  };

  const handleOpenBeerLedger = () => {
    if (!profile?.user.isCreator || !profile.isSelf) return;
    setLedgerOpen(true);
    void loadBeerLedger(profile.user.id);
  };

  const effectiveFriendStatus: FriendshipStatus =
    friendStatusOverride ?? profile?.friendshipStatus ?? 'none';

  const handleFriendHeaderAction = async () => {
    if (!profile || profile.isSelf || !isViewerLoggedIn || friendBusy) return;
    if (effectiveFriendStatus === 'accepted' && !confirmUnfriend) {
      setConfirmUnfriend(true);
      setFriendError(null);
      return;
    }
    setFriendBusy(true);
    setFriendError(null);
    try {
      if (effectiveFriendStatus === 'none') {
        const res = await sendFriendRequest(profile.user.id);
        setFriendStatusOverride(res.friendshipStatus);
      } else if (effectiveFriendStatus === 'pending_incoming') {
        const res = await respondFriendRequest(profile.user.id, 'accept');
        setFriendStatusOverride(res.friendshipStatus);
      } else if (effectiveFriendStatus === 'pending_outgoing') {
        const res = await removeFriend(profile.user.id);
        setFriendStatusOverride(res.friendshipStatus);
      } else if (effectiveFriendStatus === 'accepted') {
        const res = await removeFriend(profile.user.id);
        setFriendStatusOverride(res.friendshipStatus);
        setConfirmUnfriend(false);
      }
      onFriendsChanged?.();
    } catch (err) {
      setFriendError(
        err instanceof AccountApiError
          ? err.message
          : 'Operazione amicizia non riuscita. Riprova.'
      );
    } finally {
      setFriendBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[65] flex items-center justify-center bg-black/80 p-3 sm:p-4 animate-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="account-profile-title"
      data-testid="account-profile-modal"
      onClick={(e) => {
        if (e.target === e.currentTarget && !busy) onClose();
      }}
    >
      <div
        className={`w-full max-w-2xl max-h-[90dvh] flex flex-col rounded-xl bg-[#19120d] text-[#f5ecd8] overflow-hidden border animate-modal-panel ${
          profile?.user.isCreator
            ? 'border-[#f5d078]/70 shadow-[0_0_40px_rgba(212,167,74,0.2)]'
            : 'border-[#d4a74a]/45 shadow-2xl'
        }`}
      >
        {/* Header */}
        <div
          className={`flex items-start justify-between gap-3 px-4 sm:px-6 py-4 border-b shrink-0 ${
            profile?.user.isCreator
              ? 'border-[#d4a74a]/35 bg-gradient-to-r from-[#261a0e] via-[#1a120a] to-[#140e0a]'
              : 'border-white/10 bg-[#140e0a]'
          }`}
        >
          <div className="flex items-center gap-3 min-w-0">
            {profile?.isSelf && !isInOnlineRoom && onSaveAvatar ? (
              <button
                type="button"
                data-testid="profile-avatar-edit-btn"
                disabled={busy || avatarSaving}
                onClick={() => {
                  setEditingNick(false);
                  setConfirmDeleteOpen(false);
                  setAvatarError(null);
                  setAvatarSuccess(null);
                  setAvatarPickerOpen((prev) => !prev);
                }}
                title="Cambia avatar"
                aria-label="Cambia avatar"
                className="relative shrink-0 rounded-full hover:scale-[1.04] transition-transform cursor-pointer disabled:opacity-60"
              >
                <PlayerAvatar
                  avatarId={profile.user.avatarId}
                  isCreator={profile.user.isCreator}
                  size="lg"
                />
                <span
                  aria-hidden="true"
                  className="absolute -bottom-0.5 -right-0.5 w-5 h-5 rounded-full bg-[#2a1d0d] border border-[#f5d078]/75 text-[#f5d078] flex items-center justify-center shadow"
                >
                  <Edit3 className="w-2.5 h-2.5" />
                </span>
              </button>
            ) : (
              <PlayerAvatar
                avatarId={profile?.user.avatarId}
                isCreator={profile?.user.isCreator}
                size="lg"
              />
            )}
            <div className="min-w-0">
              <div className="flex items-center gap-2 min-w-0">
                <h2
                  id="account-profile-title"
                  className={`font-display text-xl sm:text-2xl font-bold truncate ${
                    profile?.user.isCreator ? 'text-[#f5d078]' : 'text-[#fdf8ec]'
                  }`}
                >
                  {profile ? profile.user.nickname : 'Profilo Giocatore'}
                </h2>
                {profile && (
                  <PlayerIdentityBadge
                    isCreator={profile.user.isCreator}
                    hideCreatorEmblem
                    titleCode={profile.user.titleCode}
                    verified
                    size="md"
                  />
                )}
                {profile && !profile.isSelf && !profile.user.isCreator && (
                  <span className="hidden sm:inline-flex items-center px-2 py-0.5 rounded-full bg-white/5 border border-white/10 text-[10px] font-medium text-[#cbbba0] shrink-0">
                    Profilo pubblico
                  </span>
                )}
              </div>
              {profile && (
                <p className="text-[11px] text-[#9e8d73] mt-0.5">
                  A bordo dal {formatItalianDate(profile.user.createdAt)}
                </p>
              )}
            </div>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            {isViewerLoggedIn && profile && !profile.isSelf && !isSelfFallback && (
              effectiveFriendStatus === 'accepted' && confirmUnfriend ? (
                <div className="inline-flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    data-testid="profile-friend-confirm-remove-btn"
                    disabled={friendBusy}
                    onClick={() => void handleFriendHeaderAction()}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-[#f87171]/60 bg-[#3a1414] text-[#fecaca] hover:bg-[#4c1a1a] text-xs font-semibold transition-colors disabled:opacity-50 cursor-pointer shrink-0"
                  >
                    Rimuovi?
                  </button>
                  <button
                    type="button"
                    disabled={friendBusy}
                    onClick={() => setConfirmUnfriend(false)}
                    aria-label="Annulla rimozione amico"
                    className="p-1.5 rounded-lg border border-white/15 bg-[#1b140e] text-[#cbbba0] hover:text-white hover:bg-white/10 transition-colors cursor-pointer shrink-0"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  data-testid="profile-friend-action-btn"
                  disabled={friendBusy}
                  onClick={() => void handleFriendHeaderAction()}
                  title={
                    effectiveFriendStatus === 'accepted'
                      ? 'Amici (clicca per rimuovere)'
                      : effectiveFriendStatus === 'pending_outgoing'
                        ? 'Richiesta inviata (clicca per annullare)'
                        : effectiveFriendStatus === 'pending_incoming'
                          ? 'Accetta richiesta di amicizia'
                          : 'Aggiungi agli amici'
                  }
                  aria-label={
                    effectiveFriendStatus === 'accepted'
                      ? 'Amici'
                      : effectiveFriendStatus === 'pending_outgoing'
                        ? 'Richiesta in attesa'
                        : effectiveFriendStatus === 'pending_incoming'
                          ? 'Accetta richiesta di amicizia'
                          : 'Aggiungi agli amici'
                  }
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-xs font-semibold transition-colors disabled:opacity-50 cursor-pointer shrink-0 ${
                    effectiveFriendStatus === 'accepted'
                      ? 'bg-[#0f291c] border-[#34d399]/50 text-[#6ee7b7] hover:bg-[#173626]'
                      : effectiveFriendStatus === 'pending_incoming'
                        ? 'bg-[#d4a74a] border-[#f5d078] text-[#140e09] hover:bg-[#e5b95f]'
                        : effectiveFriendStatus === 'pending_outgoing'
                          ? 'bg-[#231910] border-white/15 text-[#cbbba0] hover:text-white hover:border-white/30'
                          : 'bg-[#2a1d0d] border-[#d4a74a]/55 text-[#f5d078] hover:bg-[#382610] hover:border-[#f5d078]'
                  }`}
                >
                  {effectiveFriendStatus === 'accepted' ? (
                    <>
                      <Users className="w-3.5 h-3.5" />
                      <span className="hidden sm:inline">Amici</span>
                    </>
                  ) : effectiveFriendStatus === 'pending_incoming' ? (
                    <>
                      <UserCheck className="w-3.5 h-3.5" />
                      <span>Accetta</span>
                    </>
                  ) : effectiveFriendStatus === 'pending_outgoing' ? (
                    <>
                      <Clock className="w-3.5 h-3.5" />
                      <span className="hidden sm:inline">In attesa</span>
                    </>
                  ) : (
                    <>
                      <UserPlus className="w-3.5 h-3.5" />
                      <span className="hidden sm:inline">Aggiungi</span>
                    </>
                  )}
                </button>
              )
            )}
            {profile?.user.isCreator && profile.isSelf && (
              <button
                type="button"
                data-testid="creator-beer-ledger-btn"
                onClick={handleOpenBeerLedger}
                title="Registro delle birre"
                aria-label="Registro delle birre"
                className="p-2 rounded-lg text-[#f5d078] bg-[#2a1d0d] border border-[#d4a74a]/45 hover:bg-[#382610] hover:border-[#f5d078]/80 transition-colors cursor-pointer shrink-0"
              >
                <ScrollText className="w-4 h-4" />
              </button>
            )}
            <button
              type="button"
              disabled={busy}
              onClick={onClose}
              aria-label="Chiudi profilo"
              className="p-2 rounded-lg text-[#cbbba0] hover:text-white hover:bg-white/10 disabled:opacity-40 cursor-pointer shrink-0"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Scrollable Body */}
        <div className="flex-1 overflow-y-auto px-4 sm:px-6 py-4 sm:py-5 space-y-5">
          {avatarSuccess && !avatarPickerOpen && (
            <div className="rounded-lg bg-[#0f2419] border border-[#34d399]/40 px-3 py-2 text-xs text-[#6ee7b7] flex items-center justify-between gap-2">
              <span>{avatarSuccess}</span>
              <button
                type="button"
                onClick={() => setAvatarSuccess(null)}
                aria-label="Chiudi avviso avatar"
                className="p-0.5 text-[#6ee7b7]/80 hover:text-white cursor-pointer shrink-0"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {avatarPickerOpen && profile?.isSelf && !isInOnlineRoom && onSaveAvatar && (() => {
            const isUnlimitedAvatar = Boolean(profile.user.isCreator);
            const remaining =
              typeof profile.avatarChangesRemaining24h === 'number'
                ? profile.avatarChangesRemaining24h
                : AVATAR_CHANGE_MAX_PER_24H;
            const currentAvatarId = profile.user.avatarId ?? null;
            const handleSelectAvatar = async (nextId: AvatarId | null) => {
              if (avatarSaving || busy) return;
              if (nextId === currentAvatarId) {
                setAvatarPickerOpen(false);
                return;
              }
              if (!isUnlimitedAvatar && remaining <= 0) {
                setAvatarError('Hai già usato tutti i 3 cambi avatar delle ultime 24 ore.');
                return;
              }
              setAvatarSaving(true);
              setAvatarError(null);
              try {
                const res = await onSaveAvatar(nextId);
                if (res.ok) {
                  setAvatarPickerOpen(false);
                  setAvatarSuccess('Avatar aggiornato.');
                  void loadProfile(profile.user.id);
                } else {
                  setAvatarError(res.message);
                }
              } finally {
                setAvatarSaving(false);
              }
            };
            return (
              <div
                data-testid="profile-avatar-picker"
                className="rounded-xl bg-[#110c09] border border-[#d4a74a]/45 p-3.5 space-y-3"
              >
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <div className="text-xs font-semibold uppercase tracking-wider text-[#f5d078]">
                      Scegli Avatar
                    </div>
                    <div className="text-[11px] text-[#a6957a] mt-0.5">
                      {isUnlimitedAvatar ? (
                        <>
                          Cambi: <span className="font-semibold text-[#f5d078]">Illimitati</span>
                        </>
                      ) : (
                        <>
                          Cambi rimasti (24h):{' '}
                          <span className="font-mono-num font-bold text-[#fdf8ec]">
                            {remaining}/{AVATAR_CHANGE_MAX_PER_24H}
                          </span>
                          {remaining <= 0 && profile.nextAvatarChangeAt ? (
                            <> · Prossimo dal {formatItalianDate(profile.nextAvatarChangeAt)}</>
                          ) : null}
                        </>
                      )}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setAvatarPickerOpen(false)}
                    aria-label="Chiudi scelta avatar"
                    className="p-1.5 rounded-lg text-[#cbbba0] hover:text-white hover:bg-white/10 cursor-pointer shrink-0"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>

                {avatarError && (
                  <div className="rounded-lg bg-[#2a1212] border border-[#f87171]/40 px-3 py-1.5 text-xs text-[#fca5a5]">
                    {avatarError}
                  </div>
                )}

                <div className="grid grid-cols-3 sm:grid-cols-5 gap-2">
                  <button
                    type="button"
                    disabled={
                      avatarSaving ||
                      busy ||
                      (!isUnlimitedAvatar && remaining <= 0 && currentAvatarId !== null)
                    }
                    onClick={() => void handleSelectAvatar(null)}
                    className={`flex flex-col items-center gap-1.5 p-2 rounded-xl border text-center transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${
                      currentAvatarId === null
                        ? 'border-[#f5d078] bg-[#2a1d0d] ring-1 ring-[#f5d078]/60 text-[#f5d078]'
                        : 'border-white/10 bg-[#19120d] text-[#cbbba0] hover:border-[#d4a74a]/45 hover:text-[#fdf8ec]'
                    }`}
                  >
                    <PlayerAvatar avatarId={null} isCreator={profile.user.isCreator} size="md" />
                    <span className="text-[10px] font-medium leading-tight">
                      {profile.user.isCreator ? 'Admin' : 'Predefinito'}
                    </span>
                  </button>
                  {AVATAR_CATALOG.map((opt) => {
                    const active = currentAvatarId === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        disabled={
                          avatarSaving ||
                          busy ||
                          (!isUnlimitedAvatar && remaining <= 0 && !active)
                        }
                        onClick={() => void handleSelectAvatar(opt.id)}
                        className={`flex flex-col items-center gap-1.5 p-2 rounded-xl border text-center transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${
                          active
                            ? 'border-[#f5d078] bg-[#2a1d0d] ring-1 ring-[#f5d078]/60 text-[#f5d078]'
                            : 'border-white/10 bg-[#19120d] text-[#cbbba0] hover:border-[#d4a74a]/45 hover:text-[#fdf8ec]'
                        }`}
                      >
                        <PlayerAvatar avatarId={opt.id} size="md" />
                        <span className="text-[10px] font-medium leading-tight line-clamp-2">
                          {opt.label}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })()}

          {friendError && (
            <div
              role="alert"
              className="rounded-lg bg-[#2a1212] border border-[#f87171]/45 px-3 py-2 text-xs text-[#fca5a5] flex items-center justify-between gap-2"
            >
              <span>{friendError}</span>
              <button
                type="button"
                onClick={() => setFriendError(null)}
                aria-label="Chiudi errore amicizia"
                className="p-0.5 text-[#fca5a5]/80 hover:text-white cursor-pointer shrink-0"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}
          {loading && !profile && (
            <div
              className="space-y-4 py-1"
              role="status"
              aria-label="Caricamento profilo..."
            >
              <div className="grid grid-cols-3 gap-1.5 p-1 rounded-xl bg-[#110c09] border border-white/10">
                <div className="skeleton-bar h-8 rounded-lg" />
                <div className="skeleton-bar h-8 rounded-lg" />
                <div className="skeleton-bar h-8 rounded-lg" />
              </div>
              <div className="rounded-xl bg-[#140e0a] border border-white/10 p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <div className="skeleton-bar h-4 w-28 rounded" />
                  <div className="skeleton-bar h-6 w-20 rounded" />
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                  {Array.from({ length: 4 }).map((_, i) => (
                    <div
                      key={i}
                      className="rounded-lg bg-[#19120d] border border-white/8 p-3 space-y-2"
                    >
                      <div className="skeleton-bar h-2.5 w-14 rounded" />
                      <div className="skeleton-bar h-5 w-12 rounded" />
                    </div>
                  ))}
                </div>
              </div>
              <div className="rounded-xl bg-[#140e0a] border border-white/10 p-4 space-y-2.5">
                <div className="skeleton-bar h-3.5 w-32 rounded" />
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                  {Array.from({ length: 6 }).map((_, i) => (
                    <div key={i} className="skeleton-bar h-11 rounded-lg" />
                  ))}
                </div>
              </div>
            </div>
          )}

          {loadError && !profile && (
            <div className="rounded-xl bg-[#2a1212] border border-[#f87171]/40 p-4 text-center space-y-3">
              <p className="text-xs text-[#fca5a5]">{loadError}</p>
              <div className="flex flex-wrap items-center justify-center gap-2">
                <button
                  type="button"
                  onClick={() => void loadProfile(userId)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#d4a74a] text-[#140e09] text-xs font-semibold hover:bg-[#e5b95f] cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  Riprova
                </button>
                {isSelfFallback && !isInOnlineRoom && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      void onLogout().then(() => onClose());
                    }}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-white/20 text-xs font-medium text-[#f5ecd8] hover:bg-white/10 cursor-pointer"
                  >
                    <LogOut className="w-3.5 h-3.5" />
                    Logout
                  </button>
                )}
              </div>
            </div>
          )}

          {profile && (
            <>
              {/* Game Tabs */}
              <div
                role="tablist"
                aria-label="Statistiche per gioco"
                className="grid grid-cols-3 gap-1.5 p-1 rounded-xl bg-[#110c09] border border-white/10"
              >
                {ALL_GAME_TYPES.map((gid) => {
                  const game = GAME_CATALOG[gid];
                  const playable = isPlayableGameType(gid);
                  const active = gid === selectedGame;
                  return (
                    <button
                      key={gid}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      onClick={() => {
                        if (gid === selectedGame) return;
                        setSelectedGame(gid);
                        setBadgeScope('online');
                        setEloChartOpen(false);
                        setEloChartRange('7d');
                        setSelectedChartIdx(null);
                      }}
                      className={`min-w-0 py-2 px-1 sm:px-2 rounded-lg text-[11px] sm:text-xs font-semibold transition-colors cursor-pointer flex flex-col sm:flex-row items-center justify-center gap-0.5 sm:gap-1 ${
                        active
                          ? 'bg-[#d4a74a] text-[#140e09]'
                          : 'text-[#cbbba0] hover:text-white hover:bg-white/5'
                      }`}
                    >
                      <span className="truncate max-w-full">{game.label}</span>
                      {!playable && (
                        <span
                          className={`text-[9px] uppercase tracking-wider px-1.5 py-0.2 rounded ${
                            active
                              ? 'bg-[#140e09]/15 text-[#140e09]'
                              : 'bg-white/5 text-[#8f7e64]'
                          }`}
                        >
                          Presto
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>

              {!isActiveGamePlayable && (
                <div className="rounded-xl bg-[#110c09] border border-white/10 p-5 text-center space-y-1.5">
                  <div className="font-display text-base font-bold text-[#e7c97f]">
                    {activeGameMeta.label} — In arrivo
                  </div>
                  <p className="text-xs text-[#a6957a]">
                    Le statistiche online, offline e la classifica ELO di {activeGameMeta.label} si attiveranno appena il gioco salirà a bordo.
                  </p>
                </div>
              )}

              {isActiveGamePlayable && gameSection && (
                <>
                  {/* Hero ELO & Rank Card */}
                  <div className="rounded-xl bg-gradient-to-br from-[#231910] via-[#19120d] to-[#120d09] border border-[#d4a74a]/40 p-4 space-y-3">
                    <div className="flex items-center justify-between gap-3">
                      <div className="flex items-center gap-3.5 min-w-0">
                        <div className="w-12 h-12 rounded-xl bg-[#d4a74a]/15 border border-[#d4a74a]/50 flex items-center justify-center shrink-0">
                          <Trophy className="w-6 h-6 text-[#f5d078]" />
                        </div>
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            {gameSection.online.titleCode ? (
                              <PirateTitleTag
                                code={gameSection.online.titleCode}
                                showLabel
                                size="md"
                                className="normal-case tracking-normal"
                              />
                            ) : (
                              <span className="text-xs uppercase tracking-wider font-semibold text-[#d4a74a]">
                                {getEloTier(gameSection.online.elo).label}
                              </span>
                            )}
                          </div>
                          <div className="flex flex-wrap items-baseline gap-2.5 mt-1">
                            <div className="inline-flex items-baseline gap-1.5">
                              <span className="font-mono-num text-2xl sm:text-3xl font-bold text-[#f5d078]">
                                {gameSection.online.elo}
                              </span>
                              <span className="text-[11px] font-semibold uppercase tracking-wider text-[#b4a489]">
                                ELO
                              </span>
                            </div>
                            {gameSection.online.leaderboardEligible &&
                            gameSection.online.rank !== null ? (
                              <span
                                data-testid="profile-rank-badge"
                                className="inline-flex items-center px-2 py-0.5 rounded-full bg-[#0f291c] border border-[#34d399]/50 text-xs font-mono-num font-bold text-[#6ee7b7]"
                              >
                                #{gameSection.online.rank}
                              </span>
                            ) : (
                              <span className="text-xs font-mono-num text-[#cbbba0]">
                                {gameSection.online.gamesPlayed}/{LEADERBOARD_MIN_GAMES} partite per la classifica
                              </span>
                            )}
                            {typeof gameSection.online.peakElo === 'number' &&
                              gameSection.online.peakElo > gameSection.online.elo && (
                                <span className="text-[11px] font-mono-num text-[#9e8d73]">
                                  Peak {gameSection.online.peakElo}
                                </span>
                              )}
                          </div>
                        </div>
                      </div>
                      <button
                        type="button"
                        data-testid="elo-chart-toggle-btn"
                        aria-expanded={eloChartOpen}
                        aria-label={eloChartOpen ? 'Nascondi andamento ELO' : 'Mostra andamento ELO'}
                        title={eloChartOpen ? 'Nascondi andamento ELO' : 'Andamento ELO'}
                        onClick={() => {
                          if (!eloChartOpen) {
                            setEloChartRange('7d');
                            setSelectedChartIdx(null);
                            setEloChartOpen(true);
                          } else {
                            setEloChartOpen(false);
                          }
                        }}
                        className={`p-2 rounded-lg border transition-colors cursor-pointer shrink-0 ${
                          eloChartOpen
                            ? 'bg-[#d4a74a] border-[#f5d078] text-[#140e09]'
                            : 'bg-[#2a1d0d] border-[#d4a74a]/65 text-[#f5d078] hover:bg-[#382610] hover:border-[#f5d078]'
                        }`}
                      >
                        <TrendingUp className="w-4 h-4" />
                      </button>
                    </div>

                    {eloChartOpen && (() => {
                      if (!chartModel) {
                        return (
                          <div
                            data-testid="elo-chart-empty"
                            className="pt-3 border-t border-[#d4a74a]/20 text-[11px] text-[#a6957a] text-center py-2"
                          >
                            L&apos;andamento ELO apparirà dopo la prima partita classificata.
                          </div>
                        );
                      }
                      const scrubChartFromClientX = (
                        clientX: number,
                        svgEl: SVGSVGElement
                      ) => {
                        if (chartModel.nodes.length === 0) return;
                        let svgX: number;
                        const ctm =
                          typeof svgEl.getScreenCTM === 'function' ? svgEl.getScreenCTM() : null;
                        if (ctm && typeof svgEl.createSVGPoint === 'function') {
                          const pt = svgEl.createSVGPoint();
                          pt.x = clientX;
                          pt.y = 0;
                          svgX = pt.matrixTransform(ctm.inverse()).x;
                        } else {
                          const rect = svgEl.getBoundingClientRect();
                          if (rect.width <= 0) return;
                          svgX = ((clientX - rect.left) / rect.width) * 320;
                        }
                        const nearest = findNearestEloChartNodeIndex(chartModel.nodes, svgX);
                        setSelectedChartIdx(nearest);
                      };
                      const periodDeltaText =
                        chartModel.periodDelta > 0
                          ? `+${chartModel.periodDelta}`
                          : String(chartModel.periodDelta);
                      const periodDeltaColor =
                        chartModel.periodDelta > 0
                          ? 'text-[#6ee7b7]'
                          : chartModel.periodDelta < 0
                            ? 'text-[#fca5a5]'
                            : 'text-[#cbbba0]';
                      const activeIdx =
                        selectedChartIdx !== null && selectedChartIdx < chartModel.nodes.length
                          ? selectedChartIdx
                          : Math.max(0, chartModel.nodes.length - 1);
                      const activeNode =
                        chartModel.nodes.length > 0 ? chartModel.nodes[activeIdx] : null;
                      const activeNodeTag = activeNode ? getEloChartNodeTag(activeNode) : null;

                      return (
                        <div
                          data-testid="elo-chart-panel"
                          className="pt-3 border-t border-[#d4a74a]/20 space-y-2"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                            <div
                              role="group"
                              aria-label="Periodo grafico ELO"
                              className="inline-flex items-center gap-1 rounded-lg bg-[#110c09] border border-white/10 p-0.5"
                            >
                              {ELO_CHART_RANGES.map((opt) => {
                                const isActiveRange = eloChartRange === opt.value;
                                return (
                                  <button
                                    key={opt.value}
                                    type="button"
                                    data-testid={`elo-chart-range-${opt.value}`}
                                    aria-pressed={isActiveRange}
                                    onClick={() => setEloChartRange(opt.value)}
                                    className={`px-2 py-0.5 rounded-md text-[10.5px] font-semibold whitespace-nowrap transition-colors cursor-pointer ${
                                      isActiveRange
                                        ? 'bg-[#d4a74a] text-[#140e09]'
                                        : 'text-[#a6957a] hover:text-[#fdf8ec]'
                                    }`}
                                  >
                                    {opt.label}
                                  </button>
                                );
                              })}
                            </div>
                            {!chartModel.isEmptyForRange && (
                              <span
                                data-testid="elo-chart-period-summary"
                                className="font-mono-num text-[#a6957a] flex items-center gap-1.5"
                              >
                                <strong className={periodDeltaColor}>{periodDeltaText}</strong>
                                <span>
                                  · <strong className="text-[#e6dac3]">{chartModel.matchCount}</strong>{' '}
                                  {chartModel.matchCount === 1 ? 'partita' : 'partite'}
                                </span>
                              </span>
                            )}
                          </div>

                          {chartModel.isEmptyForRange || !activeNode ? (
                            <div
                              data-testid="elo-chart-range-empty"
                              className="text-[11px] text-[#a6957a] text-center py-5"
                            >
                              Nessuna partita classificata in questo periodo.
                            </div>
                          ) : (
                            <>
                              <div className="flex items-center justify-end text-[11px]">
                                <span
                                  data-testid="elo-chart-readout"
                                  className="font-mono-num text-[#e6dac3] flex flex-wrap items-center justify-end gap-1.5"
                                >
                                  <strong className="text-[#f5d078]">{activeNode.elo} ELO</strong>
                                  {!activeNode.isBaseline && !activeNode.isEstimated && (
                                    <span
                                      className={
                                        activeNode.delta > 0
                                          ? 'text-[#6ee7b7]'
                                          : activeNode.delta < 0
                                            ? 'text-[#fca5a5]'
                                            : 'text-[#cbbba0]'
                                      }
                                    >
                                      {activeNode.delta > 0
                                        ? `+${activeNode.delta}`
                                        : String(activeNode.delta)}
                                    </span>
                                  )}
                                  {!activeNode.isBaseline &&
                                    !activeNode.isEstimated &&
                                    activeNode.recordedAt > 0 && (
                                      <span className="text-[#9e8d73]">
                                        ·{' '}
                                        {formatEloChartReadoutDate(
                                          activeNode.recordedAt,
                                          chartModel.isSubDaySpan
                                        )}
                                      </span>
                                    )}
                                  {activeNodeTag && (
                                    <span className="text-[#9e8d73]">· {activeNodeTag}</span>
                                  )}
                                </span>
                              </div>
                              <svg
                                data-testid="elo-chart-svg"
                                viewBox="0 0 320 128"
                                className="w-full h-32 select-none overflow-visible cursor-crosshair touch-none"
                                role="img"
                                aria-label="Grafico andamento ELO"
                                onPointerDown={(e) => {
                                  if (e.pointerType !== 'mouse') {
                                    try {
                                      e.currentTarget.setPointerCapture(e.pointerId);
                                    } catch {
                                      // Ignore capture failures on synthetic events
                                    }
                                  }
                                  scrubChartFromClientX(e.clientX, e.currentTarget);
                                }}
                                onPointerMove={(e) => {
                                  if (e.pointerType === 'mouse' || e.buttons > 0) {
                                    scrubChartFromClientX(e.clientX, e.currentTarget);
                                  }
                                }}
                              >
                                <defs>
                                  <linearGradient id={eloChartFillId} x1="0" y1="0" x2="0" y2="1">
                                    <stop offset="0%" stopColor="#f5d078" stopOpacity="0.28" />
                                    <stop offset="100%" stopColor="#f5d078" stopOpacity="0.01" />
                                  </linearGradient>
                                </defs>
                                {/* 3-level horizontal reference gridlines (max, mid, min) */}
                                <line
                                  x1={chartModel.plotLeft}
                                  y1={chartModel.plotTop}
                                  x2={chartModel.plotRight}
                                  y2={chartModel.plotTop}
                                  stroke="rgba(255,255,255,0.08)"
                                  strokeWidth="1"
                                />
                                <line
                                  x1={chartModel.plotLeft}
                                  y1={chartModel.midLineY}
                                  x2={chartModel.plotRight}
                                  y2={chartModel.midLineY}
                                  stroke="rgba(255,255,255,0.06)"
                                  strokeWidth="1"
                                  strokeDasharray="2 3"
                                />
                                <line
                                  x1={chartModel.plotLeft}
                                  y1={chartModel.plotBottom}
                                  x2={chartModel.plotRight}
                                  y2={chartModel.plotBottom}
                                  stroke="rgba(255,255,255,0.08)"
                                  strokeWidth="1"
                                />
                                <text
                                  x={chartModel.plotLeft - 5}
                                  y={chartModel.plotTop + 3}
                                  textAnchor="end"
                                  fill="#9e8d73"
                                  fontSize="8.5"
                                  className="font-mono-num"
                                >
                                  {chartModel.maxY}
                                </text>
                                {chartModel.maxY - chartModel.minY >= 20 && (
                                  <text
                                    x={chartModel.plotLeft - 5}
                                    y={chartModel.midLineY + 3}
                                    textAnchor="end"
                                    fill="#85755d"
                                    fontSize="8"
                                    className="font-mono-num"
                                  >
                                    {chartModel.midY}
                                  </text>
                                )}
                                <text
                                  x={chartModel.plotLeft - 5}
                                  y={chartModel.plotBottom + 3}
                                  textAnchor="end"
                                  fill="#9e8d73"
                                  fontSize="8.5"
                                  className="font-mono-num"
                                >
                                  {chartModel.minY}
                                </text>
                                {chartModel.peakLineY !== null && (
                                  <>
                                    <line
                                      x1={chartModel.plotLeft}
                                      y1={chartModel.peakLineY}
                                      x2={chartModel.plotRight}
                                      y2={chartModel.peakLineY}
                                      stroke="rgba(245,208,120,0.35)"
                                      strokeWidth="1"
                                      strokeDasharray="3 3"
                                    />
                                    <text
                                      x={chartModel.plotRight - 2}
                                      y={Math.max(9, chartModel.peakLineY - 3)}
                                      textAnchor="end"
                                      fill="#d4a74a"
                                      fontSize="8.5"
                                      className="font-mono-num"
                                    >
                                      Peak {chartModel.peakElo}
                                    </text>
                                  </>
                                )}
                                {chartModel.areaPath && (
                                  <path d={chartModel.areaPath} fill={`url(#${eloChartFillId})`} />
                                )}
                                {chartModel.hasEstimatedHistory ? (
                                  <>
                                    {chartModel.estimatedLinePath && (
                                      <path
                                        d={chartModel.estimatedLinePath}
                                        fill="none"
                                        stroke="#cbbba0"
                                        strokeWidth="1.75"
                                        strokeDasharray="3 3"
                                        strokeOpacity="0.7"
                                        strokeLinecap="round"
                                        strokeLinejoin="round"
                                      />
                                    )}
                                    {chartModel.realLinePath && (
                                      <path
                                        d={chartModel.realLinePath}
                                        fill="none"
                                        stroke="#f5d078"
                                        strokeWidth="2.1"
                                        strokeLinecap="round"
                                        strokeLinejoin="round"
                                      />
                                    )}
                                  </>
                                ) : (
                                  chartModel.linePath && (
                                    <path
                                      d={chartModel.linePath}
                                      fill="none"
                                      stroke="#f5d078"
                                      strokeWidth="2.1"
                                      strokeLinecap="round"
                                      strokeLinejoin="round"
                                    />
                                  )
                                )}
                                {/* Chess.com-style vertical guide + single active marker on the continuous curve */}
                                <line
                                  x1={activeNode.x}
                                  y1={chartModel.plotTop}
                                  x2={activeNode.x}
                                  y2={chartModel.plotBottom}
                                  stroke="rgba(245,208,120,0.34)"
                                  strokeWidth="1"
                                  strokeDasharray="2 2"
                                />
                                <circle
                                  cx={activeNode.x}
                                  cy={activeNode.y}
                                  r="7"
                                  fill="rgba(245,208,120,0.18)"
                                />
                                <circle
                                  cx={activeNode.x}
                                  cy={activeNode.y}
                                  r="3.6"
                                  fill="#fef08a"
                                  stroke="#19120d"
                                  strokeWidth="1.4"
                                />
                                {/* X-axis time / date ticks */}
                                {chartModel.xTicks.map((tick, tickIdx) => (
                                  <text
                                    key={`${tick.label}-${tickIdx}`}
                                    x={tick.x}
                                    y="122"
                                    textAnchor={tick.anchor}
                                    fill="#9e8d73"
                                    fontSize="8.5"
                                    className="font-mono-num"
                                  >
                                    {tick.label}
                                  </text>
                                ))}
                              </svg>
                            </>
                          )}
                        </div>
                      );
                    })()}
                  </div>

                  {/* Online Stats */}
                  <section className="space-y-2.5">
                    <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-[#d4a74a]">
                      <Globe className="w-3.5 h-3.5" />
                      Statistiche Online
                    </div>
                    <div
                      className={`grid grid-cols-2 ${
                        selectedGame === 'bisca' ||
                        selectedGame === 'tressette_perdere' ||
                        selectedGame === 'briscola_chiamata'
                          ? 'sm:grid-cols-4'
                          : 'sm:grid-cols-3'
                      } gap-2.5`}
                    >
                      <StatTile label="Partite" value={String(gameSection.online.gamesPlayed)} />
                      <StatTile
                        label="Vittorie"
                        value={`${gameSection.online.wins} (${gameSection.online.winRate}%)`}
                      />
                      {selectedGame !== 'tressette_perdere' &&
                        selectedGame !== 'briscola_chiamata' && (
                        <StatTile
                          label="Serie vittorie max"
                          value={String(gameSection.online.bestWinStreak)}
                          sub={
                            gameSection.online.currentWinStreak > 0
                              ? `Attuale: ${gameSection.online.currentWinStreak}`
                              : undefined
                          }
                        />
                      )}
                      {selectedGame === 'bisca' && gameSection.online.bisca && (
                        <StatTile
                          label="Dichiarazioni esatte"
                          value={`${gameSection.online.bisca.exactBidRate}%`}
                          sub={`${gameSection.online.bisca.exactBids}/${gameSection.online.bisca.roundsPlayed} round`}
                        />
                      )}
                      {selectedGame === 'tressette_perdere' && gameSection.online.tressette && (
                        <>
                          <StatTile
                            label="Punti medi / mano"
                            value={String(gameSection.online.tressette.avgPointsPerHand)}
                            sub={`${gameSection.online.tressette.handsPlayed} ${
                              gameSection.online.tressette.handsPlayed === 1 ? 'mano' : 'mani'
                            }`}
                          />
                          <StatTile
                            label="Sconfitte"
                            value={String(gameSection.online.tressette.timesLast)}
                          />
                        </>
                      )}
                      {selectedGame === 'briscola_chiamata' && gameSection.online.briscola && (
                        <>
                          <StatTile
                            label="Aste riuscite"
                            value={`${gameSection.online.briscola.auctionSuccessRate}%`}
                            sub={`${gameSection.online.briscola.auctionsSucceeded}/${gameSection.online.briscola.auctionsWon} aste`}
                          />
                          <StatTile
                            label="Sconfitte"
                            value={String(gameSection.online.briscola.timesLast)}
                          />
                        </>
                      )}
                    </div>
                  </section>

                  {/* Offline Stats split by Bot Difficulty */}
                  <section className="space-y-2.5">
                    <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-[#d4a74a]">
                      <Bot className="w-3.5 h-3.5" />
                      Statistiche Offline
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      {BOT_DIFFICULTY_ROWS.map(({ key, label }) => {
                        const off = gameSection.offlineByDifficulty[key] ?? {
                          gamesPlayed: 0,
                          wins: 0,
                          winRate: 0,
                          bestWinStreak: 0,
                        };
                        return (
                          <div
                            key={key}
                            className="rounded-lg bg-[#110c09] border border-white/10 p-3 space-y-2"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-xs font-semibold text-[#e7c97f]">{label}</span>
                              <span className="font-mono-num text-[11px] text-[#9e8d73]">
                                {off.gamesPlayed} {off.gamesPlayed === 1 ? 'partita' : 'partite'}
                              </span>
                            </div>
                            <div className="space-y-1 text-[11px] font-mono-num">
                              <div className="flex justify-between">
                                <span className="text-[#9e8d73]">Vittorie</span>
                                <span className="text-[#fdf8ec]">
                                  {off.wins} ({off.winRate}%)
                                </span>
                              </div>
                              {selectedGame !== 'tressette_perdere' &&
                                selectedGame !== 'briscola_chiamata' && (
                                <div className="flex justify-between">
                                  <span className="text-[#9e8d73]">Serie max</span>
                                  <span className="text-[#fdf8ec]">{off.bestWinStreak}</span>
                                </div>
                              )}
                              {selectedGame === 'bisca' && off.bisca && (
                                <div className="flex justify-between">
                                  <span className="text-[#9e8d73]">Dich. esatte</span>
                                  <span className="text-[#fdf8ec]">{off.bisca.exactBidRate}%</span>
                                </div>
                              )}
                              {selectedGame === 'tressette_perdere' && off.tressette && (
                                <>
                                  <div className="flex justify-between">
                                    <span className="text-[#9e8d73]">Pt / mano</span>
                                    <span className="text-[#fdf8ec]">
                                      {off.tressette.avgPointsPerHand}
                                    </span>
                                  </div>
                                  <div className="flex justify-between">
                                    <span className="text-[#9e8d73]">Sconfitte</span>
                                    <span className="text-[#fdf8ec]">{off.tressette.timesLast}</span>
                                  </div>
                                </>
                              )}
                              {selectedGame === 'briscola_chiamata' && off.briscola && (
                                <>
                                  <div className="flex justify-between">
                                    <span className="text-[#9e8d73]">Asta media</span>
                                    <span className="text-[#fdf8ec]">
                                      {off.briscola.auctionsWon > 0
                                        ? `${off.briscola.avgAuctionBid} pt`
                                        : '—'}
                                    </span>
                                  </div>
                                  <div className="flex justify-between">
                                    <span className="text-[#9e8d73]">Sconfitte</span>
                                    <span className="text-[#fdf8ec]">{off.briscola.timesLast}</span>
                                  </div>
                                </>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </section>

                  {/* Pirate Badges (Bisca, Tressette & Briscola a 5) */}
                  {(selectedGame === 'bisca' ||
                    selectedGame === 'tressette_perdere' ||
                    selectedGame === 'briscola_chiamata') && (() => {
                    const awardDefs =
                      selectedGame === 'tressette_perdere'
                        ? TRESSETTE_AWARD_DEFINITIONS
                        : selectedGame === 'briscola_chiamata'
                          ? BRISCOLA_AWARD_DEFINITIONS
                          : PIRATE_AWARD_DEFINITIONS;
                    return (
                    <section className="space-y-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-[#d4a74a]">
                          <Award className="w-3.5 h-3.5" />
                          Badge Pirata
                        </div>
                        <div className="inline-flex rounded-lg bg-[#110c09] border border-white/10 p-0.5 text-[10px]">
                          {(
                            [
                              { id: 'online', label: 'Online' },
                              { id: 'offline', label: 'Offline' },
                            ] as const
                          ).map((tab) => (
                            <button
                              key={tab.id}
                              type="button"
                              onClick={() => setBadgeScope(tab.id)}
                              className={`px-2 py-0.5 rounded-md font-semibold transition-colors cursor-pointer ${
                                badgeScope === tab.id
                                  ? 'bg-[#d4a74a] text-[#140e09]'
                                  : 'text-[#cbbba0] hover:text-white'
                              }`}
                            >
                              {tab.label}
                            </button>
                          ))}
                        </div>
                      </div>
                      <div className="grid grid-cols-2 gap-2">
                        {awardDefs.map((def) => {
                          const count =
                            badgeScope === 'online'
                              ? (gameSection.online.badges[def.id] ?? 0)
                              : (gameSection.offlineBadges[def.id] ?? 0);
                          return (
                            <div
                              key={def.id}
                              title={def.description}
                              className={`rounded-lg border px-2.5 py-2 flex items-center justify-between gap-2 text-xs ${
                                count > 0
                                  ? 'bg-[#22180f] border-[#d4a74a]/40 text-[#fdf8ec]'
                                  : 'bg-[#110c09] border-white/8 text-[#7e725f]'
                              }`}
                            >
                              <span className="truncate font-medium">{def.label}</span>
                              <span
                                className={`font-mono-num font-bold shrink-0 ${
                                  count > 0 ? 'text-[#f5d078]' : 'text-[#6c604e]'
                                }`}
                              >
                                {count}
                              </span>
                            </div>
                          );
                        })}
                      </div>
                    </section>
                    );
                  })()}
                </>
              )}

              {/* Private Account Controls (self profile only) */}
              {profile.isSelf && (
                <section
                  data-testid="profile-account-controls"
                  className="pt-4 border-t border-white/10 space-y-3"
                >
                  <div className="text-xs font-semibold uppercase tracking-wider text-[#cbbba0]">
                    Gestione Account
                  </div>

                  {isInOnlineRoom && (
                    <div className="rounded-lg bg-[#231910] border border-[#d4a74a]/30 px-3 py-2 text-[11px] text-[#e7c97f]">
                      Esci dalla stanza online per cambiare avatar, username, disconnetterti o eliminare l’account.
                    </div>
                  )}

                  {nickSuccess && (
                    <div className="rounded-lg bg-[#0f2419] border border-[#34d399]/40 px-3 py-2 text-xs text-[#6ee7b7]">
                      {nickSuccess}
                    </div>
                  )}

                  {updateCheckFeedback && (
                    <div
                      data-testid="profile-update-check-feedback"
                      className={`rounded-lg border px-3 py-2 text-xs ${
                        updateCheckFeedback.tone === 'ok'
                          ? 'bg-[#0f2419] border-[#34d399]/40 text-[#6ee7b7]'
                          : updateCheckFeedback.tone === 'info'
                            ? 'bg-[#2a1d0d] border-[#d4a74a]/50 text-[#f5d078]'
                            : 'bg-[#2a1212] border-[#f87171]/40 text-[#fca5a5]'
                      }`}
                    >
                      {updateCheckFeedback.text}
                    </div>
                  )}

                  {/* Row 1: Change username + Check updates (or inline edit form) */}
                  {editingNick ? (
                    <form
                      onSubmit={(e) => void handleSubmitNickname(e)}
                      className="rounded-xl bg-[#110c09] border border-[#d4a74a]/35 p-3.5 space-y-3"
                    >
                      <div>
                        <label
                          htmlFor="profile-nickname-input"
                          className="block text-xs font-medium text-[#cbbba0] mb-1"
                        >
                          Nuovo username ({NICKNAME_MIN_LENGTH}–{NICKNAME_MAX_LENGTH} caratteri)
                        </label>
                        <input
                          id="profile-nickname-input"
                          type="text"
                          value={nickDraft}
                          disabled={busy}
                          maxLength={NICKNAME_MAX_LENGTH}
                          onChange={(e) => {
                            setNickDraft(e.target.value);
                            if (nickError) setNickError(null);
                          }}
                          className="w-full rounded-lg bg-[#19120d] border border-white/15 px-3 py-2 text-base sm:text-sm text-[#fdf8ec] focus:outline-none focus:border-[#d4a74a]"
                        />
                        <p className="text-[11px] text-[#9e8d73] mt-1">
                          Dopo il cambio dovrai attendere {NICKNAME_CHANGE_COOLDOWN_DAYS} giorni prima di cambiarlo di nuovo.
                        </p>
                      </div>
                      {nickError && (
                        <div className="rounded-lg bg-[#2a1212] border border-[#f87171]/40 px-3 py-1.5 text-xs text-[#fca5a5]">
                          {nickError}
                        </div>
                      )}
                      <div className="grid grid-cols-2 gap-2">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => {
                            setEditingNick(false);
                            setNickError(null);
                          }}
                          className="min-h-[40px] px-3 py-2 rounded-lg border border-white/15 text-xs font-medium text-[#cbbba0] hover:text-white hover:bg-white/5 transition-colors cursor-pointer"
                        >
                          Annulla
                        </button>
                        <button
                          type="submit"
                          disabled={busy}
                          className="min-h-[40px] px-3 py-2 rounded-lg bg-[#d4a74a] text-[#140e09] text-xs font-semibold hover:bg-[#e5b95f] disabled:opacity-50 transition-colors cursor-pointer"
                        >
                          {busy ? 'Salvataggio...' : 'Salva'}
                        </button>
                      </div>
                    </form>
                  ) : (
                    <div className="grid grid-cols-2 gap-2.5">
                      <button
                        type="button"
                        disabled={busy || nickCooldownActive || isInOnlineRoom}
                        data-testid="profile-change-nickname-btn"
                        onClick={() => {
                          setNickDraft(profile.user.nickname);
                          setNickError(null);
                          setNickSuccess(null);
                          setConfirmDeleteOpen(false);
                          setEditingNick(true);
                        }}
                        title={
                          isInOnlineRoom
                            ? 'Esci dalla stanza online per cambiare username'
                            : nickCooldownActive && nextNickChangeAt
                              ? `Prossimo cambio disponibile dal ${formatItalianDate(nextNickChangeAt)}`
                              : 'Modifica il tuo username'
                        }
                        className="min-h-[44px] inline-flex items-center justify-center gap-1.5 sm:gap-2 px-2.5 sm:px-3 py-2.5 rounded-xl border border-[#d4a74a]/35 bg-[#110c09] text-[11px] sm:text-xs font-semibold text-[#f5d078] hover:bg-[#20160f] hover:border-[#d4a74a]/55 disabled:opacity-45 disabled:cursor-not-allowed transition-colors cursor-pointer whitespace-nowrap"
                      >
                        <Edit3 className="w-3.5 h-3.5 shrink-0" />
                        <span>Cambia username</span>
                      </button>

                      <button
                        type="button"
                        disabled={checkingUpdates}
                        data-testid="profile-check-updates-btn"
                        onClick={() => void handleCheckUpdates()}
                        title="Controlla se è disponibile un aggiornamento"
                        className="min-h-[44px] inline-flex items-center justify-center gap-1.5 sm:gap-2 px-2.5 sm:px-3 py-2.5 rounded-xl border border-white/15 bg-[#110c09] text-[11px] sm:text-xs font-medium text-[#e6dac3] hover:bg-white/10 hover:border-[#d4a74a]/45 disabled:opacity-50 disabled:cursor-wait transition-colors cursor-pointer whitespace-nowrap"
                      >
                        <RefreshCw
                          className={`w-3.5 h-3.5 shrink-0 ${checkingUpdates ? 'animate-spin' : ''}`}
                        />
                        <span>{checkingUpdates ? 'Controllo...' : 'Check updates'}</span>
                      </button>
                    </div>
                  )}

                  {/* Row 2: Symmetric 2-column action bar (Logout + Delete Account) */}
                  {confirmDeleteOpen ? (
                    <div className="rounded-xl bg-[#241010] border border-[#f87171]/55 p-4 space-y-3">
                      <div className="flex items-start gap-2.5">
                        <AlertTriangle className="w-4 h-4 text-[#f87171] shrink-0 mt-0.5" />
                        <div className="text-xs text-[#fecaca] leading-relaxed">
                          <strong>Eliminazione definitiva:</strong> verranno cancellati per sempre il tuo profilo, l’ELO, tutte le statistiche online/offline e i badge, e il tuo nickname tornerà libero. Vuoi procedere?
                        </div>
                      </div>
                      {deleteError && (
                        <p className="text-xs text-[#fca5a5] font-medium">{deleteError}</p>
                      )}
                      <div className="grid grid-cols-2 gap-2">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => {
                            setConfirmDeleteOpen(false);
                            setDeleteError(null);
                          }}
                          className="min-h-[40px] px-3 py-2 rounded-lg border border-white/15 text-xs font-medium text-[#e6dac3] hover:bg-white/10 transition-colors cursor-pointer"
                        >
                          Annulla
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          data-testid="confirm-delete-account-btn"
                          onClick={() => void handleConfirmDelete()}
                          className="min-h-[40px] px-3 py-2 rounded-lg bg-[#dc2626] text-white text-xs font-semibold hover:bg-[#ef4444] disabled:opacity-50 transition-colors cursor-pointer"
                        >
                          {busy ? 'Eliminazione...' : 'Elimina davvero'}
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="grid grid-cols-2 gap-2.5">
                      <button
                        type="button"
                        disabled={busy || isInOnlineRoom}
                        data-testid="profile-delete-btn"
                        onClick={() => {
                          setEditingNick(false);
                          setDeleteError(null);
                          setConfirmDeleteOpen(true);
                        }}
                        className="min-h-[44px] inline-flex items-center justify-center gap-2 px-3 py-2.5 rounded-xl border border-[#f87171]/35 bg-[#1a0d0d] text-xs font-medium text-[#fca5a5] hover:bg-[#2a1212] disabled:opacity-45 disabled:cursor-not-allowed transition-colors cursor-pointer whitespace-nowrap"
                      >
                        <Trash2 className="w-3.5 h-3.5 shrink-0" />
                        Elimina account
                      </button>

                      <button
                        type="button"
                        disabled={busy || isInOnlineRoom}
                        data-testid="profile-logout-btn"
                        onClick={() => {
                          void onLogout().then(() => onClose());
                        }}
                        className="min-h-[44px] inline-flex items-center justify-center gap-2 px-3 py-2.5 rounded-xl border border-white/15 bg-[#110c09] text-xs font-medium text-[#e6dac3] hover:bg-white/10 disabled:opacity-45 disabled:cursor-not-allowed transition-colors cursor-pointer whitespace-nowrap"
                      >
                        <LogOut className="w-3.5 h-3.5 shrink-0" />
                        Logout
                      </button>
                    </div>
                  )}
                </section>
              )}
            </>
          )}
        </div>
      </div>

      {/* Playful Creator Beer Popup */}
      {beerPopupOpen && (
        <div
          className="fixed inset-0 z-[80] flex items-center justify-center bg-black/75 p-4 animate-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="creator-beer-modal-title"
          data-testid="creator-beer-modal"
          onClick={(e) => {
            if (e.target === e.currentTarget) setBeerPopupOpen(false);
          }}
        >
          <div className="w-full max-w-xs rounded-2xl bg-gradient-to-b from-[#251a0f] via-[#19120d] to-[#130d09] border border-[#f5d078]/65 shadow-[0_24px_60px_rgba(0,0,0,0.85),0_0_32px_rgba(245,208,120,0.22)] px-6 py-6 text-center space-y-3.5 animate-modal-panel">
            <div className="text-4xl leading-none select-none" aria-hidden="true">
              🍺
            </div>
            <h3
              id="creator-beer-modal-title"
              className="font-display text-xl font-bold text-[#f5d078] leading-snug"
            >
              Congratulazioni! Hai ricevuto ufficialmente l&apos;onore di offrire una birra a{' '}
              {profile?.user.nickname ?? 'Clod'}!
            </h3>
            <p
              data-testid="creator-beer-status"
              className="text-xs text-[#cbbba0] leading-relaxed"
            >
              {beerStatus === 'sending'
                ? 'Sto avvisando il Creator...'
                : beerStatus === 'rate_limited'
                  ? 'Hai già avvisato il Creator 3 volte nelle ultime 24 ore — la birra resta comunque valida!'
                  : beerStatus === 'sent'
                    ? 'Notifica inviata direttamente al Creator!'
                    : 'La promessa è comunque registrata nei sette mari!'}
            </p>
            <button
              type="button"
              data-testid="creator-beer-close-btn"
              onClick={() => setBeerPopupOpen(false)}
              className="w-full min-h-[42px] px-4 py-2 rounded-xl bg-[#d4a74a] text-[#140e09] text-sm font-bold hover:bg-[#e5b95f] transition-colors cursor-pointer"
            >
              Alla salute!
            </button>
          </div>
        </div>
      )}

      {/* Creator-only Parchment Beer Ledger Popup */}
      {ledgerOpen && profile?.user.isCreator && profile.isSelf && (
        <div
          className="fixed inset-0 z-[80] flex items-center justify-center bg-black/75 p-4 animate-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="creator-beer-ledger-title"
          data-testid="creator-beer-ledger-modal"
          onClick={(e) => {
            if (e.target === e.currentTarget) setLedgerOpen(false);
          }}
        >
          <div className="w-full max-w-sm max-h-[80dvh] flex flex-col rounded-2xl bg-gradient-to-b from-[#251a0f] via-[#19120d] to-[#130d09] border border-[#f5d078]/60 shadow-[0_24px_60px_rgba(0,0,0,0.85),0_0_28px_rgba(245,208,120,0.18)] overflow-hidden animate-modal-panel">
            <div className="flex items-center justify-between gap-2 px-4 py-3.5 border-b border-[#d4a74a]/25 bg-[#160f0a] shrink-0">
              <div className="flex items-center gap-2 min-w-0">
                <ScrollText className="w-4 h-4 text-[#f5d078] shrink-0" />
                <h3
                  id="creator-beer-ledger-title"
                  className="font-display text-base font-bold text-[#f5d078] truncate"
                >
                  Registro delle Birre
                </h3>
                {ledgerData && (
                  <span className="text-[11px] font-mono-num text-[#cbbba0] bg-[#24190e] border border-[#d4a74a]/30 rounded px-1.5 py-0.5 shrink-0">
                    {ledgerData.totalBeers}
                  </span>
                )}
              </div>
              <button
                type="button"
                onClick={() => setLedgerOpen(false)}
                aria-label="Chiudi registro birre"
                className="p-1.5 rounded-lg text-[#cbbba0] hover:text-white hover:bg-white/10 cursor-pointer shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto px-4 py-3 space-y-1.5">
              {ledgerLoading && !ledgerData ? (
                <div className="space-y-2 py-2" role="status" aria-label="Caricamento registro...">
                  {Array.from({ length: 4 }).map((_, i) => (
                    <div
                      key={i}
                      className="flex items-center justify-between gap-2 rounded-lg bg-[#140e0a] border border-white/8 px-3 py-2.5"
                    >
                      <div className="skeleton-bar h-3.5 w-28 rounded" />
                      <div className="skeleton-bar h-3.5 w-10 rounded" />
                    </div>
                  ))}
                </div>
              ) : ledgerError ? (
                <div className="py-6 text-center space-y-2.5">
                  <p className="text-xs text-[#fca5a5]">{ledgerError}</p>
                  <button
                    type="button"
                    onClick={() => void loadBeerLedger(profile.user.id)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#d4a74a] text-[#140e09] text-xs font-semibold hover:bg-[#e5b95f] cursor-pointer"
                  >
                    <RefreshCw className="w-3 h-3" />
                    Riprova
                  </button>
                </div>
              ) : ledgerData && ledgerData.entries.length === 0 ? (
                <div className="py-8 text-center text-xs text-[#a6957a]">
                  Nessuna birra registrata ancora.
                </div>
              ) : ledgerData ? (
                <ol className="space-y-1.5" data-testid="creator-beer-ledger-list">
                  {ledgerData.entries.map((entry, idx) => {
                    const isBusy = ledgerDecrementingKey === entry.actorKey;
                    return (
                      <li
                        key={entry.actorKey || `${entry.displayName}-${entry.firstAt}-${idx}`}
                        className="flex items-center justify-between gap-2 rounded-lg bg-[#120d09] border border-[#d4a74a]/20 px-3 py-2 text-xs"
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="font-mono-num text-[11px] text-[#9e8d73] w-5 shrink-0">
                            {idx + 1}.
                          </span>
                          <span className="font-semibold text-[#fdf8ec] truncate">
                            {entry.displayName}
                          </span>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <span className="font-mono-num font-bold text-[#f5d078] bg-[#24190e] border border-[#d4a74a]/35 rounded px-2 py-0.5">
                            {entry.count}
                          </span>
                          <button
                            type="button"
                            disabled={ledgerDecrementingKey !== null}
                            onClick={() =>
                              void handleDecrementBeerLedger(profile.user.id, entry.actorKey)
                            }
                            aria-label={`Rimuovi 1 birra a ${entry.displayName}`}
                            title="Scala 1 birra"
                            data-testid={`beer-ledger-decrement-${idx}`}
                            className={`inline-flex items-center justify-center w-7 h-7 rounded-md border border-[#d4a74a]/35 bg-[#24190e] text-[#f5d078] hover:bg-[#332312] hover:border-[#f5d078]/60 transition-colors ${
                              ledgerDecrementingKey !== null
                                ? 'opacity-50 cursor-not-allowed'
                                : 'cursor-pointer'
                            } ${isBusy ? 'animate-pulse' : ''}`}
                          >
                            <Minus className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </li>
                    );
                  })}
                </ol>
              ) : null}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

const StatTile: React.FC<{ label: string; value: string; sub?: string }> = ({
  label,
  value,
  sub,
}) => (
  <div className="rounded-lg bg-[#110c09] border border-white/10 px-3 py-2.5">
    <div className="text-[11px] text-[#9e8d73] truncate">{label}</div>
    <div className="font-mono-num text-base sm:text-lg font-bold text-[#fdf8ec] mt-0.5">
      {value}
    </div>
    {sub && <div className="font-mono-num text-[10px] text-[#cbbba0] mt-0.5">{sub}</div>}
  </div>
);

export default AccountProfileModal;
