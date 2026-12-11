import React from 'react';

interface InfinityPlusMarkProps {
  className?: string;
}

/**
 * Optically balanced `∞+` symbol where both the infinity loop and the plus sign
 * share the exact same vertical height, stroke weight, and horizontal midline.
 */
export const InfinityPlusMark: React.FC<InfinityPlusMarkProps> = ({
  className = 'h-[0.66em] w-auto',
}) => (
  <span className="inline-flex items-center align-baseline">
    <svg
      viewBox="0 0 28 12"
      fill="none"
      aria-hidden="true"
      className={`inline-block shrink-0 ${className}`}
    >
      <path
        d="M 8.5 6 C 7.1 3.3 5.7 2.5 4.2 2.5 C 2.4 2.5 1.3 4.0 1.3 6 C 1.3 8.0 2.4 9.5 4.2 9.5 C 5.7 9.5 7.1 8.7 8.5 6 C 9.9 3.3 11.3 2.5 12.8 2.5 C 14.6 2.5 15.7 4.0 15.7 6 C 15.7 8.0 14.6 9.5 12.8 9.5 C 11.3 9.5 9.9 8.7 8.5 6 Z"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M 19.2 6 H 26.2 M 22.7 2.5 V 9.5"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
    <span className="sr-only">∞+</span>
  </span>
);
