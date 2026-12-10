import { useCallback, useEffect, useRef, useState, type MutableRefObject } from 'react';
import {
  collectIncomingReactions,
  type RoomBotReaction,
  type RoomReaction,
} from '../services/roomService';
import { soundFx } from '../utils/sound';

export const MAX_HUMAN_REACTIONS_PER_ROUND = 3;

export interface VisibleReactionBubble {
  emoji: string;
  text: string;
  key: string;
  expiresAt: number;
}

export interface ActiveReactionBubble {
  emoji: string;
  text: string;
  key: string;
}

export interface UseTableReactionsParams {
  isOnline: boolean;
  humanId: string;
  roundIndex: number;
  reactions?: Record<string, RoomReaction>;
  botReaction?: RoomBotReaction;
  reactionCountsThisRound?: Record<string, number>;
  serverClockOffsetMs: number;
  onSendReaction?: (emoji: string, text: string) => void;
  unmountedRef: MutableRefObject<boolean>;
  pendingTimersRef: MutableRefObject<Set<ReturnType<typeof setTimeout>>>;
}

export function useTableReactions({
  isOnline,
  humanId,
  roundIndex,
  reactions,
  botReaction,
  reactionCountsThisRound,
  serverClockOffsetMs,
  onSendReaction,
  unmountedRef,
  pendingTimersRef,
}: UseTableReactionsParams) {
  const [reactionsOpen, setReactionsOpen] = useState(false);
  const [visibleReactions, setVisibleReactions] = useState<Record<string, VisibleReactionBubble>>(
    {}
  );
  const [humanRoundReactions, setHumanRoundReactions] = useState<{
    roundIndex: number;
    count: number;
  }>({
    roundIndex,
    count: 0,
  });
  const seenReactionSigsRef = useRef<Set<string>>(new Set());
  const reactionsInitializedRef = useRef<boolean>(false);

  const localRoundReactionCount =
    humanRoundReactions.roundIndex === roundIndex ? humanRoundReactions.count : 0;
  const serverRoundReactionCount = isOnline ? reactionCountsThisRound?.[humanId] ?? 0 : 0;
  const usedReactionsThisRound = Math.max(localRoundReactionCount, serverRoundReactionCount);
  const remainingReactionsThisRound = Math.max(
    0,
    MAX_HUMAN_REACTIONS_PER_ROUND - usedReactionsThisRound
  );
  const reactionLockedThisRound = remainingReactionsThisRound <= 0;
  const hasVisibleBubbles = Object.keys(visibleReactions).length > 0;

  // Close reactions drawer automatically if all 3 round reactions have been used
  useEffect(() => {
    if (reactionLockedThisRound && reactionsOpen) {
      setReactionsOpen(false);
    }
  }, [reactionLockedThisRound, reactionsOpen]);

  // Universal online reaction listener (immune to device clock skew)
  useEffect(() => {
    const isInitialSync = !reactionsInitializedRef.current;
    reactionsInitializedRef.current = true;
    const estimatedServerNowMs =
      serverClockOffsetMs !== 0 ? Date.now() + serverClockOffsetMs : null;

    const incomingList = collectIncomingReactions({
      reactions,
      botReaction,
      humanPlayerId: humanId,
      seenSigs: seenReactionSigsRef.current,
      isInitialSync,
      estimatedServerNowMs,
    });

    if (incomingList.length > 0) {
      const now = Date.now();
      setVisibleReactions((prev) => {
        const next = { ...prev };
        for (const item of incomingList) {
          next[item.playerId] = {
            emoji: item.emoji,
            text: item.text,
            key: item.sig,
            expiresAt: now + 4000,
          };
        }
        return next;
      });
      soundFx.playEmote();
    }
  }, [reactions, botReaction, humanId, serverClockOffsetMs]);

  const scheduleReactionBubble = useCallback(
    (
      playerId: string,
      emoji: string,
      text: string,
      keyPrefix: string,
      delayMs: number
    ) => {
      const timer = setTimeout(() => {
        pendingTimersRef.current.delete(timer);
        if (unmountedRef.current) return;
        const now = Date.now();
        setVisibleReactions((prev) => ({
          ...prev,
          [playerId]: {
            emoji,
            text,
            key: `${keyPrefix}-${playerId}-${now}`,
            expiresAt: now + 4000,
          },
        }));
        soundFx.playEmote();
      }, delayMs);
      pendingTimersRef.current.add(timer);
    },
    [pendingTimersRef, unmountedRef]
  );

  const handlePickReaction = useCallback(
    (emoji: string, text: string) => {
      if (reactionLockedThisRound) return;
      setReactionsOpen(false);
      setHumanRoundReactions((prev) => ({
        roundIndex,
        count: (prev.roundIndex === roundIndex ? prev.count : 0) + 1,
      }));
      const now = Date.now();
      setVisibleReactions((prev) => ({
        ...prev,
        [humanId]: {
          emoji,
          text,
          key: `local-${now}`,
          expiresAt: now + 4000,
        },
      }));
      soundFx.playEmote();
      if (isOnline && onSendReaction) {
        onSendReaction(emoji, text);
      }
    },
    [reactionLockedThisRound, roundIndex, humanId, isOnline, onSendReaction]
  );

  const pruneExpiredBubbles = useCallback((now: number) => {
    setVisibleReactions((prev) => {
      let changed = false;
      const next: Record<string, VisibleReactionBubble> = {};
      for (const [pid, bubble] of Object.entries(prev)) {
        if (bubble.expiresAt > now) {
          next[pid] = bubble;
        } else {
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, []);

  const getActiveReaction = useCallback(
    (playerId: string): ActiveReactionBubble | null => {
      const entry = visibleReactions[playerId];
      if (!entry || entry.expiresAt <= Date.now()) return null;
      return { emoji: entry.emoji, text: entry.text, key: entry.key };
    },
    [visibleReactions]
  );

  const resetReactionsState = useCallback(() => {
    setHumanRoundReactions({ roundIndex: 0, count: 0 });
  }, []);

  return {
    reactionsOpen,
    setReactionsOpen,
    hasVisibleBubbles,
    remainingReactionsThisRound,
    reactionLockedThisRound,
    maxReactionsPerRound: MAX_HUMAN_REACTIONS_PER_ROUND,
    handlePickReaction,
    getActiveReaction,
    scheduleReactionBubble,
    pruneExpiredBubbles,
    resetReactionsState,
  };
}
