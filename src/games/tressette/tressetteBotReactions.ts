import {
  hasRemainingRoundReactionQuota,
  MAX_REACTIONS_PER_ROUND,
  TRESSETTE_QUICK_REACTIONS,
  type PirateQuickReaction,
} from '../../utils/handHelpers';
import { getBotReactionChatterRate } from '../bisca/botPersonalities';
import {
  getTressetteCardThirds,
  getTressetteTrickThirds,
  hasTressetteBussoHand,
  isAssoDiBastoni,
  type TressetteHandHistoryEntry,
  type TressetteMatchState,
  type TressettePlayedCard,
  type TressettePlayerState,
} from './tressetteEngine';

export { hasTressetteBussoHand };

export function getTressetteReactionByText(text: string): PirateQuickReaction {
  const found = TRESSETTE_QUICK_REACTIONS.find((r) => r.text === text);
  return found ?? TRESSETTE_QUICK_REACTIONS[0];
}

function pickRandom<T>(items: readonly T[], rng: () => number): T {
  const idx = Math.floor(Math.max(0, Math.min(0.999999, rng())) * items.length);
  return items[idx];
}

function pickAssoTauntPhrase(pool: readonly string[], rng: () => number): string {
  if (pool.length > 1 && pool[0] === 'Stecco!') {
    return rng() < 0.5 ? pool[0] : pickRandom(pool.slice(1), rng);
  }
  return pickRandom(pool, rng);
}

function shouldTressetteBotSpeak(
  player: TressettePlayerState | undefined,
  botPersonalities: boolean,
  rng: () => number
): boolean {
  if (!botPersonalities || !player || !player.isBot) return true;
  const rate = getBotReactionChatterRate(player.name, true);
  if (rate >= 1) return true;
  if (rate <= 0) return false;
  return rng() < rate;
}

export type TressetteBotTrickReactionReason =
  | 'asso_bastoni_dumped'
  | 'asso_bastoni_eaten'
  | 'asso_bastoni_self'
  | 'asso_bastoni_table'
  | 'heavy_trick_dumped'
  | 'heavy_trick_eaten'
  | 'heavy_trick_table'
  | 'random_beers';

export interface TressetteBotTrickReactionDecision {
  botId: string;
  reaction: PirateQuickReaction;
  reason: TressetteBotTrickReactionReason;
}

export type TressetteBotSummaryReactionReason =
  | 'cappotto_maker'
  | 'cappotto_victim'
  | 'heavy_sciacquone_victim'
  | 'heavy_sciacquone_table';

export interface TressetteBotSummaryReactionDecision {
  botId: string;
  reaction: PirateQuickReaction;
  reason: TressetteBotSummaryReactionReason;
}

export const TRESSETTE_ASSO_ATTACKER_PHRASES = [
  'Stecco!',
  'Godo!',
  'Stai a fa il bambino',
  'Gni gni gni',
] as const;

export const TRESSETTE_ASSO_VICTIM_PHRASES = [
  'Lo zì...',
] as const;

export const TRESSETTE_ASSO_TABLE_MOCK_PHRASES = [
  'Stecco!',
  'Godo!',
  'Stai a fa il bambino',
  'Gni gni gni',
] as const;

export const TRESSETTE_CAPPOTTO_MAKER_PHRASES = [
  'Godo!',
  'Stai a fa il bambino',
  'Gni gni gni',
] as const;

export const TRESSETTE_CAPPOTTO_VICTIM_PHRASES = [
  'Lo zì...',
] as const;

export const TRESSETTE_TABLE_MOCK_PHRASES = [
  'Godo!',
  'Stai a fa il bambino',
  'Gni gni gni',
] as const;

export const TRESSETTE_IMPATIENT_PHRASES = [
  'JAMOOOO',
  'Lo zì...',
] as const;

export const TRESSETTE_HEAVY_SCIACQUONE_EXTRA_THRESHOLD = 3;

export interface TressetteAutoBussoReactionEvent {
  playerId: string;
  reaction: PirateQuickReaction;
}

/**
 * Collects universal automatic "Busso" reactions at the start of a hand for both
 * humans and bots. In online mode (`allowHandFallback: false`), relies strictly on
 * server-computed `bussoPlayerIds` so masked opponent hands are never inspected.
 */
