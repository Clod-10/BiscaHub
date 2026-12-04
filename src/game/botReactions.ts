import type {
  BiscaMatchState,
  CardInstance,
  EngineSuit,
  MatchAwardEvent,
  PlayerState,
} from './biscaEngine';
import {
  AUTO_BID_REACTIONS,
  PIRATE_QUICK_REACTIONS,
  type PirateQuickReaction,
} from '../utils/handHelpers';

const SUIT_BASE: Record<EngineSuit, number> = {
  bastoni: 0,
  spade: 10,
  coppe: 20,
  denari: 30,
};

function isAceOfDenari(card: CardInstance): boolean {
  return card.suit === 'denari' && card.rank === 1;
}

export function getBotCardHierarchyScore(card: CardInstance): number {
  if (isAceOfDenari(card)) {
    return 39;
  }
  return SUIT_BASE[card.suit] + (card.rank - 1);
}

export function getReactionByText(text: string): PirateQuickReaction {
  const manualFound = PIRATE_QUICK_REACTIONS.find((r) => r.text === text);
  if (manualFound) return manualFound;
  const autoFound = Object.values(AUTO_BID_REACTIONS).find((r) => r.text === text);
  if (autoFound) return autoFound;
  return PIRATE_QUICK_REACTIONS[0];
}

function pickRandom<T>(items: readonly T[], rng: () => number): T {
  const idx = Math.floor(Math.max(0, Math.min(0.999999, rng())) * items.length);
  return items[idx];
}

export function isOptimalZeroHand(
  hand: readonly CardInstance[],
  cardsCount: number,
  opponentsVisibleCards: readonly CardInstance[] = []
): boolean {
  if (cardsCount <= 0) return false;
  if (cardsCount === 1) {
    // Blind round: confident 0 only if an opponent visibly holds a dominant Denari card
    return opponentsVisibleCards.some((c) => {
      if (isAceOfDenari(c)) return false; // Opponent might play Asso di Denari as MIN
      return getBotCardHierarchyScore(c) >= 35; // Denari 6..10
    });
  }

  // Multi-card round: Asso di Denari can always be played as MIN, so evaluate remaining cards
  const otherCards = hand.filter((c) => !isAceOfDenari(c));
  if (otherCards.length === 0) return true;

  let maxHier = 0;
  let sumHier = 0;
  for (const c of otherCards) {
    const h = getBotCardHierarchyScore(c);
    if (h > maxHier) maxHier = h;
    sumHier += h;
  }
  const avgHier = sumHier / otherCards.length;
  // No Denari (31..38), no medium/high Coppe (>= 24), mostly Bastoni & low Spade
  return maxHier <= 23 && avgHier <= 14;
}

function isOptimalExactHighBidHand(
  hand: readonly CardInstance[],
  cardsCount: number,
  targetBid: 2 | 3
): boolean {
  if (cardsCount < targetBid || hand.length < targetBid) return false;

  const sortedDesc = [...hand].sort(
    (a, b) => getBotCardHierarchyScore(b) - getBotCardHierarchyScore(a)
  );
  const topSlice = sortedDesc.slice(0, targetBid);
  const restSlice = sortedDesc.slice(targetBid);

  // Every card in the top N winners must be genuinely strong (Asso di Denari or Denari >= 2 / top 9 cards)
  const minWinnerTier = targetBid === 2 ? 32 : 31; // Denari 3+ for 2, Denari 2+ for 3
  const strongThresholdCount = topSlice.filter(
    (c) => isAceOfDenari(c) || getBotCardHierarchyScore(c) >= minWinnerTier
  ).length;
  if (strongThresholdCount < targetBid) return false;

  // At least N-1 of those winners should be top-tier (Asso di Denari or Denari >= 4)
  const eliteCount = topSlice.filter(
    (c) => isAceOfDenari(c) || getBotCardHierarchyScore(c) >= 33
  ).length;
  if (eliteCount < targetBid - 1) return false;

  // Remaining cards should be safe escape cards so the bot doesn't accidentally win extra tricks
  return restSlice.every((c) => isAceOfDenari(c) || getBotCardHierarchyScore(c) <= 22);
}

