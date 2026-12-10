import React from 'react';
import { BellRing } from 'lucide-react';
import type { TurnNudgeBannerState } from '../../hooks/useShipBellNudge';

export const TurnNudgeBanner: React.FC<{ banner: TurnNudgeBannerState }> = ({ banner }) => (
  <div
    key={banner.key}
    role="status"
    aria-live="polite"
    data-testid="turn-nudge-banner"
    className={`animate-card-enter inline-flex items-center gap-2 rounded-full px-3.5 py-1.5 text-xs font-semibold shadow-2xl border ${
      banner.isForMe
        ? 'bg-gradient-to-r from-[#58370c] via-[#754911] to-[#58370c] border-[#fde047]/85 text-[#fef9c3] shadow-[0_0_24px_rgba(250,204,21,0.5)]'
        : 'bg-[#1d140c]/95 border-[#d4a74a]/65 text-[#f5d078]'
    }`}
  >
    <BellRing className="w-4 h-4 text-[#fde047] animate-bell-swing shrink-0" />
    <span>{banner.message}</span>
  </div>
);

export interface ShipBellNudgeButtonProps {
  targetPlayerName: string;
  cooldownSecLeft: number;
  onRing: () => void;
}

export const ShipBellNudgeButton: React.FC<ShipBellNudgeButtonProps> = ({
  targetPlayerName,
  cooldownSecLeft,
  onRing,
}) => (
  <div className="mt-1.5 flex justify-center">
    <button
      type="button"
      data-testid="ship-bell-nudge-button"
      disabled={cooldownSecLeft > 0}
      onClick={onRing}
      aria-label={
        cooldownSecLeft > 0
          ? `Campana in ricarica (${cooldownSecLeft}s)`
          : `Suona la campana per svegliare ${targetPlayerName}`
      }
      title={
        cooldownSecLeft > 0
          ? `Puoi risuonare la campana tra ${cooldownSecLeft}s`
          : `Invia un avviso sonoro/push a ${targetPlayerName}`
      }
      className={`group inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-[11px] sm:text-xs font-semibold border transition-all ${
        cooldownSecLeft > 0
          ? 'bg-[#1a130c]/85 border-white/15 text-[#9e8d73] cursor-not-allowed'
          : 'bg-gradient-to-b from-[#5c3c13] via-[#3c250b] to-[#231507] border-[#f5c451]/85 text-[#fef08a] shadow-[0_4px_16px_rgba(245,196,81,0.35),inset_0_1px_0_rgba(254,243,199,0.35)] hover:from-[#704917] hover:via-[#4c2f0e] hover:border-[#fde047] active:scale-95 cursor-pointer'
      }`}
    >
      <BellRing
        className={`w-3.5 h-3.5 shrink-0 ${
          cooldownSecLeft > 0 ? 'text-[#7e725f]' : 'text-[#fde047] animate-bell-swing'
        }`}
      />
      <span>
        {cooldownSecLeft > 0
          ? `Campana (${cooldownSecLeft}s)`
          : `Suona la campana a ${targetPlayerName}`}
      </span>
    </button>
  </div>
);
