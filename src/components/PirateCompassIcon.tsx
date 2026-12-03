import React from 'react';

interface PirateCompassIconProps {
  className?: string;
}

export const PirateCompassIcon: React.FC<PirateCompassIconProps> = ({
  className = 'w-4 h-4',
}) => (
  <svg viewBox="0 0 48 48" className={className} aria-hidden="true">
    <polygon
      points="24,2 37,7 45,18 45,30 37,41 24,46 11,41 3,30 3,18 11,7"
      fill="#2b1a10"
      stroke="#d4a74a"
      strokeWidth="2"
    />
    <circle cx="24" cy="24" r="17" fill="#17120e" stroke="#b68938" strokeWidth="1.4" />
    <circle cx="24" cy="24" r="14" fill="#f1e4c6" stroke="#7c5c2e" strokeWidth="1" />
    <polygon points="24,11 26.2,21.8 21.8,21.8" fill="#7c5c2e" opacity="0.45" />
    <polygon points="24,37 26.2,26.2 21.8,26.2" fill="#7c5c2e" opacity="0.45" />
    <polygon points="11,24 21.8,26.2 21.8,21.8" fill="#7c5c2e" opacity="0.45" />
    <polygon points="37,24 26.2,26.2 26.2,21.8" fill="#7c5c2e" opacity="0.45" />
    <g transform="rotate(32 24 24)">
      <polygon points="24,10 27,24 21,24" fill="#991b1b" stroke="#450a0a" strokeWidth="0.7" />
      <polygon points="24,38 27,24 21,24" fill="#d4a74a" stroke="#5c4014" strokeWidth="0.7" />
      <circle cx="24" cy="24" r="2.8" fill="#2b1a10" stroke="#d4a74a" strokeWidth="1.2" />
    </g>
  </svg>
);
