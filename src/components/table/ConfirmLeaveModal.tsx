import React from 'react';

export interface ConfirmLeaveModalProps {
  isOpen: boolean;
  isOnline: boolean;
  isHost: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}

export const ConfirmLeaveModal: React.FC<ConfirmLeaveModalProps> = ({
  isOpen,
  isOnline,
  isHost,
  onCancel,
  onConfirm,
}) => {
  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="leave-confirm-title"
      onClick={onCancel}
    >
      <div
        className="w-full max-w-sm rounded-xl bg-[#19120d] border border-[#d4a74a]/45 p-5 text-center space-y-4 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <h3 id="leave-confirm-title" className="font-display text-xl font-bold text-[#fdf8ec]">
          Abbandonare la partita?
        </h3>
        <p className="text-xs sm:text-sm text-[#cbbba0] leading-relaxed">
          {isOnline
            ? isHost
              ? 'Sei l’host della stanza: uscendo riporterai tutta la ciurma in lobby e la partita in corso verrà chiusa.'
              : 'La partita online è ancora in corso: se esci ora lascerai il tavolo.'
            : 'La partita contro i bot è ancora in corso: uscendo perderai i progressi di questa mano.'}
        </p>
        <div className="grid grid-cols-2 gap-2.5 pt-1">
          <button
            type="button"
            onClick={onCancel}
            className="py-2.5 px-3 rounded-lg border border-white/15 text-xs sm:text-sm font-medium text-[#e6dac3] hover:bg-white/10 cursor-pointer"
          >
            Resta al tavolo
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
