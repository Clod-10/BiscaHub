import { useCallback, useEffect, useRef, useState } from 'react';
import type { RoomTurnNudgePayload } from '../services/roomService';
import { soundFx } from '../utils/sound';
import { triggerMobileVibration } from '../utils/handHelpers';

export const NUDGE_ELIGIBLE_AFTER_MS = 10_000;
export const NUDGE_COOLDOWN_MS = 10_000;

export interface TurnNudgeBannerState {
  key: string;
  isForMe: boolean;
  message: string;
}

export interface UseShipBellNudgeParams {
  humanId: string;
  turnKey: string;
  isWaitingOtherHumanOnline: boolean;
  turnStartedAt: number | null;
  lastNudgeAt: number | null;
  serverClockOffsetMs: number;
  activeTurnNudge: RoomTurnNudgePayload | null;
  vibrationEnabled: boolean;
  nowMs: number;
  onNudgeTurn?: () => void;
}

export function useShipBellNudge({
  humanId,
  turnKey,
  isWaitingOtherHumanOnline,
  turnStartedAt,
  lastNudgeAt,
  serverClockOffsetMs,
  activeTurnNudge,
  vibrationEnabled,
  nowMs,
  onNudgeTurn,
}: UseShipBellNudgeParams) {
  const [nudgeBanner, setNudgeBanner] = useState<TurnNudgeBannerState | null>(null);
  const [nudgeBellFlash, setNudgeBellFlash] = useState(false);
  const [localNudgeSentAt, setLocalNudgeSentAt] = useState<number | null>(null);
  const lastHandledNudgeAtRef = useRef<number>(0);
  const localTurnStartRef = useRef<{ turnKey: string; startedAt: number }>({
    turnKey: '',
    startedAt: Date.now(),
  });

  if (localTurnStartRef.current.turnKey !== turnKey) {
    localTurnStartRef.current = { turnKey, startedAt: Date.now() };
  }

  // Handle incoming online "Suona la Campana!" nudge events
  useEffect(() => {
    if (!activeTurnNudge || activeTurnNudge.sentAt <= lastHandledNudgeAtRef.current) return;
    lastHandledNudgeAtRef.current = activeTurnNudge.sentAt;
    // Ignore stale nudges (e.g. leftover from a previous match before remount)
    const approxAgeMs = Date.now() + serverClockOffsetMs - activeTurnNudge.sentAt;
    if (approxAgeMs > 6_000) return;

    const isForMe = activeTurnNudge.targetUid === humanId;
    soundFx.playShipBell(!isForMe);
    if (isForMe && vibrationEnabled) {
      triggerMobileVibration([140, 80, 220]);
    }
    setNudgeBanner({
      key: `nudge-${activeTurnNudge.sentAt}`,
      isForMe,
      message: isForMe
        ? `${activeTurnNudge.fromName} ha suonato la campana — tocca a te!`
        : `${activeTurnNudge.fromName} ha suonato la campana per ${activeTurnNudge.targetName}`,
    });
    if (isForMe) {
      setNudgeBellFlash(true);
    }
    const timer = window.setTimeout(() => {
      setNudgeBanner((prev) => (prev?.key === `nudge-${activeTurnNudge.sentAt}` ? null : prev));
      if (isForMe) {
        setNudgeBellFlash(false);
      }
    }, isForMe ? 3800 : 3000);
    return () => window.clearTimeout(timer);
  }, [activeTurnNudge, humanId, serverClockOffsetMs, vibrationEnabled]);

  const handleRingShipBell = useCallback(() => {
    if (!isWaitingOtherHumanOnline || !onNudgeTurn) return;
    setLocalNudgeSentAt(Date.now());
    onNudgeTurn();
  }, [isWaitingOtherHumanOnline, onNudgeTurn]);

  const resetNudgeState = useCallback(() => {
    setNudgeBanner(null);
    setNudgeBellFlash(false);
    setLocalNudgeSentAt(null);
  }, []);

  const estServerNowMs = nowMs + serverClockOffsetMs;
  const effectiveTurnStartServerMs =
    turnStartedAt ?? localTurnStartRef.current.startedAt + serverClockOffsetMs;
  const turnElapsedMs = Math.max(0, estServerNowMs - effectiveTurnStartServerMs);
  const effectiveLastNudgeMs = Math.max(
    lastNudgeAt ?? 0,
    localNudgeSentAt ? localNudgeSentAt + serverClockOffsetMs : 0
  );
  const nudgeCooldownLeftMs =
    effectiveLastNudgeMs > 0
      ? Math.max(0, NUDGE_COOLDOWN_MS - (estServerNowMs - effectiveLastNudgeMs))
      : 0;
  const nudgeCooldownSecLeft = Math.ceil(nudgeCooldownLeftMs / 1000);
  const showShipBellButton = Boolean(
    isWaitingOtherHumanOnline && turnElapsedMs >= NUDGE_ELIGIBLE_AFTER_MS
  );

  return {
    nudgeBanner,
    nudgeBellFlash,
    showShipBellButton,
    nudgeCooldownSecLeft,
    handleRingShipBell,
    resetNudgeState,
  };
}
