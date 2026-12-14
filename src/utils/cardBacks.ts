export type CardBackId =
  | 'biscahub'
  | 'un_pezzo'
  | 'kraken'
  | 'perla_nera'
  | 'poseidon'
  | 'eight_pieces';

export interface CardBackOption {
  id: CardBackId;
  label: string;
  swatchColor: string;
  containerBg: string;
  svgPath?: string;
  emblemPath?: string;
}

export const CARD_BACK_OPTIONS: CardBackOption[] = [
  {
    id: 'biscahub',
    label: 'BiscaHub',
    swatchColor: '#d8b979',
    containerBg: '#1d2426',
    emblemPath: '/src/assets/images/emblem_retro_potc_1795793728722.webp',
  },
  {
    id: 'perla_nera',
    label: 'Perla Nera',
    swatchColor: '#94a3b8',
    containerBg: '#0d0f14',
    svgPath: '/src/assets/images/card_back_perla_nera.svg',
  },
  {
    id: 'kraken',
    label: 'Kraken',
    swatchColor: '#75121f',
    containerBg: '#4b0c16',
    emblemPath: '/src/assets/images/kraken_emblem_1796651195859.webp',
  },
  {
    id: 'un_pezzo',
    label: 'Un Pezzo',
    swatchColor: '#eab308',
    containerBg: '#081a30',
    svgPath: '/src/assets/images/card_back_un_pezzo.svg',
  },
  {
    id: 'poseidon',
    label: 'Poseidon',
    swatchColor: '#22d3ee',
    containerBg: '#061c2e',
    svgPath: '/src/assets/images/card_back_poseidon.svg',
  },
  {
    id: 'eight_pieces',
    label: 'Eight Pieces',
    swatchColor: '#b47d38',
    containerBg: '#19120b',
    emblemPath: '/src/assets/images/eight_pieces_movie_1796652719714.webp',
  },
];

export const CARD_BACK_STORAGE_KEY = 'biscahub_card_back_v1';
export const CARD_BACK_CHANGED_EVENT = 'biscahub-card-back-changed';

const VALID_CARD_BACK_IDS = new Set<string>(CARD_BACK_OPTIONS.map((c) => c.id));
const preloadedCardBackImages: HTMLImageElement[] = [];
let cardBackAssetsPreloaded = false;

export function getSavedCardBack(): CardBackId {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const raw = window.localStorage.getItem(CARD_BACK_STORAGE_KEY);
      if (raw && VALID_CARD_BACK_IDS.has(raw)) {
        return raw as CardBackId;
      }
    }
  } catch {
    // Ignore storage errors
  }
  return 'biscahub';
}

export function saveCardBack(id: CardBackId): void {
  try {
    if (typeof window !== 'undefined') {
      window.localStorage?.setItem(CARD_BACK_STORAGE_KEY, id);
      window.dispatchEvent(new Event(CARD_BACK_CHANGED_EVENT));
    }
  } catch {
    // Ignore storage errors
  }
}

export function getCardBackConfig(id: CardBackId): CardBackOption {
  return CARD_BACK_OPTIONS.find((c) => c.id === id) ?? CARD_BACK_OPTIONS[0];
}

export function preloadCardBackAssets(): void {
  if (cardBackAssetsPreloaded || typeof window === 'undefined' || typeof Image === 'undefined') {
    return;
  }
  cardBackAssetsPreloaded = true;
  const urls = CARD_BACK_OPTIONS.map((opt) => opt.svgPath ?? opt.emblemPath).filter(
    (u): u is string => Boolean(u)
  );
  urls.forEach((url, idx) => {
    window.setTimeout(() => {
      const img = new Image();
      img.decoding = 'async';
      img.src = url;
      if (typeof img.decode === 'function') {
        img.decode().catch(() => {});
      }
      preloadedCardBackImages.push(img);
    }, 240 + idx * 120);
  });
}
