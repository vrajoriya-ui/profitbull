import React from 'react';
import type { GlobalTradingMode } from '../types/scanner';

export function resolveGlobalTradingMode(
  mode?: string | null
): GlobalTradingMode {
  const normalized = String(mode || '').trim().toUpperCase();
  if (
    normalized === 'LIVE' ||
    normalized === 'BROKER_LIVE' ||
    normalized === 'LIVE_TRADING' ||
    normalized === 'LIVE_AUTO'
  ) {
    return 'LIVE';
  }
  return 'PAPER';
}

interface TradingModeBadgeProps {
  mode?: string | null;
  className?: string;
  compact?: boolean;
}

/**
 * Strictly non-clickable, read-only status indicator displaying the single
 * centralized Trading Mode controlled in Settings ("PAPER TRADING" or "LIVE TRADING").
 */
export const TradingModeBadge: React.FC<TradingModeBadgeProps> = ({
  mode,
  className = '',
  compact = false,
}) => {
  const resolved = resolveGlobalTradingMode(mode);
  const isLive = resolved === 'LIVE';

  return (
    <span
      role="status"
      aria-label={`Trading mode: ${isLive ? 'LIVE TRADING' : 'PAPER TRADING'}`}
      className={[
        'inline-flex items-center gap-1.5 rounded-md border font-semibold uppercase tracking-wider select-none pointer-events-none',
        compact ? 'px-2 py-0.5 text-[10px]' : 'px-2.5 py-1 text-[11px]',
        isLive
          ? 'border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-500/40 dark:bg-emerald-500/15 dark:text-emerald-300'
          : 'border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-500/40 dark:bg-amber-500/15 dark:text-amber-300',
        className,
      ].join(' ')}
    >
      <span
        aria-hidden="true"
        className={[
          'inline-block rounded-full shrink-0',
          compact ? 'w-1.5 h-1.5' : 'w-2 h-2',
          isLive ? 'bg-emerald-500' : 'bg-amber-500',
        ].join(' ')}
      />
      <span>{isLive ? 'LIVE TRADING' : 'PAPER TRADING'}</span>
    </span>
  );
};
