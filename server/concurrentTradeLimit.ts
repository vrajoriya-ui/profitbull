// ============================================================================
// CONCURRENT OPEN POSITION LIMIT HELPERS
// Enforces the maximum simultaneous open positions cap across trading engines.
// ============================================================================

export const DEFAULT_MAX_CONCURRENT_TRADES = 2;

export function clampMaxConcurrentTrades(raw: unknown, fallback = DEFAULT_MAX_CONCURRENT_TRADES): number {
  const n = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(1, Math.min(10, Math.floor(n)));
}

export function canOpenNewConcurrentTrade(
  currentOpenCount: number,
  maxConcurrentTrades = DEFAULT_MAX_CONCURRENT_TRADES
): { allowed: boolean; reason?: string; currentOpenCount: number; maxConcurrentTrades: number } {
  const maxAllowed = clampMaxConcurrentTrades(maxConcurrentTrades);
  const openCount = Math.max(0, Math.floor(Number(currentOpenCount) || 0));
  if (openCount >= maxAllowed) {
    return {
      allowed: false,
      currentOpenCount: openCount,
      maxConcurrentTrades: maxAllowed,
      reason: `Max concurrent open trades (${maxAllowed}) already active (${openCount} open).`,
    };
  }
  return {
    allowed: true,
    currentOpenCount: openCount,
    maxConcurrentTrades: maxAllowed,
  };
}
