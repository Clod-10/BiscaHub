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

export const CARD_BACK_EMBLEM_PATH = '/src/assets/images/emblem_retro_potc_1795793728722.webp';

export const SUIT_SPRITE_PATHS: Record<Suit, string> = {
  denari: '/assets/suits/denari.webp',
  coppe: '/assets/suits/coppe.webp',
  spade: '/assets/suits/spade.webp',
  bastoni: '/assets/suits/bastoni.webp',
};

export const ACE_ARTWORKS: Record<Suit, string> = {
  denari: '/src/assets/images/ace_denari_pappagallo_cotton.webp',
  coppe: '/src/assets/images/ace_coppe_chalice_1795882922745.webp',
  spade: '/src/assets/images/ace_spade_cutlass_1795882923361.webp',
  bastoni: '/src/assets/images/ace_bastoni_single_club_1795959766740.webp',
};

export const ACE_DENARI_NO_PARROT_ARTWORK = '/src/assets/images/ace_denari_no_parrot_1796478095202.webp';
export const COTTON_PARROT_FLYING_SPRITE = '/src/assets/images/cotton_parrot_flying.webp';
export const LEGGE_IVAN_PIRATE_SPRITE = '/src/assets/images/legge_ivan_pirate_sheet.webp';

export const FIGURE_CHARACTERS: Record<string, CardCharacter> = {
  'denari-8': {
    name: 'Joshamee Gibbs',
    title: 'Nostromo di Fiducia',
    imagePath: '/src/assets/images/vfig_denari_fante_gibbs_1795793917834.webp',
    motto: 'Prendi tutto quel che puoi, non restituire niente.',
  },
  'denari-9': {
    name: 'Hector Barbossa',
    title: 'Capitano della Perla',
    imagePath: '/src/assets/images/vfig_denari_cavallo_barbossa_1795793822984.webp',
    motto: 'Il codice è più che altro una traccia.',
  },
  'denari-10': {
    name: 'Jack Sparrow',
    title: 'Signore dei Caraibi',
    imagePath: '/src/assets/images/vfig_denari_re_jack_v7.webp',
    motto: 'Ricorderete questo giorno come il giorno in cui...',
  },
  'coppe-8': {
    name: 'Sao Feng',
    title: 'Signore di Singapore',
    imagePath: '/src/assets/images/sao_feng_coppe_1796051859778.webp',
    motto: 'Chi tradisce il patto di Singapore paga sul fondo del mare.',
  },
  'coppe-9': {
    name: 'Elizabeth Swann',
    title: 'Re dei Pirati',
    imagePath: '/src/assets/images/elizabeth_swann_card_1795861901214.webp',
    motto: 'Issate le bandiere, si salpa nella tempesta.',
  },
  'coppe-10': {
    name: 'Davy Jones',
    title: "Capitano dell'Olandese",
    imagePath: '/src/assets/images/vfig_coppe_re_davyjones_v5.webp',
    motto: 'Temi tu la morte? Offrimi la tua anima.',
  },
  'spade-8': {
    name: 'James Norrington',
    title: 'Ammiraglio Corsaro',
    imagePath: '/src/assets/images/vfig_spade_fante_norrington_1795793732873.webp',
    motto: 'Lama salda anche quando la rotta è perduta.',
  },
  'spade-9': {
    name: 'Will Turner',
    title: 'Spada e Fabbro',
    imagePath: '/src/assets/images/will_turner_card_1795861998520.webp',
    motto: 'Ogni colpo è forgiato per la libertà.',
  },
  'spade-10': {
    name: 'Armando Salazar',
    title: 'Cacciatore dei Mari',
    imagePath: '/src/assets/images/vfig_spade_re_salazar_1795793959603.webp',
    motto: 'Nessuna nave sfugge al mio acciaio.',
  },
  'bastoni-8': {
    name: 'Sputafuoco Bill',
    title: 'Marinaio Maledetto',
    imagePath: '/src/assets/images/bootstrap_bill_final_1795861900614.webp',
    motto: 'Legato allo scafo per l’eternità.',
  },
  'bastoni-9': {
    name: 'Tia Dalma',
    title: 'Mistica Calypso',
    imagePath: '/src/assets/images/vfig_bastoni_cavallo_tiadalma_horse_1795794890517.webp',
    motto: 'Il mare restituisce sempre ciò che reclama.',
  },
  'bastoni-10': {
    name: 'Barbanera',
    title: 'Terrore dei Sette Mari',
    imagePath: '/src/assets/images/vfig_bastoni_re_blackbeard_1795793828463.webp',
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

export const HOMEPAGE_SHOWCASE_POOL: readonly HomepageShowcaseItem[] =
  HOMEPAGE_SHOWCASE_SLOT_SUITS.flatMap((suit) =>
    HOMEPAGE_SHOWCASE_RANKS.map((rank) => ({
      kind: 'card' as const,
      key: `${suit}-${rank}`,
      suit,
      rank,
    }))
  );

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
 * Picks 4 face-up homepage showcase cards with fixed suit per slot:
 * 0 = denari, 1 = coppe, 2 = spade, 3 = bastoni (always aces + figures, never card back).
 */
export function pickHomepageShowcaseCards(
  rng: () => number = Math.random
): HomepageShowcaseItem[] {
  return HOMEPAGE_SHOWCASE_SLOT_SUITS.map((suit) => {
    const suitCards = getSuitShowcaseCards(suit);
    return suitCards[pickRandomIndex(suitCards.length, rng)];
  });
}

/**
 * Draws a fresh face-up showcase card for the clicked slot:
 * - Strictly figures (8-10) and ace (1) of that slot's fixed suit (0=denari, 1=coppe, 2=spade, 3=bastoni)
 * - Always different from the card currently in that slot, never showing the card back.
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
  const slotPool = getSuitShowcaseCards(suit);
  const candidates = slotPool.filter((item) => item.key !== currentKey);
  return candidates[pickRandomIndex(candidates.length, rng)] ?? slotPool[0];
}

export interface HomepageCrewCard {
  id: string;
  name: string;
  roleTitle: string;
  imagePath: string;
  isCreator?: boolean;
}

export const HOMEPAGE_CREW_FRIENDS: readonly HomepageCrewCard[] = [
  { id: 'maurisio', name: 'Maurisio', roleTitle: 'Personal Trainer', imagePath: '/src/assets/images/crew_maurisio_v3.webp' },
  { id: 'balu', name: 'Balù', roleTitle: 'Capopagliaccio', imagePath: '/src/assets/images/crew_balu_v3.webp' },
  { id: 'tortyuga', name: 'Tortyuga', roleTitle: 'Commercialista', imagePath: '/src/assets/images/crew_tortyuga_v3.webp' },
  { id: 'serpippiente', name: 'El Serpippiente', roleTitle: 'Direttore', imagePath: '/src/assets/images/crew_serpippiente_v3.webp' },
];

export const HOMEPAGE_CREW_CREATOR: HomepageCrewCard = {
  id: 'clod',
  name: 'Clod.ai',
  roleTitle: 'CEO',
  imagePath: '/src/assets/images/crew_clod_v3.webp',
  isCreator: true,
};

/**
 * Returns a shuffled copy of the 4 crew friend cards shown on triple-tap in the homepage fan.
 */
export function pickShuffledHomepageCrewFriends(
  rng: () => number = Math.random
): HomepageCrewCard[] {
  const pool = [...HOMEPAGE_CREW_FRIENDS];
  for (let i = pool.length - 1; i > 0; i--) {
    const j = pickRandomIndex(i + 1, rng);
    const tmp = pool[i];
    pool[i] = pool[j];
    pool[j] = tmp;
  }
  return pool;
}

/**
 * Returns the 4 Aces in fixed showcase slot order (denari, coppe, spade, bastoni).
 */
export function pickAllAcesHomepageShowcaseCards(): HomepageShowcaseItem[] {
  return HOMEPAGE_SHOWCASE_SLOT_SUITS.map((suit) => ({
    kind: 'card',
    key: `${suit}-1`,
    suit,
    rank: 1,
  }));
}

/**
 * Returns the Ace (rank 1) for the given homepage showcase slot's fixed suit
 * (0=denari, 1=coppe, 2=spade, 3=bastoni), used for double-click / double-tap reveals.
 */
export function pickAceHomepageShowcaseCard(slotIndex: number): HomepageShowcaseItem {
  const safeSlot =
    ((slotIndex % HOMEPAGE_SHOWCASE_SLOT_SUITS.length) + HOMEPAGE_SHOWCASE_SLOT_SUITS.length) %
    HOMEPAGE_SHOWCASE_SLOT_SUITS.length;
  const suit = HOMEPAGE_SHOWCASE_SLOT_SUITS[safeSlot];
  return {
    kind: 'card',
    key: `${suit}-1`,
    suit,
    rank: 1,
  };
}



