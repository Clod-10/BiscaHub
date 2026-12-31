import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, MessageSquare, Reply, Send, Smile, SmilePlus, X } from 'lucide-react';
import {
  sendRoomChatMessage,
  sendRoomChatTyping,
  subscribeToRoomChatMessages,
  toggleRoomChatReaction,
  type RoomChatMessage,
} from '../services/roomService';
import {
  applyMentionSuggestion,
  canSendChatMessage,
  computeScrollTopForMessage,
  evaluateChatSwipeMove,
  filterMentionCandidates,
  findActiveMentionQuery,
  findFirstUnreadMessageOnOpen,
  formatChatTimestamp,
  formatTypingIndicatorText,
  formatUnreadDividerLabel,
  getChatBurstCooldownRemainingMs,
  getChatMessageCharCount,
  isChatScrolledNearBottom,
  isSingleEmojiChatMessage,
  LIVE_CHAT_MAX_LENGTH,
  LIVE_CHAT_QUICK_EMOJIS,
  LIVE_CHAT_REACTION_EMOJIS,
  LIVE_CHAT_SWIPE_TRIGGER_PX,
  LIVE_CHAT_TYPING_THROTTLE_MS,
  LIVE_CHAT_TYPING_TTL_MS,
  parseChatMessageMentions,
  pruneTypingParticipants,
  recordChatSendTimestamp,
  resolveFirstUnreadMessageId,
  sanitizeChatMessageText,
  truncateChatReplyPreview,
  type ChatMentionCandidate,
  type ChatSwipeAxis,
  type ChatTypingParticipant,
} from '../utils/liveChat';
import { getSavedVibrationEnabled, triggerMobileVibration } from '../utils/handHelpers';
import type { PirateTitleCode } from '../games/elo';
import type { AvatarId } from '../services/accountProtocol';
import { PlayerIdentityBadge } from './VerifiedAccountBadge';
import { PlayerAvatar } from './PlayerAvatar';

interface RoomLiveChatProps {
  isOpen: boolean;
  isOnline: boolean;
  roomCode: string;
  currentUserId: string;
  currentPlayerName: string;
  hostUid?: string;
  verifiedAccountsByUid?: Record<string, string>;
  creatorUids?: readonly string[];
  playerTitlesByUid?: Record<string, PirateTitleCode>;
  playerAvatarsByUid?: Record<string, AvatarId>;
  onOpenPlayerProfile?: (accountUserId: string) => void;
  participants?: ChatMentionCandidate[];
  initialUnreadCount?: number;
  onConsumeInitialUnread?: () => void;
  onClose: () => void;
}

interface MobileViewportLayout {
  bottomPx: number;
  maxHeightPx: number;
}

