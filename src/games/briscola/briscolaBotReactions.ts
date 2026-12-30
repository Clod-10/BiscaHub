import {
  BRISCOLA_QUICK_REACTIONS,
  hasRemainingRoundReactionQuota,
  MAX_REACTIONS_PER_ROUND,
  type PirateQuickReaction,
} from '../../utils/handHelpers';
import { getBotReactionChatterRate } from '../bisca/botPersonalities';
import type { CardInstance, EngineSuit } from '../bisca/biscaEngine';
import {
  getBriscolaCardPoints,
  getBriscolaRankPower,
  getBriscolaTrickPoints,
  isBriscolaCarico,
  resolveBriscolaTrickWinner,
  type BriscolaHandHistoryEntry,
  type BriscolaPlayedCard,
  type BriscolaPlayerState,
} from './briscolaEngine';

export function getBriscolaReactionByText(text: string): PirateQuickReaction {
  const found = BRISCOLA_QUICK_REACTIONS.find((r) => r.text === text);
  return found ?? BRISCOLA_QUICK_REACTIONS[0];
}

function pickRandom<T>(items: readonly T[], rng: () => number): T {
  const idx = Math.floor(Math.max(0, Math.min(0.999999, rng())) * items.length);
  return items[idx];
}

function shouldBriscolaBotSpeak(
  player: BriscolaPlayerState | undefined,
  botPersonalities: boolean,
  rng: () => number
): boolean {
  if (!botPersonalities || !player || !player.isBot) return true;
  const rate = getBotReactionChatterRate(player.name, true);
  if (rate >= 1) return true;
  if (rate <= 0) return false;
  return rng() < rate;
}

export type BriscolaBotPlayReactionReason =
  | 'caller_calls_partner'
  | 'ask_teammate_carico'
  | 'pressure_secret_partner';

export interface BriscolaBotPlayReactionDecision {
  botId: string;
  reaction: PirateQuickReaction;
  reason: BriscolaBotPlayReactionReason;
}

export type BriscolaBotTrickReactionReason =
  | 'trump_cut_carico_winner'
  | 'trump_cut_carico_victim'
  | 'heavy_carico_trick'
  | 'mystery_partner_banter'
  | 'random_beers';

export interface BriscolaBotTrickReactionDecision {
  botId: string;
  reaction: PirateQuickReaction;
  reason: BriscolaBotTrickReactionReason;
}

export type BriscolaBotRevealReactionReason = 'partner_revealed' | 'solo_revealed';

export interface BriscolaBotRevealReactionDecision {
  botId: string;
  reaction: PirateQuickReaction;
  reason: BriscolaBotRevealReactionReason;
}

export type BriscolaBotSummaryReactionReason =
  | 'solo_win'
  | 'cappotto_120'
  | 'bold_bid_won'
  | 'bold_bid_failed';

export interface BriscolaBotSummaryReactionDecision {
  botId: string;
  reaction: PirateQuickReaction;
  reason: BriscolaBotSummaryReactionReason;
}

export const BRISCOLA_TRUMP_CUT_WINNER_PHRASES = [
  'Godo!',
  'Stai a fa il bambino',
  'Gni gni gni',
] as const;

export const BRISCOLA_CARICO_VICTIM_PHRASES = [
  'Lo zì...',
  'Serpiente!',
] as const;

export const BRISCOLA_CELEBRATION_PHRASES = [
  'Godo!',
  'Stai a fa il bambino',
  'Gni gni gni',
] as const;

export const BRISCOLA_DEFENDER_MOCK_PHRASES = [
  'Godo!',
  'Stai a fa il bambino',
  'Gni gni gni',
] as const;

export const BRISCOLA_IMPATIENT_PHRASES = [
  'JAMOOOO',
  'Lo zì...',
] as const;

