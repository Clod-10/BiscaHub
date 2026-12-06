import React, { useId } from 'react';
import type { Suit } from '../data/deck';
import {
  BLACK_PEARL_CUTOUT_RECTS,
  BLACK_PEARL_FILLED_PATHS,
  BLACK_PEARL_RIGGING_PATHS,
} from '../data/blackPearlWatermark';

interface SuitEmblemProps {
  suit: Suit;
  className?: string;
}

export const SuitEmblem: React.FC<SuitEmblemProps> = ({ suit, className = 'w-6 h-6' }) => {
  const uid = useId();
  const goldCoinId = `goldCoinGrad-${uid}`;
  const chaliceRedId = `chaliceRed-${uid}`;
  const chaliceGoldId = `chaliceGold-${uid}`;
  const bladeSteelId = `bladeSteel-${uid}`;
  const hiltGoldId = `hiltGold-${uid}`;
  const clubWoodId = `clubWood-${uid}`;

  switch (suit) {
    case 'denari':
      return (
        <svg viewBox="0 0 64 64" className={className} aria-hidden="true">
          <defs>
            <radialGradient id={goldCoinId} cx="35%" cy="30%" r="70%">
              <stop offset="0%" stopColor="#fde68a" />
              <stop offset="48%" stopColor="#d99b26" />
              <stop offset="100%" stopColor="#7c4e09" />
            </radialGradient>
          </defs>
          <circle cx="32" cy="32" r="28" fill={`url(#${goldCoinId})`} stroke="#4a2e04" strokeWidth="2.5" />
          <circle cx="32" cy="32" r="23" fill="none" stroke="#fef3c7" strokeWidth="1.2" strokeDasharray="2.5 2.5" opacity="0.85" />
          <circle cx="32" cy="32" r="19" fill="#8b5a0b" fillOpacity="0.35" stroke="#4a2e04" strokeWidth="1.2" />
          {/* Skull motif inside doubloon */}
          <path
            d="M32 18c-6.2 0-10.5 4.3-10.5 10 0 3.3 1.5 6 3.8 7.8v4.2c0 1.1.9 2 2 2h9.4c1.1 0 2-.9 2-2v-4.2c2.3-1.8 3.8-4.5 3.8-7.8 0-5.7-4.3-10-10.5-10z"
            fill="#fef3c7"
            stroke="#4a2e04"
            strokeWidth="1.6"
          />
          <circle cx="28" cy="27.5" r="2.3" fill="#3b2304" />
          <circle cx="36" cy="27.5" r="2.3" fill="#3b2304" />
          <path d="M31 32.5l1-2 1 2z" fill="#3b2304" />
          <path d="M28.5 38v3M32 38v3M35.5 38v3" stroke="#4a2e04" strokeWidth="1.4" strokeLinecap="round" />
        </svg>
      );

    case 'coppe':
      return (
        <svg viewBox="0 0 64 64" className={className} aria-hidden="true">
          <defs>
            <linearGradient id={chaliceRedId} x1="0%" y1="0%" x2="100%" y2="0%">
              <stop offset="0%" stopColor="#7f1d1d" />
              <stop offset="35%" stopColor="#dc2626" />
              <stop offset="70%" stopColor="#b91c1c" />
              <stop offset="100%" stopColor="#450a0a" />
            </linearGradient>
            <linearGradient id={chaliceGoldId} x1="0%" y1="0%" x2="100%" y2="100%">
              <stop offset="0%" stopColor="#fef08a" />
              <stop offset="50%" stopColor="#d4a024" />
              <stop offset="100%" stopColor="#784b06" />
            </linearGradient>
          </defs>
          {/* Chalice bowl */}
          <path
            d="M15 13h34c0 14-5 24-17 26C20 37 15 27 15 13z"
            fill={`url(#${chaliceRedId})`}
            stroke="#3d140c"
            strokeWidth="2.2"
          />
          {/* Gold rim */}
          <rect x="13" y="10" width="38" height="5" rx="2.5" fill={`url(#${chaliceGoldId})`} stroke="#3d140c" strokeWidth="1.8" />
          {/* Ornate gold band & highlight */}
          <path d="M19 21c6 2.5 20 2.5 26 0" stroke="#fde047" strokeWidth="1.8" fill="none" opacity="0.85" />
          <ellipse cx="24" cy="24" rx="2.2" ry="5" fill="#fca5a5" opacity="0.45" />
          {/* Stem & base */}
          <rect x="29" y="38" width="6" height="10" fill={`url(#${chaliceGoldId})`} stroke="#3d140c" strokeWidth="1.6" />
          <ellipse cx="32" cy="43" rx="5.5" ry="2.6" fill={`url(#${chaliceGoldId})`} stroke="#3d140c" strokeWidth="1.5" />
          <path
            d="M19 53c3-4 8-5 13-5s10 1 13 5H19z"
            fill={`url(#${chaliceGoldId})`}
            stroke="#3d140c"
            strokeWidth="2"
          />
        </svg>
      );

    case 'spade':
      return (
        <svg viewBox="0 0 64 64" className={className} aria-hidden="true">
          <defs>
            <linearGradient id={bladeSteelId} x1="0%" y1="0%" x2="100%" y2="100%">
              <stop offset="0%" stopColor="#f1f5f9" />
              <stop offset="45%" stopColor="#94a3b8" />
              <stop offset="100%" stopColor="#334155" />
            </linearGradient>
            <linearGradient id={hiltGoldId} x1="0%" y1="0%" x2="100%" y2="100%">
              <stop offset="0%" stopColor="#fef08a" />
              <stop offset="100%" stopColor="#92400e" />
            </linearGradient>
          </defs>
          {/* Steel pirate cutlass blade */}
          <path
            d="M32 6l4.5 9-1.5 27h-6L27.5 15 32 6z"
            fill={`url(#${bladeSteelId})`}
            stroke="#1e293b"
            strokeWidth="2"
            strokeLinejoin="round"
          />
          <line x1="32" y1="10" x2="32" y2="40" stroke="#ffffff" strokeWidth="1.2" opacity="0.7" />
          {/* Crossguard */}
          <path
            d="M20 42c4-2.5 20-2.5 24 0l-1.5 3.5c-4.5-1.5-16.5-1.5-21 0L20 42z"
            fill={`url(#${hiltGoldId})`}
            stroke="#3d2204"
            strokeWidth="1.8"
          />
          {/* Grip & pommel */}
          <rect x="29.5" y="45" width="5" height="9" rx="1.2" fill="#451a03" stroke="#1c0d02" strokeWidth="1.4" />
          <circle cx="32" cy="56.5" r="3.5" fill={`url(#${hiltGoldId})`} stroke="#3d2204" strokeWidth="1.6" />
        </svg>
      );

    case 'bastoni':
      return (
        <svg viewBox="0 0 64 64" className={className} aria-hidden="true">
          <defs>
            <linearGradient id={clubWoodId} x1="0%" y1="0%" x2="100%" y2="0%">
              <stop offset="0%" stopColor="#14532d" />
              <stop offset="35%" stopColor="#15803d" />
              <stop offset="70%" stopColor="#166534" />
              <stop offset="100%" stopColor="#052e16" />
            </linearGradient>
          </defs>
          {/* Carved pirate club / bludgeon */}
          <path
            d="M26 10c0-3 12-3 12 0l-2 29c0 3-1 14-1 16 0 2-6 2-6 0 0-2-1-13-1-16L26 10z"
            fill={`url(#${clubWoodId})`}
            stroke="#1a2e05"
            strokeWidth="2.2"
          />
          {/* Crimson & gold decorative bands matching 1.png */}
          <path d="M26.5 18h11l-.5 7h-10z" fill="#b91c1c" stroke="#450a0a" strokeWidth="1.3" />
          <path d="M27.3 33h9.4l-.4 5.5h-8.6z" fill="#d97706" stroke="#451a03" strokeWidth="1.3" />
          <circle cx="32" cy="21.5" r="2" fill="#fde047" />
          <ellipse cx="32" cy="10" rx="4.5" ry="2.2" fill="#22c55e" opacity="0.4" />
        </svg>
      );
  }
};

