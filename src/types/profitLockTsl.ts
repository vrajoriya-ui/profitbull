// ============================================================================
// CONFIGURABLE DAILY MINIMUM PROFIT LOCK-IN & DYNAMIC TRAILING STOP-LOSS (TSL)
// Shared TypeScript Interfaces, Defaults & Target Resolution Helper
// Used identically across Frontend UI, Backend MTM Engine, and Firestore Sync.
// ============================================================================

export type ProfitLockTrailingMode = 'STEP' | 'FIXED_BUFFER';

/**
 * Firestore Path: `users/{userId}/tradingConfig/default`
 */
export interface SubscriberTradingProfitLockConfig {
  userId: string;
  dailyTargetAmount: number; // Default: 5000 (₹)
  slippageBuffer: number; // Default: 100 (₹)
  trailingMode: ProfitLockTrailingMode; // Default: 'STEP'
  stepTriggerIncrement: number; // Default: 1000 (₹) when trailingMode === 'STEP'
  stepFloorIncrement: number; // Default: 500 (₹) when trailingMode === 'STEP'
  trailingBuffer: number; // Default: 1000 (₹) when trailingMode === 'FIXED_BUFFER'
  adminEnforcedTarget: boolean; // Default: false
  adminOverrideTargetAmount: number | null; // Default: null
  updatedBy?: string;
  updatedAt?: string;
}

/**
 * Firestore Path: `adminConfig/globalTradingRules`
 */
export interface AdminGlobalTradingRules {
  defaultDailyTargetAmount: number; // Default: 5000 (₹)
  defaultSlippageBuffer: number; // Default: 100 (₹)
  defaultTrailingMode: ProfitLockTrailingMode; // Default: 'STEP'
  defaultStepTriggerIncrement: number; // Default: 1000 (₹)
  defaultStepFloorIncrement: number; // Default: 500 (₹)
  defaultTrailingBuffer: number; // Default: 1000 (₹)
  updatedBy?: string;
  updatedAt?: string;
}

/**
 * Firestore Path: `users/{userId}/intradayProfitState/{YYYY-MM-DD}`
 * Persisted mid-session so restarts never lose profit lock, peak MTM, floor, or lockout.
 */
export interface IntradayProfitLockState {
  userId: string;
  tradeDate: string; // YYYY-MM-DD (IST)
  isProfitLocked: boolean; // Default: false
  peakMTM: number; // Default: 0
  activeProfitFloor: number; // Default: 0
  sessionLockedOut: boolean; // Default: false
  effectiveDailyTarget: number;
  lastNetMTM: number;
  lastEventReason: string | null;
  lockedAt: string | null;
  squaredOffAt: string | null;
  updatedAt: string;
}

export interface EffectiveProfitLockParameters {
  effectiveDailyTarget: number;
  slippageBuffer: number;
  trailingMode: ProfitLockTrailingMode;
  stepTriggerIncrement: number;
  stepFloorIncrement: number;
  trailingBuffer: number;
  isManagedByAdmin: boolean;
}

export const DEFAULT_GLOBAL_TRADING_RULES: AdminGlobalTradingRules = {
  defaultDailyTargetAmount: 5000,
  defaultSlippageBuffer: 100,
  defaultTrailingMode: 'STEP',
  defaultStepTriggerIncrement: 1000,
  defaultStepFloorIncrement: 500,
  defaultTrailingBuffer: 1000,
};

export const DEFAULT_SUBSCRIBER_PROFIT_LOCK_CONFIG: Omit<
  SubscriberTradingProfitLockConfig,
  'userId'
> = {
  dailyTargetAmount: 5000,
  slippageBuffer: 100,
  trailingMode: 'STEP',
  stepTriggerIncrement: 1000,
  stepFloorIncrement: 500,
  trailingBuffer: 1000,
  adminEnforcedTarget: false,
  adminOverrideTargetAmount: null,
};

export function normalizeTrailingMode(raw: unknown): ProfitLockTrailingMode {
  if (raw === 'FIXED_BUFFER') return 'FIXED_BUFFER';
  return 'STEP';
}

function clampFinite(value: unknown, min: number, max: number, fallback: number): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Number(Math.min(max, Math.max(min, n)).toFixed(2));
}

export function sanitizeGlobalTradingRules(
  raw?: Partial<AdminGlobalTradingRules> | null
): AdminGlobalTradingRules {
  const defaultDailyTargetAmount = clampFinite(
    raw?.defaultDailyTargetAmount,
    100,
    10000000,
    DEFAULT_GLOBAL_TRADING_RULES.defaultDailyTargetAmount
  );
  const defaultSlippageBuffer = clampFinite(
    raw?.defaultSlippageBuffer,
    0,
    Math.min(10000, Math.max(0, defaultDailyTargetAmount * 0.5)),
    DEFAULT_GLOBAL_TRADING_RULES.defaultSlippageBuffer
  );
  const defaultTrailingMode = normalizeTrailingMode(raw?.defaultTrailingMode);
  const defaultStepTriggerIncrement = clampFinite(
    raw?.defaultStepTriggerIncrement,
    100,
    500000,
    DEFAULT_GLOBAL_TRADING_RULES.defaultStepTriggerIncrement
  );
  const maxStepFloor = Math.max(50, Number((defaultStepTriggerIncrement * 0.95).toFixed(2)));
  const defaultStepFloorIncrement = clampFinite(
    raw?.defaultStepFloorIncrement,
    50,
    maxStepFloor,
    Math.min(DEFAULT_GLOBAL_TRADING_RULES.defaultStepFloorIncrement, maxStepFloor)
  );
  const defaultTrailingBuffer = clampFinite(
    raw?.defaultTrailingBuffer,
    50,
    500000,
    DEFAULT_GLOBAL_TRADING_RULES.defaultTrailingBuffer
  );

  return {
    defaultDailyTargetAmount,
    defaultSlippageBuffer,
    defaultTrailingMode,
    defaultStepTriggerIncrement,
    defaultStepFloorIncrement,
    defaultTrailingBuffer,
    updatedBy: raw?.updatedBy,
    updatedAt: raw?.updatedAt,
  };
}

