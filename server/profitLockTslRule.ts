// ============================================================================
// PROFIT-LOCK & DYNAMIC TRAILING STOP-LOSS (TSL) EXIT RULE ENGINE
// Pure, deterministic, monotonic profit-floor calculator shared across all
// trading engines.
//
// Core Guarantees:
// 1. Configurable Daily Minimum Profit Target (`dailyTargetAmount`, default ₹5,000).
// 2. Minimum Profit Lock-In: once Net MTM >= dailyTargetAmount, immediately sets
//    `isProfitLocked = true` and initializes `activeProfitFloor >= dailyTargetAmount`
//    (plus optional `slippageBufferInr` once MTM exceeds target + slippageBuffer).
// 3. Unlimited Upside: no fixed upper profit ceiling above `dailyTargetAmount`.
// 4. Upward-Only Monotonic Trailing:
//    - STEP_TRAIL: for every `trailStepTriggerInr` (default ₹1,000) rise in
//      `peakMTM` above `dailyTargetAmount`, raises `activeProfitFloor` by
//      `trailStepRaiseInr` (default ₹500).
//    - FIXED_BUFFER: trails `activeProfitFloor = Math.max(baseFloor, peakMTM - trailingBufferInr)`.
//    - `activeProfitFloor` NEVER decreases once `isProfitLocked === true`.
// 5. Fail-Safe Immediate Exit: once `isProfitLocked === true` (after activation),
//    if `currentMTM <= activeProfitFloor` and `!isExiting`, immediately returns
//    `shouldSquareOffAll = true` so the caller atomically latches `isExiting = true`
//    and fires `SQUARE_OFF_ALL` exactly once.
// ============================================================================

export type ProfitLockTrailMode = 'STEP_TRAIL' | 'FIXED_BUFFER';

export interface ProfitLockRuleConfig {
  dailyTargetAmount: number;
  trailingMode: ProfitLockTrailMode;
  trailStepTriggerInr: number;
  trailStepRaiseInr: number;
  trailingBufferInr: number;
  slippageBufferInr: number;
  adminEnforced?: boolean;
}

export interface ProfitLockSessionState {
  isProfitLocked: boolean;
  peakMTM: number | null;
  activeProfitFloor: number | null;
  isExiting: boolean;
}

export interface ProfitLockEvalResult {
  isProfitLocked: boolean;
  activatedNow: boolean;
  peakMTM: number | null;
  activeProfitFloor: number;
  floorRaised: boolean;
  shouldSquareOffAll: boolean;
  statusLabel: 'STANDBY' | 'LOCKED' | 'TRAILING' | 'EXITING';
  triggerReason: string | null;
}

export const DEFAULT_DAILY_TARGET_AMOUNT_INR = 5000;
export const MIN_DAILY_TARGET_AMOUNT_INR = 100;
export const MAX_DAILY_TARGET_AMOUNT_INR = 10000000;

export const DEFAULT_PROFIT_LOCK_RULE_CONFIG: ProfitLockRuleConfig = {
  dailyTargetAmount: DEFAULT_DAILY_TARGET_AMOUNT_INR,
  trailingMode: 'STEP_TRAIL',
  trailStepTriggerInr: 1000,
  trailStepRaiseInr: 500,
  trailingBufferInr: 500,
  slippageBufferInr: 50,
  adminEnforced: false,
};

function clampFinite(value: unknown, min: number, max: number, fallback: number): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Number(Math.min(max, Math.max(min, n)).toFixed(2));
}