export function collectTressetteAutoBussoReactions(params: {
  phase: TressetteMatchState['phase'];
  roundIndex: number;
  trickIndex: number;
  tableTrickLength: number;
  players: readonly TressettePlayerState[];
  bussoPlayerIds?: readonly string[];
  allowHandFallback?: boolean;
  prevRoundIndex: number | null;
  spokenBussoKeys: Set<string>;
  botPersonalities?: boolean;
  rng?: () => number;
}): {
  events: TressetteAutoBussoReactionEvent[];
  nextRoundIndex: number;
} {
  const {
    phase,
    roundIndex,
    trickIndex,
    tableTrickLength,
    players,
    bussoPlayerIds,
    allowHandFallback = false,
    prevRoundIndex,
    spokenBussoKeys,
    botPersonalities = false,
    rng = Math.random,
  } = params;

  const bussoIds =
    bussoPlayerIds !== undefined
      ? new Set(bussoPlayerIds)
      : allowHandFallback
        ? new Set(players.filter((p) => hasTressetteBussoHand(p.hand)).map((p) => p.id))
        : new Set<string>();

  if (phase !== 'PLAYING') {
    return { events: [], nextRoundIndex: roundIndex };
  }

  const isNewRoundTransition = prevRoundIndex !== null && roundIndex !== prevRoundIndex;
  const isFreshHandStart = trickIndex === 0 && tableTrickLength < players.length;

  if (prevRoundIndex === null && !isFreshHandStart) {
    for (const id of bussoIds) {
      spokenBussoKeys.add(`${roundIndex}-${id}`);
    }
    return { events: [], nextRoundIndex: roundIndex };
  }

  if (!isNewRoundTransition && !isFreshHandStart) {
    return { events: [], nextRoundIndex: roundIndex };
  }

  const events: TressetteAutoBussoReactionEvent[] = [];
  const bussoReaction = getTressetteReactionByText('Busso');

  for (const p of players) {
    if (!bussoIds.has(p.id)) continue;
    const bussoKey = `${roundIndex}-${p.id}`;
    if (spokenBussoKeys.has(bussoKey)) continue;
    spokenBussoKeys.add(bussoKey);
    if (p.isBot && !shouldTressetteBotSpeak(p, botPersonalities, rng)) {
      continue;
    }
    events.push({
      playerId: p.id,
      reaction: bussoReaction,
    });
  }

  return { events, nextRoundIndex: roundIndex };
}

/**
 * Evaluates a pirate quick reaction after a Tressette trick completes:
 * - High priority when Asso di Bastoni (+11) lands on someone
 * - Occasional ambient "Beers?" on quiet tricks
 * Respects `botPersonalities` chatter rate (Cotton speaks ~20% of the time).
 */