export const RoomLiveChat: React.FC<RoomLiveChatProps> = ({
  isOpen,
  isOnline,
  roomCode,
  currentUserId,
  currentPlayerName,
  hostUid,
  verifiedAccountsByUid,
  creatorUids,
  playerTitlesByUid,
  playerAvatarsByUid,
  onOpenPlayerProfile,
  participants,
  initialUnreadCount = 0,
  onConsumeInitialUnread,
  onClose,
}) => {
  const creatorUidSet = useMemo(() => new Set(creatorUids ?? []), [creatorUids]);
  const [messages, setMessages] = useState<RoomChatMessage[]>([]);
  const [draft, setDraft] = useState('');
  const [caretPos, setCaretPos] = useState(0);
  const [mentionDismissed, setMentionDismissed] = useState(false);
  const [selectedMentionIndex, setSelectedMentionIndex] = useState(0);
  const [typingParticipants, setTypingParticipants] = useState<ChatTypingParticipant[]>([]);
  const [showEmojis, setShowEmojis] = useState(false);
  const [replyTarget, setReplyTarget] = useState<RoomChatMessage | null>(null);
  const [reactionPickerMsgId, setReactionPickerMsgId] = useState<string | null>(null);
  const [highlightedMsgId, setHighlightedMsgId] = useState<string | null>(null);
  const [unseenBelowCount, setUnseenBelowCount] = useState(0);
  const [unreadDivider, setUnreadDivider] = useState<{ messageId: string; count: number } | null>(
    null
  );
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [streamError, setStreamError] = useState<string | null>(null);
  const [recentSentTimestamps, setRecentSentTimestamps] = useState<number[]>([]);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [isInputFocused, setIsInputFocused] = useState(false);
  const [mobileLayout, setMobileLayout] = useState<MobileViewportLayout | null>(null);
  const [swipeVisual, setSwipeVisual] = useState<{
    msgId: string;
    offsetX: number;
    ready: boolean;
  } | null>(null);

  const listRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const msgNodeRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const unreadDividerRef = useRef<HTMLDivElement | null>(null);
  const swipeGestureRef = useRef<{
    msg: RoomChatMessage;
    startX: number;
    startY: number;
    axis: ChatSwipeAxis;
    shouldTrigger: boolean;
    vibrated: boolean;
  } | null>(null);
  const isAtBottomRef = useRef(true);
  const firstUnseenMsgIdRef = useRef<string | null>(null);
  const unseenBelowCountRef = useRef(0);
  const unreadDividerCountRef = useRef(0);
  const latestSubscribedMessagesRef = useRef<RoomChatMessage[] | null>(null);
  const pendingScrollToDividerRef = useRef<'instant' | 'smooth' | null>(null);
  const initialUnreadCountRef = useRef(initialUnreadCount);
  initialUnreadCountRef.current = initialUnreadCount;
  const onConsumeInitialUnreadRef = useRef(onConsumeInitialUnread);
  onConsumeInitialUnreadRef.current = onConsumeInitialUnread;
  const prevMessagesMetaRef = useRef<{ count: number; lastId: string | null; scrollHeight: number }>({
    count: 0,
    lastId: null,
    scrollHeight: 0,
  });
  const highlightTimerRef = useRef<number | null>(null);
  const lastTypingSentAtRef = useRef<number>(0);

  const allParticipants = useMemo<ChatMentionCandidate[]>(() => {
    const byId = new Map<string, ChatMentionCandidate>();
    for (const p of participants ?? []) {
      const cleanName = p.name.trim();
      if (p.id && cleanName) {
        byId.set(p.id, { id: p.id, name: cleanName });
      }
    }
    if (currentUserId && currentPlayerName.trim() && !byId.has(currentUserId)) {
      byId.set(currentUserId, { id: currentUserId, name: currentPlayerName.trim() });
    }
    for (const msg of messages) {
      const cleanName = msg.senderName.trim();
      if (msg.senderUid && cleanName && !byId.has(msg.senderUid)) {
        byId.set(msg.senderUid, { id: msg.senderUid, name: cleanName });
      }
    }
    return Array.from(byId.values());
  }, [participants, currentUserId, currentPlayerName, messages]);

  const activeMentionQuery = useMemo(
    () => (mentionDismissed ? null : findActiveMentionQuery(draft, caretPos)),
    [draft, caretPos, mentionDismissed]
  );

  const mentionSuggestions = useMemo(
    () =>
      activeMentionQuery
        ? filterMentionCandidates(allParticipants, activeMentionQuery.query, currentUserId, 5)
        : [],
    [activeMentionQuery, allParticipants, currentUserId]
  );

  const showMentionList = mentionSuggestions.length > 0;
  const safeSelectedMentionIdx =
    mentionSuggestions.length > 0
      ? Math.min(selectedMentionIndex, mentionSuggestions.length - 1)
      : 0;

  const scrollMessagesToBottom = useCallback((smooth: boolean = false) => {
    const el = listRef.current;
    if (!el) return;
    if (smooth && typeof el.scrollTo === 'function') {
      el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
    } else {
      el.scrollTop = el.scrollHeight;
    }
    isAtBottomRef.current = true;
    firstUnseenMsgIdRef.current = null;
    unseenBelowCountRef.current = 0;
    unreadDividerCountRef.current = 0;
    setUnseenBelowCount(0);
  }, []);

  const scrollElementIntoListTop = useCallback((targetEl: HTMLElement, smooth: boolean) => {
    const listEl = listRef.current;
    if (!listEl) return;
    const listRect = listEl.getBoundingClientRect();
    const targetRect = targetEl.getBoundingClientRect();
    const desiredTop = computeScrollTopForMessage({
      currentScrollTop: listEl.scrollTop,
      listTop: listRect.top,
      nodeTop: targetRect.top,
      scrollHeight: listEl.scrollHeight,
      clientHeight: listEl.clientHeight,
      topPaddingPx: 8,
    });

    if (smooth && typeof listEl.scrollTo === 'function') {
      listEl.scrollTo({ top: desiredTop, behavior: 'smooth' });
    } else {
      listEl.scrollTop = desiredTop;
    }

    isAtBottomRef.current = isChatScrolledNearBottom({
      scrollTop: desiredTop,
      scrollHeight: listEl.scrollHeight,
      clientHeight: listEl.clientHeight,
    });
  }, []);

  const flashHighlightMessage = useCallback((targetId: string, durationMs: number = 1500) => {
    setHighlightedMsgId(targetId);
    if (highlightTimerRef.current !== null) {
      window.clearTimeout(highlightTimerRef.current);
    }
    highlightTimerRef.current = window.setTimeout(() => {
      highlightTimerRef.current = null;
      setHighlightedMsgId((prev) => (prev === targetId ? null : prev));
    }, durationMs);
  }, []);

  const handleListScroll = useCallback(() => {
    const el = listRef.current;
    if (!el) return;
    const nearBottom = isChatScrolledNearBottom({
      scrollTop: el.scrollTop,
      scrollHeight: el.scrollHeight,
      clientHeight: el.clientHeight,
    });
    isAtBottomRef.current = nearBottom;
    if (nearBottom) {
      firstUnseenMsgIdRef.current = null;
      unseenBelowCountRef.current = 0;
      unreadDividerCountRef.current = 0;
      setUnseenBelowCount(0);
    }
  }, []);

  const handleJumpToMessage = useCallback(
    (targetId: string) => {
      const node = msgNodeRefs.current.get(targetId);
      if (!node) return;
      node.scrollIntoView({ behavior: 'smooth', block: 'center' });
      flashHighlightMessage(targetId, 1500);
    },
    [flashHighlightMessage]
  );

  const handleJumpToFirstUnread = useCallback(() => {
    const targetId = firstUnseenMsgIdRef.current ?? unreadDivider?.messageId ?? null;
    firstUnseenMsgIdRef.current = null;
    unseenBelowCountRef.current = 0;
    setUnseenBelowCount(0);

    const dividerEl = unreadDividerRef.current;
    const msgEl = targetId ? msgNodeRefs.current.get(targetId) : undefined;
    const targetEl = dividerEl ?? msgEl;
    if (!targetEl) {
      scrollMessagesToBottom(true);
      return;
    }

    scrollElementIntoListTop(targetEl, true);
  }, [scrollElementIntoListTop, scrollMessagesToBottom, unreadDivider?.messageId]);

  // Synchronously position at the unread separator right after it renders (zero flicker on drawer open)
  useLayoutEffect(() => {
    if (!isOpen || !unreadDivider || pendingScrollToDividerRef.current === null) return;
    const mode = pendingScrollToDividerRef.current;
    pendingScrollToDividerRef.current = null;
    const targetEl = unreadDividerRef.current ?? msgNodeRefs.current.get(unreadDivider.messageId);
    if (targetEl) {
      scrollElementIntoListTop(targetEl, mode === 'smooth');
    } else {
      scrollMessagesToBottom(mode === 'smooth');
    }
  }, [isOpen, unreadDivider, scrollElementIntoListTop, scrollMessagesToBottom]);

  useEffect(() => {
    return () => {
      if (highlightTimerRef.current !== null) {
        window.clearTimeout(highlightTimerRef.current);
      }
    };
  }, []);

  // Clear local message buffer when switching or leaving rooms
  useEffect(() => {
    setMessages([]);
    setDraft('');
    setCaretPos(0);
    setMentionDismissed(false);
    setSelectedMentionIndex(0);
    setTypingParticipants([]);
    setReplyTarget(null);
    setReactionPickerMsgId(null);
    setHighlightedMsgId(null);
    setUnseenBelowCount(0);
    setUnreadDivider(null);
    setRecentSentTimestamps([]);
    setSendError(null);
    setStreamError(null);
    setShowEmojis(false);
    setIsInputFocused(false);
    setSwipeVisual(null);
    swipeGestureRef.current = null;
    lastTypingSentAtRef.current = 0;
    isAtBottomRef.current = true;
    firstUnseenMsgIdRef.current = null;
    unseenBelowCountRef.current = 0;
    unreadDividerCountRef.current = 0;
    latestSubscribedMessagesRef.current = null;
    pendingScrollToDividerRef.current = null;
    prevMessagesMetaRef.current = { count: 0, lastId: null, scrollHeight: 0 };
  }, [roomCode, isOnline]);

  // Reset scroll tracking when reopening or closing the drawer
  useEffect(() => {
    if (isOpen) {
      isAtBottomRef.current = true;
      firstUnseenMsgIdRef.current = null;
      unseenBelowCountRef.current = 0;
      unreadDividerCountRef.current = 0;
      latestSubscribedMessagesRef.current = null;
      pendingScrollToDividerRef.current = null;
      setUnseenBelowCount(0);
      setUnreadDivider(null);
      setSwipeVisual(null);
      swipeGestureRef.current = null;
      prevMessagesMetaRef.current = { count: 0, lastId: null, scrollHeight: 0 };
    } else {
      latestSubscribedMessagesRef.current = null;
      setMessages([]);
      setReactionPickerMsgId(null);
      setTypingParticipants([]);
      setUnreadDivider(null);
      setSwipeVisual(null);
      swipeGestureRef.current = null;
      firstUnseenMsgIdRef.current = null;
      unseenBelowCountRef.current = 0;
      unreadDividerCountRef.current = 0;
      pendingScrollToDividerRef.current = null;
      lastTypingSentAtRef.current = 0;
    }
  }, [isOpen]);

  // Subscribe to room chat messages & typing pings over the active WebSocket while drawer is open
  useEffect(() => {
    if (!isOpen || !isOnline || !roomCode) {
      return;
    }
    setStreamError(null);
    const unsub = subscribeToRoomChatMessages(
      roomCode,
      (nextMessages) => {
        latestSubscribedMessagesRef.current = nextMessages;
        setStreamError(null);
        setMessages(nextMessages);
      },
      () => {
        setStreamError('Connessione chat momentaneamente instabile...');
      },
      (typingEvent) => {
        if (!typingEvent.uid || typingEvent.uid === currentUserId) return;
        const now = Date.now();
        setTypingParticipants((prev) => {
          const active = pruneTypingParticipants(prev, now).filter(
            (entry) => entry.uid !== typingEvent.uid
          );
          return [
            ...active,
            {
              uid: typingEvent.uid,
              name: typingEvent.senderName || 'Pirata',
              expiresAt: now + LIVE_CHAT_TYPING_TTL_MS,
            },
          ];
        });
      }
    );
    return () => {
      unsub();
    };
  }, [isOpen, isOnline, roomCode, currentUserId]);

  // Auto-prune expired typing indicators without running an idle background timer
  useEffect(() => {
    if (!isOpen || typingParticipants.length === 0) return;
    const now = Date.now();
    const earliestExpiry = Math.min(...typingParticipants.map((entry) => entry.expiresAt));
    const waitMs = Math.max(50, earliestExpiry - now + 20);
    const timer = window.setTimeout(() => {
      setTypingParticipants((prev) => pruneTypingParticipants(prev, Date.now()));
    }, waitMs);
    return () => window.clearTimeout(timer);
  }, [isOpen, typingParticipants]);

  // Anchor drawer cleanly above the soft keyboard on Android APK (native IME WebView resize) & iOS/mobile browsers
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
      const layoutH = window.innerHeight;
      const vvHeight = Math.round(vv ? vv.height : layoutH);
      const vvOffsetTop = Math.max(0, Math.round(vv ? vv.offsetTop : 0));
      const keyboardInset = vv ? Math.max(0, Math.round(layoutH - vvHeight - vvOffsetTop)) : 0;
      const keyboardVisible =
        keyboardInset > 60 ||
        isInputFocused ||
        document.activeElement === inputRef.current;

      const topSafeAllowance = keyboardVisible ? 16 : 68;
      const maxHeightPx = Math.max(168, Math.min(450, vvHeight - topSafeAllowance));
      const bottomPx = keyboardInset + 8;

      setMobileLayout((prev) =>
        prev && prev.bottomPx === bottomPx && prev.maxHeightPx === maxHeightPx
          ? prev
          : { bottomPx, maxHeightPx }
      );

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
      if (isAtBottomRef.current) scrollMessagesToBottom();
    }, 100);
    const t2 = window.setTimeout(() => {
      updateMobileViewport();
      if (isAtBottomRef.current) scrollMessagesToBottom();
    }, 280);

    return () => {
      window.clearTimeout(t1);
      window.clearTimeout(t2);
      window.removeEventListener('resize', updateMobileViewport);
      vv?.removeEventListener('resize', updateMobileViewport);
      vv?.removeEventListener('scroll', updateMobileViewport);
    };
  }, [isOpen, isInputFocused, scrollMessagesToBottom]);

  // Tick burst cooldown timer smoothly only while cooldown is active
  const cooldownMs = getChatBurstCooldownRemainingMs(recentSentTimestamps, nowMs);
  const isCoolingDown = cooldownMs > 0;
  useEffect(() => {
    if (!isOpen || !isCoolingDown) return;
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 250);
    return () => window.clearInterval(timer);
  }, [isOpen, isCoolingDown]);

  // Smart auto-scroll: open directly at unread divider when entering with unread messages, or track unseen below while scrolled up
  useEffect(() => {
    if (!isOpen) return;
    // Wait until React commits the fresh message list delivered by the active subscription
    if (messages !== latestSubscribedMessagesRef.current) return;
    const prev = prevMessagesMetaRef.current;
    const lastMsg = messages.length > 0 ? messages[messages.length - 1] : null;
    const nextLastId = lastMsg?.id ?? null;
    const currentScrollHeight = listRef.current?.scrollHeight ?? 0;

    if (messages.length === 0) {
      prevMessagesMetaRef.current = { count: 0, lastId: null, scrollHeight: 0 };
      firstUnseenMsgIdRef.current = null;
      unseenBelowCountRef.current = 0;
      unreadDividerCountRef.current = 0;
      setUnseenBelowCount(0);
      setUnreadDivider(null);
      return;
    }

    // Initial hydration after opening drawer -> stop at first unread divider if entering with unread messages, else jump to bottom
    if (prev.count === 0 && prev.lastId === null) {
      prevMessagesMetaRef.current = {
        count: messages.length,
        lastId: nextLastId,
        scrollHeight: currentScrollHeight,
      };
      const openUnread = initialUnreadCountRef.current;
      if (openUnread > 0) {
        onConsumeInitialUnreadRef.current?.();
        const found = findFirstUnreadMessageOnOpen(messages, currentUserId, openUnread);
        if (found) {
          isAtBottomRef.current = false;
          firstUnseenMsgIdRef.current = found.messageId;
          unseenBelowCountRef.current = 0;
          unreadDividerCountRef.current = found.count;
          pendingScrollToDividerRef.current = 'instant';
          setUnreadDivider(found);
          return;
        }
      }
      setUnreadDivider(null);
      scrollMessagesToBottom(false);
      return;
    }

    // Only react when a new message was actually appended (ignore in-place reaction updates!)
    if (nextLastId !== prev.lastId) {
      const prevIdx = prev.lastId ? messages.findIndex((m) => m.id === prev.lastId) : -1;
      const addedCount = prevIdx >= 0 ? Math.max(1, messages.length - 1 - prevIdx) : 1;
      const prevLastId = prev.lastId;
      prevMessagesMetaRef.current = {
        count: messages.length,
        lastId: nextLastId,
        scrollHeight: currentScrollHeight,
      };

      if (lastMsg?.senderUid) {
        setTypingParticipants((curr) =>
          curr.some((entry) => entry.uid === lastMsg.senderUid)
            ? curr.filter((entry) => entry.uid !== lastMsg.senderUid)
            : curr
        );
      }

      if (isAtBottomRef.current || lastMsg?.senderUid === currentUserId) {
        if (lastMsg?.senderUid === currentUserId) {
          unreadDividerCountRef.current = 0;
          setUnreadDivider(null);
        }
        scrollMessagesToBottom(false);
      } else {
        const nextFirstUnread = resolveFirstUnreadMessageId(
          messages,
          prevLastId,
          firstUnseenMsgIdRef.current
        );
        const continuingBatch =
          firstUnseenMsgIdRef.current !== null && firstUnseenMsgIdRef.current === nextFirstUnread;
        const nextUnseen = Math.min(99, (continuingBatch ? unseenBelowCountRef.current : 0) + addedCount);
        const nextDividerCount = Math.min(
          99,
          (continuingBatch ? Math.max(unreadDividerCountRef.current, unseenBelowCountRef.current) : 0) +
            addedCount
        );
        firstUnseenMsgIdRef.current = nextFirstUnread;
        unseenBelowCountRef.current = nextUnseen;
        unreadDividerCountRef.current = nextDividerCount;
        setUnseenBelowCount(nextUnseen);
        if (nextFirstUnread) {
          setUnreadDivider({ messageId: nextFirstUnread, count: nextDividerCount });
        }
      }
      return;
    }

    // Preserve visual scroll anchor when async chat_history prepends older messages above the current list
    if (messages.length > prev.count && nextLastId === prev.lastId) {
      if (isAtBottomRef.current) {
        scrollMessagesToBottom(false);
      } else if (unreadDividerRef.current) {
        scrollElementIntoListTop(unreadDividerRef.current, false);
      } else if (listRef.current && prev.scrollHeight > 0) {
        const heightDelta = listRef.current.scrollHeight - prev.scrollHeight;
        if (heightDelta > 0) {
          listRef.current.scrollTop += heightDelta;
        }
      }
    }

    prevMessagesMetaRef.current = {
      count: messages.length,
      lastId: nextLastId,
      scrollHeight: listRef.current?.scrollHeight ?? currentScrollHeight,
    };
  }, [isOpen, messages, currentUserId, scrollMessagesToBottom, scrollElementIntoListTop]);

  // Keep pinned to bottom when mobile viewport shrinks due to soft keyboard, only if already at bottom
  useEffect(() => {
    if (!isOpen || !isAtBottomRef.current) return;
    scrollMessagesToBottom(false);
  }, [isOpen, mobileLayout?.maxHeightPx, scrollMessagesToBottom]);

  // Escape cancels mention list / reaction picker / active reply before closing the drawer
  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        if (showMentionList) {
          setMentionDismissed(true);
          return;
        }
        if (reactionPickerMsgId) {
          setReactionPickerMsgId(null);
          return;
        }
        if (replyTarget) {
          setReplyTarget(null);
          return;
        }
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [isOpen, onClose, showMentionList, reactionPickerMsgId, replyTarget]);

  if (!isOnline || !roomCode || !isOpen) {
    return null;
  }

  const charCount = getChatMessageCharCount(draft);
  const canSend = canSendChatMessage({
    text: draft,
    recentSentTimestamps,
    nowMs,
    isSending: sending,
  });

  const typingLabel = formatTypingIndicatorText(typingParticipants.map((p) => p.name));

  const notifyTypingIfNeeded = (nextText: string) => {
    if (!sanitizeChatMessageText(nextText)) {
      lastTypingSentAtRef.current = 0;
      return;
    }
    const now = Date.now();
    if (now - lastTypingSentAtRef.current >= LIVE_CHAT_TYPING_THROTTLE_MS) {
      lastTypingSentAtRef.current = now;
      sendRoomChatTyping(roomCode);
    }
  };

  const handleAppendEmoji = (emoji: string) => {
    const next = Array.from(draft + emoji);
    if (next.length > LIVE_CHAT_MAX_LENGTH) return;
    const nextText = next.join('');
    setDraft(nextText);
    setCaretPos(nextText.length);
    setMentionDismissed(false);
    setSendError(null);
    notifyTypingIfNeeded(nextText);
    inputRef.current?.focus();
  };

  const handleSelectMention = (candidate: ChatMentionCandidate) => {
    if (!activeMentionQuery) return;
    const { nextText, nextCaretPos } = applyMentionSuggestion(
      draft,
      activeMentionQuery,
      candidate.name,
      LIVE_CHAT_MAX_LENGTH
    );
    setDraft(nextText);
    setCaretPos(nextCaretPos);
    setMentionDismissed(true);
    setSelectedMentionIndex(0);
    setSendError(null);
    notifyTypingIfNeeded(nextText);
    requestAnimationFrame(() => {
      const el = inputRef.current;
      if (el) {
        el.focus();
        el.setSelectionRange(nextCaretPos, nextCaretPos);
      }
    });
  };

  const handleSelectReply = (msg: RoomChatMessage) => {
    setReplyTarget(msg);
    setReactionPickerMsgId(null);
    setSendError(null);
    inputRef.current?.focus();
  };

  const handleMessageTouchStart = (msg: RoomChatMessage, e: React.TouchEvent<HTMLDivElement>) => {
    if (e.touches.length !== 1) return;
    const targetEl = e.target as HTMLElement | null;
    if (targetEl?.closest('button')) return;
    const touch = e.touches[0];
    swipeGestureRef.current = {
      msg,
      startX: touch.clientX,
      startY: touch.clientY,
      axis: 'none',
      shouldTrigger: false,
      vibrated: false,
    };
  };

  const handleMessageTouchMove = (msg: RoomChatMessage, e: React.TouchEvent<HTMLDivElement>) => {
    const gesture = swipeGestureRef.current;
    if (!gesture || gesture.msg.id !== msg.id || e.touches.length !== 1) return;
    const touch = e.touches[0];
    const next = evaluateChatSwipeMove({
      startX: gesture.startX,
      startY: gesture.startY,
      currentX: touch.clientX,
      currentY: touch.clientY,
      lockedAxis: gesture.axis,
    });
    gesture.axis = next.nextAxis;
    gesture.shouldTrigger = next.shouldTrigger;
    if (next.nextAxis === 'x') {
      if (next.shouldTrigger && !gesture.vibrated) {
        gesture.vibrated = true;
        if (getSavedVibrationEnabled()) {
          triggerMobileVibration([14]);
        }
      }
      setSwipeVisual({ msgId: msg.id, offsetX: next.offsetX, ready: next.shouldTrigger });
    }
  };

  const handleMessageTouchEnd = (msg: RoomChatMessage) => {
    const gesture = swipeGestureRef.current;
    swipeGestureRef.current = null;
    setSwipeVisual((prev) => (prev?.msgId === msg.id ? null : prev));
    if (gesture && gesture.msg.id === msg.id && gesture.shouldTrigger) {
      handleSelectReply(msg);
    }
  };

  const handleMessageBubbleDoubleClick = (
    msg: RoomChatMessage,
    e: React.MouseEvent<HTMLDivElement>
  ) => {
    const targetEl = e.target as HTMLElement | null;
    if (targetEl?.closest('button')) return;
    e.stopPropagation();
    try {
      window.getSelection?.()?.removeAllRanges?.();
    } catch {
      // Ignore selection clearing issues
    }
    handleSelectReply(msg);
  };

  const handleToggleReaction = async (messageId: string, emoji: string) => {
    setReactionPickerMsgId(null);
    await toggleRoomChatReaction(roomCode, messageId, emoji);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const now = Date.now();
    setNowMs(now);
    if (
      !canSendChatMessage({
        text: draft,
        recentSentTimestamps,
        nowMs: now,
        isSending: sending,
      })
    ) {
      return;
    }

    const textToSend = draft;
    const replyToId = replyTarget?.id;
    setSending(true);
    setSendError(null);
    try {
      const sent = await sendRoomChatMessage(
        roomCode,
        currentUserId,
        currentPlayerName,
        textToSend,
        replyToId
      );
      if (sent) {
        setDraft('');
        setCaretPos(0);
        setMentionDismissed(false);
        setSelectedMentionIndex(0);
        setReplyTarget(null);
        setReactionPickerMsgId(null);
        lastTypingSentAtRef.current = 0;
        const sentAt = Date.now();
        setRecentSentTimestamps((prev) => recordChatSendTimestamp(prev, sentAt));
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
        bottom: `${mobileLayout.bottomPx}px`,
        maxHeight: `${mobileLayout.maxHeightPx}px`,
      }
    : undefined;

  return (
    <aside
      data-testid="room-live-chat-drawer"
      data-keyboard-managed="true"
      aria-label="Circus LiveChat"
      onClick={(e) => {
        e.stopPropagation();
        if (reactionPickerMsgId) setReactionPickerMsgId(null);
      }}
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
          <div className="text-xs font-semibold text-[#fdf8ec] truncate">
            Circus LiveChat
          </div>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Chiudi Circus LiveChat"
          className="p-1.5 rounded-lg text-[#cbbba0] hover:text-white hover:bg-white/10 transition-colors cursor-pointer shrink-0"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Messages Container + Floating New-Messages Button */}
      <div className="relative flex-1 min-h-[60px] sm:min-h-[165px] flex flex-col overflow-hidden bg-[#100b08]">
        <div
          ref={listRef}
          onScroll={handleListScroll}
          role="log"
          aria-live="polite"
          aria-relevant="additions"
          className="flex-1 overflow-y-auto overscroll-contain px-3 py-2 sm:py-2.5 space-y-2.5"
        >
          {streamError && (
            <div
              role="alert"
              className="rounded-lg bg-[#2a1212] border border-[#f87171]/35 px-2.5 py-1.5 text-[11px] text-[#fca5a5]"
            >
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
            const isSenderCreator = creatorUidSet.has(msg.senderUid);
            const authorLabel = isMine ? 'Tu' : msg.senderName;
            const timeLabel = formatChatTimestamp(msg.createdAtMs);
            const isPickerOpen = reactionPickerMsgId === msg.id;
            const isHighlighted = highlightedMsgId === msg.id;

            const activeReactions = LIVE_CHAT_REACTION_EMOJIS.map((emoji) => ({
              emoji,
              uids: msg.reactions?.[emoji] ?? [],
            })).filter((entry) => entry.uids.length > 0);
            const textSegments = parseChatMessageMentions(msg.text, allParticipants, currentUserId);
            const mentionsMe = !isMine && textSegments.some((segment) => segment.isSelfMention);
            const showUnreadDividerHere = unreadDivider?.messageId === msg.id;
            const activeSwipe = swipeVisual?.msgId === msg.id ? swipeVisual : null;
            const swipeOffsetX = activeSwipe?.offsetX ?? 0;
            const swipeProgress = Math.min(1, swipeOffsetX / LIVE_CHAT_SWIPE_TRIGGER_PX);

            return (
              <React.Fragment key={msg.id}>
                {showUnreadDividerHere && unreadDivider && (
                  <div
                    ref={unreadDividerRef}
                    data-testid="live-chat-unread-divider"
                    role="separator"
                    aria-label={formatUnreadDividerLabel(unreadDivider.count)}
                    className="my-2 flex items-center gap-2 select-none"
                  >
                    <span className="h-px flex-1 bg-[#d4a74a]/30" aria-hidden="true" />
                    <span className="rounded-full border border-[#d4a74a]/35 bg-[#1e150e] px-2.5 py-0.5 text-[10px] font-semibold tracking-wide text-[#e7c97f] shadow-sm whitespace-nowrap">
                      {formatUnreadDividerLabel(unreadDivider.count)}
                    </span>
                    <span className="h-px flex-1 bg-[#d4a74a]/30" aria-hidden="true" />
                  </div>
                )}
                <div
                  ref={(node) => {
                    if (node) msgNodeRefs.current.set(msg.id, node);
                    else msgNodeRefs.current.delete(msg.id);
                  }}
                  onTouchStart={(e) => handleMessageTouchStart(msg, e)}
                  onTouchMove={(e) => handleMessageTouchMove(msg, e)}
                  onTouchEnd={() => handleMessageTouchEnd(msg)}
                  onTouchCancel={() => handleMessageTouchEnd(msg)}
                  className="relative touch-pan-y"
                >
                  {/* WhatsApp-style sliding Reply icon indicator revealed during right swipe */}
                  {swipeOffsetX > 6 && (
                    <div
                      aria-hidden="true"
                      style={{
                        opacity: Math.min(1, swipeProgress * 1.15),
                        transform: `translateY(-50%) scale(${activeSwipe?.ready ? 1.08 : 0.8 + swipeProgress * 0.2})`,
                      }}
                      className={`pointer-events-none absolute left-1 top-1/2 z-10 flex h-7 w-7 items-center justify-center rounded-full border transition-colors ${
                        activeSwipe?.ready
                          ? 'bg-[#d4a74a] border-[#f5d078] text-[#140e09] shadow-md'
                          : 'bg-[#1f1610] border-[#d4a74a]/45 text-[#e7c97f]'
                      }`}
                    >
                      <Reply className="w-3.5 h-3.5" />
                    </div>
                  )}

                  <div
                    style={
                      swipeOffsetX > 0
                        ? { transform: `translate3d(${swipeOffsetX}px, 0, 0)` }
                        : undefined
                    }
                    className={`group flex flex-col ${isMine ? 'items-end' : 'items-start'} ${
                      activeSwipe ? '' : 'transition-transform duration-150 ease-out'
                    }`}
                  >
                {/* Floating 5-emoji reaction bar when opened for this message */}
                {isPickerOpen && (
                  <div
                    role="toolbar"
                    aria-label={`Reazioni per il messaggio di ${authorLabel}`}
                    onClick={(e) => e.stopPropagation()}
                    className="mb-1 inline-flex items-center gap-0.5 rounded-full bg-[#1f1610] border border-[#d4a74a]/50 px-1.5 py-0.5 shadow-lg"
                  >
                    {LIVE_CHAT_REACTION_EMOJIS.map((emoji) => {
                      const reactedByMe = Boolean(msg.reactions?.[emoji]?.includes(currentUserId));
                      return (
                        <button
                          key={emoji}
                          type="button"
                          onClick={() => void handleToggleReaction(msg.id, emoji)}
                          aria-label={`Reagisci con ${emoji} al messaggio di ${authorLabel}`}
                          aria-pressed={reactedByMe}
                          className={`w-7 h-7 flex items-center justify-center rounded-full text-sm transition-transform active:scale-90 cursor-pointer ${
                            reactedByMe
                              ? 'bg-[#d4a74a]/30 ring-1 ring-[#d4a74a]/80'
                              : 'hover:bg-white/10'
                          }`}
                        >
                          {emoji}
                        </button>
                      );
                    })}
                  </div>
                )}

                <div
                  className={`flex items-center gap-1 max-w-full ${
                    isMine ? 'flex-row-reverse' : 'flex-row'
                  }`}
                >
                  {/* Message bubble (double-click on desktop or swipe right on mobile to reply) */}
                  <div
                    data-testid={`live-chat-msg-bubble-${msg.id}`}
                    onDoubleClick={(e) => handleMessageBubbleDoubleClick(msg, e)}
                    className={`max-w-[82%] rounded-lg px-2.5 py-1.5 border transition-colors ${
                      isHighlighted
                        ? 'bg-[#362614] border-[#f5d078] ring-1 ring-[#f5d078]/60 text-[#fdf8ec]'
                        : isSenderCreator
                          ? 'bg-gradient-to-br from-[#2b1f10] via-[#21170c] to-[#1a120a] border-[#e7b952]/70 shadow-[0_0_12px_rgba(212,167,74,0.14)] text-[#fdf8ec]'
                          : isMine
                            ? 'bg-[#281d13] border-[#d4a74a]/35 text-[#fdf8ec]'
                            : mentionsMe
                              ? 'bg-[#231910] border-white/15 border-l-2 border-l-[#f5d078] text-[#fdf8ec]'
                              : 'bg-[#1a130e] border-white/10 text-[#efe4ce]'
                    }`}
                  >
                    <div className="flex items-baseline justify-between gap-2 text-[10px] mb-0.5">
                      {(() => {
                        const senderAccountId = verifiedAccountsByUid?.[msg.senderUid];
                        const senderTitleCode = playerTitlesByUid?.[msg.senderUid] ?? null;
                        const senderAvatarId = playerAvatarsByUid?.[msg.senderUid];
                        const content = (
                          <>
                            <PlayerAvatar
                              avatarId={senderAvatarId}
                              isCreator={isSenderCreator}
                              size="2xs"
                            />
                            <span className="truncate">{authorLabel}</span>
                            <PlayerIdentityBadge
                              isCreator={isSenderCreator}
                              hideCreatorEmblem
                              titleCode={senderTitleCode}
                              verified={Boolean(senderAccountId)}
                              size="xs"
                            />
                          </>
                        );
                        const authorTone = isSenderCreator
                          ? 'text-[#fde047]'
                          : 'text-[#e7c97f]';
                        if (senderAccountId && onOpenPlayerProfile) {
                          return (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                onOpenPlayerProfile(senderAccountId);
                              }}
                              className={`inline-flex items-center gap-1 font-semibold ${authorTone} hover:text-[#fef08a] min-w-0 cursor-pointer`}
                            >
                              {content}
                            </button>
                          );
                        }
                        return (
                          <span className={`inline-flex items-center gap-1 font-semibold ${authorTone} min-w-0`}>
                            {content}
                          </span>
                        );
                      })()}
                      {timeLabel && (
                        <span className="text-[#8f7e64] font-mono-num shrink-0">{timeLabel}</span>
                      )}
                    </div>

                    {/* Quoted reply reference */}
                    {msg.replyTo && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleJumpToMessage(msg.replyTo!.id);
                        }}
                        aria-label={`Vai al messaggio citato di ${
                          msg.replyTo.senderUid === currentUserId ? 'Tu' : msg.replyTo.senderName
                        }`}
                        className="w-full text-left rounded bg-black/25 border-l-2 border-[#d4a74a]/75 px-2 py-1 mb-1 hover:bg-black/35 transition-colors cursor-pointer"
                      >
                        <div className="text-[10px] font-semibold text-[#d4a74a] truncate">
                          {msg.replyTo.senderUid === currentUserId ? 'Tu' : msg.replyTo.senderName}
                        </div>
                        <div className="text-[10px] text-[#cbbba0] truncate">
                          {msg.replyTo.text}
                        </div>
                      </button>
                    )}

                    {isSingleEmojiChatMessage(msg.text) ? (
                      <p
                        data-single-emoji="true"
                        className="text-3xl leading-tight py-0.5 text-center select-text"
                      >
                        {msg.text.trim()}
                      </p>
                    ) : (
                      <p className="text-xs leading-snug break-words whitespace-pre-wrap">
                        {textSegments.map((segment, segIdx) =>
                          segment.isMention ? (
                            <span
                              key={segIdx}
                              className={
                                segment.isSelfMention
                                  ? 'rounded px-1 py-0.5 bg-[#d4a74a]/25 text-[#fde68a] font-semibold ring-1 ring-[#d4a74a]/45'
                                  : 'font-semibold text-[#f5d078]'
                              }
                            >
                              {segment.text}
                            </span>
                          ) : (
                            <React.Fragment key={segIdx}>{segment.text}</React.Fragment>
                          )
                        )}
                      </p>
                    )}
                  </div>

                  {/* Subtle React + Reply icon buttons beside bubble */}
                  <div
                    onClick={(e) => e.stopPropagation()}
                    className={`flex items-center gap-0.5 shrink-0 transition-opacity ${
                      isPickerOpen
                        ? 'opacity-100'
                        : 'opacity-65 sm:opacity-0 sm:group-hover:opacity-100 focus-within:opacity-100'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() =>
                        setReactionPickerMsgId((prev) => (prev === msg.id ? null : msg.id))
                      }
                      aria-label={`Reagisci al messaggio di ${authorLabel}`}
                      aria-expanded={isPickerOpen}
                      title="Reagisci"
                      className={`p-1 rounded-md transition-colors cursor-pointer ${
                        isPickerOpen
                          ? 'bg-[#281d13] text-[#f5d078]'
                          : 'text-[#a39278] hover:text-[#f5d078] hover:bg-white/10'
                      }`}
                    >
                      <SmilePlus className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleSelectReply(msg)}
                      aria-label={`Rispondi al messaggio di ${authorLabel}`}
                      title="Rispondi"
                      className="p-1 rounded-md text-[#a39278] hover:text-[#f5d078] hover:bg-white/10 transition-colors cursor-pointer"
                    >
                      <Reply className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                {/* Reaction count badges below bubble */}
                {activeReactions.length > 0 && (
                  <div
                    onClick={(e) => e.stopPropagation()}
                    className={`mt-1 flex flex-wrap items-center gap-1 ${
                      isMine ? 'justify-end' : 'justify-start'
                    }`}
                  >
                    {activeReactions.map(({ emoji, uids }) => {
                      const reactedByMe = uids.includes(currentUserId);
                      return (
                        <button
                          key={emoji}
                          type="button"
                          onClick={() => void handleToggleReaction(msg.id, emoji)}
                          aria-label={`${emoji} (${uids.length}) sul messaggio di ${authorLabel}`}
                          aria-pressed={reactedByMe}
                          className={`inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[11px] leading-none border transition-colors active:scale-95 cursor-pointer ${
                            reactedByMe
                              ? 'border-[#d4a74a]/70 bg-[#2d2013] text-[#fdf8ec]'
                              : 'border-white/15 bg-[#19120d] text-[#d9ccb4] hover:border-white/30'
                          }`}
                        >
                          <span>{emoji}</span>
                          <span className="font-mono-num text-[10px] font-semibold">
                            {uids.length}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}
                  </div>
                </div>
              </React.Fragment>
            );
          })}
        </div>

        {/* Floating Smart-Scroll "Nuovi messaggi" button */}
        {unseenBelowCount > 0 && (
          <button
            type="button"
            data-testid="live-chat-jump-first-unread"
            onClick={handleJumpToFirstUnread}
            aria-label={
              unseenBelowCount === 1
                ? 'Vai al nuovo messaggio non letto'
                : `Vai al primo di ${unseenBelowCount} nuovi messaggi non letti`
            }
            className="absolute bottom-2 left-1/2 -translate-x-1/2 z-20 inline-flex items-center gap-1 rounded-full bg-[#d4a74a] text-[#140e09] px-3 py-1 text-[11px] font-bold shadow-lg hover:bg-[#e5b95f] active:scale-95 transition cursor-pointer whitespace-nowrap"
          >
            <ArrowDown className="w-3.5 h-3.5" />
            <span>
              {unseenBelowCount === 1
                ? 'Nuovo messaggio'
                : `${unseenBelowCount} nuovi messaggi`}
            </span>
          </button>
        )}
      </div>

      {/* Live Typing Indicator */}
      {typingLabel && (
        <div
          data-testid="live-chat-typing-indicator"
          aria-live="polite"
          className="px-3 py-1 border-t border-white/5 bg-[#130d09] flex items-center gap-1.5 text-[11px] text-[#cbbba0] shrink-0"
        >
          <span className="inline-flex items-center gap-0.5" aria-hidden="true">
            <span className="w-1 h-1 rounded-full bg-[#d4a74a] animate-bounce [animation-delay:0ms]" />
            <span className="w-1 h-1 rounded-full bg-[#d4a74a] animate-bounce [animation-delay:150ms]" />
            <span className="w-1 h-1 rounded-full bg-[#d4a74a] animate-bounce [animation-delay:300ms]" />
          </span>
          <span className="truncate italic">{typingLabel}</span>
        </div>
      )}

      {/* @Mention Autocomplete List */}
      {showMentionList && (
        <div
          role="listbox"
          aria-label="Menziona un giocatore"
          className="px-2 py-1.5 border-t border-[#d4a74a]/35 bg-[#1b130d] max-h-36 overflow-y-auto space-y-0.5 shrink-0"
        >
          {mentionSuggestions.map((candidate, idx) => {
            const isActive = idx === safeSelectedMentionIdx;
            const isCandidateHost = Boolean(hostUid && candidate.id === hostUid);
            return (
              <button
                key={candidate.id}
                type="button"
                role="option"
                aria-selected={isActive}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => handleSelectMention(candidate)}
                className={`w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-md text-left text-xs transition-colors cursor-pointer ${
                  isActive
                    ? 'bg-[#d4a74a]/20 text-[#fdf8ec] border border-[#d4a74a]/45'
                    : 'text-[#e6d7bc] hover:bg-white/10 border border-transparent'
                }`}
              >
                <span className="truncate font-medium">
                  <span className="text-[#d4a74a] mr-0.5">@</span>
                  {candidate.name}
                </span>
                {isCandidateHost && (
                  <span className="text-[10px] text-[#cbbba0] shrink-0">Capitano</span>
                )}
              </button>
            );
          })}
        </div>
      )}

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

      {/* Active Reply Bar above composer */}
      {replyTarget && (
        <div className="px-3 py-1.5 border-t border-[#d4a74a]/35 bg-[#1c140e] flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-1.5 min-w-0">
            <Reply className="w-3.5 h-3.5 text-[#d4a74a] shrink-0" />
            <div className="min-w-0">
              <div className="text-[10px] font-semibold text-[#e7c97f] truncate">
                Rispondi a {replyTarget.senderUid === currentUserId ? 'te stesso' : replyTarget.senderName}
              </div>
              <div className="text-[11px] text-[#cbbba0] truncate">
                {truncateChatReplyPreview(replyTarget.text)}
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setReplyTarget(null)}
            aria-label="Annulla risposta"
            className="p-1 rounded-md text-[#cbbba0] hover:text-white hover:bg-white/10 transition-colors cursor-pointer shrink-0"
          >
            <X className="w-3.5 h-3.5" />
          </button>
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
            onClick={(e) => setCaretPos(e.currentTarget.selectionStart ?? draft.length)}
            onKeyUp={(e) => setCaretPos(e.currentTarget.selectionStart ?? draft.length)}
            onKeyDown={(e) => {
              if (!showMentionList) return;
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                setSelectedMentionIndex((prev) => (prev + 1) % mentionSuggestions.length);
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setSelectedMentionIndex(
                  (prev) => (prev - 1 + mentionSuggestions.length) % mentionSuggestions.length
                );
              } else if (e.key === 'Enter' || e.key === 'Tab') {
                e.preventDefault();
                handleSelectMention(mentionSuggestions[safeSelectedMentionIdx]);
              } else if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                setMentionDismissed(true);
              }
            }}
            onChange={(e) => {
              const nextVal = e.target.value;
              const nextCaret = e.target.selectionStart ?? nextVal.length;
              setDraft(nextVal);
              setCaretPos(nextCaret);
              setMentionDismissed(false);
              setSelectedMentionIndex(0);
              if (sendError) setSendError(null);
              notifyTypingIfNeeded(nextVal);
            }}
            placeholder={replyTarget ? 'Scrivi una risposta...' : 'Scrivi in chat...'}
            aria-label="Messaggio Circus LiveChat"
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
