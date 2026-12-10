import { useCallback, useEffect, useRef, useState } from 'react';
import { prebakePokemonWatermarks } from '../components/PokemonWatermark';
import { soundFx } from '../utils/sound';
import {
  getSavedVibrationEnabled,
  saveVibrationEnabled,
  triggerMobileVibration,
} from '../utils/handHelpers';
import {
  getSavedTableTheme,
  getTableThemeConfig,
  preloadTableThemeAssets,
  saveTableTheme,
  type TableThemeId,
} from '../utils/tableThemes';
import {
  getSavedCardBack,
  preloadCardBackAssets,
  saveCardBack,
  type CardBackId,
} from '../utils/cardBacks';
import { createWakeLockController } from '../utils/wakeLock';

export interface UseTablePreferencesParams {
  /** Keep the screen awake while true (typically `phase !== 'GAME_OVER'`). */
  isMatchActive: boolean;
}

export function useTablePreferences({ isMatchActive }: UseTablePreferencesParams) {
  const [muted, setMuted] = useState(soundFx.muted);
  const [ambientEnabled, setAmbientEnabled] = useState(soundFx.ambientEnabled);
  const [vibrationEnabled, setVibrationEnabled] = useState(() => getSavedVibrationEnabled());
  const [tableThemeId, setTableThemeId] = useState<TableThemeId>(() => getSavedTableTheme());
  const [cardBackId, setCardBackId] = useState<CardBackId>(() => getSavedCardBack());
  const [themeMenuOpen, setThemeMenuOpen] = useState(false);
  const [audioMenuOpen, setAudioMenuOpen] = useState(false);
  const [viewportWidth, setViewportWidth] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth : 390
  );
  const wakeLockCtrlRef = useRef<ReturnType<typeof createWakeLockController> | null>(null);

  useEffect(() => {
    preloadTableThemeAssets();
    prebakePokemonWatermarks();
    preloadCardBackAssets();
    const criesTimer = window.setTimeout(() => {
      soundFx.preloadPokemonCries();
    }, 900);
    if (typeof window === 'undefined') {
      return () => window.clearTimeout(criesTimer);
    }
    const onResize = () => setViewportWidth(window.innerWidth);
    window.addEventListener('resize', onResize);
    return () => {
      window.clearTimeout(criesTimer);
      window.removeEventListener('resize', onResize);
    };
  }, []);

  // Keep screen awake while match is in progress; release on GAME_OVER or unmount
  useEffect(() => {
    const ctrl = createWakeLockController();
    wakeLockCtrlRef.current = ctrl;
    return () => {
      ctrl.dispose();
      wakeLockCtrlRef.current = null;
    };
  }, []);

  useEffect(() => {
    wakeLockCtrlRef.current?.setActive(isMatchActive);
  }, [isMatchActive]);

  // Stop ambient ocean audio when leaving the game table
  useEffect(() => {
    return () => {
      soundFx.stopAmbient();
    };
  }, []);

  const toggleMute = useCallback(() => {
    soundFx.setMuted(!soundFx.muted);
    setMuted(soundFx.muted);
  }, []);

  const handleToggleVibration = useCallback(() => {
    const next = !vibrationEnabled;
    setVibrationEnabled(next);
    saveVibrationEnabled(next);
    if (next) {
      triggerMobileVibration(18);
    }
  }, [vibrationEnabled]);

  const handleToggleAmbient = useCallback(() => {
    const next = soundFx.toggleAmbient();
    setAmbientEnabled(next);
  }, []);

  const handleSelectTheme = useCallback(
    (id: TableThemeId) => {
      if (id !== tableThemeId) {
        soundFx.playPokemonCry(id);
      }
      setTableThemeId(id);
      saveTableTheme(id);
      setThemeMenuOpen(false);
    },
    [tableThemeId]
  );

  const handleSelectCardBack = useCallback(
    (id: CardBackId) => {
      if (id !== cardBackId) {
        soundFx.playCardSelect();
      }
      setCardBackId(id);
      saveCardBack(id);
      setThemeMenuOpen(false);
    },
    [cardBackId]
  );

  const activeTableTheme = getTableThemeConfig(tableThemeId);
  const isLightTableTheme =
    tableThemeId === 'togepi' || tableThemeId === 'jigglypuff' || tableThemeId === 'upisdown';

  return {
    muted,
    ambientEnabled,
    vibrationEnabled,
    tableThemeId,
    activeTableTheme,
    isLightTableTheme,
    cardBackId,
    themeMenuOpen,
    setThemeMenuOpen,
    audioMenuOpen,
    setAudioMenuOpen,
    viewportWidth,
    toggleMute,
    handleToggleVibration,
    handleToggleAmbient,
    handleSelectTheme,
    handleSelectCardBack,
  };
}