export function sanitizeProfitLockConfig(
  raw?: Partial<ProfitLockRuleConfig> | null
): ProfitLockRuleConfig {
  const dailyTargetAmount = clampFinite(
    raw?.dailyTargetAmount,
    MIN_DAILY_TARGET_AMOUNT_INR,
    MAX_DAILY_TARGET_AMOUNT_INR,
    DEFAULT_PROFIT_LOCK_RULE_CONFIG.dailyTargetAmount
  );
  const trailingMode: ProfitLockTrailMode =
    raw?.trailingMode === 'FIXED_BUFFER' ? 'FIXED_BUFFER' : 'STEP_TRAIL';
  const trailStepTriggerInr = clampFinite(
    raw?.trailStepTriggerInr,
    100,
    500000,
    DEFAULT_PROFIT_LOCK_RULE_CONFIG.trailStepTriggerInr
  );
  // Ensure step raise cannot exceed 90% of step trigger so raising the floor never leapfrogs peakMTM
  const maxSafeRaise = Math.max(50, Number((trailStepTriggerInr * 0.9).toFixed(2)));
  const trailStepRaiseInr = clampFinite(
    raw?.trailStepRaiseInr,
    50,
    maxSafeRaise,
    Math.min(DEFAULT_PROFIT_LOCK_RULE_CONFIG.trailStepRaiseInr, maxSafeRaise)
  );
  const trailingBufferInr = clampFinite(
    raw?.trailingBufferInr,
    50,
    500000,
    DEFAULT_PROFIT_LOCK_RULE_CONFIG.trailingBufferInr
  );
  const slippageBufferInr = clampFinite(
    raw?.slippageBufferInr,
    0,
    Math.min(5000, Math.max(0, Number((dailyTargetAmount * 0.25).toFixed(2)))),
    DEFAULT_PROFIT_LOCK_RULE_CONFIG.slippageBufferInr
  );

  return {
    dailyTargetAmount,
    trailingMode,
    trailStepTriggerInr,
    trailStepRaiseInr,
    trailingBufferInr,
    slippageBufferInr,
    adminEnforced: Boolean(raw?.adminEnforced),
  };
}

/**
 * Evaluates real-time Net MTM against the Profit-Lock & Dynamic TSL Exit Rule.
 * Pure function — callers persist the returned state and atomically set `isExiting = true`
 * before firing `SQUARE_OFF_ALL` when `shouldSquareOffAll` is `true`.
 */
