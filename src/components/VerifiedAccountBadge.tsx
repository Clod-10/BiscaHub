import React, { useId } from 'react';
import { getPirateTitleByCode, type PirateTitleCode } from '../games/elo';

export const GoogleGIcon: React.FC<{ className?: string }> = ({ className = 'w-3.5 h-3.5' }) => (
  <svg viewBox="0 0 24 24" className={`${className} shrink-0`} aria-hidden="true">
    <path
      fill="#4285F4"
      d="M23.49 12.27c0-.79-.07-1.54-.2-2.27H12v4.3h6.45a5.52 5.52 0 0 1-2.39 3.62v3h3.87c2.26-2.08 3.56-5.15 3.56-8.65z"
    />
    <path
      fill="#34A853"
      d="M12 24c3.24 0 5.95-1.07 7.93-2.91l-3.87-3c-1.07.72-2.44 1.15-4.06 1.15-3.12 0-5.77-2.11-6.72-4.95H1.28v3.1A12 12 0 0 0 12 24z"
    />
    <path
      fill="#FBBC05"
      d="M5.28 14.29A7.22 7.22 0 0 1 4.9 12c0-.79.14-1.56.38-2.29v-3.1H1.28a12 12 0 0 0 0 10.78l4-3.1z"
    />
    <path
      fill="#EA4335"
      d="M12 4.76c1.76 0 3.34.61 4.59 1.8l3.44-3.44C17.94 1.19 15.24 0 12 0 7.31 0 3.25 2.69 1.28 6.61l4 3.1C6.23 6.87 8.88 4.76 12 4.76z"
    />
  </svg>
);

export interface VerifiedAccountBadgeProps {
  size?: 'xs' | 'sm';
  title?: string;
}

/**
 * Gold verified checkmark shown next to authenticated Google accounts
 * without a permanent Pirate Title in Lobby, Table seats, and LiveChat.
 */
export const VerifiedAccountBadge: React.FC<VerifiedAccountBadgeProps> = ({
  size = 'sm',
  title = 'Account verificato',
}) => {
  const dim = size === 'xs' ? 'w-3 h-3' : 'w-3.5 h-3.5';
  return (
    <span
      data-testid="verified-account-badge"
      title={title}
      aria-label={title}
      className="inline-flex items-center justify-center shrink-0 align-middle"
    >
      <svg viewBox="0 0 20 20" className={dim} fill="none" aria-hidden="true">
        <circle cx="10" cy="10" r="9" fill="#d4a74a" stroke="#fef08a" strokeWidth="1.2" />
        <path
          d="M6.2 10.2L8.7 12.7L13.9 7.5"
          stroke="#140e09"
          strokeWidth="2.1"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </span>
  );
};

export interface CreatorEmblemProps {
  size?: 'xs' | 'sm' | 'md' | 'lg';
  title?: string;
  className?: string;
}

const CREATOR_SIZE_CLASS: Record<NonNullable<CreatorEmblemProps['size']>, string> = {
  xs: 'w-3.5 h-3.5',
  sm: 'w-4 h-4',
  md: 'w-5 h-5',
  lg: 'w-6 h-6',
};

/**
 * Exclusive engraved gold sovereign crest shown for the site Creator
 * (purely cosmetic identity emblem).
 */
export const CreatorEmblem: React.FC<CreatorEmblemProps> = ({
  size = 'sm',
  title = 'Creator di BiscaHub',
  className = '',
}) => {
  const uid = useId();
  const ringGradId = `${uid}-ring`;
  const crownGradId = `${uid}-crown`;
  return (
    <span
      data-testid="creator-emblem"
      title={title}
      aria-label={title}
      className={`inline-flex items-center justify-center shrink-0 align-middle ${className}`}
    >
      <svg
        viewBox="0 0 24 24"
        className={`${CREATOR_SIZE_CLASS[size]} drop-shadow-[0_0_4px_rgba(245,208,120,0.45)]`}
        fill="none"
        aria-hidden="true"
      >
        <defs>
          <linearGradient id={ringGradId} x1="2" y1="2" x2="22" y2="22" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#fef08a" />
            <stop offset="50%" stopColor="#d4a74a" />
            <stop offset="100%" stopColor="#9a6b19" />
          </linearGradient>
          <linearGradient id={crownGradId} x1="6" y1="7" x2="18" y2="17" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#fef9c3" />
            <stop offset="55%" stopColor="#f5c451" />
            <stop offset="100%" stopColor="#c58d24" />
          </linearGradient>
        </defs>
        <circle cx="12" cy="12" r="10.75" fill="#17100a" stroke={`url(#${ringGradId})`} strokeWidth="1.75" />
        <circle cx="12" cy="12" r="8.4" stroke="#f5d078" strokeOpacity="0.32" strokeWidth="0.7" />
        <path
          d="M6.4 15.6L5.5 9.6L9.1 12L12 7.3L14.9 12L18.5 9.6L17.6 15.6H6.4Z"
          fill={`url(#${crownGradId})`}
          stroke="#fef08a"
          strokeWidth="0.65"
          strokeLinejoin="round"
        />
        <rect x="6.5" y="16.4" width="11" height="1.5" rx="0.75" fill={`url(#${ringGradId})`} />
        <circle cx="12" cy="6.4" r="1.05" fill="#fef08a" />
      </svg>
    </span>
  );
};

