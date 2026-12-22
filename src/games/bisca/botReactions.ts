import type {
  BiscaMatchState,
  CardInstance,
  MatchAwardEvent,
  PlayerState,
} from './biscaEngine';
import {
  AUTO_BID_REACTIONS,
  hasRemainingRoundReactionQuota,
  MAX_REACTIONS_PER_ROUND,
  PIRATE_QUICK_REACTIONS,
  type PirateQuickReaction,
} from '../../utils/handHelpers';
import { getBotReactionChatterRate } from './botPersonalities';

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

function shouldBotSpeakWithPersonality(
  player: PlayerState | undefined,
  botPersonalities: boolean,
  rng: () => number
): boolean {
  if (!botPersonalities || !player || !player.isBot) return true;
  const rate = getBotReactionChatterRate(player.name, true);
  if (rate >= 1) return true;
  if (rate <= 0) return false;
  return rng() < rate;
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
  botPersonalities?: boolean;
  rng?: () => number;
}): {
  events: AutoBidReactionEvent[];
  nextDeclarations: Record<string, number | null>;
  nextRoundIndex: number;
} {
  const {
    phase,
    roundIndex,
    players,
    prevDeclarations,
    prevRoundIndex,
    spokenBidKeys,
    botPersonalities = false,
    rng = Math.random,
  } = params;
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
    if (p.isBot && !shouldBotSpeakWithPersonality(p, botPersonalities, rng)) {
      continue;
    }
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
  'Godo!',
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
  botPersonalities?: boolean;
  reactionCountsThisRound?: Readonly<Record<string, number>>;
  maxReactionsPerRound?: number;
  rng?: () => number;
}): BotReactionDecision | null {
  const {
    trickAwards,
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
          !p.eliminated &&
          hasRemainingRoundReactionQuota(reactionCountsThisRound, p.id, maxReactionsPerRound)
      )
      .map((p) => [p.id, p])
  );
  if (botById.size === 0) return null;

  const filterWillingIds = (ids: string[]) =>
    ids.filter((id) => shouldBotSpeakWithPersonality(botById.get(id), botPersonalities, rng));

  const attackerBotIds = filterWillingIds(
    Array.from(
      new Set(
        trickAwards
          .filter(
            (ev) =>
              (ev.kind === 'serpente' || ev.kind === 'marraffa') &&
              botById.has(ev.playerId)
          )
          .map((ev) => ev.playerId)
      )
    )
  );
  const victimBotIds = filterWillingIds(
    Array.from(
      new Set(
        trickAwards
          .filter(
            (ev) =>
              (ev.kind === 'attonnato' || ev.kind === 'piccionato') &&
              botById.has(ev.playerId)
          )
          .map((ev) => ev.playerId)
      )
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
    const aliveBotIds = filterWillingIds(Array.from(botById.keys()));
    if (aliveBotIds.length === 0) return null;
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
      !p.eliminated &&
      p.id !== activePlayerId &&
      hasRemainingRoundReactionQuota(reactionCountsThisRound, p.id, maxReactionsPerRound) &&
      shouldBotSpeakWithPersonality(p, botPersonalities, rng)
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
    const rested = lastRound === undefined || lastRound < roundIndex - 1;
    return (
      rested &&
      hasRemainingRoundReactionQuota(reactionCountsThisRound, b.id, maxReactionsPerRound) &&
      shouldBotSpeakWithPersonality(b, botPersonalities, rng)
    );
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
