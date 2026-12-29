import React, { useEffect, useRef, useState } from 'react';
import { shouldPlayCountdownTick } from '../../utils/handHelpers';
import { soundFx } from '../../utils/sound';

export interface TurnTimerDisplayProps {
  turnKey: string;
  turnTimerSeconds: number;
  phase: string;
  isMyTurn: boolean;
  isBidPauseActive: boolean;
  isAutoLastCardTurn: boolean;
  isBidSubmitting: boolean;
  isOnline: boolean;
  turnDeadlineAt: number | null;
  serverClockOffsetMs: number;
  onExpiredTurnKeyChange: (expiredTurnKey: string | null) => void;
}

/**
 * Isolated turn countdown timer.
 * Owns the 250ms wall-clock sync interval locally so the parent game table
 * does not re-render every second during countdowns. Notifies the parent only
 * when the timer transitions into or out of the expired (0s) state.
 */
export const TurnTimerDisplay: React.FC<TurnTimerDisplayProps> = React.memo(
  ({
    turnKey,
    turnTimerSeconds,
    phase,
    isMyTurn,
    isBidPauseActive,
    isAutoLastCardTurn,
    isBidSubmitting,
    isOnline,
    turnDeadlineAt,
    serverClockOffsetMs,
    onExpiredTurnKeyChange,
  }) => {
    const [timerState, setTimerState] = useState<{ key: string; remaining: number }>({
      key: turnKey,
      remaining: turnTimerSeconds,
    });
    const lastCountdownTickRef = useRef<{ key: string; second: number | null }>({
      key: '',
      second: null,
    });
    const lastReportedExpiredKeyRef = useRef<string | null>(null);
    const onExpiredRef = useRef(onExpiredTurnKeyChange);
    onExpiredRef.current = onExpiredTurnKeyChange;

    const reportExpired = (nextKey: string | null) => {
      if (lastReportedExpiredKeyRef.current === nextKey) return;
      lastReportedExpiredKeyRef.current = nextKey;
      onExpiredRef.current(nextKey);
    };

    useEffect(() => {
      const deadlineMs =
        isOnline && turnDeadlineAt !== null
          ? turnDeadlineAt - serverClockOffsetMs
          : Date.now() + turnTimerSeconds * 1000;

      const isActiveTurnPhase =
        phase === 'BIDDING' ||
        phase === 'AUCTION' ||
        phase === 'CALL_CARD' ||
        phase === 'PLAYING';

      const isPausedOrDisabled =
        turnTimerSeconds <= 0 ||
        isBidPauseActive ||
        isAutoLastCardTurn ||
        !isActiveTurnPhase;

      const initialRemaining = isPausedOrDisabled
        ? turnTimerSeconds
        : Math.max(0, Math.min(turnTimerSeconds, Math.ceil((deadlineMs - Date.now()) / 1000)));

      setTimerState({ key: turnKey, remaining: initialRemaining });
      reportExpired(!isPausedOrDisabled && initialRemaining === 0 ? turnKey : null);

      if (isPausedOrDisabled) {
        return;
      }

      const syncRemaining = () => {
        const nextRemaining = Math.max(
          0,
          Math.min(turnTimerSeconds, Math.ceil((deadlineMs - Date.now()) / 1000))
        );
        setTimerState((prev) =>
          prev.key === turnKey && prev.remaining === nextRemaining
            ? prev
            : { key: turnKey, remaining: nextRemaining }
        );
        if (nextRemaining === 0) {
          reportExpired(turnKey);
        }
      };

      const interval = setInterval(syncRemaining, 250);
      return () => clearInterval(interval);
    }, [
      turnKey,
      phase,
      turnTimerSeconds,
      isBidPauseActive,
      isAutoLastCardTurn,
      isOnline,
      turnDeadlineAt,
      serverClockOffsetMs,
    ]);

    useEffect(() => {
      if (lastCountdownTickRef.current.key !== turnKey) {
        lastCountdownTickRef.current = { key: turnKey, second: null };
      }
      // Wait for the timer sync effect to settle for the new turnKey so stale
      // remaining seconds from the previous turn never trigger a spurious tick.
      if (timerState.key !== turnKey) {
        return;
      }
      if (
        shouldPlayCountdownTick({
          turnTimerSeconds,
          remainingSeconds: timerState.remaining,
          lastTickedSecond: lastCountdownTickRef.current.second,
          isMyTurn,
          isBidPauseActive,
          isAutoLastCardTurn,
          isSubmittingBid: isBidSubmitting,
          phase,
        })
      ) {
        lastCountdownTickRef.current = { key: turnKey, second: timerState.remaining };
        soundFx.playTimerTick();
      }
    }, [
      turnKey,
      timerState.key,
      timerState.remaining,
      turnTimerSeconds,
      phase,
      isMyTurn,
      isBidPauseActive,
      isAutoLastCardTurn,
      isBidSubmitting,
    ]);

    const displayRemaining =
      timerState.key === turnKey ? timerState.remaining : turnTimerSeconds;

    return (
      <span className="text-[#b4a489]">
        {turnTimerSeconds === 0 ? '∞' : `${displayRemaining}s`}
      </span>
    );
  }
);

TurnTimerDisplay.displayName = 'TurnTimerDisplay';
