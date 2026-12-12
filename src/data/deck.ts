export type Suit = 'denari' | 'coppe' | 'spade' | 'bastoni';

export type Rank = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10;

export interface CardCharacter {
  name: string;
  title: string;
  imagePath: string;
  motto: string;
}

export interface PirateCardDef {
  id: string;
  suit: Suit;
  rank: Rank;
  rankName: string;
  shortIndex: string;
  label: string;
  isFigure: boolean;
  character?: CardCharacter;
}

export const SUIT_LABELS: Record<Suit, string> = {
  denari: 'Denari',
  coppe: 'Coppe',
  spade: 'Spade',
  bastoni: 'Bastoni',
};

export const RANK_NAMES: Record<Rank, string> = {
  1: 'Asso',
  2: 'Due',
  3: 'Tre',
  4: 'Quattro',
  5: 'Cinque',
  6: 'Sei',
  7: 'Sette',
  8: 'Fante',
  9: 'Cavallo',
  10: 'Re',
};

export const RANK_SHORT_INDEX: Record<Rank, string> = {
  1: 'A',
  2: '2',
  3: '3',
  4: '4',
  5: '5',
  6: '6',
  7: '7',
  8: '8',
  9: '9',
  10: '10',
};

export const CARD_BACK_EMBLEM_PATH = '/src/assets/images/emblem_retro_potc_1795793728722.jpg';

export const SUIT_SPRITE_PATHS: Record<Suit, string> = {
  denari: '/assets/suits/denari.png',
  coppe: '/assets/suits/coppe.png',
  spade: '/assets/suits/spade.png',
  bastoni: '/assets/suits/bastoni.png',
};

export const ACE_ARTWORKS: Record<Suit, string> = {
  denari: '/src/assets/images/ace_denari_pappagallo_cotton.jpg',
  coppe: '/src/assets/images/ace_coppe_chalice_1795882922745.jpg',
  spade: '/src/assets/images/ace_spade_cutlass_1795882923361.jpg',
  bastoni: '/src/assets/images/ace_bastoni_single_club_1795959766740.jpg',
};

export const ACE_DENARI_NO_PARROT_ARTWORK = '/src/assets/images/ace_denari_no_parrot_1796478095202.jpg';
export const COTTON_PARROT_FLYING_SPRITE = '/src/assets/images/cotton_parrot_flying.png';

export const FIGURE_CHARACTERS: Record<string, CardCharacter> = {
  'denari-8': {
    name: 'Joshamee Gibbs',
    title: 'Nostromo di Fiducia',
    imagePath: '/src/assets/images/vfig_denari_fante_gibbs_1795793917834.jpg',
    motto: 'Prendi tutto quel che puoi, non restituire niente.',
  },
  'denari-9': {
    name: 'Hector Barbossa',
    title: 'Capitano della Perla',
    imagePath: '/src/assets/images/vfig_denari_cavallo_barbossa_1795793822984.jpg',
    motto: 'Il codice è più che altro una traccia.',
  },
  'denari-10': {
    name: 'Jack Sparrow',
    title: 'Signore dei Caraibi',
    imagePath: '/src/assets/images/vfig_denari_re_jack_v7.jpg',
    motto: 'Ricorderete questo giorno come il giorno in cui...',
  },
  'coppe-8': {
    name: 'Sao Feng',
    title: 'Signore di Singapore',
    imagePath: '/src/assets/images/sao_feng_coppe_1796051859778.jpg',
    motto: 'Chi tradisce il patto di Singapore paga sul fondo del mare.',
  },
  'coppe-9': {
    name: 'Elizabeth Swann',
    title: 'Re dei Pirati',
    imagePath: '/src/assets/images/elizabeth_swann_card_1795861901214.jpg',
    motto: 'Issate le bandiere, si salpa nella tempesta.',
  },
  'coppe-10': {
    name: 'Davy Jones',
    title: "Capitano dell'Olandese",
    imagePath: '/src/assets/images/vfig_coppe_re_davyjones_v5.jpg',
    motto: 'Temi tu la morte? Offrimi la tua anima.',
  },
  'spade-8': {
    name: 'James Norrington',
    title: 'Ammiraglio Corsaro',
    imagePath: '/src/assets/images/vfig_spade_fante_norrington_1795793732873.jpg',
    motto: 'Lama salda anche quando la rotta è perduta.',
  },
  'spade-9': {
    name: 'Will Turner',
    title: 'Spada e Fabbro',
    imagePath: '/src/assets/images/will_turner_card_1795861998520.jpg',
    motto: 'Ogni colpo è forgiato per la libertà.',
  },
  'spade-10': {
    name: 'Armando Salazar',
    title: 'Cacciatore dei Mari',
    imagePath: '/src/assets/images/vfig_spade_re_salazar_1795793959603.jpg',
    motto: 'Nessuna nave sfugge al mio acciaio.',
  },
  'bastoni-8': {
    name: 'Sputafuoco Bill',
    title: 'Marinaio Maledetto',
    imagePath: '/src/assets/images/bootstrap_bill_final_1795861900614.jpg',
    motto: 'Legato allo scafo per l’eternità.',
  },
  'bastoni-9': {
    name: 'Tia Dalma',
    title: 'Mistica Calypso',
    imagePath: '/src/assets/images/vfig_bastoni_cavallo_tiadalma_horse_1795794890517.jpg',
    motto: 'Il mare restituisce sempre ciò che reclama.',
  },
  'bastoni-10': {
    name: 'Barbanera',
    title: 'Terrore dei Sette Mari',
    imagePath: '/src/assets/images/vfig_bastoni_re_blackbeard_1795793828463.jpg',
    motto: 'Senza pietà sul ponte della Queen Anne.',
  },
};

