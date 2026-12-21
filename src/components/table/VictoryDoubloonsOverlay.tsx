import React, { useEffect, useRef, useState } from 'react';
import { soundFx } from '../../utils/sound';

export interface VictoryDoubloonsOverlayProps {
  active: boolean;
  matchKey: string;
}

const DOUBLOONS = [
  { left: '4%', size: 15, delay: '0ms', dur: '1.55s', drift: '-14px', rot: '520deg' },
  { left: '9%', size: 12, delay: '180ms', dur: '1.72s', drift: '18px', rot: '-460deg' },
  { left: '14%', size: 18, delay: '70ms', dur: '1.48s', drift: '-10px', rot: '640deg' },
  { left: '19%', size: 13, delay: '260ms', dur: '1.68s', drift: '22px', rot: '420deg' },
  { left: '24%', size: 16, delay: '120ms', dur: '1.58s', drift: '-16px', rot: '-580deg' },
  { left: '29%', size: 11, delay: '320ms', dur: '1.45s', drift: '12px', rot: '510deg' },
  { left: '34%', size: 17, delay: '40ms', dur: '1.80s', drift: '-20px', rot: '690deg' },
  { left: '39%', size: 14, delay: '210ms', dur: '1.52s', drift: '16px', rot: '-490deg' },
  { left: '44%', size: 19, delay: '150ms', dur: '1.66s', drift: '-8px', rot: '560deg' },
  { left: '49%', size: 13, delay: '350ms', dur: '1.50s', drift: '14px', rot: '-620deg' },
  { left: '54%', size: 16, delay: '20ms', dur: '1.75s', drift: '-18px', rot: '480deg' },
  { left: '59%', size: 12, delay: '290ms', dur: '1.42s', drift: '20px', rot: '540deg' },
  { left: '64%', size: 18, delay: '95ms', dur: '1.64s', drift: '-12px', rot: '-530deg' },
  { left: '69%', size: 14, delay: '240ms', dur: '1.78s', drift: '15px', rot: '610deg' },
  { left: '74%', size: 15, delay: '55ms', dur: '1.46s', drift: '-22px', rot: '-440deg' },
  { left: '79%', size: 11, delay: '310ms', dur: '1.60s', drift: '10px', rot: '590deg' },
  { left: '84%', size: 17, delay: '140ms', dur: '1.70s', drift: '-15px', rot: '460deg' },
  { left: '89%', size: 13, delay: '275ms', dur: '1.49s', drift: '19px', rot: '-650deg' },
  { left: '93%', size: 16, delay: '105ms', dur: '1.62s', drift: '-13px', rot: '520deg' },
  { left: '96%', size: 12, delay: '360ms', dur: '1.44s', drift: '-18px', rot: '-480deg' },
  { left: '41%', size: 12, delay: '410ms', dur: '1.56s', drift: '-24px', rot: '570deg' },
  { left: '67%', size: 15, delay: '390ms', dur: '1.54s', drift: '24px', rot: '-510deg' },
] as const;

export const VictoryDoubloonsOverlay: React.FC<VictoryDoubloonsOverlayProps> = ({
  active,
  matchKey,
}) => {
  const playedKeyRef = useRef<string | null>(null);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    if (!active) {
      setVisible(false);
      return;
    }
    if (playedKeyRef.current === matchKey) {
      return;
    }
    playedKeyRef.current = matchKey;
    setVisible(true);
    soundFx.playVictoryDoubloons();
    const timer = window.setTimeout(() => {
      setVisible(false);
    }, 2350);
    return () => window.clearTimeout(timer);
  }, [active, matchKey]);

  if (!visible) return null;

  return (
    <div
      aria-hidden="true"
      data-testid="victory-doubloons-overlay"
      className="fixed inset-0 z-[55] pointer-events-none overflow-hidden"
    >
      {DOUBLOONS.map((coin, idx) => (
        <span
          key={`${matchKey}-${idx}`}
          className="absolute -top-6 rounded-full animate-victory-doubloon flex items-center justify-center"
          style={
            {
              left: coin.left,
              width: `${coin.size}px`,
              height: `${coin.size}px`,
              background:
                'radial-gradient(circle at 35% 32%, #fff6c8 0%, #f5d078 36%, #c98f22 76%, #7d520b 100%)',
              border: '1px solid rgba(255,246,200,0.75)',
              boxShadow:
                '0 0 10px rgba(245,208,120,0.55), inset 0 1px 1px rgba(255,255,255,0.65)',
              animationDelay: coin.delay,
              '--doubloon-dur': coin.dur,
              '--doubloon-drift': coin.drift,
              '--doubloon-rot': coin.rot,
            } as React.CSSProperties
          }
        >
          <span
            className="rounded-full border border-[#7d520b]/50"
            style={{ width: `${Math.max(5, Math.round(coin.size * 0.56))}px`, height: `${Math.max(5, Math.round(coin.size * 0.56))}px` }}
          />
        </span>
      ))}
    </div>
  );
};
