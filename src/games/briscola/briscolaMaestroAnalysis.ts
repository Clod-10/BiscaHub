import { formatBriscolaCardFullLabel } from './briscolaUiHelpers';
import type { CardInstance } from '../bisca/biscaEngine';
import {
  BRISCOLA_MAX_BID,
  BRISCOLA_MIN_BID,
  BRISCOLA_PLAYER_COUNT,
  buildBriscolaFullDeck,
  getBriscolaCardPoints,
  getNextBriscolaPlayerIndex,
  normalizeBriscolaRules,
  type BriscolaMatchState,
  type BriscolaPlayerState,
  type BriscolaRules,
} from './briscolaEngine';
import {
  chooseBriscolaMaestroAuctionAction,
  chooseBriscolaMaestroCalledCard,
  chooseBriscolaMaestroPlay,
  type BriscolaMaestroTuneParams,
} from './briscolaMaestroAi';
import { areBriscolaCardsEquivalent } from '../cardEquivalence';
import {
  computeMaestroRatingFromAccuracy,
  formatItalianCardLabel,
  gradeFromAdherence,
  type MaestroHandReviewSummary,
  type MaestroHighlightTile,
  type MaestroMoveComparison,
  type MaestroMoveGrade,
} from '../maestroAnalysis';

export interface BriscolaRecordedPlay {
  trickNumber: number; // 1-based within hand
  stateBefore: BriscolaMatchState;
  chosenCard: CardInstance;
}

export interface BriscolaInitialHandSnapshot {
  roundIndex: number;
  handNumber: number; // 1-based
  dealerIndex: number;
  openerIndex: number;
  humanId: string;
  humanInitialHand: CardInstance[];
  playersAtHandStart: Array<{
    id: string;
    name: string;
    isBot: boolean;
    score: number;
  }>;
  rules: BriscolaRules;
  humanMaxBid: number | null;
  humanFolded: boolean;
  humanWonAuction: boolean;
  humanCalledCard: CardInstance | null;
  winningAuctionBid: number | null;
  winningCallerId: string | null;
  humanPlays?: BriscolaRecordedPlay[];
}

export interface BriscolaMaestroHandAnalysis {
  handNumber: number;
  /** Maximum bid Maestro would place with this hand, or null if it would fold immediately at 62. */
  maestroMaxBid: number | null;
  maestroWouldOpenOnly: boolean;
  /** Card Maestro would call if winning the auction at `evaluatedBid`. */
  maestroCalledCard: CardInstance;
  maestroIsSolo: boolean;
  evaluatedBid: number;
  verdictSummary: string;
  review: MaestroHandReviewSummary;
}

const FAST_ANALYSIS_TUNE: BriscolaMaestroTuneParams = {
  auctionRollouts: 14,
  callRollouts: 16,
  refineWorlds: 0,
  maxCandidatesEarly: 6,
  maxTimeMs: 0,
};

const FAST_PLAY_ANALYSIS_TUNE: BriscolaMaestroTuneParams = {
  worldsEarly: 12,
  worldsMid: 14,
  worlds3Trick: 12,
  worlds2Trick: 18,
  ab3NodeLimit: 320,
  auctionRollouts: 14,
  callRollouts: 16,
  refineWorlds: 0,
  maxCandidatesEarly: 6,
  maxTimeMs: 0,
};

function createDeterministicRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hashSeedFromSnapshot(snapshot: BriscolaInitialHandSnapshot): number {
  let h = (snapshot.roundIndex + 1) * 2654435761;
  for (const c of snapshot.humanInitialHand) {
    for (let i = 0; i < c.id.length; i++) {
      h = Math.imul(h ^ c.id.charCodeAt(i), 16777619) >>> 0;
    }
  }
  return h >>> 0;
}

