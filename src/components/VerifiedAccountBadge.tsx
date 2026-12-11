import React, { useId } from 'react';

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
 * in Lobby, Table seats, and LiveChat.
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

