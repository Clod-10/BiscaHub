import React, { useId } from 'react';
import type { MaestroMoveGrade } from '../games/maestroAnalysis';

export type MoveGradeBadgeSize = 'xs' | 'sm' | 'md' | 'lg';

export const MOVE_GRADE_LABEL: Readonly<Record<MaestroMoveGrade, string>> = {
  best: 'Perfetta',
  excellent: 'Ottima',
  good: 'Buona',
  inaccuracy: 'Imprecisione',
  mistake: 'Errore',
  blunder: 'Errore grave',
};

const SIZE_CLASSES: Readonly<Record<MoveGradeBadgeSize, string>> = {
  xs: 'w-5 h-5',
  sm: 'w-6 h-6',
  md: 'w-7 h-7',
  lg: 'w-10 h-10',
};

interface GradePalette {
  top: string;
  bottom: string;
  ring: string;
  shadow: string;
  glow: string;
}

const GRADE_PALETTE: Readonly<Record<MaestroMoveGrade, GradePalette>> = {
  best: {
    top: '#34d399',
    bottom: '#047857',
    ring: '#a7f3d0',
    shadow: 'rgba(6, 78, 59, 0.55)',
    glow: 'drop-shadow-[0_2px_8px_rgba(16,185,129,0.5)]',
  },
  excellent: {
    top: '#bef264',
    bottom: '#4d7c0f',
    ring: '#ecfccb',
    shadow: 'rgba(54, 83, 20, 0.55)',
    glow: 'drop-shadow-[0_2px_8px_rgba(132,204,22,0.48)]',
  },
  good: {
    top: '#bef264',
    bottom: '#4d7c0f',
    ring: '#ecfccb',
    shadow: 'rgba(54, 83, 20, 0.55)',
    glow: 'drop-shadow-[0_2px_8px_rgba(132,204,22,0.48)]',
  },
  inaccuracy: {
    top: '#fef08a',
    bottom: '#ca8a04',
    ring: '#fef9c3',
    shadow: 'rgba(113, 63, 18, 0.4)',
    glow: 'drop-shadow-[0_2px_8px_rgba(234,179,8,0.48)]',
  },
  mistake: {
    top: '#fdba74',
    bottom: '#c2410c',
    ring: '#ffedd5',
    shadow: 'rgba(124, 45, 18, 0.55)',
    glow: 'drop-shadow-[0_2px_8px_rgba(249,115,22,0.5)]',
  },
  blunder: {
    top: '#fb7185',
    bottom: '#9f1239',
    ring: '#ffe4e6',
    shadow: 'rgba(136, 19, 55, 0.6)',
    glow: 'drop-shadow-[0_2px_9px_rgba(244,63,94,0.55)]',
  },
};

export interface MoveGradeBadgeProps {
  grade: MaestroMoveGrade;
  size?: MoveGradeBadgeSize;
  glow?: boolean;
  title?: string;
  ariaLabel?: string;
  className?: string;
}