/**
 * Evaluates contextual mid-trick quick reactions right after a bot plays a card:
 * - `Chiamo!`: Caller (pre-reveal, non-solo) signals the secret partner to drop the called card.
 * - `Carico!`: Current trick leader with a commanding card asks a teammate behind to load points.
 * - `Fallo cascà!`: Defender (pre-reveal) puts/sees points on the felt to smoke out the secret partner.
 * Respects strict anti-cheat (each bot only uses its own role knowledge + public table state).
 */
export function evaluateBriscolaBotPlayReaction(params: {
  tableTrick: readonly BriscolaPlayedCard[];
  playedInRound: readonly CardInstance[];
  briscolaSuit: EngineSuit;
  calledCard: CardInstance | null;
  callerId: string | null;
  partnerId: string | null;
  isSoloCall: boolean;
  partnerRevealed: boolean;
  trickIndex: number;
  players: readonly BriscolaPlayerState[];
  botPersonalities?: boolean;
  reactionCountsThisRound?: Readonly<Record<string, number>>;
  maxReactionsPerRound?: number;
  rng?: () => number;
}): BriscolaBotPlayReactionDecision | null {
  const {
    tableTrick,
    playedInRound,
    briscolaSuit,
    calledCard,
    callerId,
    partnerId,
    isSoloCall,
    partnerRevealed,
    trickIndex,
    players,
    botPersonalities = false,
    reactionCountsThisRound,
    maxReactionsPerRound = MAX_REACTIONS_PER_ROUND,
    rng = Math.random,
  } = params;

  if (tableTrick.length < 1 || tableTrick.length >= players.length) return null;

  const lastPlay = tableTrick[tableTrick.length - 1];
  const actor = players.find((p) => p.id === lastPlay.playerId);
  if (!actor || !actor.isBot) return null;
  if (!hasRemainingRoundReactionQuota(reactionCountsThisRound, actor.id, maxReactionsPerRound)) {
    return null;
  }
  if (!shouldBriscolaBotSpeak(actor, botPersonalities, rng)) return null;

  const playedIds = new Set(tableTrick.map((p) => p.playerId));
  const remainingPlayerIds = players
    .filter((p) => !playedIds.has(p.id))
    .map((p) => p.id);
  if (remainingPlayerIds.length === 0) return null;

  const currentWinner = resolveBriscolaTrickWinner(tableTrick, briscolaSuit);
  const actorIsWinning = currentWinner.playerId === actor.id;
  const actorIsCaller = callerId !== null && actor.id === callerId;
  const actorIsPartner = !isSoloCall && partnerId !== null && actor.id === partnerId;

  // 1. `Chiamo!`: Caller (pre-reveal, not solo) invites the secret partner to drop the called card
  if (actorIsCaller && !partnerRevealed && !isSoloCall && calledCard !== null) {
    const calledByPlayingTrump = lastPlay.card.suit === briscolaSuit;
    const calledByLeading = tableTrick.length === 1 && trickIndex >= 1 && trickIndex <= 5;
    if (
      (calledByPlayingTrump && rng() < 0.55) ||
      (!calledByPlayingTrump && calledByLeading && rng() < 0.26)
    ) {
      return {
        botId: actor.id,
        reaction: getBriscolaReactionByText('Chiamo!'),
        reason: 'caller_calls_partner',
      };
    }
  }

  // 2. `Carico!`: Commanding trick winner asks a teammate behind to throw a carico
  if (actorIsWinning) {
    const hasTrumpBehindOrPlayed = tableTrick.some((p) => p.card.suit === briscolaSuit);
    const trumpAceAlreadyPlayed = playedInRound.some(
      (c) => c.suit === briscolaSuit && c.rank === 1
    );
    const isTrumpCommand =
      lastPlay.card.suit === briscolaSuit &&
      (lastPlay.card.rank === 1 ||
        (lastPlay.card.rank === 3 && trumpAceAlreadyPlayed) ||
        (getBriscolaRankPower(lastPlay.card.rank) >= getBriscolaRankPower(10) &&
          remainingPlayerIds.length <= 2));
    const isLeadSuitAceCommand =
      lastPlay.card.rank === 1 &&
      lastPlay.card.suit === tableTrick[0].card.suit &&
      !hasTrumpBehindOrPlayed;

    let hasTeammateBehind = false;
    if (partnerRevealed) {
      if (actorIsCaller) {
        hasTeammateBehind = !isSoloCall && partnerId !== null && remainingPlayerIds.includes(partnerId);
      } else if (actorIsPartner) {
        hasTeammateBehind = callerId !== null && remainingPlayerIds.includes(callerId);
      } else {
        hasTeammateBehind = remainingPlayerIds.some(
          (id) => id !== callerId && id !== partnerId
        );
      }
    } else if (actorIsCaller) {
      hasTeammateBehind = !isSoloCall && remainingPlayerIds.length >= 1;
    } else if (actorIsPartner) {
      hasTeammateBehind = callerId !== null && remainingPlayerIds.includes(callerId);
    } else {
      hasTeammateBehind = remainingPlayerIds.some((id) => id !== callerId);
    }

    if (
      hasTeammateBehind &&
      ((isTrumpCommand && rng() < 0.62) || (isLeadSuitAceCommand && rng() < 0.42))
    ) {
      return {
        botId: actor.id,
        reaction: getBriscolaReactionByText('Carico!'),
        reason: 'ask_teammate_carico',
      };
    }
  }

  // 3. `Fallo cascà!`: Defender (pre-reveal) puts/sees points on the felt to smoke out the secret partner
  if (!partnerRevealed && !actorIsCaller && !actorIsPartner) {
    const tablePts = getBriscolaTrickPoints(tableTrick);
    const playedPts = getBriscolaCardPoints(lastPlay.card);
    const callerWinningWithTrump =
      currentWinner.playerId === callerId && currentWinner.card.suit === briscolaSuit;
    if ((playedPts >= 4 || tablePts >= 10) && !callerWinningWithTrump && rng() < 0.46) {
      return {
        botId: actor.id,
        reaction: getBriscolaReactionByText('Fallo cascà!'),
        reason: 'pressure_secret_partner',
      };
    }
  }

  return null;
}

