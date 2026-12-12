import React from 'react';
import {
  ALL_GAME_TYPES,
  GAME_CATALOG,
  getGameSeatEligibility,
  isPlayableGameType,
  PLAYABLE_GAME_TYPES,
  shouldShowGameSelector,
  type GameType,
} from '../games/gameTypes';

export interface LobbyGameSelectorProps {
  selectedGame: GameType;
  playerCount: number;
  canEdit: boolean;
  onSelectGame: (next: GameType) => void;
  /** Override for tests/previews; defaults to PLAYABLE_GAME_TYPES (only Bisca in Phase 1). */
  playableGames?: readonly GameType[];
}

/**
 * 3-tab game selector for the lobby (Bisca / Tressette / Briscola a 5).
 * Stays completely hidden while only one game is playable (Phase 1), so the
 * existing Bisca lobby remains visually identical.
 */
export const LobbyGameSelector: React.FC<LobbyGameSelectorProps> = ({
  selectedGame,
  playerCount,
  canEdit,
  onSelectGame,
  playableGames = PLAYABLE_GAME_TYPES,
}) => {
  if (!shouldShowGameSelector(playableGames)) {
    return null;
  }

  const disabledNotices: string[] = [];

  return (
    <div
      data-testid="lobby-game-selector"
      className="rounded-xl bg-[#18110c] border border-[#d4a74a]/25 p-3.5 sm:p-4 space-y-2.5"
    >
      <div className="flex items-center justify-between gap-2 text-xs">
        <span className="font-semibold text-[#fdf8ec]">Gioco</span>
        <span className="text-[11px] text-[#9e8d73]">
          {canEdit ? 'Scegli il gioco del tavolo' : 'Scelto dal capitano'}
        </span>
      </div>

      <div role="tablist" aria-label="Seleziona gioco" className="grid grid-cols-3 gap-2">
        {ALL_GAME_TYPES.map((id) => {
          const entry = GAME_CATALOG[id];
          const playable = isPlayableGameType(id, playableGames);
          const eligibility = getGameSeatEligibility(id, playerCount);
          const isSelected = selectedGame === id;
          const isDisabled = !canEdit || !playable || !eligibility.eligible;
          const disabledReason = !playable
            ? `${entry.label}: in arrivo`
            : !eligibility.eligible
              ? eligibility.reason
              : undefined;

          if (disabledReason && playable) {
            disabledNotices.push(disabledReason);
          }

          return (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={isSelected}
              data-testid={`lobby-game-tab-${id}`}
              disabled={isDisabled}
              title={disabledReason ?? entry.fullTitle}
              onClick={() => {
                if (!isDisabled && !isSelected) {
                  onSelectGame(id);
                }
              }}
              className={`py-2 px-1.5 rounded-lg text-[11px] sm:text-xs font-semibold transition-colors whitespace-nowrap truncate ${
                isSelected
                  ? 'bg-[#d4a74a] text-[#140e09]'
                  : !playable || !eligibility.eligible
                    ? 'bg-[#110c09]/50 border border-white/5 text-[#5e5240] cursor-not-allowed'
                    : 'bg-[#110c09] border border-white/10 text-[#d6cbb8] hover:border-white/25'
              } ${!canEdit && playable && eligibility.eligible ? 'opacity-75 cursor-default' : !isDisabled ? 'cursor-pointer' : ''}`}
            >
              {entry.label}
            </button>
          );
        })}
      </div>

      {disabledNotices.length > 0 && (
        <div className="space-y-0.5">
          {disabledNotices.map((notice) => (
            <p key={notice} className="text-[11px] text-[#e7c97f]">
              {notice}
            </p>
          ))}
        </div>
      )}
    </div>
  );
};
