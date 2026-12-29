import React, { useEffect } from 'react';

export interface ConfirmLeaveModalProps {
  isOpen: boolean;
  isOnline: boolean;
  isHost: boolean;
  mode?: 'match' | 'lobby';
  soloAbandonPenaltyWarning?: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}

export const ConfirmLeaveModal: React.FC<ConfirmLeaveModalProps> = ({
  isOpen,
  isOnline,
  isHost,
  mode = 'match',
  soloAbandonPenaltyWarning = false,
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
        ? 'Sei il capitano della stanza: uscendo riporterai tutta la ciurma in lobby e la partita in corso verrà chiusa.'
        : 'La partita online è ancora in corso: se esci ora lascerai il tavolo.'
      : 'La partita contro i bot è ancora in corso: uscendo perderai i progressi di questa mano.';
  const stayLabel = isLobby ? 'Resta in lobby' : 'Resta al tavolo';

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
            className="rounded-lg border border-amber-400/40 bg-amber-500/10 px-3 py-2 text-[11px] sm:text-xs text-amber-200 leading-relaxed"
            data-testid="solo-abandon-penalty-warning"
          >
            <span className="font-semibold text-amber-300">Penalità ELO:</span> stai perdendo
            questa partita classificata contro i bot. Se esci ora perderai metà dell’ELO previsto
            per l’ultimo posto.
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