export const ALL_SUITS: Suit[] = ['denari', 'coppe', 'spade', 'bastoni'];
export const ALL_RANKS: Rank[] = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];

export function buildCardDef(suit: Suit, rank: Rank): PirateCardDef {
  const key = `${suit}-${rank}`;
  const rankName = RANK_NAMES[rank];
  const shortIndex = RANK_SHORT_INDEX[rank];
  return {
    id: key,
    suit,
    rank,
    rankName,
    shortIndex,
    label: `${rankName} di ${SUIT_LABELS[suit]}`,
    isFigure: rank >= 8,
    character: FIGURE_CHARACTERS[key],
  };
}

export interface BotCrewMember {
  name: string;
  avatarTitle: string;
}

export const BOT_CREW_ROSTER: BotCrewMember[] = [
  { name: 'Jack Sparrow', avatarTitle: 'Capitano' },
  { name: 'Davy Jones', avatarTitle: 'Olandese Volante' },
  { name: 'Barbossa', avatarTitle: 'Timoniere' },
  { name: 'Will Turner', avatarTitle: 'Spadaccino' },
  { name: 'Pintel', avatarTitle: 'Mozzo Panzone' },
  { name: 'Ragetti', avatarTitle: 'Occhio di Falco' },
  { name: 'Cotton', avatarTitle: 'Pappagallo' },
];

const PAIRED_BOT_NAMES = new Set(['pintel', 'ragetti']);

function shuffleWithRng<T>(items: readonly T[], rng: () => number): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = copy[i];
    copy[i] = copy[j];
    copy[j] = tmp;
  }
  return copy;
}

/**
 * Shuffles the bot crew randomly on every new lobby while keeping Pintel & Ragetti strictly adjacent.
 */
export function buildRandomizedBotRoster(rng: () => number = Math.random): BotCrewMember[] {
  const solos = BOT_CREW_ROSTER.filter((b) => !PAIRED_BOT_NAMES.has(b.name.toLowerCase()));
  const pintel = BOT_CREW_ROSTER.find((b) => b.name.toLowerCase() === 'pintel');
  const ragetti = BOT_CREW_ROSTER.find((b) => b.name.toLowerCase() === 'ragetti');

  const pairBlock: BotCrewMember[] =
    pintel && ragetti
      ? rng() < 0.5
        ? [pintel, ragetti]
        : [ragetti, pintel]
      : [pintel, ragetti].filter((b): b is BotCrewMember => Boolean(b));

  const units: BotCrewMember[][] = [...solos.map((s) => [s]), ...(pairBlock.length > 0 ? [pairBlock] : [])];
  return shuffleWithRng(units, rng).flat();
}

