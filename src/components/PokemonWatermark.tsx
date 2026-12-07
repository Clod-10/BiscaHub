import React, { useEffect, useState } from 'react';
import {
  getResolvedThemeAssetUrl,
  POKEMON_WATERMARK_IMAGES,
  type TableThemeId,
} from '../utils/tableThemes';

interface PokemonWatermarkProps {
  themeId: TableThemeId;
  className?: string;
}

export const WATERMARK_STYLES: Partial<
  Record<
    TableThemeId,
    {
      shadowColor: string;
      opacity: number;
    }
  >
> = {
  emerald: {
    shadowColor: '#021209',
    opacity: 0.56,
  },
  abyss: {
    shadowColor: '#010a16',
    opacity: 0.58,
  },
  mahogany: {
    shadowColor: '#160205',
    opacity: 0.58,
  },
  togepi: {
    shadowColor: '#291a04',
    opacity: 0.28,
  },
  jigglypuff: {
    shadowColor: '#260615',
    opacity: 0.28,
  },
};

const bakedWatermarkCache = new Map<string, string>();
const pendingBakes = new Map<string, Promise<string | null>>();

export function getCachedBakedWatermark(src: string, shadowColor: string): string | null {
  return bakedWatermarkCache.get(`${src}|${shadowColor}`) ?? null;
}

export function bakeTintedWatermark(src: string, shadowColor: string): Promise<string | null> {
  if (typeof window === 'undefined' || typeof document === 'undefined' || typeof Image === 'undefined') {
    return Promise.resolve(null);
  }
  const key = `${src}|${shadowColor}`;
  const cached = bakedWatermarkCache.get(key);
  if (cached) {
    return Promise.resolve(cached);
  }
  const inflight = pendingBakes.get(key);
  if (inflight) {
    return inflight;
  }

  const task = new Promise<string | null>((resolve) => {
    const img = new Image();
    img.decoding = 'async';

    const rasterize = () => {
      try {
        const natW = img.naturalWidth || 440;
        const natH = img.naturalHeight || 440;
        const scale = Math.min(1, 440 / Math.max(natW, natH));
        const w = Math.max(1, Math.round(natW * scale));
        const h = Math.max(1, Math.round(natH * scale));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(null);
          return;
        }
        ctx.clearRect(0, 0, w, h);
        ctx.drawImage(img, 0, 0, w, h);
        ctx.globalCompositeOperation = 'source-in';
        ctx.fillStyle = shadowColor;
        ctx.fillRect(0, 0, w, h);
        const dataUrl = canvas.toDataURL('image/png');
        bakedWatermarkCache.set(key, dataUrl);
        resolve(dataUrl);
      } catch {
        resolve(null);
      }
    };

    img.onload = () => {
      if (typeof img.decode === 'function') {
        img.decode().then(rasterize, rasterize);
      } else {
        rasterize();
      }
    };
    img.onerror = () => resolve(null);
    img.src = src;
  }).finally(() => {
    pendingBakes.delete(key);
  });

  pendingBakes.set(key, task);
  return task;
}

export function prebakePokemonWatermarks(): void {
  (Object.keys(POKEMON_WATERMARK_IMAGES) as TableThemeId[]).forEach((themeId, idx) => {
    const rawSrc = POKEMON_WATERMARK_IMAGES[themeId];
    const cfg = WATERMARK_STYLES[themeId];
    if (!rawSrc || !cfg) return;
    window.setTimeout(() => {
      void bakeTintedWatermark(getResolvedThemeAssetUrl(rawSrc), cfg.shadowColor);
    }, 220 + idx * 120);
  });
}

export const PokemonWatermark: React.FC<PokemonWatermarkProps> = React.memo(
  ({ themeId, className = '' }) => {
    const cfg = WATERMARK_STYLES[themeId];
    const rawSrc = POKEMON_WATERMARK_IMAGES[themeId];
    const src = rawSrc ? getResolvedThemeAssetUrl(rawSrc) : '';
    const [bakedSrc, setBakedSrc] = useState<string | null>(() =>
      cfg && src ? getCachedBakedWatermark(src, cfg.shadowColor) : null
    );

    useEffect(() => {
      if (!cfg || !src) {
        setBakedSrc(null);
        return;
      }
      const existing = getCachedBakedWatermark(src, cfg.shadowColor);
      if (existing) {
        setBakedSrc(existing);
        return;
      }
      let cancelled = false;
      void bakeTintedWatermark(src, cfg.shadowColor).then((result) => {
        if (!cancelled && result) {
          setBakedSrc(result);
        }
      });
      return () => {
        cancelled = true;
      };
    }, [src, cfg]);

    if (!cfg || !src) return null;

    return (
      <div
        className={`pointer-events-none select-none ${className}`}
        aria-hidden="true"
      >
        {bakedSrc && (
          <img
            src={bakedSrc}
            alt=""
            decoding="async"
            draggable={false}
            className="w-full h-full object-contain"
            style={{ opacity: cfg.opacity }}
          />
        )}
      </div>
    );
  }
);

PokemonWatermark.displayName = 'PokemonWatermark';