function buildSyntheticAuctionState(
  snapshot: BriscolaInitialHandSnapshot,
  highestBid: number | null,
  highestBidderId: string | null
): BriscolaMatchState {
  const humanIdx = Math.max(
    0,
    snapshot.playersAtHandStart.findIndex((p) => p.id === snapshot.humanId)
  );
  const ownIds = new Set(snapshot.humanInitialHand.map((c) => c.id));
  const remainingDeck = buildBriscolaFullDeck().filter((c) => !ownIds.has(c.id));

  let deckCursor = 0;
  const players: BriscolaPlayerState[] = snapshot.playersAtHandStart.map((p, idx) => {
    if (idx === humanIdx) {
      return {
        ...p,
        hand: [...snapshot.humanInitialHand],
        tricksWon: 0,
        handPoints: 0,
      };
    }
    const dealt = remainingDeck.slice(deckCursor, deckCursor + 8);
    deckCursor += 8;
    return {
      ...p,
      hand: dealt,
      tricksWon: 0,
      handPoints: 0,
    };
  });

  const actions =
    highestBid !== null && highestBidderId
      ? [{ playerId: highestBidderId, type: 'bid' as const, amount: highestBid }]
      : [];

  return {
    gameType: 'briscola_chiamata',
    rules: normalizeBriscolaRules(snapshot.rules),
    players,
    roundIndex: snapshot.roundIndex,
    trickIndex: 0,
    dealerIndex: snapshot.dealerIndex,
    turnIndex: humanIdx,
    leadPlayerIndex: snapshot.openerIndex,
    phase: 'AUCTION',
    auction: {
      openerIndex: snapshot.openerIndex,
      highestBid,
      highestBidderId,
      passedPlayerIds: [],
      actions,
    },
    callerId: null,
    auctionBid: null,
    calledCard: null,
    briscolaSuit: null,
    partnerId: null,
    isSoloCall: false,
    partnerRevealed: false,
    partnerRevealedBy: null,
    partnerRevealedTrickIndex: null,
    partnerRevealedTableLength: null,
    tableTrick: [],
    lastTrick: [],
    trickHistory: [],
    playedInRound: [],
    lastTrickWinnerId: null,
    lastTrickMessage: null,
    history: [],
    winnerIds: [],
    awardEvents: [],
    premoves: [],
  };
}

/**
 * Computes an offline post-hand recommendation from the real Maestro AI using strictly
 * the player's own initial 8 cards and auction seat/scores (100% non-clairvoyant).
 */