export function getAutoBidReaction(declaredBid: number): PirateQuickReaction | null {
  return AUTO_BID_REACTIONS[declaredBid] ?? null;
}

export interface AutoBidReactionEvent {
  playerId: string;
  declaredBid: number;
  reaction: PirateQuickReaction;
}

export function collectAutoBidReactions(params: {
  phase: BiscaMatchState['phase'];
  roundIndex: number;
  players: readonly PlayerState[];
  prevDeclarations: Record<string, number | null>;
  prevRoundIndex: number | null;
  spokenBidKeys: Set<string>;
}): {
  events: AutoBidReactionEvent[];
  nextDeclarations: Record<string, number | null>;
  nextRoundIndex: number;
} {
  const { phase, roundIndex, players, prevDeclarations, prevRoundIndex, spokenBidKeys } = params;
  const nextDeclarations: Record<string, number | null> = {};
  for (const p of players) {
    nextDeclarations[p.id] = p.declaration;
  }

  // On initial mount, record baseline without replaying prior bids;
  // outside BIDDING/PLAYING, only keep the snapshot synchronized.
  if (prevRoundIndex === null || (phase !== 'BIDDING' && phase !== 'PLAYING')) {
    return {
      events: [],
      nextDeclarations,
      nextRoundIndex: roundIndex,
    };
  }

  const isNewRoundTransition = roundIndex !== prevRoundIndex;
  const events: AutoBidReactionEvent[] = [];

  for (const p of players) {
    if (p.eliminated || p.declaration === null) continue;
    const hadPrev = p.id in prevDeclarations;
    const becameDeclared = isNewRoundTransition
      ? true
      : hadPrev && prevDeclarations[p.id] === null;
    if (!becameDeclared) continue;

    const bidKey = `${roundIndex}-${p.id}`;
    if (spokenBidKeys.has(bidKey)) continue;

    const reaction = getAutoBidReaction(p.declaration);
    if (!reaction) continue;

    spokenBidKeys.add(bidKey);
    events.push({
      playerId: p.id,
      declaredBid: p.declaration,
      reaction,
    });
  }

  return {
    events,
    nextDeclarations,
    nextRoundIndex: roundIndex,
  };
}

export function evaluateConfidentBidPhrase(params: {
  hand?: readonly CardInstance[];
  declaredBid: number;
  cardsCount?: number;
  opponentsVisibleCards?: readonly CardInstance[];
}): PirateQuickReaction | null {
  return getAutoBidReaction(params.declaredBid);
}

export type BotTrickReactionReason =
  | 'attonnato_attacker'
  | 'attonnato_victim'
  | 'random_beers';

export interface BotReactionDecision {
  botId: string;
  reaction: PirateQuickReaction;
  reason: BotTrickReactionReason;
}

export const BOT_ATTONNATO_ATTACKER_PHRASES = [
  'Attonnato!',
  'Stai a fa il bambino',
  'Gni gni gni',
] as const;

export const BOT_ATTONNATO_VICTIM_PHRASES = [
  'Lo zì...',
  'Serpiente!',
] as const;

export const BOT_IMPATIENT_PHRASES = [
  'JAMOOOO',
  'Lo zì...',
] as const;

