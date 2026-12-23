import React, { useEffect } from 'react';
import { createPortal } from 'react-dom';

export interface StandingsAwardLike {
  id: string;
  label: string;
  description: string;
  count?: number;
}

export interface StandingsAwardAnchorRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

export interface ActiveStandingsAwardPopover {
  key: string;
  title: string;
  description: string;
  detail?: string;
  anchorRect: StandingsAwardAnchorRect;
}

export interface StandingsAwardDetail {
  title: string;
  description: string;
  detail?: string;
}

export interface StandingsBadgePopoverLayout {
  placement: 'top' | 'bottom';
  width: number;
  left: number;
  top?: number;
  bottom?: number;
  arrowLeft: number;
}

export function resolveStandingsAwardDetail(
  award: StandingsAwardLike,
  definitions: readonly StandingsAwardLike[],
  countSuffix: string | null
): StandingsAwardDetail {
  const def = definitions.find((d) => d.id === award.id);
  const title = countSuffix ? `${award.label} ${countSuffix}` : award.label;

  if (award.id === 'kamikaze' || award.id === 'vile') {
    const description = def?.description ?? award.description;
    const detail = award.description && award.description !== description ? award.description : undefined;
    return { title, description, detail };
  }

  if (award.id === 're_dei_boschi') {
    return {
      title,
      description: award.description,
    };
  }

  return {
    title,
    description: def?.description ?? award.description,
  };
}

export function computeStandingsBadgePopoverLayout(params: {
  anchorRect: StandingsAwardAnchorRect;
  viewportWidth: number;
  viewportHeight: number;
  maxWidthPx?: number;
  estimatedHeightPx?: number;
  marginPx?: number;
}): StandingsBadgePopoverLayout {
  const {
    anchorRect,
    viewportWidth,
    viewportHeight,
    maxWidthPx = 248,
    estimatedHeightPx = 88,
    marginPx = 12,
  } = params;

  const width = Math.min(maxWidthPx, Math.max(180, viewportWidth - marginPx * 2));
  const anchorCenterX = anchorRect.left + anchorRect.width / 2;
  const left = Math.round(
    Math.max(marginPx, Math.min(viewportWidth - width - marginPx, anchorCenterX - width / 2))
  );
  const arrowLeft = Math.round(Math.max(14, Math.min(width - 14, anchorCenterX - left)));

  const gapPx = 7;
  const bottomFits = anchorRect.bottom + gapPx + estimatedHeightPx <= viewportHeight - marginPx;
  const topFits = anchorRect.top - gapPx - estimatedHeightPx >= marginPx;

  if (!bottomFits && topFits) {
    return {
      placement: 'top',
      width,
      left,
      bottom: Math.round(viewportHeight - (anchorRect.top - gapPx)),
      arrowLeft,
    };
  }

  return {
    placement: 'bottom',
    width,
    left,
    top: Math.round(anchorRect.bottom + gapPx),
    arrowLeft,
  };
}

export interface StandingsBadgeButtonProps {
  playerId: string;
  award: StandingsAwardLike;
  definitions: readonly StandingsAwardLike[];
  countSuffix: string | null;
  animationDelayMs: number;
  activePopover: ActiveStandingsAwardPopover | null;
  onTogglePopover: (next: ActiveStandingsAwardPopover | null) => void;
}

export const StandingsBadgeButton: React.FC<StandingsBadgeButtonProps> = ({
  playerId,
  award,
  definitions,
  countSuffix,
  animationDelayMs,
  activePopover,
  onTogglePopover,
}) => {
  const badgeKey = `${playerId}:${award.id}`;
  const isOpen = activePopover?.key === badgeKey;

  const handleClick = (e: React.MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    if (isOpen) {
      onTogglePopover(null);
      return;
    }
    const r = e.currentTarget.getBoundingClientRect();
    const detail = resolveStandingsAwardDetail(award, definitions, countSuffix);
    onTogglePopover({
      key: badgeKey,
      ...detail,
      anchorRect: {
        left: r.left,
        top: r.top,
        right: r.right,
        bottom: r.bottom,
        width: r.width,
        height: r.height,
      },
    });
  };

  return (
    <button
      type="button"
      data-standings-badge-key={badgeKey}
      data-testid={`final-award-${playerId}-${award.id}`}
      aria-expanded={isOpen}
      onClick={handleClick}
      style={{ animationDelay: `${animationDelayMs}ms` }}
      className={`animate-badge-stamp inline-flex items-center rounded border px-2 py-0.5 text-[10px] font-medium text-[#f5d078] cursor-pointer transition-colors touch-manipulation select-none ${
        isOpen
          ? 'bg-[#362617] border-[#f5d078] ring-1 ring-[#d4a74a]/45'
          : 'bg-[#261b12] border-[#d4a74a]/35 hover:border-[#f5d078]/75 hover:bg-[#322316]'
      }`}
    >
      {countSuffix ? `${award.label} ${countSuffix}` : award.label}
    </button>
  );
};

export interface StandingsAwardPopoverProps {
  active: ActiveStandingsAwardPopover | null;
  onClose: () => void;
}

export const StandingsAwardPopover: React.FC<StandingsAwardPopoverProps> = ({
  active,
  onClose,
}) => {
  useEffect(() => {
    if (!active) return;

    const handlePointerDown = (e: PointerEvent) => {
      const target = e.target;
      if (target instanceof Element) {
        if (target.closest('[data-standings-badge-popover]')) return;
        if (target.closest('[data-standings-badge-key]')) return;
      }
      onClose();
    };
    const handleDismiss = () => onClose();

    window.addEventListener('pointerdown', handlePointerDown);
    window.addEventListener('scroll', handleDismiss, { capture: true, passive: true });
    window.addEventListener('resize', handleDismiss);
    return () => {
      window.removeEventListener('pointerdown', handlePointerDown);
      window.removeEventListener('scroll', handleDismiss, { capture: true });
      window.removeEventListener('resize', handleDismiss);
    };
  }, [active, onClose]);

  if (!active || typeof document === 'undefined' || typeof window === 'undefined') {
    return null;
  }

  const layout = computeStandingsBadgePopoverLayout({
    anchorRect: active.anchorRect,
    viewportWidth: window.innerWidth,
    viewportHeight: window.innerHeight,
  });

  return createPortal(
    <div
      data-standings-badge-popover="true"
      data-testid="standings-badge-popover"
      role="tooltip"
      onClick={(e) => e.stopPropagation()}
      style={{
        width: `${layout.width}px`,
        left: `${layout.left}px`,
        ...(layout.placement === 'top'
          ? { bottom: `${layout.bottom}px` }
          : { top: `${layout.top}px` }),
      }}
      className="fixed z-[60] rounded-lg bg-[#19120d]/95 border border-[#d4a74a]/75 px-3 py-2 shadow-2xl text-left backdrop-blur-sm"
    >
      <span
        aria-hidden="true"
        style={{ left: `${layout.arrowLeft - 4}px` }}
        className={`absolute w-2 h-2 rotate-45 bg-[#19120d]/95 border-[#d4a74a]/75 ${
          layout.placement === 'top' ? '-bottom-[5px] border-r border-b' : '-top-[5px] border-l border-t'
        }`}
      />
      <div className="text-[11px] font-semibold text-[#f5d078] leading-tight">{active.title}</div>
      <p className="mt-0.5 text-[11px] leading-snug text-[#e6dac3]">{active.description}</p>
      {active.detail && (
        <p className="mt-1 text-[10px] font-mono-num text-[#cbbba0] leading-tight">
          {active.detail}
        </p>
      )}
    </div>,
    document.body
  );
};
