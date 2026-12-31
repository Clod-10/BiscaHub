import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Check,
  Clock,
  RefreshCw,
  UserMinus,
  Users,
  X,
} from 'lucide-react';
import type { FriendsListResponse } from '../services/accountProtocol';
import {
  AccountApiError,
  fetchFriendsList,
  removeFriend,
  respondFriendRequest,
} from '../services/accountService';
import { PlayerIdentityBadge } from './VerifiedAccountBadge';
import { PlayerAvatar } from './PlayerAvatar';
import { OnlineStatusDot } from './table/SeatStatusBadges';

export interface FriendsModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSelectPlayer: (userId: string) => void;
  onFriendsUpdated?: (data: FriendsListResponse) => void;
}

export const FriendsModal: React.FC<FriendsModalProps> = ({
  isOpen,
  onClose,
  onSelectPlayer,
  onFriendsUpdated,
}) => {
  const [data, setData] = useState<FriendsListResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busyUserId, setBusyUserId] = useState<string | null>(null);
  const [confirmRemoveId, setConfirmRemoveId] = useState<string | null>(null);
  const loadSeqRef = useRef(0);

  const loadFriends = useCallback(async () => {
    const seq = ++loadSeqRef.current;
    setLoading(true);
    setError(null);
    try {
      const res = await fetchFriendsList();
      if (loadSeqRef.current !== seq) return;
      setData(res);
      onFriendsUpdated?.(res);
    } catch (err) {
      if (loadSeqRef.current !== seq) return;
      setError(
        err instanceof AccountApiError
          ? err.message
          : 'Impossibile caricare la lista amici.'
      );
    } finally {
      if (loadSeqRef.current === seq) {
        setLoading(false);
      }
    }
  }, [onFriendsUpdated]);

  useEffect(() => {
    if (!isOpen) {
      loadSeqRef.current += 1;
      setConfirmRemoveId(null);
      return;
    }
    void loadFriends();
    return () => {
      loadSeqRef.current += 1;
    };
  }, [isOpen, loadFriends]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const handleRespond = async (requesterId: string, action: 'accept' | 'decline') => {
    setBusyUserId(requesterId);
    setError(null);
    try {
      await respondFriendRequest(requesterId, action);
      await loadFriends();
    } catch (err) {
      setError(
        err instanceof AccountApiError
          ? err.message
          : 'Operazione non riuscita. Riprova.'
      );
    } finally {
      setBusyUserId(null);
    }
  };

  const handleRemove = async (targetUserId: string) => {
    setBusyUserId(targetUserId);
    setError(null);
    try {
      await removeFriend(targetUserId);
      setConfirmRemoveId(null);
      await loadFriends();
    } catch (err) {
      setError(
        err instanceof AccountApiError
          ? err.message
          : 'Impossibile rimuovere il giocatore.'
      );
    } finally {
      setBusyUserId(null);
    }
  };

  const friends = data?.friends ?? [];
  const incoming = data?.incomingRequests ?? [];
  const outgoing = data?.outgoingRequests ?? [];
  const isEmpty = !loading && friends.length === 0 && incoming.length === 0 && outgoing.length === 0;

  return (
    <div
      className="fixed inset-0 z-[64] flex items-center justify-center bg-black/80 p-3 sm:p-4 animate-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="friends-modal-title"
      data-testid="friends-modal"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-md max-h-[85dvh] flex flex-col rounded-xl bg-[#19120d] border border-[#d4a74a]/45 text-[#f5ecd8] shadow-2xl overflow-hidden animate-modal-panel">
        <div className="flex items-center justify-between gap-3 px-4 sm:px-5 py-3.5 border-b border-white/10 bg-[#140e0a] shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <Users className="w-4 h-4 text-[#f5d078] shrink-0" />
            <h2
              id="friends-modal-title"
              className="font-display text-lg font-bold text-[#fdf8ec] truncate"
            >
              Amici
            </h2>
            {friends.length > 0 && (
              <span className="font-mono-num text-xs text-[#9e8d73]">
                {friends.length}
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Chiudi lista amici"
            className="p-1.5 rounded-lg text-[#cbbba0] hover:text-white hover:bg-white/10 cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-4 sm:px-5 py-4 space-y-4">
          {error && (
            <div className="rounded-lg bg-[#2a1212] border border-[#f87171]/40 px-3 py-2 text-xs text-[#fca5a5] flex items-center justify-between gap-2">
              <span>{error}</span>
              <button
                type="button"
                onClick={() => void loadFriends()}
                className="inline-flex items-center gap-1 text-[#fdf8ec] hover:underline shrink-0 cursor-pointer"
              >
                <RefreshCw className="w-3 h-3" />
                Riprova
              </button>
            </div>
          )}

          {loading && !data && (
            <div className="space-y-2 py-1" role="status" aria-label="Caricamento lista amici...">
              {Array.from({ length: 4 }).map((_, i) => (
                <div
                  key={i}
                  className="rounded-lg bg-[#110c09] border border-white/8 px-3 py-2.5 flex items-center justify-between gap-2"
                >
                  <div
                    className="skeleton-bar h-3.5 rounded"
                    style={{ width: `${104 + (i % 3) * 28}px` }}
                  />
                  <div className="skeleton-bar h-6 w-14 rounded-md" />
                </div>
              ))}
            </div>
          )}

          {incoming.length > 0 && (
            <section className="space-y-2">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-[#f5d078]">
                Richieste ricevute ({incoming.length})
              </div>
              <div className="space-y-1.5">
                {incoming.map((req) => {
                  const isBusy = busyUserId === req.userId;
                  return (
                    <div
                      key={req.userId}
                      data-testid={`friend-incoming-${req.userId}`}
                      className="rounded-lg bg-[#22180f] border border-[#d4a74a]/35 px-3 py-2 flex items-center justify-between gap-2"
                    >
                      <button
                        type="button"
                        onClick={() => onSelectPlayer(req.userId)}
                        className="flex items-center gap-1.5 min-w-0 text-left hover:underline cursor-pointer"
                      >
                        <PlayerAvatar
                          avatarId={req.avatarId}
                          isCreator={req.isCreator}
                          size="xs"
                        />
                        <span className="text-xs font-semibold text-[#fdf8ec] truncate">
                          {req.nickname}
                        </span>
                        <PlayerIdentityBadge
                          isCreator={req.isCreator}
                          hideCreatorEmblem
                          titleCode={req.titleCode}
                          verified
                          size="xs"
                        />
                      </button>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleRespond(req.userId, 'accept')}
                          aria-label={`Accetta ${req.nickname}`}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-[#d4a74a] text-[#140e09] text-[11px] font-semibold hover:bg-[#e5b95f] disabled:opacity-50 cursor-pointer"
                        >
                          <Check className="w-3 h-3" />
                          Accetta
                        </button>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleRespond(req.userId, 'decline')}
                          aria-label={`Rifiuta ${req.nickname}`}
                          className="p-1 rounded-md border border-white/15 text-[#cbbba0] hover:text-white hover:bg-white/10 disabled:opacity-50 cursor-pointer"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          )}

          {friends.length > 0 && (
            <section className="space-y-2">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-[#b4a489]">
                Ciurma amici
              </div>
              <div className="space-y-1.5">
                {friends.map((friend) => {
                  const isBusy = busyUserId === friend.userId;
                  const confirming = confirmRemoveId === friend.userId;
                  return (
                    <div
                      key={friend.userId}
                      data-testid={`friend-row-${friend.userId}`}
                      className="rounded-lg bg-[#110c09] border border-white/10 px-3 py-2 flex items-center justify-between gap-2"
                    >
                      <button
                        type="button"
                        onClick={() => onSelectPlayer(friend.userId)}
                        className="flex items-center gap-1.5 min-w-0 flex-1 text-left hover:text-[#f5d078] transition-colors cursor-pointer"
                      >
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
                      </button>
                      {confirming ? (
                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleRemove(friend.userId)}
                            className="px-2 py-1 rounded-md bg-[#dc2626] text-white text-[11px] font-semibold hover:bg-[#ef4444] disabled:opacity-50 cursor-pointer"
                          >
                            Rimuovi
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => setConfirmRemoveId(null)}
                            className="px-2 py-1 rounded-md border border-white/15 text-[11px] text-[#cbbba0] hover:text-white cursor-pointer"
                          >
                            No
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => setConfirmRemoveId(friend.userId)}
                          aria-label={`Rimuovi ${friend.nickname} dagli amici`}
                          title="Rimuovi dagli amici"
                          className="p-1.5 rounded-md text-[#8f7e64] hover:text-[#fca5a5] hover:bg-white/5 disabled:opacity-40 cursor-pointer shrink-0"
                        >
                          <UserMinus className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            </section>
          )}

          {outgoing.length > 0 && (
            <section className="space-y-2">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-[#9e8d73]">
                Richieste inviate
              </div>
              <div className="space-y-1.5">
                {outgoing.map((req) => {
                  const isBusy = busyUserId === req.userId;
                  return (
                    <div
                      key={req.userId}
                      className="rounded-lg bg-[#110c09]/70 border border-white/8 px-3 py-2 flex items-center justify-between gap-2"
                    >
                      <button
                        type="button"
                        onClick={() => onSelectPlayer(req.userId)}
                        className="flex items-center gap-1.5 min-w-0 text-left cursor-pointer"
                      >
                        <Clock className="w-3 h-3 text-[#9e8d73] shrink-0" />
                        <PlayerAvatar
                          avatarId={req.avatarId}
                          isCreator={req.isCreator}
                          size="xs"
                        />
                        <span className="text-xs text-[#d6cbb8] truncate">{req.nickname}</span>
                        <PlayerIdentityBadge
                          isCreator={req.isCreator}
                          hideCreatorEmblem
                          titleCode={req.titleCode}
                          verified
                          size="xs"
                        />
                      </button>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleRemove(req.userId)}
                        className="text-[11px] text-[#9e8d73] hover:text-[#fca5a5] disabled:opacity-40 cursor-pointer shrink-0"
                      >
                        Annulla
                      </button>
                    </div>
                  );
                })}
              </div>
            </section>
          )}

          {isEmpty && !error && (
            <div className="py-6 text-center space-y-1.5">
              <p className="text-xs font-medium text-[#e6dac3]">
                Nessun amico in lista per ora.
              </p>
              <p className="text-[11px] text-[#9e8d73] leading-relaxed">
                Apri il profilo di un pirata dalla classifica o dal tavolo per mandargli una richiesta e invitarlo subito nelle tue stanze.
              </p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
