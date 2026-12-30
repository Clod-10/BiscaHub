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
  humanCount?: number;
  botCount?: number;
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
  humanCount,
  botCount,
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

      <div role="tablist" aria-label="Seleziona gioco" className="grid grid-cols-3 gap-1.5 sm:gap-2">
        {ALL_GAME_TYPES.map((id) => {
          const entry = GAME_CATALOG[id];
          const playable = isPlayableGameType(id, playableGames);
          const eligibility = getGameSeatEligibility(id, playerCount);
          const canAutoTrimBots =
            typeof humanCount === 'number' &&
            typeof botCount === 'number' &&
            humanCount === 1 &&
            botCount > 0 &&
            humanCount <= entry.maxPlayers;
          const exceedsMaxSeats = playerCount > entry.maxPlayers && !canAutoTrimBots;
          const isSelected = selectedGame === id;
          const isDisabled = !canEdit || !playable || exceedsMaxSeats;
          const isTressette = id === 'tressette_perdere';
          const displayName = isTressette ? entry.fullTitle : entry.label;
          const disabledReason = !playable
            ? `${displayName}: in arrivo`
            : !eligibility.eligible && !canAutoTrimBots
              ? eligibility.reason
              : undefined;

          if (playable && disabledReason && (exceedsMaxSeats || isSelected)) {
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
              className={`min-w-0 py-2 px-1 sm:px-2 rounded-lg text-[11px] sm:text-xs font-semibold transition-colors flex flex-col sm:flex-row items-center justify-center gap-0.5 sm:gap-1.5 ${
                isSelected
                  ? 'bg-[#d4a74a] text-[#140e09]'
                  : !playable || exceedsMaxSeats
                    ? 'bg-[#110c09]/50 border border-white/5 text-[#5e5240] cursor-not-allowed'
                    : 'bg-[#110c09] border border-white/10 text-[#d6cbb8] hover:border-white/25'
              } ${!canEdit && playable && !exceedsMaxSeats ? 'opacity-75 cursor-default' : !isDisabled ? 'cursor-pointer' : ''}`}
            >
              {isTressette ? (
                <span className="max-w-full text-center leading-tight">
                  Tressette
                  <span className="block sm:inline lg:block xl:inline">
                    <span className="hidden sm:inline lg:hidden xl:inline"> </span>a perdere
                  </span>
                </span>
              ) : (
                <span className="truncate max-w-full">{entry.label}</span>
              )}
              {!playable && (
                <span className="text-[8.5px] sm:text-[9px] uppercase tracking-wider px-1 py-0.2 rounded bg-white/5 text-[#8f7e64] leading-tight shrink-0">
                  Presto
                </span>
              )}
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
