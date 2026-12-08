import React, { useCallback, useEffect, useRef, useState } from 'react';
import { MessageSquare, Send, Smile, X } from 'lucide-react';
import {
  sendRoomChatMessage,
  subscribeToRoomChatMessages,
  type RoomChatMessage,
} from '../services/roomService';
import {
  canSendChatMessage,
  formatChatTimestamp,
  getChatCooldownRemainingMs,
  getChatMessageCharCount,
  LIVE_CHAT_COOLDOWN_MS,
  LIVE_CHAT_MAX_LENGTH,
  LIVE_CHAT_MAX_MESSAGES,
  LIVE_CHAT_QUICK_EMOJIS,
} from '../utils/liveChat';

interface RoomLiveChatProps {
  isOpen: boolean;
  isOnline: boolean;
  roomCode: string;
  currentUserId: string;
  currentPlayerName: string;
  hostUid?: string;
  onClose: () => void;
}

interface MobileViewportLayout {
  bottomEdgeY: number;
  maxHeight: number;
  isCompactKeyboard: boolean;
}

export const RoomLiveChat: React.FC<RoomLiveChatProps> = ({
  isOpen,
  isOnline,
  roomCode,
  currentUserId,
  currentPlayerName,
  hostUid,
  onClose,
}) => {
  const [messages, setMessages] = useState<RoomChatMessage[]>([]);
  const [draft, setDraft] = useState('');
  const [showEmojis, setShowEmojis] = useState(false);
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [streamError, setStreamError] = useState<string | null>(null);
  const [lastSentAtMs, setLastSentAtMs] = useState<number>(0);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [isInputFocused, setIsInputFocused] = useState(false);
  const [mobileLayout, setMobileLayout] = useState<MobileViewportLayout | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const scrollMessagesToBottom = useCallback(() => {
    if (!listRef.current) return;
    listRef.current.scrollTop = listRef.current.scrollHeight;
  }, []);

  // Clear local message buffer when switching or leaving rooms
  useEffect(() => {
    setMessages([]);
    setDraft('');
    setSendError(null);
    setStreamError(null);
    setShowEmojis(false);
    setIsInputFocused(false);
  }, [roomCode, isOnline]);

  // Subscribe to room chat messages over the active WebSocket only while drawer is open
  useEffect(() => {
    if (!isOpen || !isOnline || !roomCode) {
      return;
    }
    setStreamError(null);
    const unsub = subscribeToRoomChatMessages(
      roomCode,
      (nextMessages) => {
        setStreamError(null);
        setMessages(nextMessages);
      },
      () => {
        setStreamError('Connessione chat momentaneamente instabile...');
      }
    );
    return () => {
      unsub();
    };
  }, [isOpen, isOnline, roomCode]);

  // Keep mobile chat drawer anchored cleanly inside the visible viewport above the Android/iOS soft keyboard
  useEffect(() => {
    if (!isOpen || typeof window === 'undefined') {
      setMobileLayout(null);
      return;
    }

    const updateMobileViewport = () => {
      if (window.innerWidth >= 640) {
        setMobileLayout(null);
        return;
      }
      const vv = window.visualViewport;
      const vvHeight = Math.round(vv ? vv.height : window.innerHeight);
      const vvOffsetTop = Math.max(0, Math.round(vv ? vv.offsetTop : 0));
      const keyboardVisible =
        window.innerHeight - vvHeight > 70 ||
        isInputFocused ||
        document.activeElement === inputRef.current;

      const margin = 8;
      const topSafeAllowance = keyboardVisible ? 16 : 72;
      const maxHeight = Math.max(176, Math.min(450, vvHeight - topSafeAllowance));
      const bottomEdgeY = Math.max(maxHeight + margin, vvOffsetTop + vvHeight - margin);

      setMobileLayout({
        bottomEdgeY,
        maxHeight,
        isCompactKeyboard: keyboardVisible && vvHeight < 460,
      });

      if (keyboardVisible && vvHeight < 380) {
        setShowEmojis(false);
      }
    };

    updateMobileViewport();
    const vv = window.visualViewport;
    window.addEventListener('resize', updateMobileViewport);
    vv?.addEventListener('resize', updateMobileViewport);
    vv?.addEventListener('scroll', updateMobileViewport);

    const t1 = window.setTimeout(() => {
      updateMobileViewport();
      scrollMessagesToBottom();
    }, 120);
    const t2 = window.setTimeout(() => {
      updateMobileViewport();
      scrollMessagesToBottom();
    }, 320);

    return () => {
      window.clearTimeout(t1);
      window.clearTimeout(t2);
      window.removeEventListener('resize', updateMobileViewport);
      vv?.removeEventListener('resize', updateMobileViewport);
      vv?.removeEventListener('scroll', updateMobileViewport);
    };
  }, [isOpen, isInputFocused, scrollMessagesToBottom]);

  // Tick cooldown timer smoothly only while cooldown is active
  const cooldownMs = getChatCooldownRemainingMs(lastSentAtMs, nowMs, LIVE_CHAT_COOLDOWN_MS);
  useEffect(() => {
    if (!isOpen || cooldownMs <= 0) return;
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 250);
    return () => window.clearInterval(timer);
  }, [isOpen, cooldownMs]);

  // Auto-scroll to latest message when opening, resizing viewport, or receiving new messages
  useEffect(() => {
    if (!isOpen) return;
    scrollMessagesToBottom();
  }, [isOpen, messages.length, mobileLayout?.maxHeight, scrollMessagesToBottom]);

  // Close drawer on Escape
  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [isOpen, onClose]);

  if (!isOnline || !roomCode || !isOpen) {
    return null;
  }

  const charCount = getChatMessageCharCount(draft);
  const canSend = canSendChatMessage({
    text: draft,
    lastSentAtMs,
    nowMs,
    isSending: sending,
  });

  const handleAppendEmoji = (emoji: string) => {
    const next = Array.from(draft + emoji);
    if (next.length > LIVE_CHAT_MAX_LENGTH) return;
    setDraft(next.join(''));
    setSendError(null);
    inputRef.current?.focus();
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const now = Date.now();
    setNowMs(now);
    if (
      !canSendChatMessage({
        text: draft,
        lastSentAtMs,
        nowMs: now,
        isSending: sending,
      })
    ) {
      return;
    }

    const textToSend = draft;
    setSending(true);
    setSendError(null);
    try {
      const sent = await sendRoomChatMessage(
        roomCode,
        currentUserId,
        currentPlayerName,
        textToSend
      );
      if (sent) {
        setDraft('');
        const sentAt = Date.now();
        setLastSentAtMs(sentAt);
        setNowMs(sentAt);
      }
    } catch (err) {
      setSendError(
        err instanceof Error && err.message
          ? err.message
          : 'Impossibile inviare il messaggio ora. Riprova.'
      );
    } finally {
      setSending(false);
    }
  };

  const dynamicMobileStyle: React.CSSProperties | undefined = mobileLayout
    ? {
        top: `${mobileLayout.bottomEdgeY}px`,
        bottom: 'auto',
        transform: 'translateY(-100%)',
        maxHeight: `${mobileLayout.maxHeight}px`,
      }
    : undefined;

  return (
    <aside
      data-testid="room-live-chat-drawer"
      data-keyboard-managed="true"
      aria-label="Chat Circo"
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => e.stopPropagation()}
      style={dynamicMobileStyle}
      className={`fixed inset-x-2 sm:inset-x-auto sm:right-4 sm:bottom-4 sm:w-[360px] z-[60] flex flex-col rounded-xl bg-[#140e0a] border border-[#d4a74a]/45 shadow-2xl overflow-hidden ${
        mobileLayout ? '' : 'bottom-2 max-h-[min(450px,calc(100dvh-4.75rem))]'
      }`}
    >
      {/* Header */}
      <div className="flex items-center justify-between gap-2 px-3.5 py-2 sm:py-2.5 border-b border-white/10 bg-[#1b130d] shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <MessageSquare className="w-4 h-4 text-[#d4a74a] shrink-0" />
          <div className="min-w-0">
            <div className="text-xs font-semibold text-[#fdf8ec] truncate">
              Chat Circo
            </div>
            {!mobileLayout?.isCompactKeyboard && (
              <div className="text-[10px] text-[#9e8d73] truncate">
                Ultimi {LIVE_CHAT_MAX_MESSAGES} messaggi · scompare a fine stanza
              </div>
            )}
          </div>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Chiudi Chat Circo"
          className="p-1.5 rounded-lg text-[#cbbba0] hover:text-white hover:bg-white/10 transition-colors cursor-pointer shrink-0"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Messages */}
      <div
        ref={listRef}
        className="flex-1 min-h-[60px] sm:min-h-[165px] overflow-y-auto overscroll-contain px-3 py-2 sm:py-2.5 space-y-2 bg-[#100b08]"
      >
        {streamError && (
          <div className="rounded-lg bg-[#2a1212] border border-[#f87171]/35 px-2.5 py-1.5 text-[11px] text-[#fca5a5]">
            {streamError}
          </div>
        )}

        {messages.length === 0 && !streamError && (
          <div className="h-full min-h-[52px] sm:min-h-[120px] flex items-center justify-center text-center px-4 text-xs text-[#8f7e64]">
            Nessun messaggio ancora. Saluta la ciurma o manda un’emoji!
          </div>
        )}

        {messages.map((msg) => {
          const isMine = msg.senderUid === currentUserId;
          const isSenderHost = Boolean(hostUid && msg.senderUid === hostUid);
          const timeLabel = formatChatTimestamp(msg.createdAtMs);
          return (
            <div
              key={msg.id}
              className={`flex flex-col ${isMine ? 'items-end' : 'items-start'}`}
            >
              <div
                className={`max-w-[85%] rounded-lg px-2.5 py-1.5 border ${
                  isMine
                    ? 'bg-[#281d13] border-[#d4a74a]/35 text-[#fdf8ec]'
                    : 'bg-[#1a130e] border-white/10 text-[#efe4ce]'
                }`}
              >
                <div className="flex items-baseline justify-between gap-2 text-[10px] mb-0.5">
                  <span className="font-semibold text-[#e7c97f] truncate">
                    {isMine ? 'Tu' : msg.senderName}
                    {isSenderHost ? ' · Host' : ''}
                  </span>
                  {timeLabel && (
                    <span className="text-[#8f7e64] font-mono-num shrink-0">{timeLabel}</span>
                  )}
                </div>
                <p className="text-xs leading-snug break-words whitespace-pre-wrap">
                  {msg.text}
                </p>
              </div>
            </div>
          );
        })}
      </div>

      {/* Quick Emoji Strip */}
      {showEmojis && (
        <div className="px-3 py-1.5 border-t border-white/10 bg-[#17110c] flex items-center justify-between gap-1 shrink-0">
          {LIVE_CHAT_QUICK_EMOJIS.map((emoji) => (
            <button
              key={emoji}
              type="button"
              onClick={() => handleAppendEmoji(emoji)}
              aria-label={`Inserisci emoji ${emoji}`}
              className="flex-1 py-1 rounded-md text-base hover:bg-white/10 active:scale-95 transition-transform cursor-pointer text-center"
            >
              {emoji}
            </button>
          ))}
        </div>
      )}

      {/* Error & Cooldown Notice */}
      {(sendError || cooldownMs > 0) && (
        <div className="px-3 py-1 bg-[#17110c] border-t border-white/5 flex items-center justify-between gap-2 text-[10px] shrink-0">
          <span className="text-[#fca5a5] truncate">{sendError ?? ''}</span>
          {cooldownMs > 0 && (
            <span className="text-[#d4a74a] font-mono-num shrink-0">
              Attendi {Math.ceil(cooldownMs / 1000)}s
            </span>
          )}
        </div>
      )}

      {/* Composer */}
      <form
        onSubmit={(e) => void handleSubmit(e)}
        className="flex items-center gap-1.5 px-2.5 py-2 border-t border-white/10 bg-[#18110c] shrink-0"
      >
        <button
          type="button"
          onClick={() => setShowEmojis((v) => !v)}
          aria-pressed={showEmojis}
          aria-label="Mostra emoji rapide"
          title="Emoji rapide"
          className={`p-2 rounded-lg border transition-colors cursor-pointer shrink-0 ${
            showEmojis
              ? 'border-[#d4a74a]/60 bg-[#281d13] text-[#f5d078]'
              : 'border-white/10 text-[#cbbba0] hover:text-white hover:bg-white/5'
          }`}
        >
          <Smile className="w-4 h-4" />
        </button>

        <div className="relative flex-1 min-w-0">
          <input
            ref={inputRef}
            type="text"
            value={draft}
            maxLength={LIVE_CHAT_MAX_LENGTH}
            onFocus={() => setIsInputFocused(true)}
            onBlur={() => setIsInputFocused(false)}
            onChange={(e) => {
              setDraft(e.target.value);
              if (sendError) setSendError(null);
            }}
            placeholder="Scrivi in chat..."
            aria-label="Messaggio Chat Circo"
            className="w-full rounded-lg bg-[#100b08] border border-white/15 px-3 py-1.5 text-base sm:text-sm text-[#fdf8ec] placeholder:text-[#7c6d56] focus:outline-none focus:border-[#d4a74a]"
          />
          {charCount > 150 && (
            <span className="absolute right-2 bottom-1 text-[9px] font-mono-num text-[#9e8d73] pointer-events-none">
              {charCount}/{LIVE_CHAT_MAX_LENGTH}
            </span>
          )}
        </div>

        <button
          type="submit"
          disabled={!canSend}
          aria-label="Invia messaggio"
          className="inline-flex items-center justify-center p-2 rounded-lg bg-[#d4a74a] text-[#140e09] font-semibold hover:bg-[#e5b95f] disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer shrink-0"
        >
          <Send className="w-4 h-4" />
        </button>
      </form>
    </aside>
  );
};
