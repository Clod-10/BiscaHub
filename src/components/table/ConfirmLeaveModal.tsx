import React, { useEffect } from 'react';
import { AlertTriangle } from 'lucide-react';

export interface ConfirmLeaveModalProps {
  isOpen: boolean;
  isOnline: boolean;
  isHost: boolean;
  mode?: 'match' | 'lobby';
  soloAbandonPenaltyWarning?: boolean;
  soloAbandonEloLoss?: number | null;
  soloAbandonReason?: string | null;
  onCancel: () => void;
  onConfirm: () => void;
}

export const ConfirmLeaveModal: React.FC<ConfirmLeaveModalProps> = ({
  isOpen,
  isOnline,
  isHost,
  mode = 'match',
  soloAbandonPenaltyWarning = false,
  soloAbandonEloLoss = null,
  soloAbandonReason = null,
  onCancel,
  onConfirm,
}) => {
  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onCancel();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onCancel]);

  if (!isOpen) return null;

  const isLobby = mode === 'lobby';
  const title = isLobby ? 'Uscire dalla lobby?' : 'Abbandonare la partita?';
  const description = isLobby
    ? isOnline
      ? isHost
        ? 'Sei il capitano della lobby: uscendo lascerai la stanza e, se ci sono altri pirati, il comando passerà a un altro giocatore.'
        : 'Se esci ora lascerai la lobby online. Potrai rientrare finché la stanza resta aperta.'
      : 'Stai preparando una partita locale contro i bot: uscendo tornerai alla schermata iniziale.'
    : isOnline
      ? isHost
        ? 'Sei il capitano della stanza: uscendo riporterai la ciurma in lobby e la partita in corso verrà chiusa.'
        : 'La partita online è ancora in corso: se esci ora lascerai il tavolo.'
      : 'La partita contro i bot è ancora in corso: uscendo perderai i progressi di questa mano.';
  const stayLabel = isLobby ? 'Resta in lobby' : 'Resta al tavolo';
  const hasExactLoss =
    typeof soloAbandonEloLoss === 'number' &&
    Number.isFinite(soloAbandonEloLoss) &&
    soloAbandonEloLoss > 0;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 animate-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="leave-confirm-title"
      data-testid={isLobby ? 'confirm-leave-lobby-modal' : 'confirm-leave-match-modal'}
      onClick={onCancel}
    >
      <div
        className="w-full max-w-sm rounded-xl bg-[#19120d] border border-[#d4a74a]/45 p-5 text-center space-y-4 shadow-2xl animate-modal-panel"
        onClick={(e) => e.stopPropagation()}
      >
        <h3 id="leave-confirm-title" className="font-display text-xl font-bold text-[#fdf8ec]">
          {title}
        </h3>
        <p className="text-xs sm:text-sm text-[#cbbba0] leading-relaxed">{description}</p>
        {!isLobby && soloAbandonPenaltyWarning && (
          <div
            className="rounded-lg border border-red-500/45 bg-red-500/12 px-3 py-2.5 text-left text-[11px] sm:text-xs text-red-100 leading-relaxed flex items-start gap-2.5"
            data-testid="solo-abandon-penalty-warning"
          >
            <AlertTriangle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" aria-hidden="true" />
            <div className="space-y-0.5">
              <p className="font-semibold text-red-300">Penalità</p>
              <p className="text-red-100/95">
                {soloAbandonReason
                  ? `Stai perdendo questa partita classificata. ${soloAbandonReason}`
                  : 'Stai perdendo questa partita classificata contro i bot.'}{' '}
                {hasExactLoss ? (
                  <>
                    Se esci ora perderai{' '}
                    <span className="font-semibold text-red-200">
                      {Math.round(soloAbandonEloLoss!)} ELO
                    </span>{' '}
                    (metà della perdita da ultimo posto).
                  </>
                ) : (
                  'Se esci ora perderai metà dell’ELO previsto per l’ultimo posto.'
                )}
              </p>
            </div>
          </div>
        )}
        <div className="grid grid-cols-2 gap-2.5 pt-1">
          <button
            type="button"
            onClick={onCancel}
            className="py-2.5 px-3 rounded-lg border border-white/15 text-xs sm:text-sm font-medium text-[#e6dac3] hover:bg-white/10 cursor-pointer"
          >
            {stayLabel}
          </button>
          <button
            type="button"
            onClick={onConfirm}
            className="py-2.5 px-3 rounded-lg bg-[#b91c1c] text-white text-xs sm:text-sm font-semibold hover:bg-[#dc2626] cursor-pointer"
          >
            Esci davvero
          </button>
        </div>
      </div>
    </div>
  );
};