export function sanitizeSubscriberProfitLockConfig(
  userId: string,
  raw?: Partial<SubscriberTradingProfitLockConfig> | null,
  globalRules: AdminGlobalTradingRules = DEFAULT_GLOBAL_TRADING_RULES
): SubscriberTradingProfitLockConfig {
  const g = sanitizeGlobalTradingRules(globalRules);
  const dailyTargetAmount = clampFinite(
    raw?.dailyTargetAmount,
    100,
    10000000,
    g.defaultDailyTargetAmount
  );
  const slippageBuffer = clampFinite(
    raw?.slippageBuffer,
    0,
    Math.min(10000, Math.max(0, dailyTargetAmount * 0.5)),
    g.defaultSlippageBuffer
  );
  const trailingMode = normalizeTrailingMode(raw?.trailingMode ?? g.defaultTrailingMode);
  const stepTriggerIncrement = clampFinite(
    raw?.stepTriggerIncrement,
    100,
    500000,
    g.defaultStepTriggerIncrement
  );
  const maxStepFloor = Math.max(50, Number((stepTriggerIncrement * 0.95).toFixed(2)));
  const stepFloorIncrement = clampFinite(
    raw?.stepFloorIncrement,
    50,
    maxStepFloor,
    Math.min(g.defaultStepFloorIncrement, maxStepFloor)
  );
  const trailingBuffer = clampFinite(
    raw?.trailingBuffer,
    50,
    500000,
    g.defaultTrailingBuffer
  );
  const adminEnforcedTarget = Boolean(raw?.adminEnforcedTarget);
  const adminOverrideTargetAmount =
    raw?.adminOverrideTargetAmount !== null &&
    raw?.adminOverrideTargetAmount !== undefined &&
    Number.isFinite(Number(raw.adminOverrideTargetAmount))
      ? clampFinite(raw.adminOverrideTargetAmount, 100, 10000000, dailyTargetAmount)
      : null;

  return {
    userId,
    dailyTargetAmount,
    slippageBuffer,
    trailingMode,
    stepTriggerIncrement,
    stepFloorIncrement,
    trailingBuffer,
    adminEnforcedTarget,
    adminOverrideTargetAmount,
    updatedBy: raw?.updatedBy,
    updatedAt: raw?.updatedAt,
  };
}

/**
 * Exact Precedence Rule:
 *   effectiveDailyTarget =
 *     (userConfig.adminEnforcedTarget && userConfig.adminOverrideTargetAmount != null)
 *       ? userConfig.adminOverrideTargetAmount
 *       : (userConfig.dailyTargetAmount ?? globalConfig.defaultDailyTargetAmount ?? 5000)
 */
export function resolveEffectiveDailyTarget(
  userConfig?: Partial<SubscriberTradingProfitLockConfig> | null,
  globalConfig?: Partial<AdminGlobalTradingRules> | null
): number {
  if (
    userConfig?.adminEnforcedTarget &&
    userConfig.adminOverrideTargetAmount !== null &&
    userConfig.adminOverrideTargetAmount !== undefined &&
    Number.isFinite(Number(userConfig.adminOverrideTargetAmount))
  ) {
    return clampFinite(userConfig.adminOverrideTargetAmount, 100, 10000000, 5000);
  }
  if (
    userConfig?.dailyTargetAmount !== null &&
    userConfig?.dailyTargetAmount !== undefined &&
    Number.isFinite(Number(userConfig.dailyTargetAmount))
  ) {
    return clampFinite(userConfig.dailyTargetAmount, 100, 10000000, 5000);
  }
  if (
    globalConfig?.defaultDailyTargetAmount !== null &&
    globalConfig?.defaultDailyTargetAmount !== undefined &&
    Number.isFinite(Number(globalConfig.defaultDailyTargetAmount))
  ) {
    return clampFinite(globalConfig.defaultDailyTargetAmount, 100, 10000000, 5000);
  }
  return 5000;
}

export function resolveEffectiveProfitLockParameters(
  userConfig?: Partial<SubscriberTradingProfitLockConfig> | null,
  globalConfig?: Partial<AdminGlobalTradingRules> | null
): EffectiveProfitLockParameters {
  const g = sanitizeGlobalTradingRules(globalConfig);
  const u = sanitizeSubscriberProfitLockConfig(
    userConfig?.userId || 'default',
    userConfig,
    g
  );
  const effectiveDailyTarget = resolveEffectiveDailyTarget(userConfig, g);
  const isManagedByAdmin = Boolean(
    userConfig?.adminEnforcedTarget && userConfig.adminOverrideTargetAmount != null
  );
  return {
    effectiveDailyTarget,
    slippageBuffer: u.slippageBuffer,
    trailingMode: u.trailingMode,
    stepTriggerIncrement: u.stepTriggerIncrement,
    stepFloorIncrement: u.stepFloorIncrement,
    trailingBuffer: u.trailingBuffer,
    isManagedByAdmin,
  };
}