/**
 * Evaluates a strictly public quick reaction after a Briscola trick completes.
 * NEVER accesses secret partner identity or hidden hands (100% anti-cheat safe).
 */
export function evaluateBriscolaBotTrickReaction(params: {
  completedTrick: readonly BriscolaPlayedCard[];
  trickWinnerId: string;
  briscolaSuit: EngineSuit;
  trickIndex: number;
  partnerRevealed: boolean;
  callerId?: string | null;
  partnerId?: string | null;
  players: readonly BriscolaPlayerState[];
  allowRandomBeers?: boolean;
  botPersonalities?: boolean;
  reactionCountsThisRound?: Readonly<Record<string, number>>;
  maxReactionsPerRound?: number;
  rng?: () => number;
}): BriscolaBotTrickReactionDecision | null {
  const {
    completedTrick,
    trickWinnerId,
    briscolaSuit,
    trickIndex,
    partnerRevealed,
    callerId = null,
    partnerId = null,
    players,
    allowRandomBeers = true,
    botPersonalities = false,
    reactionCountsThisRound,
    maxReactionsPerRound = MAX_REACTIONS_PER_ROUND,
    rng = Math.random,
  } = params;

  const botById = new Map(
    players
      .filter(
        (p) =>
          p.isBot &&
          hasRemainingRoundReactionQuota(reactionCountsThisRound, p.id, maxReactionsPerRound)
      )
      .map((p) => [p.id, p])
  );
  if (botById.size === 0 || completedTrick.length === 0) return null;

  const isWillingBot = (id: string): boolean => {
    const bot = botById.get(id);
    if (!bot) return false;
    return shouldBriscolaBotSpeak(bot, botPersonalities, rng);
  };

  const trickPoints = getBriscolaTrickPoints(completedTrick);
  const winnerPlay = completedTrick.find((p) => p.playerId === trickWinnerId);
  const leadSuit = completedTrick[0].card.suit;
  const wonByTrumpCut =
    Boolean(winnerPlay) &&
    winnerPlay!.card.suit === briscolaSuit &&
    leadSuit !== briscolaSuit;

  const caricoDonorIds = completedTrick
    .filter((play) => play.playerId !== trickWinnerId && isBriscolaCarico(play.card))
    .map((play) => play.playerId);

  // 1. Big trump cut over at least one carico (>= 14 pts total)
  if (wonByTrumpCut && caricoDonorIds.length > 0 && trickPoints >= 14 && rng() < 0.72) {
    const winnerCanSpeak = isWillingBot(trickWinnerId);
    const willingDonors = caricoDonorIds.filter((id) => isWillingBot(id));

    if (winnerCanSpeak && (willingDonors.length === 0 || rng() < 0.58)) {
      return {
        botId: trickWinnerId,
        reaction: getBriscolaReactionByText(
          pickRandom(BRISCOLA_TRUMP_CUT_WINNER_PHRASES, rng)
        ),
        reason: 'trump_cut_carico_winner',
      };
    }
    if (willingDonors.length > 0) {
      return {
        botId: pickRandom(willingDonors, rng),
        reaction: getBriscolaReactionByText(
          pickRandom(BRISCOLA_CARICO_VICTIM_PHRASES, rng)
        ),
        reason: 'trump_cut_carico_victim',
      };
    }
  }

  // 2. Massive point trick (>= 20 pts, e.g. double carico!) — same celebration/victim pool as Bisca & Tressette
  if (trickPoints >= 20 && rng() < 0.65) {
    if (isWillingBot(trickWinnerId)) {
      return {
        botId: trickWinnerId,
        reaction: getBriscolaReactionByText(
          pickRandom(BRISCOLA_CELEBRATION_PHRASES, rng)
        ),
        reason: 'heavy_carico_trick',
      };
    }
    const willingDonors = caricoDonorIds.filter((id) => isWillingBot(id));
    if (willingDonors.length > 0) {
      return {
        botId: pickRandom(willingDonors, rng),
        reaction: getBriscolaReactionByText(
          pickRandom(BRISCOLA_CARICO_VICTIM_PHRASES, rng)
        ),
        reason: 'heavy_carico_trick',
      };
    }
    const bystanders = Array.from(botById.keys()).filter(
      (id) => id !== trickWinnerId && isWillingBot(id)
    );
    if (bystanders.length > 0) {
      return {
        botId: pickRandom(bystanders, rng),
        reaction: getBriscolaReactionByText(
          pickRandom(BRISCOLA_CELEBRATION_PHRASES, rng)
        ),
        reason: 'heavy_carico_trick',
      };
    }
  }

  // 3. Mid-hand defender banter while the secret partner is still unrevealed
  if (!partnerRevealed && trickIndex >= 2 && trickIndex <= 5 && rng() < 0.24) {
    const willingDefenderIds = Array.from(botById.keys()).filter(
      (id) => id !== callerId && id !== partnerId && isWillingBot(id)
    );
    if (willingDefenderIds.length > 0) {
      return {
        botId: pickRandom(willingDefenderIds, rng),
        reaction: getBriscolaReactionByText('Fallo cascà!'),
        reason: 'mystery_partner_banter',
      };
    }
  }

  // 4. Ambient Beers? on quiet tricks
  if (allowRandomBeers && trickPoints <= 4 && rng() < 0.12) {
    const willingIds = Array.from(botById.keys()).filter((id) => isWillingBot(id));
    if (willingIds.length > 0) {
      return {
        botId: pickRandom(willingIds, rng),
        reaction: getBriscolaReactionByText('Beers?'),
        reason: 'random_beers',
      };
    }
  }

  return null;
}