export function evaluateBotTrickReaction(params: {
  trickAwards: readonly MatchAwardEvent[];
  players: readonly PlayerState[];
  allowRandomBeers?: boolean;
  rng?: () => number;
}): BotReactionDecision | null {
  const { trickAwards, players, allowRandomBeers = true, rng = Math.random } = params;
  const botById = new Map(
    players.filter((p) => p.isBot && !p.eliminated).map((p) => [p.id, p])
  );
  if (botById.size === 0) return null;

  const attackerBotIds = Array.from(
    new Set(
      trickAwards
        .filter((ev) => ev.kind === 'serpente' && botById.has(ev.playerId))
        .map((ev) => ev.playerId)
    )
  );
  const victimBotIds = Array.from(
    new Set(
      trickAwards
        .filter(
          (ev) =>
            (ev.kind === 'attonnato' || ev.kind === 'piccionato') &&
            botById.has(ev.playerId)
        )
        .map((ev) => ev.playerId)
    )
  );

  if (attackerBotIds.length > 0 && victimBotIds.length > 0) {
    if (rng() < 0.5) {
      return {
        botId: pickRandom(attackerBotIds, rng),
        reaction: getReactionByText(pickRandom(BOT_ATTONNATO_ATTACKER_PHRASES, rng)),
        reason: 'attonnato_attacker',
      };
    }
    return {
      botId: pickRandom(victimBotIds, rng),
      reaction: getReactionByText(pickRandom(BOT_ATTONNATO_VICTIM_PHRASES, rng)),
      reason: 'attonnato_victim',
    };
  }

  if (attackerBotIds.length > 0) {
    return {
      botId: pickRandom(attackerBotIds, rng),
      reaction: getReactionByText(pickRandom(BOT_ATTONNATO_ATTACKER_PHRASES, rng)),
      reason: 'attonnato_attacker',
    };
  }

  if (victimBotIds.length > 0) {
    return {
      botId: pickRandom(victimBotIds, rng),
      reaction: getReactionByText(pickRandom(BOT_ATTONNATO_VICTIM_PHRASES, rng)),
      reason: 'attonnato_victim',
    };
  }

  if (allowRandomBeers && rng() < 0.14) {
    const aliveBotIds = Array.from(botById.keys());
    return {
      botId: pickRandom(aliveBotIds, rng),
      reaction: getReactionByText('Beers?'),
      reason: 'random_beers',
    };
  }

  return null;
}

export function chooseImpatientBotReaction(params: {
  players: readonly PlayerState[];
  activePlayerId: string;
  rng?: () => number;
}): { botId: string; reaction: PirateQuickReaction } | null {
  const { players, activePlayerId, rng = Math.random } = params;
  const eligibleBots = players.filter(
    (p) => p.isBot && !p.eliminated && p.id !== activePlayerId
  );
  if (eligibleBots.length === 0) return null;

  const speaker = pickRandom(eligibleBots, rng);
  const phrase = pickRandom(BOT_IMPATIENT_PHRASES, rng);
  return {
    botId: speaker.id,
    reaction: getReactionByText(phrase),
  };
}

export function chooseAnytimeBeersBotReaction(params: {
  players: readonly PlayerState[];
  roundIndex: number;
  lastManualRoundByBot: Readonly<Record<string, number>>;
  rng?: () => number;
}): { botId: string; reaction: PirateQuickReaction } | null {
  const { players, roundIndex, lastManualRoundByBot, rng = Math.random } = params;
  const aliveBots = players.filter((p) => p.isBot && !p.eliminated);
  if (aliveBots.length === 0) return null;

  const spokeThisRoundCount = aliveBots.filter(
    (b) => lastManualRoundByBot[b.id] === roundIndex
  ).length;

  const maxSpeakersThisRound = Math.max(1, Math.ceil(aliveBots.length / 2));
  if (spokeThisRoundCount >= maxSpeakersThisRound) {
    return null;
  }

  // Alternate hands: bots that spoke a manual phrase in roundIndex - 1 rest this hand.
  // Automatic bid phrases (0..3) do NOT update lastManualRoundByBot and therefore never block this.
  const restedBots = aliveBots.filter((b) => {
    const lastRound = lastManualRoundByBot[b.id];
    if (lastRound === undefined) return true;
    return lastRound < roundIndex - 1;
  });

  if (restedBots.length === 0) {
    return null;
  }

  if (spokeThisRoundCount > 0 && rng() >= 0.55) {
    return null;
  }

  const speaker = pickRandom(restedBots, rng);
  return {
    botId: speaker.id,
    reaction: getReactionByText('Beers?'),
  };
}