export type HomepageShowcaseItem =
  | { kind: 'back'; key: string }
  | { kind: 'card'; key: string; suit: Suit; rank: Rank };

export const HOMEPAGE_SHOWCASE_SLOT_SUITS: readonly [Suit, Suit, Suit, Suit] = [
  'denari',
  'coppe',
  'spade',
  'bastoni',
];

const HOMEPAGE_SHOWCASE_RANKS: readonly Rank[] = [1, 8, 9, 10];
const HOMEPAGE_BACK_ITEM: HomepageShowcaseItem = { kind: 'back', key: 'back' };

export const HOMEPAGE_SHOWCASE_POOL: readonly HomepageShowcaseItem[] = [
  HOMEPAGE_BACK_ITEM,
  ...HOMEPAGE_SHOWCASE_SLOT_SUITS.flatMap((suit) =>
    HOMEPAGE_SHOWCASE_RANKS.map((rank) => ({
      kind: 'card' as const,
      key: `${suit}-${rank}`,
      suit,
      rank,
    }))
  ),
];

function getSuitShowcaseCards(suit: Suit): HomepageShowcaseItem[] {
  return HOMEPAGE_SHOWCASE_RANKS.map((rank) => ({
    kind: 'card' as const,
    key: `${suit}-${rank}`,
    suit,
    rank,
  }));
}

function pickRandomIndex(length: number, rng: () => number): number {
  if (length <= 1) return 0;
  return Math.min(length - 1, Math.max(0, Math.floor(rng() * length)));
}

/**
 * Picks 4 homepage showcase items with fixed suit per slot:
 * 0 = denari, 1 = coppe, 2 = spade, 3 = bastoni (always aces + figures),
 * while allowing at most one card back ('back') in any slot.
 */
export function pickHomepageShowcaseCards(
  rng: () => number = Math.random
): HomepageShowcaseItem[] {
  // ~4/17 chance (matching 1 back in the 17-item pool) that one random slot starts face-down
  const includeBack = rng() < 4 / HOMEPAGE_SHOWCASE_POOL.length;
  const backSlot = includeBack ? pickRandomIndex(HOMEPAGE_SHOWCASE_SLOT_SUITS.length, rng) : -1;

  return HOMEPAGE_SHOWCASE_SLOT_SUITS.map((suit, slotIdx) => {
    if (slotIdx === backSlot) {
      return HOMEPAGE_BACK_ITEM;
    }
    const suitCards = getSuitShowcaseCards(suit);
    return suitCards[pickRandomIndex(suitCards.length, rng)];
  });
}

/**
 * Draws a fresh showcase item for the clicked slot:
 * - Only figures (8-10) and ace (1) of that slot's fixed suit (0=denari, 1=coppe, 2=spade, 3=bastoni)
 * - Plus the card back ('back') if no other slot currently shows the back
 * - Always different from the card currently in that slot, and never creating duplicates.
 */
export function pickNextHomepageShowcaseCard(
  currentCards: readonly HomepageShowcaseItem[],
  slotIndex: number,
  rng: () => number = Math.random
): HomepageShowcaseItem {
  const safeSlot = ((slotIndex % HOMEPAGE_SHOWCASE_SLOT_SUITS.length) + HOMEPAGE_SHOWCASE_SLOT_SUITS.length) %
    HOMEPAGE_SHOWCASE_SLOT_SUITS.length;
  const suit = HOMEPAGE_SHOWCASE_SLOT_SUITS[safeSlot];
  const currentKey = currentCards[safeSlot]?.key;
  const backShownElsewhere = currentCards.some(
    (item, idx) => idx !== safeSlot && item.key === HOMEPAGE_BACK_ITEM.key
  );

  const slotPool: HomepageShowcaseItem[] = backShownElsewhere
    ? getSuitShowcaseCards(suit)
    : [...getSuitShowcaseCards(suit), HOMEPAGE_BACK_ITEM];

  const candidates = slotPool.filter((item) => item.key !== currentKey);
  return candidates[pickRandomIndex(candidates.length, rng)] ?? slotPool[0];
}