/**
 * Evaluates a bot reaction right after the secret partner or solo caller becomes publicly revealed.
 */
export function evaluateBriscolaBotRevealReaction(params: {
  revealerId: string;
  isSoloCall: boolean;
  players: readonly BriscolaPlayerState[];
  botPersonalities?: boolean;
  reactionCountsThisRound?: Readonly<Record<string, number>>;
  maxReactionsPerRound?: number;
  rng?: () => number;
}): BriscolaBotRevealReactionDecision | null {
  const {
    revealerId,
    isSoloCall,
    players,
    botPersonalities = false,
    reactionCountsThisRound,
    maxReactionsPerRound = MAX_REACTIONS_PER_ROUND,
    rng = Math.random,
  } = params;

  if (rng() >= 0.6) return null;

  const willingOtherBots = players.filter(
    (p) =>
      p.isBot &&
      p.id !== revealerId &&
      hasRemainingRoundReactionQuota(reactionCountsThisRound, p.id, maxReactionsPerRound) &&
      shouldBriscolaBotSpeak(p, botPersonalities, rng)
  );
  if (willingOtherBots.length === 0) return null;

  const speaker = pickRandom(willingOtherBots, rng);
  if (isSoloCall) {
    return {
      botId: speaker.id,
      reaction: getBriscolaReactionByText(
        pickRandom(BRISCOLA_CARICO_VICTIM_PHRASES, rng)
      ),
      reason: 'solo_revealed',
    };
  }
  return {
    botId: speaker.id,
    reaction: getBriscolaReactionByText(
      pickRandom(BRISCOLA_CARICO_VICTIM_PHRASES, rng)
    ),
    reason: 'partner_revealed',
  };
}

