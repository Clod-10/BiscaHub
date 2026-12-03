import React from 'react';
import {
  getResolvedThemeAssetUrl,
  POKEMON_WATERMARK_IMAGES,
  type TableThemeId,
} from '../utils/tableThemes';

interface PokemonWatermarkProps {
  themeId: TableThemeId;
  className?: string;
}

const WATERMARK_STYLES: Partial<
  Record<
    TableThemeId,
    {
      shadowColor: string;
      opacity: number;
      rimShadow: string;
    }
  >
> = {
  emerald: {
    shadowColor: '#021209',
    opacity: 0.56,
    rimShadow: 'drop-shadow(0 0 2px rgba(110, 231, 183, 0.34))',
  },
  abyss: {
    shadowColor: '#010a16',
    opacity: 0.58,
    rimShadow: 'drop-shadow(0 0 2px rgba(125, 211, 252, 0.36))',
  },
  mahogany: {
    shadowColor: '#160205',
    opacity: 0.58,
    rimShadow: 'drop-shadow(0 0 2px rgba(253, 164, 175, 0.34))',
  },
  togepi: {
    shadowColor: '#291a04',
    opacity: 0.28,
    rimShadow: 'drop-shadow(0 0 2px rgba(254, 243, 199, 0.18))',
  },
  jigglypuff: {
    shadowColor: '#260615',
    opacity: 0.28,
    rimShadow: 'drop-shadow(0 0 2px rgba(251, 207, 232, 0.2))',
  },
};

export const PokemonWatermark: React.FC<PokemonWatermarkProps> = ({
  themeId,
  className = '',
}) => {
  const cfg = WATERMARK_STYLES[themeId];
  const rawSrc = POKEMON_WATERMARK_IMAGES[themeId];
  if (!cfg || !rawSrc) return null;
  const src = getResolvedThemeAssetUrl(rawSrc);

  return (
    <div
      className={`pointer-events-none select-none transform-gpu ${className}`}
      style={{ filter: cfg.rimShadow }}
      aria-hidden="true"
    >
      <div
        className="w-full h-full blur-[0.7px]"
        style={{
          backgroundColor: cfg.shadowColor,
          opacity: cfg.opacity,
          WebkitMaskImage: `url(${src})`,
          maskImage: `url(${src})`,
          WebkitMaskRepeat: 'no-repeat',
          maskRepeat: 'no-repeat',
          WebkitMaskPosition: 'center',
          maskPosition: 'center',
          WebkitMaskSize: 'contain',
          maskSize: 'contain',
        }}
      />
    </div>
  );
};
