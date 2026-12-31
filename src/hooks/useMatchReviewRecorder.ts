import { useEffect, useRef, useState } from 'react';
import type { BiscaMatchState } from '../games/bisca/biscaEngine';
import type { BriscolaMatchState } from '../games/briscola/briscolaEngine';
import type { BriscolaInitialHandSnapshot } from '../games/briscola/briscolaMaestroAnalysis';
import type { GameType } from '../games/gameTypes';
import {
  buildCompletedMatchSummaryMeta,
  captureBiscaTransitionDecisions,
  captureBriscolaTransitionPlay,
  captureTressetteTransitionDecisions,
  getDecisionDedupKey,
  type RecordedMatchDecision,
  type RecordedMatchForReview,
} from '../games/matchReview';
import type { TressetteMatchState } from '../games/tressette/tressetteEngine';
import {
  saveCompletedMatchReview,
  type SavedMatchReviewEntry,
} from '../services/matchReviewStorage';

export interface UseMatchReviewRecorderParams {
  gameType: GameType;
  match: BiscaMatchState | TressetteMatchState | BriscolaMatchState;
  humanId: string;
  humanName: string;
  isOnline: boolean;
  isRankedMatch?: boolean;
  onMatchSaved?: (entry: SavedMatchReviewEntry) => void;
}

function isFreshMatchState(
  gameType: GameType,
  match: BiscaMatchState | TressetteMatchState | BriscolaMatchState
): boolean {
  if (match.roundIndex !== 0 || match.history.length !== 0 || match.tableTrick.length !== 0) {
    return false;
  }
  if (gameType === 'briscola_chiamata') {
    const bm = match as BriscolaMatchState;
    return bm.phase === 'AUCTION' && bm.auction.actions.length === 0;
  }
  if (gameType === 'tressette_perdere') {
    const tm = match as TressetteMatchState;
    return tm.phase === 'PLAYING' && tm.trickIndex === 0;
  }
  const b = match as BiscaMatchState;
  return b.phase === 'BIDDING' && b.players.every((p) => p.declaration === null);
}

function generateMatchReviewId(gameType: GameType, isOnline: boolean): string {
  const mode = isOnline ? 'on' : 'off';
  const rand = Math.random().toString(36).slice(2, 8);
  return `${gameType}-${mode}-${Date.now()}-${rand}`;
}

/**
 * Zero-overhead background recorder for post-match Chess.com-style review.
 * Stores everything strictly in refs during gameplay (zero extra re-renders).
 * On GAME_OVER, persists compact sanitized snapshots to Game Log (localStorage)
 * ONLY for online ranked matches; offline matches remain available ephemerally
 * for immediate review without polluting Game Log.
 */
