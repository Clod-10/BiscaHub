import { useEffect, useRef } from 'react';
import { soundFx } from '../utils/sound';
import { triggerMobileVibration } from '../utils/handHelpers';

export interface UseTurnAlertParams {
  isMyTurn: boolean;
  vibrationEnabled: boolean;
}

/**
 * Plays a discreet audio chime and soft haptic tap whenever the turn transitions
 * to the local human player (both online and offline).
 */
export function useTurnAlert({ isMyTurn, vibrationEnabled }: UseTurnAlertParams): void {
  const prevIsMyTurnRef = useRef(false);

  useEffect(() => {
    const wasMyTurn = prevIsMyTurnRef.current;
    if (isMyTurn && !wasMyTurn) {
      soundFx.playTurnAlert();
      if (vibrationEnabled) {
        triggerMobileVibration(32, 165);
      }
    }
    prevIsMyTurnRef.current = isMyTurn;
  }, [isMyTurn, vibrationEnabled]);
}
