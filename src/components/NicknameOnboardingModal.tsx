import React, { useState } from 'react';
import { LogOut, Sparkles } from 'lucide-react';
import {
  NICKNAME_CHANGE_COOLDOWN_DAYS,
  NICKNAME_MAX_LENGTH,
  NICKNAME_MIN_LENGTH,
  validateNickname,
} from '../services/accountProtocol';
import { VerifiedAccountBadge } from './VerifiedAccountBadge';

export interface NicknameOnboardingModalProps {
  isOpen: boolean;
  busy: boolean;
  onSubmitNickname: (
    nickname: string
  ) => Promise<{ ok: true } | { ok: false; message: string }>;
  onLogout: () => Promise<void>;
}

/**
 * Mandatory first-login onboarding modal:
 * non-closable until the user chooses a valid unique BiscaHub nickname (or logs out).
 */
export const NicknameOnboardingModal: React.FC<NicknameOnboardingModalProps> = ({
  isOpen,
  busy,
  onSubmitNickname,
  onLogout,
}) => {
  const [nickname, setNickname] = useState('');
  const [error, setError] = useState<string | null>(null);

  if (!isOpen) return null;

  const trimmedValidation = nickname.trim().length > 0 ? validateNickname(nickname) : null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const check = validateNickname(nickname);
    if (!check.ok) {
      setError(check.message);
      return;
    }
    setError(null);
    const res = await onSubmitNickname(check.nickname);
    if (!res.ok) {
      setError(res.message);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/80 p-4 animate-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="nickname-onboarding-title"
      data-testid="nickname-onboarding-modal"
    >
      <div className="w-full max-w-md rounded-xl bg-[#19120d] border border-[#d4a74a]/55 shadow-2xl p-5 sm:p-6 text-[#f5ecd8] space-y-4 animate-modal-panel">
        <div className="flex items-start gap-3">
          <div className="w-10 h-10 rounded-xl bg-[#271b10] border border-[#d4a74a]/45 flex items-center justify-center shrink-0">
            <Sparkles className="w-5 h-5 text-[#f5d078]" />
          </div>
          <div>
            <h2
              id="nickname-onboarding-title"
              className="font-display text-xl font-bold text-[#fdf8ec] flex items-center gap-1.5"
            >
              Scegli il tuo Nickname
              <VerifiedAccountBadge />
            </h2>
            <p className="text-xs text-[#cbbba0] mt-1 leading-relaxed">
              Sarà il tuo nome unico su BiscaHub, visibile al tavolo, in chat e in classifica. Nessun anonimo potrà usarlo al posto tuo.
            </p>
          </div>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-3.5">
          <div>
            <label
              htmlFor="onboarding-nickname-input"
              className="block text-xs font-medium text-[#cbbba0] mb-1.5"
            >
              Nickname pirata ({NICKNAME_MIN_LENGTH}–{NICKNAME_MAX_LENGTH} caratteri)
            </label>
            <input
              id="onboarding-nickname-input"
              type="text"
              autoFocus
              value={nickname}
              disabled={busy}
              maxLength={NICKNAME_MAX_LENGTH}
              onChange={(e) => {
                setNickname(e.target.value);
                if (error) setError(null);
              }}
              placeholder="Es. CapitanJack"
              className="w-full rounded-lg bg-[#100b08] border border-white/15 px-3.5 py-2.5 text-base sm:text-sm text-[#fdf8ec] placeholder:text-[#7c6d56] focus:outline-none focus:border-[#d4a74a]"
            />
            <p className="text-[11px] text-[#9e8d73] mt-1.5">
              Potrai cambiarlo liberamente una prima volta, e poi una volta ogni {NICKNAME_CHANGE_COOLDOWN_DAYS} giorni.
            </p>
          </div>

          {error && (
            <div
              role="alert"
              className="rounded-lg bg-[#2a1212] border border-[#f87171]/40 px-3 py-2 text-xs text-[#fca5a5]"
            >
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={busy || !trimmedValidation?.ok}
            className="w-full py-2.5 px-4 rounded-lg bg-[#d4a74a] text-[#140e09] font-semibold text-sm hover:bg-[#e5b95f] disabled:opacity-45 transition-colors cursor-pointer"
          >
            {busy ? 'Salvataggio...' : 'Conferma Nickname'}
          </button>
        </form>

        <div className="pt-2 border-t border-white/10 flex justify-center">
          <button
            type="button"
            disabled={busy}
            onClick={() => void onLogout()}
            className="inline-flex items-center gap-1.5 text-xs text-[#a6957a] hover:text-[#fdf8ec] transition-colors cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" />
            Esci e continua come ospite anonimo
          </button>
        </div>
      </div>
    </div>
  );
};
