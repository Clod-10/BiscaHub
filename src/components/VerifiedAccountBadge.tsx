import React from 'react';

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
