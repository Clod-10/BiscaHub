import React from 'react';
import { PokemonWatermark } from './PokemonWatermark';
import { getResolvedThemeAssetUrl, type TableThemeId } from '../utils/tableThemes';

interface TableFeltBackgroundProps {
  themeId: TableThemeId;
  feltBackground: string;
  backgroundImage?: string;
}

export const TableFeltBackground: React.FC<TableFeltBackgroundProps> = React.memo(
  ({ themeId, feltBackground, backgroundImage }) => {
    return (
      <div
        data-testid="table-felt-background"
        data-theme-id={themeId}
        aria-hidden="true"
        className="pointer-events-none select-none absolute inset-0 rounded-[16px] sm:rounded-[26px] overflow-hidden flex items-center justify-center z-0"
        style={{
          background: feltBackground,
          contain: 'strict',
          transform: 'translateZ(0)',
        }}
      >
        {backgroundImage ? (
          <>
            <img
              src={getResolvedThemeAssetUrl(backgroundImage)}
              alt=""
              decoding="async"
              loading="eager"
              draggable={false}
              referrerPolicy="no-referrer"
              className="w-full h-full object-cover object-center brightness-[0.94] contrast-[1.03]"
            />
            <div
              className="absolute inset-0"
              style={{
                background:
                  'radial-gradient(circle at 50% 50%, rgba(12, 8, 5, 0.22) 0%, rgba(12, 8, 5, 0.08) 48%, rgba(10, 7, 4, 0.36) 100%)',
              }}
            />
          </>
        ) : (
          <PokemonWatermark
            themeId={themeId}
            className="w-[300px] h-[300px] sm:w-[440px] sm:h-[440px] translate-y-6 sm:translate-y-8"
          />
        )}
        {/* Ultra-subtle felt weave texture + soft lantern rim vignette (preserves every table theme) */}
        <div
          aria-hidden="true"
          className="absolute inset-0 pointer-events-none felt-micro-weave"
        />
        <div
          aria-hidden="true"
          className="absolute inset-0 pointer-events-none"
          style={{
            boxShadow:
              'inset 0 0 42px rgba(0, 0, 0, 0.32), inset 0 1px 0 rgba(245, 208, 120, 0.14)',
          }}
        />
      </div>
    );
  }
);

TableFeltBackground.displayName = 'TableFeltBackground';