/**
 * Evaluates a pirate quick reaction at the end of a Briscola hand (`ROUND_SUMMARY`).
 */
export function evaluateBriscolaBotHandSummaryReaction(params: {
  handEntry: BriscolaHandHistoryEntry;
  players: readonly BriscolaPlayerState[];
  botPersonalities?: boolean;
  reactionCountsThisRound?: Readonly<Record<string, number>>;
  maxReactionsPerRound?: number;
  rng?: () => number;
}): BriscolaBotSummaryReactionDecision | null {
  const {
    handEntry,
    players,
    botPersonalities = false,
    reactionCountsThisRound,
    maxReactionsPerRound = MAX_REACTIONS_PER_ROUND,
    rng = Math.random,
  } = params;

  const botById = new Map(
    players
      .filter(
        (p) =>
          p.isBot &&
          hasRemainingRoundReactionQuota(reactionCountsThisRound, p.id, maxReactionsPerRound)
      )
      .map((p) => [p.id, p])
  );
  if (botById.size === 0) return null;

  const isWillingBot = (id: string): boolean => {
    const bot = botById.get(id);
    if (!bot) return false;
    return shouldBriscolaBotSpeak(bot, botPersonalities, rng);
  };

  const callerTeamBots = [handEntry.callerId, handEntry.partnerId]
    .filter((id): id is string => Boolean(id))
    .filter((id) => isWillingBot(id));
  const defenderBots = players
    .filter(
      (p) =>
        p.id !== handEntry.callerId &&
        p.id !== handEntry.partnerId &&
        isWillingBot(p.id)
    )
    .map((p) => p.id);

  // 1. Solo 1 vs 4 victory!
  if (handEntry.isSoloCall && handEntry.callerTeamWon) {
    if (isWillingBot(handEntry.callerId)) {
      return {
        botId: handEntry.callerId,
        reaction: getBriscolaReactionByText(pickRandom(BRISCOLA_CELEBRATION_PHRASES, rng)),
        reason: 'solo_win',
      };
    }
    if (defenderBots.length > 0) {
      return {
        botId: pickRandom(defenderBots, rng),
        reaction: getBriscolaReactionByText('Lo zì...'),
        reason: 'solo_win',
      };
    }
  }

  // 2. Cappotto 120!
  if (handEntry.callerTeamPoints === 120 || handEntry.defenderTeamPoints === 120) {
    const winners = handEntry.callerTeamPoints === 120 ? callerTeamBots : defenderBots;
    if (winners.length > 0) {
      return {
        botId: pickRandom(winners, rng),
        reaction: getBriscolaReactionByText(pickRandom(BRISCOLA_CELEBRATION_PHRASES, rng)),
        reason: 'cappotto_120',
      };
    }
  }

  // 3. High bid (>= 85) succeeded or crashed
  if (handEntry.auctionBid >= 85) {
    if (handEntry.callerTeamWon && callerTeamBots.length > 0) {
      return {
        botId: pickRandom(callerTeamBots, rng),
        reaction: getBriscolaReactionByText(pickRandom(BRISCOLA_CELEBRATION_PHRASES, rng)),
        reason: 'bold_bid_won',
      };
    }
    if (!handEntry.callerTeamWon && defenderBots.length > 0) {
      return {
        botId: pickRandom(defenderBots, rng),
        reaction: getBriscolaReactionByText(pickRandom(BRISCOLA_DEFENDER_MOCK_PHRASES, rng)),
        reason: 'bold_bid_failed',
      };
    }
  }

  return null;
}