export function evaluateProfitLockTsl(params: {
  currentMTM: number;
  state: ProfitLockSessionState;
  config?: Partial<ProfitLockRuleConfig> | null;
  hasOpenPositions: boolean;
}): ProfitLockEvalResult {
  const cfg = sanitizeProfitLockConfig(params.config);
  const currentMTM = Number.isFinite(params.currentMTM)
    ? Number(params.currentMTM.toFixed(2))
    : 0;
  const prevLocked = Boolean(params.state.isProfitLocked);
  const isExiting = Boolean(params.state.isExiting);
  const prevPeak =
    params.state.peakMTM !== null &&
    params.state.peakMTM !== undefined &&
    Number.isFinite(Number(params.state.peakMTM))
      ? Number(Number(params.state.peakMTM).toFixed(2))
      : null;
  const prevFloor =
    params.state.activeProfitFloor !== null &&
    params.state.activeProfitFloor !== undefined &&
    Number.isFinite(Number(params.state.activeProfitFloor))
      ? Number(Number(params.state.activeProfitFloor).toFixed(2))
      : null;

  const activatedNow = !prevLocked && currentMTM >= cfg.dailyTargetAmount;
  const isProfitLocked = prevLocked || activatedNow;

  if (!isProfitLocked) {
    return {
      isProfitLocked: false,
      activatedNow: false,
      peakMTM: prevPeak,
      activeProfitFloor: cfg.dailyTargetAmount,
      floorRaised: false,
      shouldSquareOffAll: false,
      statusLabel: 'STANDBY',
      triggerReason: null,
    };
  }

  // Track monotonic peak MTM once locked
  const nextPeak = Number(
    Math.max(prevPeak ?? currentMTM, currentMTM).toFixed(2)
  );

  // Slippage buffer locks in once peakMTM exceeds dailyTargetAmount + slippageBufferInr
  // so net realized profit stays >= dailyTargetAmount without causing false triggers
  // on the exact target crossing tick.
  const slippageTarget = Number((cfg.dailyTargetAmount + cfg.slippageBufferInr).toFixed(2));
  const baseFloor =
    cfg.slippageBufferInr > 0 && nextPeak > slippageTarget
      ? slippageTarget
      : cfg.dailyTargetAmount;

  let candidateFloor = baseFloor;
  if (cfg.trailingMode === 'FIXED_BUFFER') {
    const fixedBufferFloor = Number((nextPeak - cfg.trailingBufferInr).toFixed(2));
    candidateFloor = Math.max(baseFloor, fixedBufferFloor);
  } else {
    // STEP_TRAIL: for every trailStepTriggerInr above dailyTargetAmount, raise floor by trailStepRaiseInr
    const excessAboveTarget = Math.max(0, nextPeak - cfg.dailyTargetAmount);
    const steps = Math.floor(excessAboveTarget / cfg.trailStepTriggerInr);
    const stepTrailedFloor = Number((baseFloor + steps * cfg.trailStepRaiseInr).toFixed(2));
    candidateFloor = Math.max(baseFloor, stepTrailedFloor);
  }

  // Never allow candidate floor on an upward move to leapfrog above peakMTM
  if (candidateFloor >= nextPeak && nextPeak > cfg.dailyTargetAmount) {
    candidateFloor = Math.max(cfg.dailyTargetAmount, Number((nextPeak - 1).toFixed(2)));
  }

  // NON-NEGOTIABLE MONOTONIC FLOOR RULE:
  // Once isProfitLocked === true, activeProfitFloor can ONLY move UP, NEVER down,
  // and can NEVER be below dailyTargetAmount (or prevFloor if already higher).
  const monotonicBase = prevLocked && prevFloor !== null ? prevFloor : cfg.dailyTargetAmount;
  const activeProfitFloor = Number(
    Math.max(monotonicBase, cfg.dailyTargetAmount, candidateFloor).toFixed(2)
  );

  const floorRaised =
    prevLocked && prevFloor !== null ? activeProfitFloor > prevFloor + 0.009 : false;

  // Fail-Safe Immediate Exit: trigger SQUARE_OFF_ALL if MTM touches or breaches activeProfitFloor
  // after activation, while open positions exist and no exit is already in flight.
  const floorBreached = !activatedNow && currentMTM <= activeProfitFloor;
  const shouldSquareOffAll =
    Boolean(params.hasOpenPositions) && !isExiting && floorBreached;

  const statusLabel: ProfitLockEvalResult['statusLabel'] =
    isExiting || shouldSquareOffAll
      ? 'EXITING'
      : activeProfitFloor > cfg.dailyTargetAmount
      ? 'TRAILING'
      : 'LOCKED';

  const modeDesc =
    cfg.trailingMode === 'FIXED_BUFFER'
      ? `Fixed-Buffer ₹${cfg.trailingBufferInr.toLocaleString('en-IN')}`
      : `Step-Trail +₹${cfg.trailStepRaiseInr.toLocaleString('en-IN')}/₹${cfg.trailStepTriggerInr.toLocaleString('en-IN')}`;

  const triggerReason = shouldSquareOffAll
    ? `Active Profit Floor ₹${activeProfitFloor.toLocaleString('en-IN')} breached (Live MTM ₹${currentMTM.toFixed(2)}, Peak MTM ₹${nextPeak.toFixed(2)}, Target ₹${cfg.dailyTargetAmount.toLocaleString('en-IN')}, ${modeDesc}) — executing immediate SQUARE_OFF_ALL`
    : null;

  return {
    isProfitLocked: true,
    activatedNow,
    peakMTM: nextPeak,
    activeProfitFloor,
    floorRaised,
    shouldSquareOffAll,
    statusLabel,
    triggerReason,
  };
}
