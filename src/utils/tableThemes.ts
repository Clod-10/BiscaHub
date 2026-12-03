export type TableThemeId =
  | 'emerald'
  | 'abyss'
  | 'mahogany'
  | 'togepi'
  | 'jigglypuff'
  | 'upisdown';

export interface TableThemeOption {
  id: TableThemeId;
  label: string;
  swatchColor: string;
  feltBackground: string;
  backgroundImage?: string;
}

export const UP_IS_DOWN_MAP_IMAGE = '/src/assets/images/up_is_down_map_real.jpg';

export const POKEMON_WATERMARK_IMAGES: Partial<Record<TableThemeId, string>> = {
  emerald: '/assets/pokemon/rayquaza.png',
  abyss: '/assets/pokemon/kyogre.png',
  mahogany: '/assets/pokemon/groudon.png',
  togepi: '/assets/pokemon/togepi.png',
  jigglypuff: '/assets/pokemon/jigglypuff.png',
};

const preloadedImages: HTMLImageElement[] = [];
const resolvedAssetUrls = new Map<string, string>();
let assetsPreloaded = false;

export function getResolvedThemeAssetUrl(url: string): string {
  return resolvedAssetUrls.get(url) ?? url;
}

export function preloadTableThemeAssets(): void {
  if (assetsPreloaded || typeof window === 'undefined' || typeof Image === 'undefined') {
    return;
  }
  assetsPreloaded = true;
  const urls = [
    ...Object.values(POKEMON_WATERMARK_IMAGES).filter((u): u is string => Boolean(u)),
    UP_IS_DOWN_MAP_IMAGE,
  ];
  for (const url of urls) {
    if (typeof fetch === 'function' && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
      fetch(url)
        .then((res) => (res.ok ? res.blob() : null))
        .then((blob) => {
          if (!blob) return;
          const objectUrl = URL.createObjectURL(blob);
          resolvedAssetUrls.set(url, objectUrl);
          const img = new Image();
          img.decoding = 'sync';
          img.src = objectUrl;
          if (typeof img.decode === 'function') {
            img.decode().catch(() => {});
          }
          preloadedImages.push(img);
        })
        .catch(() => {});
    } else {
      const img = new Image();
      img.decoding = 'async';
      img.src = url;
      if (typeof img.decode === 'function') {
        img.decode().catch(() => {});
      }
      preloadedImages.push(img);
    }
  }
}

export const TABLE_THEMES: TableThemeOption[] = [
  {
    id: 'emerald',
    label: 'Rayquaza',
    swatchColor: '#145c3a',
    feltBackground:
      'radial-gradient(ellipse at 50% 42%, rgba(20, 92, 58, 0.96) 0%, rgba(10, 52, 33, 0.98) 58%, rgba(6, 30, 19, 1) 100%)',
  },
  {
    id: 'abyss',
    label: 'Kyogre',
    swatchColor: '#166094',
    feltBackground:
      'radial-gradient(circle at 50% 28%, rgba(52, 146, 214, 0.24) 0%, transparent 56%), radial-gradient(ellipse at 50% 44%, #165a8a 0%, #0d3a5e 52%, #061b30 100%)',
  },
  {
    id: 'mahogany',
    label: 'Groudon',
    swatchColor: '#8d2130',
    feltBackground:
      'radial-gradient(circle at 50% 28%, rgba(214, 62, 82, 0.22) 0%, transparent 56%), radial-gradient(ellipse at 50% 44%, #8a1f2d 0%, #52111a 52%, #24060b 100%)',
  },
  {
    id: 'togepi',
    label: 'Togepi',
    swatchColor: '#f3e3b2',
    feltBackground:
      'radial-gradient(circle at 50% 28%, rgba(255, 249, 224, 0.36) 0%, transparent 56%), radial-gradient(ellipse at 50% 44%, #c2a458 0%, #8b6e2c 54%, #4a3711 100%)',
  },
  {
    id: 'jigglypuff',
    label: 'Jigglypuff',
    swatchColor: '#f9cde2',
    feltBackground:
      'radial-gradient(circle at 50% 28%, rgba(255, 228, 242, 0.38) 0%, transparent 56%), radial-gradient(ellipse at 50% 44%, #d674a2 0%, #a54874 54%, #5c203e 100%)',
  },
  {
    id: 'upisdown',
    label: 'Up is Down',
    swatchColor: '#ea4c15',
    feltBackground: '#1b140d',
    backgroundImage: UP_IS_DOWN_MAP_IMAGE,
  },
];

const TABLE_THEME_STORAGE_KEY = 'biscahub_table_theme_v1';

export function getSavedTableTheme(): TableThemeId {
  try {
    const raw = window.localStorage.getItem(TABLE_THEME_STORAGE_KEY);
    if (
      raw === 'emerald' ||
      raw === 'abyss' ||
      raw === 'mahogany' ||
      raw === 'togepi' ||
      raw === 'jigglypuff' ||
      raw === 'upisdown'
    ) {
      return raw;
    }
  } catch {
    // Ignore storage errors
  }
  return 'emerald';
}

export function saveTableTheme(theme: TableThemeId): void {
  try {
    window.localStorage.setItem(TABLE_THEME_STORAGE_KEY, theme);
  } catch {
    // Ignore storage errors
  }
}

export function getTableThemeConfig(id: TableThemeId): TableThemeOption {
  return TABLE_THEMES.find((t) => t.id === id) ?? TABLE_THEMES[0];
}