export interface PirateTitleEmblemProps {
  code: PirateTitleCode;
  size?: 'xs' | 'sm' | 'md' | 'lg';
  title?: string;
  className?: string;
}

const TITLE_EMBLEM_SIZE_CLASS: Record<NonNullable<PirateTitleEmblemProps['size']>, string> = {
  xs: 'w-3.5 h-3.5',
  sm: 'w-4 h-4',
  md: 'w-5 h-5',
  lg: 'w-7 h-7',
};

/**
 * Uniform antique-gold on obsidian permanent Pirate Title medallion (F7, AMM, IMP, GDR).
 * Replaces the yellow verified checkmark in Lobby, Table seats, and LiveChat for zero extra clutter.
 */
export const PirateTitleEmblem: React.FC<PirateTitleEmblemProps> = ({
  code,
  size = 'sm',
  title,
  className = '',
}) => {
  const uid = useId();
  const def = getPirateTitleByCode(code);
  if (!def) return null;
  const resolvedTitle = title ?? `${def.code} · ${def.label} (${def.minElo}+ ELO)`;
  const ringGradId = `${uid}-ring`;
  const metalGradId = `${uid}-metal`;

  return (
    <span
      data-testid={`pirate-title-emblem-${code}`}
      title={resolvedTitle}
      aria-label={resolvedTitle}
      className={`inline-flex items-center justify-center shrink-0 align-middle ${className}`}
    >
      <svg
        viewBox="0 0 24 24"
        className={`${TITLE_EMBLEM_SIZE_CLASS[size]} drop-shadow-[0_0_3px_rgba(212,167,74,0.4)]`}
        fill="none"
        aria-hidden="true"
      >
        <defs>
          <linearGradient id={ringGradId} x1="2" y1="2" x2="22" y2="22" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#f8df95" />
            <stop offset="55%" stopColor="#d4a74a" />
            <stop offset="100%" stopColor="#8f631d" />
          </linearGradient>
          <linearGradient id={metalGradId} x1="6" y1="5" x2="18" y2="19" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#fef3c7" />
            <stop offset="55%" stopColor="#e5be66" />
            <stop offset="100%" stopColor="#b07c24" />
          </linearGradient>
        </defs>
        <circle cx="12" cy="12" r="10.7" fill="#16100a" stroke={`url(#${ringGradId})`} strokeWidth="1.65" />
        <circle cx="12" cy="12" r="8.5" stroke="#d4a74a" strokeOpacity="0.3" strokeWidth="0.65" />

        {code === 'F7' && (
          /* Flotta dei 7: 7-point corsair compass star */
          <path
            d="M12 5.4L13.5 9.1L17.3 7.8L15.1 11.2L18.4 13.4L14.4 14.1L14.9 18L12 15.3L9.1 18L9.6 14.1L5.6 13.4L8.9 11.2L6.7 7.8L10.5 9.1L12 5.4Z"
            fill={`url(#${metalGradId})`}
            stroke="#fef08a"
            strokeWidth="0.55"
            strokeLinejoin="round"
          />
        )}

        {code === 'AMM' && (
          /* Ammiraglio: engraved naval anchor */
          <g stroke={`url(#${metalGradId})`} strokeLinecap="round" strokeLinejoin="round">
            <circle cx="12" cy="7.3" r="1.45" strokeWidth="1.5" />
            <path d="M12 8.8V17.4" strokeWidth="1.8" />
            <path d="M8.8 11.1H15.2" strokeWidth="1.6" />
            <path d="M7.2 14.2C7.8 16.5 9.7 17.7 12 17.7C14.3 17.7 16.2 16.5 16.8 14.2" strokeWidth="1.8" />
            <path d="M6.4 14.5L7.3 13.5L8.3 14.8" strokeWidth="1.3" />
            <path d="M17.6 14.5L16.7 13.5L15.7 14.8" strokeWidth="1.3" />
          </g>
        )}

        {code === 'IMP' && (
          /* Imperatore: imperial sea trident */
          <g stroke={`url(#${metalGradId})`} strokeLinecap="round" strokeLinejoin="round">
            <path d="M12 5.8V18.2" strokeWidth="1.75" />
            <path d="M10.5 7.4L12 5.4L13.5 7.4" strokeWidth="1.45" />
            <path d="M7.6 8.2V11.2C7.6 12.7 9.4 13.7 12 13.7C14.6 13.7 16.4 12.7 16.4 11.2V8.2" strokeWidth="1.65" />
            <path d="M6.6 9.3L7.6 7.8L8.6 9.3" strokeWidth="1.3" />
            <path d="M15.4 9.3L16.4 7.8L17.4 9.3" strokeWidth="1.3" />
            <path d="M10.2 16.2H13.8" strokeWidth="1.4" />
          </g>
        )}

        {code === 'GDR' && (
          /* Re dei Pirati: grand sovereign helm & twin crossed blades */
          <g>
            <path
              d="M7.2 16.8L16.8 7.2M16.8 16.8L7.2 7.2"
              stroke="#d4a74a"
              strokeOpacity="0.65"
              strokeWidth="1.3"
              strokeLinecap="round"
            />
            <path
              d="M6.8 15.1L6 10.1L9.4 12L12 7.6L14.6 12L18 10.1L17.2 15.1H6.8Z"
              fill={`url(#${metalGradId})`}
              stroke="#fef08a"
              strokeWidth="0.65"
              strokeLinejoin="round"
            />
            <rect x="7.1" y="15.9" width="9.8" height="1.5" rx="0.75" fill={`url(#${ringGradId})`} />
            <circle cx="12" cy="6.6" r="1" fill="#fef08a" />
          </g>
        )}
      </svg>
    </span>
  );
};

