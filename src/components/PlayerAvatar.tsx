import React from 'react';
import { User } from 'lucide-react';
import { getAvatarOption } from '../data/avatars';
import type { AvatarId } from '../services/accountProtocol';
import { CreatorEmblem } from './VerifiedAccountBadge';

export type PlayerAvatarSize = '2xs' | 'xs' | 'sm' | 'md' | 'lg';

export interface PlayerAvatarProps {
  avatarId?: AvatarId | null;
  isCreator?: boolean;
  size?: PlayerAvatarSize;
  /** When true, renders nothing if the player has no custom avatarId. */
  hideFallback?: boolean;
  alt?: string;
  className?: string;
}

const SIZE_CLASS: Record<PlayerAvatarSize, string> = {
  '2xs': 'w-4 h-4',
  xs: 'w-5 h-5',
  sm: 'w-7 h-7',
  md: 'w-9 h-9',
  lg: 'w-12 h-12',
};

const ICON_SIZE_CLASS: Record<PlayerAvatarSize, string> = {
  '2xs': 'w-2.5 h-2.5',
  xs: 'w-3 h-3',
  sm: 'w-4 h-4',
  md: 'w-5 h-5',
  lg: 'w-6 h-6',
};

const CREATOR_SIZE_MAP: Record<PlayerAvatarSize, 'xs' | 'sm' | 'md' | 'lg'> = {
  '2xs': 'xs',
  xs: 'sm',
  sm: 'md',
  md: 'lg',
  lg: 'lg',
};

/**
 * Circular pirate emblem avatar.
 * Custom WebP images already include a painted antique-gold ring, so no thick
 * second outer border is added around the image.
 */
export const PlayerAvatar: React.FC<PlayerAvatarProps> = ({
  avatarId,
  isCreator = false,
  size = 'sm',
  hideFallback = false,
  alt,
  className = '',
}) => {
  const option = getAvatarOption(avatarId);
  if (option) {
    return (
      <img
        src={option.imageUrl}
        alt={alt ?? option.label}
        title={alt ?? option.label}
        draggable={false}
        decoding="async"
        className={`${SIZE_CLASS[size]} rounded-full object-cover shrink-0 select-none ${className}`}
      />
    );
  }

  if (hideFallback) return null;

  if (isCreator) {
    return (
      <span
        className={`${SIZE_CLASS[size]} inline-flex items-center justify-center rounded-full bg-[#17100a] border border-[#d4a74a]/45 shrink-0 ${className}`}
      >
        <CreatorEmblem size={CREATOR_SIZE_MAP[size]} />
      </span>
    );
  }

  return (
    <span
      className={`${SIZE_CLASS[size]} inline-flex items-center justify-center rounded-full bg-[#17100a] border border-[#d4a74a]/45 text-[#f5d078] shrink-0 ${className}`}
      aria-hidden="true"
    >
      <User className={ICON_SIZE_CLASS[size]} />
    </span>
  );
};
