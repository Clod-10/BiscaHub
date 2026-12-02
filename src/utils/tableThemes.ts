export type TableThemeId = 'emerald' | 'abyss' | 'mahogany' | 'togepi' | 'jigglypuff';

export interface TableThemeOption {
  id: TableThemeId;
  label: string;
  swatchColor: string;
  feltBackground: string;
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
      raw === 'jigglypuff'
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
