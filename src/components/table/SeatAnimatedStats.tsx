import React, { useEffect, useRef, useState } from 'react';
import { Heart } from 'lucide-react';

export interface AnimatedLivesBadgeProps {
  lives: number;
  isIvanOne: boolean;
  title?: string;
  size?: 'compact' | 'dock';
}

/**
 * Displays a player's heart + lives count with crisp GPU micro-animations
 * when lives decrease (shake) or increase (Legge Ivan / Bonus Balu bounce).
 */
export const AnimatedLivesBadge: React.FC<AnimatedLivesBadgeProps> = React.memo(
  ({ lives, isIvanOne, title, size = 'compact' }) => {
    const prevLivesRef = useRef<number>(lives);
    const [pulse, setPulse] = useState<{ kind: 'loss' | 'gain'; nonce: number } | null>(null);

    useEffect(() => {
      const prev = prevLivesRef.current;
      if (lives !== prev) {
        prevLivesRef.current = lives;
        setPulse((cur) => ({
          kind: lives < prev ? 'loss' : 'gain',
          nonce: (cur?.nonce ?? 0) + 1,
        }));
      }
    }, [lives]);

    const animClass =
      pulse?.kind === 'loss'
        ? 'animate-heart-loss'
        : pulse?.kind === 'gain'
          ? 'animate-heart-gain'
          : '';

    const iconClass =
      size === 'dock' ? 'w-3.5 h-3.5' : 'w-2.5 h-2.5 sm:w-3 sm:h-3';

    return (
      <span
        key={pulse ? `lives-${pulse.kind}-${pulse.nonce}` : 'lives-init'}
        className={`inline-flex items-center ${size === 'dock' ? 'gap-1' : 'gap-0.5 sm:gap-1'} ${
          isIvanOne ? 'text-[#6ee7b7]' : 'text-[#fca5a5]'
        } ${animClass}`}
        title={title}
      >
        <Heart
          className={`${iconClass} ${
            isIvanOne
              ? 'fill-[#34d399] text-[#34d399]'
              : 'fill-[#dc2626] text-[#dc2626]'
          }`}
        />
        {lives}
      </span>
    );
  }
);

AnimatedLivesBadge.displayName = 'AnimatedLivesBadge';

export interface AnimatedTricksDeclarationProps {
  tricksWon: number;
  declaration: number | null;
  variant?: 'opponent' | 'dock';
}

/**
 * Displays "Prese: won/declaration" with a subtle GPU pop-in micro-animation
 * when the player locks in their declaration for the round.
 */
export const AnimatedTricksDeclaration: React.FC<AnimatedTricksDeclarationProps> = React.memo(
  ({ tricksWon, declaration, variant = 'opponent' }) => {
    const prevDeclRef = useRef<number | null>(declaration);
    const [declNonce, setDeclNonce] = useState(0);

    useEffect(() => {
      if (prevDeclRef.current !== declaration) {
        const becameDeclared = prevDeclRef.current === null && declaration !== null;
        prevDeclRef.current = declaration;
        if (declaration === null) {
          setDeclNonce(0);
        } else if (becameDeclared) {
          setDeclNonce((n) => n + 1);
        }
      }
    }, [declaration]);

    const showDeclaredStyle = declaration !== null && declNonce > 0;
    const declEl = (
      <span
        key={showDeclaredStyle ? `decl-${declNonce}` : 'decl-init'}
        className={showDeclaredStyle ? 'inline-block animate-stat-pop text-[#f5d078] font-bold' : undefined}
      >
        {declaration ?? '—'}
      </span>
    );

    if (variant === 'dock') {
      return (
        <span className="text-[#cbbba0]">
          <span className="hidden sm:inline">Prese: </span>
          <strong className="text-[#fdf8ec]">{tricksWon}</strong>/{declEl}
        </span>
      );
    }

    return (
      <span className="text-[#cbbba0] whitespace-nowrap">
        <span className="hidden sm:inline">Prese: </span>
        {tricksWon}/{declEl}
      </span>
    );
  }
);

AnimatedTricksDeclaration.displayName = 'AnimatedTricksDeclaration';

export interface TableEventFlashOverlayProps {
  variant: 'ivan' | 'balu';
  roundedClass?: string;
  surface?: 'arena' | 'modal' | 'banner';
}

/**
 * GPU-composited flash overlay for Legge Ivan (emerald) and Bonus Balu (crimson).
 * Both variants share the exact same animation cadence, border ring, and glow geometry,
 * differing strictly by color and animating only opacity on the compositor thread.
 */
export const TableEventFlashOverlay: React.FC<TableEventFlashOverlayProps> = React.memo(
  ({ variant, roundedClass = 'rounded-[22px] sm:rounded-[36px]', surface = 'arena' }) => {
    const surfaceClass =
      surface === 'modal'
        ? 'table-event-flash-modal z-20'
        : surface === 'banner'
          ? 'table-event-flash-banner z-10'
          : 'table-event-flash-arena z-30';
    return (
      <div
        aria-hidden="true"
        data-testid={`event-flash-overlay-${variant}`}
        className={`pointer-events-none absolute inset-0 ${roundedClass} table-event-flash-overlay ${surfaceClass} ${
          variant === 'balu' ? 'table-event-flash-balu' : 'table-event-flash-ivan'
        }`}
      />
    );
  }
);

TableEventFlashOverlay.displayName = 'TableEventFlashOverlay';