export const MoveGradeBadge: React.FC<MoveGradeBadgeProps> = ({
  grade,
  size = 'sm',
  glow = false,
  title,
  ariaLabel,
  className = '',
}) => {
  const reactId = useId();
  const safeId = reactId.replace(/[^a-zA-Z0-9_-]/g, '');
  const gradId = `mgb-g-${safeId}`;
  const sheenId = `mgb-s-${safeId}`;
  const palette = GRADE_PALETTE[grade];
  const label = ariaLabel ?? title ?? MOVE_GRADE_LABEL[grade];

  return (
    <span
      role="img"
      title={title ?? MOVE_GRADE_LABEL[grade]}
      aria-label={label}
      className={`inline-flex items-center justify-center shrink-0 select-none ${SIZE_CLASSES[size]} ${
        glow ? palette.glow : 'drop-shadow-[0_2px_3px_rgba(0,0,0,0.45)]'
      } ${className}`}
    >
      <svg viewBox="0 0 32 32" className="w-full h-full block" focusable="false">
        <defs>
          <linearGradient id={gradId} x1="0%" y1="0%" x2="0%" y2="100%">
            <stop offset="0%" stopColor={palette.top} />
            <stop offset="100%" stopColor={palette.bottom} />
          </linearGradient>
          <linearGradient id={sheenId} x1="0%" y1="0%" x2="0%" y2="100%">
            <stop offset="0%" stopColor="#ffffff" stopOpacity="0.45" />
            <stop offset="100%" stopColor="#ffffff" stopOpacity="0" />
          </linearGradient>
        </defs>

        {/* Outer bevel & glossy disc */}
        <circle
          cx="16"
          cy="16"
          r="14.5"
          fill={`url(#${gradId})`}
          stroke={palette.ring}
          strokeWidth="1.6"
        />
        <circle
          cx="16"
          cy="16"
          r="12.6"
          fill="none"
          stroke={palette.shadow}
          strokeWidth="0.9"
          opacity="0.55"
        />

        {/* Subtle curved top glass highlight */}
        <ellipse cx="16" cy="9.2" rx="9.2" ry="4.5" fill={`url(#${sheenId})`} />

        {/* Custom vector emblem per classification */}
        {grade === 'best' && (
          <>
            <path
              d="M16 7.3L18.6 12.6L24.4 13.4L20.2 17.5L21.2 23.3L16 20.5L10.8 23.3L11.8 17.5L7.6 13.4L13.4 12.6Z"
              fill={palette.shadow}
              transform="translate(0 1)"
            />
            <path
              d="M16 7.3L18.6 12.6L24.4 13.4L20.2 17.5L21.2 23.3L16 20.5L10.8 23.3L11.8 17.5L7.6 13.4L13.4 12.6Z"
              fill="#ffffff"
              stroke="#ffffff"
              strokeWidth="0.9"
              strokeLinejoin="round"
            />
          </>
        )}

        {grade === 'excellent' && (
          <g>
            {/* Shadow layer */}
            <g fill={palette.shadow} transform="translate(0 1)">
              <rect x="8.2" y="14.4" width="3.9" height="8.6" rx="1.2" />
              <path d="M13.5 14.3L16.3 8.9C16.8 8 18.1 7.9 18.8 8.6C19.4 9.2 19.5 10.1 19.2 11.1L18.4 13.6H22.2C23.5 13.6 24.4 14.7 24.2 16L23.1 21.1C22.9 22.2 21.9 23 20.7 23H14.6C13.9 23 13.4 22.5 13.4 21.8V14.7C13.4 14.6 13.4 14.4 13.5 14.3Z" />
            </g>
            {/* Crisp white thumbs-up */}
            <rect x="8.2" y="14.4" width="3.9" height="8.6" rx="1.2" fill="#ffffff" />
            <path
              d="M13.5 14.3L16.3 8.9C16.8 8 18.1 7.9 18.8 8.6C19.4 9.2 19.5 10.1 19.2 11.1L18.4 13.6H22.2C23.5 13.6 24.4 14.7 24.2 16L23.1 21.1C22.9 22.2 21.9 23 20.7 23H14.6C13.9 23 13.4 22.5 13.4 21.8V14.7C13.4 14.6 13.4 14.4 13.5 14.3Z"
              fill="#ffffff"
            />
          </g>
        )}

        {grade === 'good' && (
          <>
            <path
              d="M9.8 16.5L14.1 20.8L22.5 11.8"
              fill="none"
              stroke={palette.shadow}
              strokeWidth="3.8"
              strokeLinecap="round"
              strokeLinejoin="round"
              transform="translate(0 1)"
            />
            <path
              d="M9.8 16.5L14.1 20.8L22.5 11.8"
              fill="none"
              stroke="#ffffff"
              strokeWidth="3.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </>
        )}

        {grade === 'inaccuracy' && (
          <text
            x="16.2"
            y="21.6"
            textAnchor="middle"
            fill="#1f1404"
            fontFamily="ui-sans-serif, system-ui, -apple-system, sans-serif"
            fontWeight="900"
            fontSize="16"
            letterSpacing="-0.8"
          >
            ?!
          </text>
        )}

        {grade === 'mistake' && (
          <>
            <text
              x="16"
              y="22.8"
              textAnchor="middle"
              fill={palette.shadow}
              fontFamily="ui-sans-serif, system-ui, -apple-system, sans-serif"
              fontWeight="900"
              fontSize="18.5"
              transform="translate(0 1)"
            >
              ?
            </text>
            <text
              x="16"
              y="22.8"
              textAnchor="middle"
              fill="#ffffff"
              fontFamily="ui-sans-serif, system-ui, -apple-system, sans-serif"
              fontWeight="900"
              fontSize="18.5"
            >
              ?
            </text>
          </>
        )}

        {grade === 'blunder' && (
          <>
            <text
              x="16"
              y="21.6"
              textAnchor="middle"
              fill={palette.shadow}
              fontFamily="ui-sans-serif, system-ui, -apple-system, sans-serif"
              fontWeight="900"
              fontSize="15.5"
              letterSpacing="-1.2"
              transform="translate(0 1)"
            >
              ??
            </text>
            <text
              x="16"
              y="21.6"
              textAnchor="middle"
              fill="#ffffff"
              fontFamily="ui-sans-serif, system-ui, -apple-system, sans-serif"
              fontWeight="900"
              fontSize="15.5"
              letterSpacing="-1.2"
            >
              ??
            </text>
          </>
        )}
      </svg>
    </span>
  );
};
