import React from 'react';
import { AlertTriangle, Ban, ShieldOff } from 'lucide-react';
import type { AbandonVerdict } from '../../services/accountProtocol';

export interface AbandonVerdictModalProps {
  playerName: string | null;
  onSelectVerdict: (verdict: AbandonVerdict) => void;
}

/**
 * Mandatory non-closable modal shown to the host when replacing a verified logged-in
 * player with a bot during a ranked match. Forces an explicit ELO decision.
 */
export const AbandonVerdictModal: React.FC<AbandonVerdictModalProps> = ({
  playerName,
  onSelectVerdict,
}) => {
  if (!playerName) return null;

  return (
    <div
      className="fixed inset-0 z-[75] flex items-center justify-center bg-black/80 p-4 animate-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="abandon-verdict-title"
      data-testid="abandon-verdict-modal"
    >
      <div className="w-full max-w-md rounded-xl bg-[#19120d] border border-[#d4a74a]/60 shadow-2xl p-5 sm:p-6 text-[#f5ecd8] space-y-4 animate-modal-panel">
        <div className="flex items-start gap-3">
          <div className="w-10 h-10 rounded-xl bg-[#2c1512] border border-[#f87171]/50 flex items-center justify-center shrink-0">
            <AlertTriangle className="w-5 h-5 text-[#fca5a5]" />
          </div>
          <div>
            <h3
              id="abandon-verdict-title"
              className="font-display text-lg sm:text-xl font-bold text-[#fdf8ec]"
            >
              Affida {playerName} al Bot
            </h3>
            <p className="text-xs text-[#cbbba0] mt-1 leading-relaxed">
              Questa è una partita valida per la classifica ELO. Scegli come registrare l’abbandono di{' '}
              <strong className="text-[#f5d078]">{playerName}</strong> (una volta sostituito non potrà più rientrare):
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1">
          <button
            type="button"
            data-testid="abandon-verdict-loss"
            onClick={() => onSelectVerdict('loss')}
            className="flex flex-col items-center justify-center gap-1.5 rounded-xl bg-[#2c1512] border border-[#f87171]/60 px-3.5 py-3 text-center hover:bg-[#3b1a16] transition-colors cursor-pointer"
          >
            <Ban className="w-5 h-5 text-[#f87171]" />
            <span className="font-semibold text-sm text-[#fecaca]">Sconfitta</span>
            <span className="text-[11px] text-[#cbbba0] leading-snug">
              Vale come ultimo posto per l’ELO
            </span>
          </button>

          <button
            type="button"
            data-testid="abandon-verdict-ignore"
            onClick={() => onSelectVerdict('ignore')}
            className="flex flex-col items-center justify-center gap-1.5 rounded-xl bg-[#1e1710] border border-[#d4a74a]/50 px-3.5 py-3 text-center hover:bg-[#2a2016] transition-colors cursor-pointer"
          >
            <ShieldOff className="w-5 h-5 text-[#f5d078]" />
            <span className="font-semibold text-sm text-[#fdf8ec]">Non conta</span>
            <span className="text-[11px] text-[#cbbba0] leading-snug">
              Escluso dalla classifica di questa partita
            </span>
          </button>
        </div>
      </div>
    </div>
  );
};
