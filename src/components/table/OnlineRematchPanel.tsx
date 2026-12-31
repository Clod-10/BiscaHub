import React, { useEffect, useRef, useState } from 'react';
import { Check, RotateCcw, Sparkles } from 'lucide-react';
import { getPendingRematchPlayerIds } from '../../games/rematch';

export interface RematchSeatLike {
  id: string;
  name: string;
  isBot?: boolean;
}

export interface OnlineRematchControlsProps {
  isOnline: boolean;
  isHost: boolean;
  humanId: string;
  hostUid?: string;
  players: readonly RematchSeatLike[];
  offlineUids?: readonly string[];
  rematchReadyUids?: readonly string[];
  onToggleRematchReady?: (ready: boolean) => Promise<void> | void;
  onRestartMatch: () => void;
  onLeave: () => void;
  onOpenMatchReview?: () => void;
  savedForLaterReview?: boolean;
}

export const OnlineRematchControls: React.FC<OnlineRematchControlsProps> = ({
  isOnline,
  isHost,
  humanId,
  hostUid,
  players,
  offlineUids,
  rematchReadyUids,
  onToggleRematchReady,
  onRestartMatch,
  onLeave,
  onOpenMatchReview,
  savedForLaterReview = false,
}) => {
  const [rematchBusy, setRematchBusy] = useState(false);
  const unmountedRef = useRef(false);

  useEffect(() => {
    unmountedRef.current = false;
    return () => {
      unmountedRef.current = true;
    };
  }, []);

  const rematchPendingCount = isOnline
    ? getPendingRematchPlayerIds(players, hostUid, offlineUids, rematchReadyUids).length
    : 0;

  return (
    <>
      {isOnline && (() => {
        const humanCrew = players.filter((p) => !p.isBot);
        const offlineSet = new Set(offlineUids ?? []);
        const readySet = new Set(rematchReadyUids ?? []);
        if (hostUid) readySet.add(hostUid);
        const activeCrew = humanCrew.filter((p) => !offlineSet.has(p.id));
        const readyCount = activeCrew.filter((p) => readySet.has(p.id)).length;
        const isHumanReady = readySet.has(humanId);
        return (
          <div
            data-testid="online-rematch-panel"
            className="text-left rounded-lg bg-[#110c09] border border-white/10 p-3.5 space-y-2.5"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-[#d4a74a]">
                Voto Rivincita · Pronti {readyCount}/{activeCrew.length}
              </span>
              {onToggleRematchReady && !isHost && (
                <button
                  type="button"
                  disabled={rematchBusy}
                  data-testid="toggle-rematch-ready-btn"
                  onClick={() => {
                    if (rematchBusy) return;
                    setRematchBusy(true);
                    void Promise.resolve(onToggleRematchReady(!isHumanReady)).finally(() => {
                      if (!unmountedRef.current) setRematchBusy(false);
                    });
                  }}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer disabled:opacity-60 ${
                    isHumanReady
                      ? 'bg-[#123322] border border-[#34d399]/60 text-[#6ee7b7] hover:bg-[#17402b]'
                      : 'bg-[#261b12] border border-[#d4a74a]/50 text-[#f5d078] hover:bg-[#332418]'
                  }`}
                >
                  <Check className="w-3.5 h-3.5 shrink-0" />
                  {isHumanReady ? 'Pronto per rivincita' : 'Segnati pronto'}
                </button>
              )}
            </div>
            <div className="flex flex-wrap gap-1.5">
              {humanCrew.map((p) => {
                const ready = readySet.has(p.id);
                const isOffline = offlineSet.has(p.id);
                return (
                  <span
                    key={p.id}
                    className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] border ${
                      ready
                        ? 'bg-[#10261a] border-[#34d399]/45 text-[#6ee7b7]'
                        : 'bg-[#19120d] border-white/10 text-[#9e8d73]'
                    }${isOffline && !ready ? ' opacity-50' : ''}`}
                  >
                    {ready && <Check className="w-3 h-3 shrink-0" />}
                    <span>{p.name}</span>
                  </span>
                );
              })}
            </div>
          </div>
        );
      })()}

      {!isOnline && onOpenMatchReview && (
        <button
          type="button"
          data-testid="open-match-review-btn"
          onClick={onOpenMatchReview}
          className="w-full inline-flex items-center justify-center gap-2 py-2.5 px-4 rounded-lg bg-[#22180e] border border-[#d4a74a]/60 text-[#f5d078] hover:bg-[#2f2114] hover:border-[#f5d078]/85 text-sm font-semibold transition-colors cursor-pointer"
        >
          <Sparkles className="w-4 h-4 shrink-0 text-[#d4a74a]" />
          <span>Revisione Partita</span>
        </button>
      )}

      {isOnline && savedForLaterReview && (
        <div
          data-testid="saved-review-later-note"
          className="text-[11px] text-[#a6957a] leading-snug px-1"
        >
          Partita classificata salvata · Potrai rivederla nel <span className="text-[#e7c97f] font-medium">Game Log</span> dopo essere uscito.
        </div>
      )}

      <div className="flex gap-3 pt-1">
        {!isOnline || isHost ? (
          <>
            <button
              type="button"
              data-start="true"
              data-testid="restart-match-btn"
              onClick={onRestartMatch}
              disabled={rematchPendingCount > 0}
              className="flex-1 inline-flex items-center justify-center gap-2 py-3 rounded-lg bg-[#d4a74a] text-[#140e09] font-semibold text-sm hover:bg-[#e5b95f] cursor-pointer disabled:bg-[#3a2c1c] disabled:text-[#9e8d73] disabled:cursor-not-allowed"
            >
              <RotateCcw className="w-4 h-4" />
              {rematchPendingCount > 0 ? 'Attendi la ciurma' : 'Gioca Ancora'}
            </button>
            <button
              type="button"
              onClick={onLeave}
              className="px-4 py-3 rounded-lg border border-white/15 text-sm text-[#e6dac3] hover:bg-white/10 cursor-pointer"
            >
              Torna in Lobby
            </button>
          </>
        ) : (
          <>
            <div className="flex-1 rounded-lg border border-[#d4a74a]/30 bg-[#110c09] py-3 px-3 text-xs text-[#e7c97f] flex items-center justify-center">
              In attesa del capitano per rigiocare o tornare in lobby...
            </div>
            <button
              type="button"
              onClick={onLeave}
              className="px-4 py-3 rounded-lg border border-white/15 text-sm text-[#e6dac3] hover:bg-white/10 cursor-pointer"
            >
              Lascia stanza
            </button>
          </>
        )}
      </div>
    </>
  );
};