export function evaluateTressetteBotTrickReaction(params: {
  completedTrick: readonly TressettePlayedCard[];
  trickWinnerId: string;
  players: readonly TressettePlayerState[];
  allowRandomBeers?: boolean;
  botPersonalities?: boolean;
  reactionCountsThisRound?: Readonly<Record<string, number>>;
  maxReactionsPerRound?: number;
  rng?: () => number;
}): TressetteBotTrickReactionDecision | null {
  const {
    completedTrick,
    trickWinnerId,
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
  if (botById.size === 0) return null;

  const isWillingBot = (id: string): boolean => {
    const bot = botById.get(id);
    if (!bot) return false;
    return shouldTressetteBotSpeak(bot, botPersonalities, rng);
  };

  const assoPlay = completedTrick.find((play) => isAssoDiBastoni(play.card));
  if (assoPlay) {
    const dumperId = assoPlay.playerId;
    const victimId = trickWinnerId;

    if (dumperId !== victimId) {
      const attackerCanSpeak = isWillingBot(dumperId);
      const victimCanSpeak = isWillingBot(victimId);
      const bystanderIds = Array.from(botById.keys()).filter(
        (id) => id !== dumperId && id !== victimId && isWillingBot(id)
      );

      if (attackerCanSpeak && victimCanSpeak) {
        if (rng() < 0.5) {
          return {
            botId: dumperId,
            reaction: getTressetteReactionByText(
              pickAssoTauntPhrase(TRESSETTE_ASSO_ATTACKER_PHRASES, rng)
            ),
            reason: 'asso_bastoni_dumped',
          };
        }
        return {
          botId: victimId,
          reaction: getTressetteReactionByText(pickRandom(TRESSETTE_ASSO_VICTIM_PHRASES, rng)),
          reason: 'asso_bastoni_eaten',
        };
      }
      if (attackerCanSpeak) {
        return {
          botId: dumperId,
          reaction: getTressetteReactionByText(
            pickAssoTauntPhrase(TRESSETTE_ASSO_ATTACKER_PHRASES, rng)
          ),
          reason: 'asso_bastoni_dumped',
        };
      }
      if (victimCanSpeak) {
        if (bystanderIds.length > 0 && rng() < 0.5) {
          return {
            botId: pickRandom(bystanderIds, rng),
            reaction: getTressetteReactionByText(
              pickAssoTauntPhrase(TRESSETTE_ASSO_TABLE_MOCK_PHRASES, rng)
            ),
            reason: 'asso_bastoni_table',
          };
        }
        return {
          botId: victimId,
          reaction: getTressetteReactionByText(pickRandom(TRESSETTE_ASSO_VICTIM_PHRASES, rng)),
          reason: 'asso_bastoni_eaten',
        };
      }

      // Neither dumper nor victim is a speaking bot: another bot at the table reacts
      if (bystanderIds.length > 0) {
        return {
          botId: pickRandom(bystanderIds, rng),
          reaction: getTressetteReactionByText(
            pickAssoTauntPhrase(TRESSETTE_ASSO_TABLE_MOCK_PHRASES, rng)
          ),
          reason: 'asso_bastoni_table',
        };
      }
      return null;
    }

    // Self-inflicted Asso di Bastoni!
    const victimCanSpeak = isWillingBot(victimId);
    const bystanderIds = Array.from(botById.keys()).filter(
      (id) => id !== victimId && isWillingBot(id)
    );
    if (victimCanSpeak && (bystanderIds.length === 0 || rng() < 0.5)) {
      return {
        botId: victimId,
        reaction: getTressetteReactionByText(pickRandom(TRESSETTE_ASSO_VICTIM_PHRASES, rng)),
        reason: 'asso_bastoni_self',
      };
    }
    if (bystanderIds.length > 0) {
      return {
        botId: pickRandom(bystanderIds, rng),
        reaction: getTressetteReactionByText(
          pickAssoTauntPhrase(TRESSETTE_ASSO_TABLE_MOCK_PHRASES, rng)
        ),
        reason: 'asso_bastoni_table',
      };
    }
    return null;
  }

  // Heavy non-Asso-di-Bastoni tricks (>= 2 full points, e.g. 2+ Aces dumped on someone)
  const trickThirds = getTressetteTrickThirds(completedTrick);
  if (trickThirds >= 6 && rng() < 0.48) {
    const victimId = trickWinnerId;
    const aceDumperIds = Array.from(
      new Set(
        completedTrick
          .filter(
            (play) =>
              play.playerId !== victimId &&
              getTressetteCardThirds(play.card) >= 3 &&
              isWillingBot(play.playerId)
          )
          .map((play) => play.playerId)
      )
    );
    const victimCanSpeak = isWillingBot(victimId);
    if (aceDumperIds.length > 0) {
      if (victimCanSpeak && rng() >= 0.55) {
        return {
          botId: victimId,
          reaction: getTressetteReactionByText(pickRandom(TRESSETTE_CAPPOTTO_VICTIM_PHRASES, rng)),
          reason: 'heavy_trick_eaten',
        };
      }
      return {
        botId: pickRandom(aceDumperIds, rng),
        reaction: getTressetteReactionByText(pickRandom(TRESSETTE_TABLE_MOCK_PHRASES, rng)),
        reason: 'heavy_trick_dumped',
      };
    }
    if (victimCanSpeak) {
      return {
        botId: victimId,
        reaction: getTressetteReactionByText(pickRandom(TRESSETTE_CAPPOTTO_VICTIM_PHRASES, rng)),
        reason: 'heavy_trick_eaten',
      };
    }
    const bystanderIds = Array.from(botById.keys()).filter(
      (id) => id !== victimId && isWillingBot(id)
    );
    if (bystanderIds.length > 0) {
      return {
        botId: pickRandom(bystanderIds, rng),
        reaction: getTressetteReactionByText(pickRandom(TRESSETTE_TABLE_MOCK_PHRASES, rng)),
        reason: 'heavy_trick_table',
      };
    }
  }

  if (allowRandomBeers && rng() < 0.14) {
    const willingIds = Array.from(botById.keys()).filter((id) => isWillingBot(id));
    if (willingIds.length === 0) return null;
    return {
      botId: pickRandom(willingIds, rng),
      reaction: getTressetteReactionByText('Beers?'),
      reason: 'random_beers',
    };
  }

  return null;
}

/**
 * Evaluates a pirate quick reaction at the end of a Tressette hand (`ROUND_SUMMARY`):
 * - Cappotto (+21 to everyone else, 0 to maker)
 * - Heavy Sciacquone (last-trick winner absorbs >= 4 extra Sciacquone points beyond raw card points)
 */
export function evaluateTressetteBotHandSummaryReaction(params: {
  handEntry: TressetteHandHistoryEntry;
  players: readonly TressettePlayerState[];
  botPersonalities?: boolean;
  reactionCountsThisRound?: Readonly<Record<string, number>>;
  maxReactionsPerRound?: number;
  rng?: () => number;
}): TressetteBotSummaryReactionDecision | null {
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
    return shouldTressetteBotSpeak(bot, botPersonalities, rng);
  };

  // 1. Cappotto!
  if (handEntry.cappottoPlayerId) {
    const makerId = handEntry.cappottoPlayerId;
    const makerCanSpeak = isWillingBot(makerId);
    const victimBotIds = Array.from(botById.keys()).filter(
      (id) => id !== makerId && isWillingBot(id)
    );

    if (makerCanSpeak && victimBotIds.length > 0) {
      if (rng() < 0.6) {
        return {
          botId: makerId,
          reaction: getTressetteReactionByText(pickRandom(TRESSETTE_CAPPOTTO_MAKER_PHRASES, rng)),
          reason: 'cappotto_maker',
        };
      }
      return {
        botId: pickRandom(victimBotIds, rng),
        reaction: getTressetteReactionByText(pickRandom(TRESSETTE_CAPPOTTO_VICTIM_PHRASES, rng)),
        reason: 'cappotto_victim',
      };
    }
    if (makerCanSpeak) {
      return {
        botId: makerId,
        reaction: getTressetteReactionByText(pickRandom(TRESSETTE_CAPPOTTO_MAKER_PHRASES, rng)),
        reason: 'cappotto_maker',
      };
    }
    if (victimBotIds.length > 0) {
      return {
        botId: pickRandom(victimBotIds, rng),
        reaction: getTressetteReactionByText(pickRandom(TRESSETTE_CAPPOTTO_VICTIM_PHRASES, rng)),
        reason: 'cappotto_victim',
      };
    }
    return null;
  }

  // 2. Heavy Sciacquone on last trick
  const lastWinnerRow = handEntry.results.find((r) => r.wonLastTrick);
  if (!lastWinnerRow) return null;
  const sciacquoneExtra = handEntry.sciacquonePoints - lastWinnerRow.rawCardPoints;
  if (sciacquoneExtra < TRESSETTE_HEAVY_SCIACQUONE_EXTRA_THRESHOLD) {
    return null;
  }

  const victimId = handEntry.lastTrickWinnerId;
  if (isWillingBot(victimId)) {
    return {
      botId: victimId,
      reaction: getTressetteReactionByText(pickRandom(TRESSETTE_CAPPOTTO_VICTIM_PHRASES, rng)),
      reason: 'heavy_sciacquone_victim',
    };
  }

  const bystanderIds = Array.from(botById.keys()).filter(
    (id) => id !== victimId && isWillingBot(id)
  );
  if (bystanderIds.length > 0 && rng() < 0.65) {
    return {
      botId: pickRandom(bystanderIds, rng),
      reaction: getTressetteReactionByText(pickRandom(TRESSETTE_TABLE_MOCK_PHRASES, rng)),
      reason: 'heavy_sciacquone_table',
    };
  }

  return null;
}

export function chooseTressetteImpatientBotReaction(params: {
  players: readonly TressettePlayerState[];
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
      shouldTressetteBotSpeak(p, botPersonalities, rng)
  );
  if (eligibleBots.length === 0) return null;

  const speaker = pickRandom(eligibleBots, rng);
  const phrase = pickRandom(TRESSETTE_IMPATIENT_PHRASES, rng);
  return {
    botId: speaker.id,
    reaction: getTressetteReactionByText(phrase),
  };
}

export function chooseTressetteAnytimeBeersBotReaction(params: {
  players: readonly TressettePlayerState[];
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
      shouldTressetteBotSpeak(b, botPersonalities, rng)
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
    reaction: getTressetteReactionByText('Beers?'),
  };
}