export const ShipWatermark: React.FC<{ className?: string }> = ({ className = '' }) => {
  const uid = useId();
  const filterId = `blackPearlMist-${uid}`;

  return (
    <svg viewBox="0 0 120 120" className={className} aria-hidden="true">
      <defs>
        <filter id={filterId} x="-15%" y="-15%" width="130%" height="130%">
          <feGaussianBlur stdDeviation="1.45" />
        </filter>
      </defs>
      <g opacity="0.14" filter={`url(#${filterId})`}>
        {BLACK_PEARL_FILLED_PATHS.map((d, idx) => (
          <path key={`f-${idx}`} d={d} fill="#2b1e12" />
        ))}
        {BLACK_PEARL_CUTOUT_RECTS.map((r, idx) => (
          <rect key={`c-${idx}`} x={r.x} y={r.y} width={r.w} height={r.h} fill="#efe2c4" opacity="0.8" />
        ))}
        {BLACK_PEARL_RIGGING_PATHS.map((d, idx) => (
          <path
            key={`r-${idx}`}
            d={d}
            fill="none"
            stroke="#2b1e12"
            strokeWidth={idx >= BLACK_PEARL_RIGGING_PATHS.length - 2 ? '0.9' : '1.15'}
            strokeLinecap="round"
          />
        ))}
      </g>
    </svg>
  );
};
