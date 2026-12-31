import { useCallback, useEffect, useRef, useState, type MutableRefObject } from 'react';
import {
  collectIncomingReactions,
  type RoomBotReaction,
  type RoomReaction,
} from '../services/roomService';
import { soundFx } from '../utils/sound';
import { MAX_REACTIONS_PER_ROUND } from '../utils/handHelpers';

export { MAX_REACTIONS_PER_ROUND };
export const MAX_HUMAN_REACTIONS_PER_HAND = MAX_REACTIONS_PER_ROUND;

export function resolveReactionSoundKind(text: string): 'busso' | 'beers' | 'default' {
  if (text === 'Busso') return 'busso';
  if (text === 'Beers?') return 'beers';
  return 'default';
}

function playReactionSound(text: string): void {
  const kind = resolveReactionSoundKind(text);
  if (kind === 'busso') {
    soundFx.playWoodKnock();
  } else if (kind === 'beers') {
    soundFx.playBeerClink();
  } else {
    soundFx.playEmote();
  }
}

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
  handKey: string;
  reactions?: Record<string, RoomReaction>;
  botReaction?: RoomBotReaction;
  reactionCountsThisHand?: Record<string, number>;
  maxReactionsPerScope?: number;
  serverClockOffsetMs: number;
  onSendReaction?: (emoji: string, text: string) => void;
  unmountedRef: MutableRefObject<boolean>;
  pendingTimersRef: MutableRefObject<Set<ReturnType<typeof setTimeout>>>;
}

export function useTableReactions({
  isOnline,
  humanId,
  handKey,
  reactions,
  botReaction,
  reactionCountsThisHand,
  maxReactionsPerScope = MAX_REACTIONS_PER_ROUND,
  serverClockOffsetMs,
  onSendReaction,
  unmountedRef,
  pendingTimersRef,
}: UseTableReactionsParams) {
  const [reactionsOpen, setReactionsOpen] = useState(false);
  const [visibleReactions, setVisibleReactions] = useState<Record<string, VisibleReactionBubble>>(
    {}
  );
  const [humanHandReactions, setHumanHandReactions] = useState<{
    handKey: string;
    count: number;
  }>({
    handKey,
    count: 0,
  });
  const seenReactionSigsRef = useRef<Set<string>>(new Set());
  const reactionsInitializedRef = useRef<boolean>(false);
  const botRoundReactionsRef = useRef<{ roundKey: string; counts: Record<string, number> }>({
    roundKey: '',
    counts: {},
  });

  const localHandReactionCount =
    humanHandReactions.handKey === handKey ? humanHandReactions.count : 0;
  const serverHandReactionCount = isOnline ? reactionCountsThisHand?.[humanId] ?? 0 : 0;
  const usedReactionsThisHand = Math.max(localHandReactionCount, serverHandReactionCount);
  const remainingReactionsThisHand = Math.max(
    0,
    maxReactionsPerScope - usedReactionsThisHand
  );
  const reactionLockedThisHand = remainingReactionsThisHand <= 0;
  const hasVisibleBubbles = Object.keys(visibleReactions).length > 0;

  // Close reactions drawer automatically if all 3 round reactions have been used
  useEffect(() => {
    if (reactionLockedThisHand && reactionsOpen) {
      setReactionsOpen(false);
    }
  }, [reactionLockedThisHand, reactionsOpen]);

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
      const soundText =
        incomingList.find((item) => resolveReactionSoundKind(item.text) === 'busso')?.text ??
        incomingList.find((item) => resolveReactionSoundKind(item.text) === 'beers')?.text ??
        incomingList[0].text;
      playReactionSound(soundText);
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
        playReactionSound(text);
      }, delayMs);
      pendingTimersRef.current.add(timer);
    },
    [pendingTimersRef, unmountedRef]
  );

  const handlePickReaction = useCallback(
    (emoji: string, text: string) => {
      if (reactionLockedThisHand) return;
      setReactionsOpen(false);
      setHumanHandReactions((prev) => ({
        handKey,
        count: (prev.handKey === handKey ? prev.count : 0) + 1,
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
      playReactionSound(text);
      if (isOnline && onSendReaction) {
        onSendReaction(emoji, text);
      }
    },
    [reactionLockedThisHand, handKey, humanId, isOnline, onSendReaction]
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

  const getBotReactionCountsForRound = useCallback(
    (roundKey: string): Record<string, number> => {
      if (botRoundReactionsRef.current.roundKey !== roundKey) {
        botRoundReactionsRef.current = { roundKey, counts: {} };
      }
      return botRoundReactionsRef.current.counts;
    },
    []
  );

  const consumeBotReactionForRound = useCallback(
    (roundKey: string, botId: string): boolean => {
      const counts = getBotReactionCountsForRound(roundKey);
      const used = counts[botId] ?? 0;
      if (used >= maxReactionsPerScope) return false;
      counts[botId] = used + 1;
      return true;
    },
    [getBotReactionCountsForRound, maxReactionsPerScope]
  );

  const resetReactionsState = useCallback(() => {
    setHumanHandReactions({ handKey: '', count: 0 });
    botRoundReactionsRef.current = { roundKey: '', counts: {} };
  }, []);

  return {
    reactionsOpen,
    setReactionsOpen,
    hasVisibleBubbles,
    remainingReactionsThisHand,
    reactionLockedThisHand,
    maxReactionsPerHand: maxReactionsPerScope,
    handlePickReaction,
    getActiveReaction,
    scheduleReactionBubble,
    getBotReactionCountsForRound,
    consumeBotReactionForRound,
    pruneExpiredBubbles,
    resetReactionsState,
  };
}