export function chooseBriscolaImpatientBotReaction(params: {
  players: readonly BriscolaPlayerState[];
  activePlayerId: string;
  botPersonalities?: boolean;
  reactionCountsThisRound?: Readonly<Record<string, number>>;
  maxReactionsPerRound?: number;
  rng?: () => number;
}): { botId: string; reaction: PirateQuickReaction } | null {
  const {
    players,
    activePlayerId,
    botPersonalities = false,
    reactionCountsThisRound,
    maxReactionsPerRound = MAX_REACTIONS_PER_ROUND,
    rng = Math.random,
  } = params;

  const eligibleBots = players.filter(
    (p) =>
      p.isBot &&
      p.id !== activePlayerId &&
      hasRemainingRoundReactionQuota(reactionCountsThisRound, p.id, maxReactionsPerRound) &&
      shouldBriscolaBotSpeak(p, botPersonalities, rng)
  );
  if (eligibleBots.length === 0) return null;

  const speaker = pickRandom(eligibleBots, rng);
  return {
    botId: speaker.id,
    reaction: getBriscolaReactionByText(pickRandom(BRISCOLA_IMPATIENT_PHRASES, rng)),
  };
}

export function chooseBriscolaAnytimeBeersBotReaction(params: {
  players: readonly BriscolaPlayerState[];
  roundIndex: number;
  lastManualRoundByBot: Readonly<Record<string, number>>;
  botPersonalities?: boolean;
  reactionCountsThisRound?: Readonly<Record<string, number>>;
  maxReactionsPerRound?: number;
  rng?: () => number;
}): { botId: string; reaction: PirateQuickReaction } | null {
  const {
    players,
    roundIndex,
    lastManualRoundByBot,
    botPersonalities = false,
    reactionCountsThisRound,
    maxReactionsPerRound = MAX_REACTIONS_PER_ROUND,
    rng = Math.random,
  } = params;

  const bots = players.filter((p) => p.isBot);
  if (bots.length === 0) return null;

  const spokeThisRoundCount = bots.filter(
    (b) => lastManualRoundByBot[b.id] === roundIndex
  ).length;
  const maxSpeakersThisRound = Math.max(1, Math.ceil(bots.length / 2));
  if (spokeThisRoundCount >= maxSpeakersThisRound) {
    return null;
  }

  const restedBots = bots.filter((b) => {
    const lastRound = lastManualRoundByBot[b.id];
    const rested = lastRound === undefined || lastRound < roundIndex - 1;
    return (
      rested &&
      hasRemainingRoundReactionQuota(reactionCountsThisRound, b.id, maxReactionsPerRound) &&
      shouldBriscolaBotSpeak(b, botPersonalities, rng)
    );
  });
  if (restedBots.length === 0) return null;

  if (spokeThisRoundCount > 0 && rng() >= 0.55) {
    return null;
  }

  const speaker = pickRandom(restedBots, rng);
  return {
    botId: speaker.id,
    reaction: getBriscolaReactionByText('Beers?'),
  };
}

/** Convenience re-export for UI/adapter trick point checks. */
export { getBriscolaCardPoints };
