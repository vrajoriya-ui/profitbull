/**
 * PROFIT BULL – STRIKE PREMIUM-WISE TRAILING STOP LOSS RULES
 *
 * Option Premium        | Trailing SL Points
 * ----------------------|-------------------
 * Below ₹10             | 2 Points
 * ₹10 – ₹30             | 5 Points
 * Above ₹30 – ₹100      | 8 Points
 * Above ₹100            | 10 Points
 *
 * Automatic Trailing Rules:
 * - Initial SL = Entry Premium − Trailing SL Points
 * - Trail SL using the highest premium achieved
 * - Increase SL automatically whenever premium rises
 * - Never decrease the trailing SL
 * - Automatically exit when premium touches the active SL
 */

export interface StrikeTrailingSlTier {
  label: string;
  minInclusive: number | null;
  maxInclusive: number | null;
  points: number;
}

export const STRIKE_TRAILING_SL_TIERS: readonly StrikeTrailingSlTier[] = Object.freeze([
  { label: 'Below ₹10', minInclusive: null, maxInclusive: 9.99, points: 2 },
  { label: '₹10 – ₹30', minInclusive: 10, maxInclusive: 30, points: 5 },
  { label: 'Above ₹30 – ₹100', minInclusive: 30.01, maxInclusive: 100, points: 8 },
  { label: 'Above ₹100', minInclusive: 100.01, maxInclusive: null, points: 10 },
]);

export function roundToOptionTick(price: number, tick = 0.05): number {
  const safeTick = tick > 0 ? tick : 0.05;
  return Number(Math.max(safeTick, Math.round(price / safeTick) * safeTick).toFixed(2));
}

/**
 * Returns the exact Trailing SL distance in points based on option premium tier.
 */
export function getStrikeTrailingSlPoints(optionPremium: number): number {
  const premium = Number(optionPremium || 0);
  if (premium < 10) return 2;
  if (premium <= 30) return 5;
  if (premium <= 100) return 8;
  return 10;
}

/**
 * Returns human-readable tier label for the given option premium.
 */
export function getStrikeTrailingSlTierLabel(optionPremium: number): string {
  const premium = Number(optionPremium || 0);
  if (premium < 10) return 'Below ₹10 (2 pts)';
  if (premium <= 30) return '₹10–₹30 (5 pts)';
  if (premium <= 100) return 'Above ₹30–₹100 (8 pts)';
  return 'Above ₹100 (10 pts)';
}

/**
 * Computes Initial Stop Loss = Entry Premium − Trailing SL Points.
 */
export function computeInitialStrikeTrailingSl(entryPremium: number, tick = 0.05): {
  entryPremium: number;
  trailingSlPoints: number;
  initialStopLoss: number;
  tierLabel: string;
} {
  const entry = roundToOptionTick(Math.max(0.05, Number(entryPremium || 0)), tick);
  const trailingSlPoints = getStrikeTrailingSlPoints(entry);
  const initialStopLoss = roundToOptionTick(Math.max(tick, entry - trailingSlPoints), tick);
  return {
    entryPremium: entry,
    trailingSlPoints,
    initialStopLoss,
    tierLabel: getStrikeTrailingSlTierLabel(entry),
  };
}

/**
 * Evaluates automatic upward-only trailing stop loss using the highest premium achieved.
 * - Trails SL using `highestPremium = max(prevHighest, entryPremium, currentPremium)`
 * - Increases SL automatically whenever premium rises
 * - NEVER decreases the active trailing SL
 * - Signals `shouldExit = currentPremium <= activeTrailingSl`
 */
export function evaluateStrikeTrailingSl(params: {
  entryPremium: number;
  currentPremium: number;
  highestPremium: number;
  currentActiveSl: number;
  trailingSlPoints?: number;
  tick?: number;
}): {
  highestPremium: number;
  trailingSlPoints: number;
  activeTrailingSl: number;
  slRaised: boolean;
  shouldExit: boolean;
} {
  const tick = params.tick && params.tick > 0 ? params.tick : 0.05;
  const entry = Math.max(tick, Number(params.entryPremium || 0));
  const current = Math.max(tick, Number(params.currentPremium || 0));
  const trailingSlPoints =
    typeof params.trailingSlPoints === 'number' && params.trailingSlPoints > 0
      ? params.trailingSlPoints
      : getStrikeTrailingSlPoints(entry);

  const prevHighest =
    Number.isFinite(params.highestPremium) && params.highestPremium > 0
      ? params.highestPremium
      : entry;
  const highestPremium = roundToOptionTick(Math.max(prevHighest, entry, current), tick);

  const initialSl = roundToOptionTick(Math.max(tick, entry - trailingSlPoints), tick);
  const prevSl =
    Number.isFinite(params.currentActiveSl) && params.currentActiveSl > 0
      ? roundToOptionTick(params.currentActiveSl, tick)
      : initialSl;

  const candidateSl = roundToOptionTick(Math.max(tick, highestPremium - trailingSlPoints), tick);
  // Strict monotonic rule: NEVER decrease the trailing SL
  const activeTrailingSl = roundToOptionTick(Math.max(prevSl, candidateSl), tick);
  const slRaised = activeTrailingSl - prevSl >= tick * 0.9;
  const shouldExit = current <= activeTrailingSl;

  return {
    highestPremium,
    trailingSlPoints,
    activeTrailingSl,
    slRaised,
    shouldExit,
  };
}