export function useMatchReviewRecorder(
  params: UseMatchReviewRecorderParams
): {
  savedToGameLog: boolean;
  completedMatchRecord: RecordedMatchForReview | null;
} {
  const { gameType, match, humanId, humanName, isOnline, isRankedMatch = false, onMatchSaved } = params;

  const sessionIdRef = useRef<string>(generateMatchReviewId(gameType, isOnline));
  const prevMatchRef = useRef<BiscaMatchState | TressetteMatchState | BriscolaMatchState | null>(
    null
  );
  const decisionsRef = useRef<RecordedMatchDecision[]>([]);
  const decisionKeysRef = useRef<Set<string>>(new Set());
  const savedSessionIdRef = useRef<string | null>(null);
  const briscolaSnapRef = useRef<BriscolaInitialHandSnapshot | null>(null);
  const onMatchSavedRef = useRef(onMatchSaved);
  onMatchSavedRef.current = onMatchSaved;

  const [savedToGameLog, setSavedToGameLog] = useState(false);
  const [completedMatchRecord, setCompletedMatchRecord] =
    useState<RecordedMatchForReview | null>(null);

  const pushDecision = (decision: RecordedMatchDecision) => {
    const key = getDecisionDedupKey(decision);
    if (decisionKeysRef.current.has(key)) return;
    decisionKeysRef.current.add(key);
    decisionsRef.current.push(decision);
  };

  useEffect(() => {
    const prev = prevMatchRef.current;

    // Reset recorder on fresh match start or after leaving a finished match
    if (
      isFreshMatchState(gameType, match) &&
      (prev === null || prev.phase === 'GAME_OVER' || prev.roundIndex !== 0 || prev.history.length > 0)
    ) {
      sessionIdRef.current = generateMatchReviewId(gameType, isOnline);
      decisionsRef.current = [];
      decisionKeysRef.current = new Set();
      briscolaSnapRef.current = null;
      savedSessionIdRef.current = null;
      setSavedToGameLog(false);
      setCompletedMatchRecord(null);
    }

    // Briscola hand-start auction + call snapshot tracking (works offline & online)
    if (gameType === 'briscola_chiamata') {
      const bm = match as BriscolaMatchState;
      const human = bm.players.find((p) => p.id === humanId);
      if (
        human &&
        bm.phase === 'AUCTION' &&
        human.hand.length === 8 &&
        briscolaSnapRef.current?.roundIndex !== bm.roundIndex
      ) {
        briscolaSnapRef.current = {
          roundIndex: bm.roundIndex,
          handNumber: bm.roundIndex + 1,
          dealerIndex: bm.dealerIndex,
          openerIndex: bm.auction.openerIndex,
          humanId,
          humanInitialHand: human.hand.map((c) => ({ id: c.id, suit: c.suit, rank: c.rank })),
          playersAtHandStart: bm.players.map((p) => ({
            id: p.id,
            name: p.name,
            isBot: p.isBot,
            score: p.score,
          })),
          rules: { ...bm.rules },
          humanMaxBid: null,
          humanFolded: false,
          humanWonAuction: false,
          humanCalledCard: null,
          winningAuctionBid: null,
          winningCallerId: null,
        };
      }

      const snap = briscolaSnapRef.current;
      if (snap && snap.roundIndex === bm.roundIndex) {
        let humanMaxBid = snap.humanMaxBid;
        for (const act of bm.auction.actions) {
          if (
            act.playerId === humanId &&
            act.type === 'bid' &&
            typeof act.amount === 'number' &&
            (humanMaxBid === null || act.amount > humanMaxBid)
          ) {
            humanMaxBid = act.amount;
          }
        }
        snap.humanMaxBid = humanMaxBid;
        snap.humanFolded = bm.auction.passedPlayerIds.includes(humanId);
        snap.winningAuctionBid = bm.auctionBid ?? bm.auction.highestBid;
        snap.winningCallerId = bm.callerId ?? bm.auction.highestBidderId;
        snap.humanWonAuction = bm.callerId === humanId;
        if (bm.callerId === humanId && bm.calledCard) {
          snap.humanCalledCard = {
            id: bm.calledCard.id,
            suit: bm.calledCard.suit,
            rank: bm.calledCard.rank,
          };
        }

        if (bm.phase === 'PLAYING' || bm.phase === 'ROUND_SUMMARY' || bm.phase === 'GAME_OVER') {
          const snapCopy: BriscolaInitialHandSnapshot = {
            ...snap,
            humanInitialHand: snap.humanInitialHand.map((c) => ({ ...c })),
            playersAtHandStart: snap.playersAtHandStart.map((p) => ({ ...p })),
            rules: { ...snap.rules },
            humanCalledCard: snap.humanCalledCard ? { ...snap.humanCalledCard } : null,
          };
          pushDecision({
            kind: 'briscola_auction',
            handNumber: snapCopy.handNumber,
            roundIndex: snapCopy.roundIndex,
            snapshot: snapCopy,
          });
          if (snapCopy.humanWonAuction && snapCopy.humanCalledCard) {
            const isSolo = snapCopy.humanInitialHand.some(
              (c) => c.id === snapCopy.humanCalledCard!.id
            );
            pushDecision({
              kind: 'briscola_call',
              handNumber: snapCopy.handNumber,
              roundIndex: snapCopy.roundIndex,
              snapshot: snapCopy,
              chosenCard: { ...snapCopy.humanCalledCard },
              isSolo,
            });
          }
        }
      }
    }

    // Capture card plays / bids from prev -> current transition
    if (prev && prev !== match) {
      if (gameType === 'bisca') {
        const captured = captureBiscaTransitionDecisions(
          prev as BiscaMatchState,
          match as BiscaMatchState,
          humanId
        );
        for (const d of captured) pushDecision(d);
      } else if (gameType === 'tressette_perdere') {
        const captured = captureTressetteTransitionDecisions(
          prev as TressetteMatchState,
          match as TressetteMatchState,
          humanId
        );
        for (const d of captured) pushDecision(d);
      } else if (gameType === 'briscola_chiamata') {
        const captured = captureBriscolaTransitionPlay(
          prev as BriscolaMatchState,
          match as BriscolaMatchState,
          humanId
        );
        if (captured) pushDecision(captured);
      }
    }

    prevMatchRef.current = match;

    // Persist compact review payload once when match ends
    if (
      match.phase === 'GAME_OVER' &&
      savedSessionIdRef.current !== sessionIdRef.current &&
      decisionsRef.current.length > 0
    ) {
      savedSessionIdRef.current = sessionIdRef.current;
      const ordered = [...decisionsRef.current].sort((a, b) => {
        if (a.roundIndex !== b.roundIndex) return a.roundIndex - b.roundIndex;
        const orderRank = (d: RecordedMatchDecision): number => {
          if (d.kind === 'bisca_bid' || d.kind === 'briscola_auction') return 0;
          if (d.kind === 'briscola_call') return 1;
          return 10 + d.trickNumber;
        };
        return orderRank(a) - orderRank(b);
      });

      const meta = buildCompletedMatchSummaryMeta({
        matchId: sessionIdRef.current,
        gameType,
        match,
        humanId,
        humanName,
        isOnline,
        totalDecisions: ordered.length,
      });

      const record: RecordedMatchForReview = {
        version: 1,
        meta,
        decisions: ordered,
      };
      setCompletedMatchRecord(record);

      if (isOnline && isRankedMatch) {
        const saved = saveCompletedMatchReview(record);
        if (saved) {
          setSavedToGameLog(true);
          onMatchSavedRef.current?.(saved);
        }
      }
    }
  }, [gameType, match, humanId, humanName, isOnline, isRankedMatch]);

  return { savedToGameLog, completedMatchRecord };
}