export function analyzeBriscolaHandWithMaestro(
  snapshot: BriscolaInitialHandSnapshot
): BriscolaMaestroHandAnalysis {
  const humanIdx = snapshot.playersAtHandStart.findIndex((p) => p.id === snapshot.humanId);
  const effectiveHumanIdx = humanIdx >= 0 ? humanIdx : 0;
  const otherSeatIdx = getNextBriscolaPlayerIndex(BRISCOLA_PLAYER_COUNT, effectiveHumanIdx);
  const otherBidderId =
    snapshot.playersAtHandStart[otherSeatIdx]?.id ?? snapshot.playersAtHandStart[0]?.id ?? 'opp';
  const wasOpener = effectiveHumanIdx === snapshot.openerIndex;
  const baseSeed = hashSeedFromSnapshot(snapshot);

  const maestroBidsOver = (currentHighest: number): boolean => {
    const synthetic = buildSyntheticAuctionState(snapshot, currentHighest, otherBidderId);
    const decision = chooseBriscolaMaestroAuctionAction(
      synthetic,
      snapshot.humanId,
      createDeterministicRng(baseSeed ^ (currentHighest * 131)),
      undefined,
      FAST_ANALYSIS_TUNE
    );
    return decision.type === 'bid' && decision.amount > currentHighest;
  };

  let maestroMaxBid: number | null = null;
  let maestroWouldOpenOnly = false;

  if (!maestroBidsOver(BRISCOLA_MIN_BID)) {
    if (wasOpener) {
      maestroMaxBid = BRISCOLA_MIN_BID;
      maestroWouldOpenOnly = true;
    } else {
      maestroMaxBid = null;
    }
  } else {
    // Binary search maximum bid Maestro is willing to raise past in [62..114]
    let lo = BRISCOLA_MIN_BID + 1;
    let hi = Math.min(BRISCOLA_MAX_BID - 6, 114);
    let best = BRISCOLA_MIN_BID + 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (maestroBidsOver(mid - 1)) {
        best = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    maestroMaxBid = best;
  }

  const evaluatedBid =
    snapshot.humanWonAuction && snapshot.winningAuctionBid !== null
      ? snapshot.winningAuctionBid
      : maestroMaxBid ?? BRISCOLA_MIN_BID;

  const callStateBase = buildSyntheticAuctionState(snapshot, evaluatedBid, snapshot.humanId);
  const callState: BriscolaMatchState = {
    ...callStateBase,
    phase: 'CALL_CARD',
    callerId: snapshot.humanId,
    auctionBid: evaluatedBid,
    turnIndex: effectiveHumanIdx,
    leadPlayerIndex: effectiveHumanIdx,
  };

  const calledCardId = chooseBriscolaMaestroCalledCard(
    callState,
    snapshot.humanId,
    createDeterministicRng(baseSeed ^ 0x9e3779b9),
    undefined,
    FAST_ANALYSIS_TUNE
  );
  const fullDeck = buildBriscolaFullDeck();
  const maestroCalledCard =
    fullDeck.find((c) => c.id === calledCardId) ?? fullDeck[0];
  const maestroIsSolo = snapshot.humanInitialHand.some(
    (c) => c.id === maestroCalledCard.id
  );

  // Build concise Italian verdict comparing human choice vs Maestro
  let verdictSummary = '';
  const humanBid = snapshot.humanWonAuction
    ? snapshot.winningAuctionBid
    : snapshot.humanMaxBid;

  if (maestroMaxBid === null) {
    if (snapshot.humanWonAuction && snapshot.winningAuctionBid !== null) {
      verdictSummary = `Mano prudente: Maestro avrebbe foldato, mentre tu hai vinto l’asta a ${snapshot.winningAuctionBid}.`;
    } else if (humanBid !== null && humanBid >= 62) {
      verdictSummary = `Maestro avrebbe foldato subito anziché rilanciare fino a ${humanBid}.`;
    } else {
      verdictSummary = 'Ottima lettura: anche Maestro avrebbe foldato con questa mano.';
    }
  } else if (maestroWouldOpenOnly) {
    if (snapshot.humanWonAuction && (snapshot.winningAuctionBid ?? 61) > 65) {
      verdictSummary = `Maestro avrebbe solo aperto a 61 senza rilanciare oltre.`;
    } else {
      verdictSummary = 'Mano da apertura minima a 61: meglio non spingersi troppo oltre.';
    }
  } else if (snapshot.humanWonAuction && snapshot.winningAuctionBid !== null) {
    const diff = snapshot.winningAuctionBid - maestroMaxBid;
    const sameCall =
      snapshot.humanCalledCard && snapshot.humanCalledCard.id === maestroCalledCard.id;
    const callNote = sameCall
      ? ' Chiamata identica a Maestro!'
      : ` Avrebbe chiamato ${formatBriscolaCardFullLabel(maestroCalledCard)}.`;
    if (diff > 5) {
      verdictSummary = `Asta un po’ tirata (+${diff} pt rispetto al tetto Maestro di ${maestroMaxBid}).${callNote}`;
    } else if (diff < -5) {
      verdictSummary = `Asta vinta bene sotto il tetto Maestro (${maestroMaxBid}).${callNote}`;
    } else {
      verdictSummary = `Asta in linea con Maestro (~${maestroMaxBid}).${callNote}`;
    }
  } else if (snapshot.winningAuctionBid !== null && snapshot.winningAuctionBid <= maestroMaxBid) {
    verdictSummary = `Con questa mano Maestro avrebbe spinto fino a ~${maestroMaxBid} (asta chiusa a ${snapshot.winningAuctionBid}).`;
  } else {
    verdictSummary = `Ottimo fold: asta salita oltre il tetto Maestro (~${maestroMaxBid}).`;
  }

  // Build unified Chess.com-style Rating Maestro + best-move adherence review
  let weightedSum = 0;
  let totalWeight = 0;
  let matchedCount = 0;
  let totalDecisionsCount = 0;
  const divergences: MaestroMoveComparison[] = [];

  const userBidLabel =
    snapshot.humanWonAuction && snapshot.winningAuctionBid !== null
      ? `Vinta a ${snapshot.winningAuctionBid} pt`
      : snapshot.humanMaxBid !== null
        ? `Rilanciato a ${snapshot.humanMaxBid} pt`
        : 'Fold';
  const maestroBidLabel =
    maestroMaxBid === null
      ? 'Fold'
      : maestroWouldOpenOnly
        ? 'Apre a 61 pt'
        : `Fino a ${maestroMaxBid} pt`;

  // 1. Auction decision (weight 2.0)
  let auctionAdherence = 1.0;
  let auctionMatched = true;
  if (maestroMaxBid === null) {
    if (humanBid === null || humanBid < 62) {
      auctionAdherence = 1.0;
      auctionMatched = true;
    } else if (!snapshot.humanWonAuction && humanBid <= 66) {
      auctionAdherence = 0.45;
      auctionMatched = false;
    } else {
      auctionAdherence = 0.15;
      auctionMatched = false;
    }
  } else if (maestroWouldOpenOnly) {
    if (snapshot.humanWonAuction && (snapshot.winningAuctionBid ?? 61) > 65) {
      auctionAdherence = 0.45;
      auctionMatched = false;
    } else {
      auctionAdherence = 1.0;
      auctionMatched = true;
    }
  } else if (snapshot.humanWonAuction && snapshot.winningAuctionBid !== null) {
    const absDiff = Math.abs(snapshot.winningAuctionBid - maestroMaxBid);
    if (absDiff <= 5) {
      auctionAdherence = 1.0;
      auctionMatched = true;
    } else if (absDiff <= 12) {
      auctionAdherence = 0.65;
      auctionMatched = false;
    } else if (absDiff <= 20) {
      auctionAdherence = 0.3;
      auctionMatched = false;
    } else {
      auctionAdherence = 0.1;
      auctionMatched = false;
    }
  } else if (snapshot.winningAuctionBid !== null && snapshot.winningAuctionBid > maestroMaxBid) {
    auctionAdherence = 1.0;
    auctionMatched = true;
  } else if (humanBid !== null && Math.abs(humanBid - maestroMaxBid) <= 6) {
    auctionAdherence = 0.65;
    auctionMatched = false;
  } else {
    auctionAdherence = 0.25;
    auctionMatched = false;
  }
  const auctionGrade: MaestroMoveGrade = gradeFromAdherence(auctionAdherence, auctionMatched);
  weightedSum += auctionAdherence * 2.0;
  totalWeight += 2.0;
  totalDecisionsCount += 1;
  if (auctionMatched) {
    matchedCount += 1;
  } else {
    divergences.push({
      label: 'Asta',
      userAction: userBidLabel,
      maestroAction: maestroBidLabel,
      matched: false,
      adherence: auctionAdherence,
      grade: auctionGrade,
    });
  }

  // 2. Call decision (if human won the auction, weight 1.5)
  let callGrade: MaestroMoveGrade | undefined;
  if (snapshot.humanWonAuction && snapshot.humanCalledCard) {
    const callSame = snapshot.humanCalledCard.id === maestroCalledCard.id;
    let callAdherence = 0.1;
    if (callSame) {
      callAdherence = 1.0;
      matchedCount += 1;
    } else if (snapshot.humanCalledCard.suit === maestroCalledCard.suit) {
      callAdherence = 0.55;
    } else if (snapshot.humanCalledCard.rank === maestroCalledCard.rank) {
      callAdherence = 0.35;
    }
    callGrade = gradeFromAdherence(callAdherence, callSame);
    weightedSum += callAdherence * 1.5;
    totalWeight += 1.5;
    totalDecisionsCount += 1;
    if (!callSame) {
      divergences.push({
        label: 'Chiamata',
        userAction: formatItalianCardLabel(snapshot.humanCalledCard),
        maestroAction: formatItalianCardLabel(maestroCalledCard),
        matched: false,
        adherence: callAdherence,
        grade: callGrade,
      });
    }
  }

  // 3. Non-forced plays during the hand (each weight 1.0)
  for (const play of snapshot.humanPlays ?? []) {
    const playRng = createDeterministicRng(baseSeed ^ (play.trickNumber * 977));
    const maestroCard = chooseBriscolaMaestroPlay(
      play.stateBefore,
      snapshot.humanId,
      playRng,
      undefined,
      FAST_PLAY_ANALYSIS_TUNE
    );

    const matched = areBriscolaCardsEquivalent(
      play.stateBefore,
      snapshot.humanId,
      play.chosenCard,
      maestroCard
    );
    let playAdherence = 0.0;
    const trumpSuit = play.stateBefore.briscolaSuit;
    const bothZeroPt =
      getBriscolaCardPoints(play.chosenCard) === 0 &&
      getBriscolaCardPoints(maestroCard) === 0;

    if (matched) {
      playAdherence = 1.0;
      matchedCount += 1;
    } else if (play.chosenCard.suit === maestroCard.suit) {
      playAdherence = bothZeroPt ? 0.55 : 0.25;
    } else if (
      bothZeroPt &&
      play.chosenCard.suit !== trumpSuit &&
      maestroCard.suit !== trumpSuit
    ) {
      playAdherence = 0.45;
    }

    weightedSum += playAdherence;
    totalWeight += 1.0;
    totalDecisionsCount += 1;
    if (!matched) {
      divergences.push({
        label: `Presa ${play.trickNumber}`,
        userAction: formatItalianCardLabel(play.chosenCard),
        maestroAction: formatItalianCardLabel(maestroCard),
        matched: false,
        adherence: playAdherence,
        grade: gradeFromAdherence(playAdherence, false),
      });
    }
  }

  const rawAccuracy = totalWeight > 0 ? (weightedSum / totalWeight) * 100 : 100;
  const ratingInfo = computeMaestroRatingFromAccuracy(rawAccuracy);
  const keyDivergences = [...divergences]
    .sort((a, b) => a.adherence - b.adherence)
    .slice(0, 3);

  const highlights: MaestroHighlightTile[] = [
    {
      title: 'Asta Maestro',
      value: maestroBidLabel,
      subtext: `Tu: ${userBidLabel}`,
      grade: auctionGrade,
    },
    {
      title: `Carta consigliata (${evaluatedBid} pt)`,
      value: formatBriscolaCardFullLabel(maestroCalledCard),
      ...(maestroIsSolo ? { badge: '1vsALL' } : {}),
      ...(callGrade ? { grade: callGrade } : {}),
    },
  ];

  return {
    handNumber: snapshot.handNumber,
    maestroMaxBid,
    maestroWouldOpenOnly,
    maestroCalledCard,
    maestroIsSolo,
    evaluatedBid,
    verdictSummary,
    review: {
      handNumber: snapshot.handNumber,
      accuracyPct: ratingInfo.accuracyPct,
      estimatedRating: ratingInfo.estimatedRating,
      tierLabel: ratingInfo.tierLabel,
      accentTone: ratingInfo.accentTone,
      bestMovesCount: matchedCount,
      totalDecisionsCount,
      keyDivergences,
      highlights,
      verdictSummary,
    },
  };
}