export interface PirateTitleTagProps {
  code: PirateTitleCode;
  showLabel?: boolean;
  size?: 'xs' | 'sm';
  className?: string;
}

/**
 * Compact antique-gold engraved title tag for Profile and Leaderboard (e.g. `F7` or `F7 · Flotta dei 7`).
 */
export const PirateTitleTag: React.FC<PirateTitleTagProps> = ({
  code,
  showLabel = false,
  size = 'sm',
  className = '',
}) => {
  const def = getPirateTitleByCode(code);
  if (!def) return null;
  const sizing =
    size === 'xs'
      ? 'px-1.5 py-0.5 text-[10px] gap-1'
      : 'px-2 py-0.5 text-[11px] gap-1.5';
  return (
    <span
      data-testid={`pirate-title-tag-${code}`}
      title={`${def.label} (${def.minElo}+ ELO, titolo permanente)`}
      className={`inline-flex items-center rounded border border-[#d4a74a]/50 bg-[#22170d] font-semibold text-[#f5d078] shrink-0 ${sizing} ${className}`}
    >
      <span className="font-mono-num font-bold tracking-wider">{def.code}</span>
      {showLabel && (
        <>
          <span aria-hidden="true" className="text-[#d4a74a]/55">
            ·
          </span>
          <span className="text-[#f3e3bd] font-medium">{def.label}</span>
        </>
      )}
    </span>
  );
};

export interface PlayerIdentityBadgeProps {
  isCreator?: boolean;
  titleCode?: PirateTitleCode | null;
  verified?: boolean;
  size?: 'xs' | 'sm' | 'md' | 'lg';
  className?: string;
}

/**
 * Unified player identity emblem shown next to names in Lobby, Table seats, Chat, Profile, and Leaderboard.
 * Priority: Creator emblem > Permanent Pirate Title emblem (replaces yellow checkmark!) > Verified checkmark.
 */
export const PlayerIdentityBadge: React.FC<PlayerIdentityBadgeProps> = ({
  isCreator = false,
  titleCode = null,
  verified = false,
  size = 'sm',
  className = '',
}) => {
  if (isCreator) {
    return <CreatorEmblem size={size} className={className} />;
  }
  if (titleCode) {
    return <PirateTitleEmblem code={titleCode} size={size} className={className} />;
  }
  if (verified) {
    const checkSize = size === 'xs' ? 'xs' : 'sm';
    return <VerifiedAccountBadge size={checkSize} />;
  }
  return null;
};

