import { BOT_CREW_ROSTER } from '../../data/deck';

export type BotPersonalityId =
  | 'imprevedibile'
  | 'aggressivo'
  | 'spietato'
  | 'impulsivo'
  | 'guardingo'
  | 'opportunista';

export interface BotPersonalityProfile {
  id: BotPersonalityId;
  label: string;
  /** Table bid-adaptation strength (Cotton is strongest; all bots also have a baseline adaptation). */
  tableAdaptStrength: number;
  /** Bias toward pushing bids upward (+) or downward (-) on close candidates. */
  bidAggressionBias: number;
  /** Extra affinity (+) or aversion (-) toward declaring 0 on non-Ace hands. */
  zeroBidBias: number;
  /** Small deterministic variance injected on close bids (Jack Sparrow). */
  bidVariance: number;
  /** Multiplier on trap / sabotage evaluation in card play (Barbossa is ruthless). */
  sabotageMultiplier: number;
  /** Preference for playing high non-Ace cards early (+) vs waiting/shedding low (-). */
  earlyLeadTempoBias: number;
  /** Extra preference for proactive medium plays early in the round (Will Turner). */
  proactiveMidPlayBias: number;
  /** Fraction [0..1] of normal chatter frequency (Cotton speaks rarely). */
  chatterRate: number;
}

export const BOT_PERSONALITY_PROFILES: Readonly<Record<BotPersonalityId, BotPersonalityProfile>> = {
  imprevedibile: {
    id: 'imprevedibile',
    label: 'Imprevedibile',
    tableAdaptStrength: 0.04,
    bidAggressionBias: 0.015,
    zeroBidBias: 0.07,
    bidVariance: 0.08,
    sabotageMultiplier: 1.18,
    earlyLeadTempoBias: -0.00025,
    proactiveMidPlayBias: 0.08,
    chatterRate: 1,
  },
  aggressivo: {
    id: 'aggressivo',
    label: 'Aggressivo',
    tableAdaptStrength: 0.035,
    bidAggressionBias: 0.065,
    zeroBidBias: -0.04,
    bidVariance: 0,
    sabotageMultiplier: 1.05,
    earlyLeadTempoBias: 0.00075,
    proactiveMidPlayBias: 0.14,
    chatterRate: 1,
  },
  spietato: {
    id: 'spietato',
    label: 'Spietato',
    tableAdaptStrength: 0.045,
    bidAggressionBias: 0.0,
    zeroBidBias: 0.0,
    bidVariance: 0,
    sabotageMultiplier: 1.48,
    earlyLeadTempoBias: -0.00015,
    proactiveMidPlayBias: 0.0,
    chatterRate: 1,
  },
  impulsivo: {
    id: 'impulsivo',
    label: 'Impulsivo',
    tableAdaptStrength: 0.03,
    bidAggressionBias: 0.045,
    zeroBidBias: -0.075,
    bidVariance: 0.04,
    sabotageMultiplier: 1.0,
    earlyLeadTempoBias: 0.0005,
    proactiveMidPlayBias: 0.2,
    chatterRate: 1,
  },
  guardingo: {
    id: 'guardingo',
    label: 'Guardingo',
    tableAdaptStrength: 0.04,
    bidAggressionBias: -0.06,
    zeroBidBias: 0.05,
    bidVariance: 0,
    sabotageMultiplier: 0.95,
    earlyLeadTempoBias: -0.00065,
    proactiveMidPlayBias: -0.1,
    chatterRate: 1,
  },
  opportunista: {
    id: 'opportunista',
    label: 'Opportunista',
    tableAdaptStrength: 0.105,
    bidAggressionBias: 0.0,
    zeroBidBias: 0.015,
    bidVariance: 0,
    sabotageMultiplier: 1.12,
    earlyLeadTempoBias: 0.0,
    proactiveMidPlayBias: 0.0,
    chatterRate: 0.2,
  },
};

/**
 * Canonical personality mapping for the 7 pirate crew bots:
 * - Jack Sparrow: Imprevedibile
 * - Davy Jones: Aggressivo
 * - Barbossa: Spietato
 * - Will Turner: Impulsivo
 * - Pintel & Ragetti: Guardingo
 * - Cotton: Opportunista (also talks rarely)
 */
const CREW_PERSONALITY_BY_KEY: Readonly<Record<string, BotPersonalityId>> = {
  'jack sparrow': 'imprevedibile',
  'davy jones': 'aggressivo',
  barbossa: 'spietato',
  'will turner': 'impulsivo',
  pintel: 'guardingo',
  ragetti: 'guardingo',
  cotton: 'opportunista',
};

const ALL_PERSONALITY_IDS: readonly BotPersonalityId[] = [
  'imprevedibile',
  'aggressivo',
  'spietato',
  'impulsivo',
  'guardingo',
  'opportunista',
];

function normalizeBotKey(name: string): string {
  return name.trim().toLowerCase();
}

function hashBotName(name: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < name.length; i++) {
    h ^= name.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

export function getBotPersonalityForName(name: string): BotPersonalityProfile {
  const key = normalizeBotKey(name);
  const direct = CREW_PERSONALITY_BY_KEY[key];
  if (direct) {
    return BOT_PERSONALITY_PROFILES[direct];
  }
  const fallbackId = ALL_PERSONALITY_IDS[hashBotName(key || 'bot') % ALL_PERSONALITY_IDS.length];
  return BOT_PERSONALITY_PROFILES[fallbackId];
}

/**
 * Baseline table-adaptation strength shared by ALL bots even when botPersonalities is OFF.
 * Cotton's 'opportunista' trait significantly amplifies this adaptation when enabled.
 */
export const BASELINE_BOT_TABLE_ADAPT_STRENGTH = 0.035;

/**
 * Resolves the parenthetical role label shown in the lobby for a bot seat:
 * - botPersonalities OFF: classic pirate crew title (Capitano, Pappagallo, Timoniere, ...)
 * - botPersonalities ON: personality archetype (Imprevedibile, Aggressivo, Spietato, ...)
 */
export function getBotLobbyRoleLabel(name: string, botPersonalitiesEnabled: boolean): string {
  if (botPersonalitiesEnabled) {
    return getBotPersonalityForName(name).label;
  }
  const key = normalizeBotKey(name);
  const crewMeta = BOT_CREW_ROSTER.find((b) => normalizeBotKey(b.name) === key);
  return crewMeta?.avatarTitle ?? 'Pirata';
}

/**
 * Returns true when a bot has reduced reaction chatter under the active rules
 * (currently Cotton's silent-pirate trait when botPersonalities is enabled).
 */
export function getBotReactionChatterRate(
  name: string,
  botPersonalitiesEnabled: boolean
): number {
  if (!botPersonalitiesEnabled) return 1;
  return getBotPersonalityForName(name).chatterRate;
}
