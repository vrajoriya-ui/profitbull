// ============================================================================
// CENTRALIZED ADMIN STRATEGY CONTROL PANEL — TYPES, PRESETS & AUTO-CALCULATION
// Dedicated Firestore Document: admin_config/trading_strategy
// Unified Global Strategy & Risk Console across NIFTY, BANKNIFTY, SENSEX, NATURALGAS1!
// ============================================================================

export type StrategyInstrumentKey =
  | 'NIFTY'
  | 'BANKNIFTY'
  | 'SENSEX'
  | 'FINNIFTY'
  | 'MCX_CRUDEOIL'
  | 'MCX_GOLDM'
  | 'MCX_NATURALGAS';

export type ManagedEngineSymbol =
  | 'NIFTY'
  | 'BANKNIFTY'
  | 'SENSEX'
  | 'NATURALGAS1!'
  | 'CRUDEOIL1!';

export type DailyLossLimitMode = 'INR' | 'PCT';
export type LotSizingMode = 'FIXED_LOTS' | 'RISK_PCT';
export type TrailingSlMode = 'ATR_OR_EMA9' | 'ATR' | 'EMA9';

export const MANAGED_ENGINE_SYMBOLS: ReadonlyArray<{
  key: ManagedEngineSymbol;
  label: string;
  exchange: 'NFO' | 'BFO' | 'MCX';
  defaultLotSize: number;
  defaultSlippagePct: number;
  hardSquareOffIst: string;
}> = [
  {
    key: 'NIFTY',
    label: 'NIFTY 50',
    exchange: 'NFO',
    defaultLotSize: 75,
    defaultSlippagePct: 0.5,
    hardSquareOffIst: '15:15',
  },
  {
    key: 'BANKNIFTY',
    label: 'BANKNIFTY',
    exchange: 'NFO',
    defaultLotSize: 30,
    defaultSlippagePct: 0.5,
    hardSquareOffIst: '15:15',
  },
  {
    key: 'SENSEX',
    label: 'SENSEX',
    exchange: 'BFO',
    defaultLotSize: 20,
    defaultSlippagePct: 0.6,
    hardSquareOffIst: '15:15',
  },
  {
    key: 'NATURALGAS1!',
    label: 'NATURALGAS1!',
    exchange: 'MCX',
    defaultLotSize: 1250,
    defaultSlippagePct: 0.6,
    hardSquareOffIst: '23:15',
  },
  {
    key: 'CRUDEOIL1!',
    label: 'CRUDEOIL1!',
    exchange: 'MCX',
    defaultLotSize: 100,
    defaultSlippagePct: 0.6,
    hardSquareOffIst: '23:15',
  },
] as const;

export interface GlobalSymbolOverride {
  lotMultiplier: number;
  maxSlippagePct: number;
}

export interface GlobalStrategyConfig {
  // Master scope toggle
  applyToAllEngines: boolean;

  // Target & Daily Loss Limit Controls
  disableDailyTargetCap: boolean;
  enforceDailyLossLimit: boolean;
  dailyLossLimitMode: DailyLossLimitMode;
  dailyLossLimitInr: number;
  dailyLossLimitPct: number;
  capitalInr: number;

  // Global Trailing Profit-Lock (net MTM after estimated charges buffer)
  globalTrailingProfitLockEnabled: boolean;
  profitLockTriggerR: number;
  profitLockPct: number;
  estimatedChargesBufferPct: number;

  // Anti-Whipsaw Protection
  maxConsecutiveSls: number;
  reentryCooldownMinutes: number;

  // Position Sizing & Per-Symbol Overrides
  lotSizingMode: LotSizingMode;
  baseLots: number;
  riskPctPerTrade: number;
  symbolOverrides: Record<ManagedEngineSymbol, GlobalSymbolOverride>;

  // Maximized Profit Trade Management
  initialSlAtrMultiplier: number;
  autoBreakevenEnabled: boolean;
  breakevenTriggerRr: number;
  partialExitEnabled: boolean;
  partialExitPct: number;
  partialExitTriggerRr: number;
  trailingSlMode: TrailingSlMode;
  trailingAtrMultiplier: number;

  // Mandatory Hard Square-Off (IST)
  hardSquareOffIndexIst: string;
  hardSquareOffMcxIst: string;
}

export const DEFAULT_GLOBAL_STRATEGY_CONFIG: GlobalStrategyConfig = {
  applyToAllEngines: true,
  disableDailyTargetCap: true,
  enforceDailyLossLimit: true,
  dailyLossLimitMode: 'INR',
  dailyLossLimitInr: 5000,
  dailyLossLimitPct: 2.0,
  capitalInr: 100000,
  globalTrailingProfitLockEnabled: true,
  profitLockTriggerR: 2.0,
  profitLockPct: 50,
  estimatedChargesBufferPct: 12,
  maxConsecutiveSls: 2,
  reentryCooldownMinutes: 10,
  lotSizingMode: 'FIXED_LOTS',
  baseLots: 1,
  riskPctPerTrade: 1.0,
  symbolOverrides: {
    NIFTY: { lotMultiplier: 1, maxSlippagePct: 0.5 },
    BANKNIFTY: { lotMultiplier: 1, maxSlippagePct: 0.5 },
    SENSEX: { lotMultiplier: 1, maxSlippagePct: 0.6 },
    'NATURALGAS1!': { lotMultiplier: 1, maxSlippagePct: 0.6 },
    'CRUDEOIL1!': { lotMultiplier: 1, maxSlippagePct: 0.6 },
  },
  initialSlAtrMultiplier: 1.5,
  autoBreakevenEnabled: true,
  breakevenTriggerRr: 1.0,
  partialExitEnabled: true,
  partialExitPct: 50,
  partialExitTriggerRr: 2.0,
  trailingSlMode: 'ATR_OR_EMA9',
  trailingAtrMultiplier: 1.5,
  hardSquareOffIndexIst: '15:15',
  hardSquareOffMcxIst: '23:15',
};

export interface StrategyInstrumentPreset {
  key: StrategyInstrumentKey;
  label: string;
  exchange: 'NSE F&O' | 'BSE F&O' | 'MCX';
  defaultLotSize: number;
  defaultAvgTargetPoints: number;
}

export const STRATEGY_INSTRUMENT_PRESETS: ReadonlyArray<StrategyInstrumentPreset> = [
  {
    key: 'NIFTY',
    label: 'NIFTY 50',
    exchange: 'NSE F&O',
    defaultLotSize: 75,
    defaultAvgTargetPoints: 20,
  },
  {
    key: 'BANKNIFTY',
    label: 'BANKNIFTY',
    exchange: 'NSE F&O',
    defaultLotSize: 30,
    defaultAvgTargetPoints: 45,
  },
  {
    key: 'SENSEX',
    label: 'SENSEX',
    exchange: 'BSE F&O',
    defaultLotSize: 20,
    defaultAvgTargetPoints: 60,
  },
  {
    key: 'FINNIFTY',
    label: 'FINNIFTY',
    exchange: 'NSE F&O',
    defaultLotSize: 65,
    defaultAvgTargetPoints: 25,
  },
  {
    key: 'MCX_CRUDEOIL',
    label: 'MCX Crude Oil',
    exchange: 'MCX',
    defaultLotSize: 100,
    defaultAvgTargetPoints: 25,
  },
  {
    key: 'MCX_GOLDM',
    label: 'MCX Gold Mini',
    exchange: 'MCX',
    defaultLotSize: 10,
    defaultAvgTargetPoints: 250,
  },
  {
    key: 'MCX_NATURALGAS',
    label: 'MCX Natural Gas',
    exchange: 'MCX',
    defaultLotSize: 1250,
    defaultAvgTargetPoints: 3,
  },
] as const;

export const ALLOWED_STRATEGY_INSTRUMENTS: ReadonlySet<string> = new Set(
  STRATEGY_INSTRUMENT_PRESETS.map((p) => p.key)
);

export interface AdminStrategyInputs {
  daily_profit_target: number;
  instrument: StrategyInstrumentKey;
  lot_size: number;
  avg_target_points: number;
  risk_reward_ratio: number;
  charges_buffer_pct: number;
  max_allowed_lots: number;
  min_signal_score_pct: number;
  pause_after_target: boolean;
  pause_after_max_loss: boolean;
  monotonic_tsl_enforced: boolean;
}

export interface AutoComputedStrategyParams {
  gross_target: number;
  calculated_lots: number;
  total_quantity: number;
  max_daily_loss: number;
  sl_points_per_trade: number;
  breakeven_trigger_pnl: number;
  profit_lock_trigger_pnl: number;
  max_lots_cap_hit: boolean;
}

export interface AdminTradingStrategyDocument {
  configKey: 'trading_strategy';
  admin_inputs: AdminStrategyInputs;
  auto_computed: AutoComputedStrategyParams;
  global_strategy?: GlobalStrategyConfig;
  updated_by: string;
  updated_by_uid?: string;
  created_at?: string | null;
  updated_at: string | null;
}

export interface StrategyValidationResult {
  valid: boolean;
  errors: Partial<Record<keyof AdminStrategyInputs, string>>;
}

export interface GlobalStrategyValidationResult {
  valid: boolean;
  errors: Record<string, string>;
}

export const DEFAULT_ADMIN_STRATEGY_INPUTS: AdminStrategyInputs = {
  daily_profit_target: 5000,
  instrument: 'NIFTY',
  lot_size: 75,
  avg_target_points: 20,
  risk_reward_ratio: 0.5,
  charges_buffer_pct: 12,
  max_allowed_lots: 10,
  min_signal_score_pct: 85,
  pause_after_target: false,
  pause_after_max_loss: true,
  monotonic_tsl_enforced: true,
};

function round2(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function clampFloat(v: unknown, min: number, max: number, fallback: number): number {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return round2(Math.min(max, Math.max(min, n)));
}

function clampInt(v: unknown, min: number, max: number, fallback: number): number {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.round(Math.min(max, Math.max(min, n)));
}

function sanitizeHhmm(val: unknown, fallback: string): string {
  const s = String(val ?? '').trim();
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(s) ? s : fallback;
}

export function getInstrumentPreset(instrument: string): StrategyInstrumentPreset {
  return (
    STRATEGY_INSTRUMENT_PRESETS.find((p) => p.key === instrument) ||
    STRATEGY_INSTRUMENT_PRESETS[0]
  );
}

/**
 * Normalizes any incoming symbol alias (e.g. MCX:NATURALGAS1!, NATURALGAS, NSE:NIFTY)
 * into one of the four managed engine keys.
 */
export function normalizeManagedEngineSymbol(rawSymbol: string): ManagedEngineSymbol {
  const upper = String(rawSymbol || '').toUpperCase().replace(/\s+/g, '');
  if (upper.includes('BANKNIFTY')) return 'BANKNIFTY';
  if (upper.includes('SENSEX')) return 'SENSEX';
  if (upper.includes('NATURALGAS') || upper.includes('NATGAS')) return 'NATURALGAS1!';
  if (upper.includes('CRUDEOIL')) return 'CRUDEOIL1!';
  return 'NIFTY';
}

export function sanitizeGlobalStrategyConfig(
  raw?: Partial<GlobalStrategyConfig> | null
): GlobalStrategyConfig {
  const src = raw && typeof raw === 'object' ? raw : {};
  const rawOverrides =
    src.symbolOverrides && typeof src.symbolOverrides === 'object'
      ? src.symbolOverrides
      : ({} as Partial<Record<ManagedEngineSymbol, Partial<GlobalSymbolOverride>>>);

  const normalizeOverride = (sym: ManagedEngineSymbol): GlobalSymbolOverride => {
    const def = DEFAULT_GLOBAL_STRATEGY_CONFIG.symbolOverrides[sym];
    const row = rawOverrides[sym] || {};
    return {
      lotMultiplier: clampFloat(row.lotMultiplier, 0.25, 10, def.lotMultiplier),
      maxSlippagePct: clampFloat(row.maxSlippagePct, 0.05, 5.0, def.maxSlippagePct),
    };
  };

  const dailyLossLimitMode: DailyLossLimitMode =
    src.dailyLossLimitMode === 'PCT' ? 'PCT' : 'INR';
  const lotSizingMode: LotSizingMode =
    src.lotSizingMode === 'RISK_PCT' ? 'RISK_PCT' : 'FIXED_LOTS';
  const trailingSlMode: TrailingSlMode =
    src.trailingSlMode === 'ATR' || src.trailingSlMode === 'EMA9'
      ? src.trailingSlMode
      : 'ATR_OR_EMA9';

  return {
    applyToAllEngines:
      typeof src.applyToAllEngines === 'boolean'
        ? src.applyToAllEngines
        : DEFAULT_GLOBAL_STRATEGY_CONFIG.applyToAllEngines,
    disableDailyTargetCap:
      typeof src.disableDailyTargetCap === 'boolean'
        ? src.disableDailyTargetCap
        : DEFAULT_GLOBAL_STRATEGY_CONFIG.disableDailyTargetCap,
    enforceDailyLossLimit:
      typeof src.enforceDailyLossLimit === 'boolean'
        ? src.enforceDailyLossLimit
        : DEFAULT_GLOBAL_STRATEGY_CONFIG.enforceDailyLossLimit,
    dailyLossLimitMode,
    dailyLossLimitInr: clampFloat(
      src.dailyLossLimitInr,
      100,
      10_000_000,
      DEFAULT_GLOBAL_STRATEGY_CONFIG.dailyLossLimitInr
    ),
    dailyLossLimitPct: clampFloat(
      src.dailyLossLimitPct,
      0.1,
      25,
      DEFAULT_GLOBAL_STRATEGY_CONFIG.dailyLossLimitPct
    ),
    capitalInr: clampFloat(
      src.capitalInr,
      10_000,
      100_000_000,
      DEFAULT_GLOBAL_STRATEGY_CONFIG.capitalInr
    ),
    globalTrailingProfitLockEnabled:
      typeof src.globalTrailingProfitLockEnabled === 'boolean'
        ? src.globalTrailingProfitLockEnabled
        : DEFAULT_GLOBAL_STRATEGY_CONFIG.globalTrailingProfitLockEnabled,
    profitLockTriggerR: clampFloat(
      src.profitLockTriggerR,
      0.5,
      20,
      DEFAULT_GLOBAL_STRATEGY_CONFIG.profitLockTriggerR
    ),
    profitLockPct: clampFloat(
      src.profitLockPct,
      10,
      95,
      DEFAULT_GLOBAL_STRATEGY_CONFIG.profitLockPct
    ),
    estimatedChargesBufferPct: clampFloat(
      src.estimatedChargesBufferPct,
      0,
      50,
      DEFAULT_GLOBAL_STRATEGY_CONFIG.estimatedChargesBufferPct
    ),
    maxConsecutiveSls: clampInt(
      src.maxConsecutiveSls,
      1,
      10,
      DEFAULT_GLOBAL_STRATEGY_CONFIG.maxConsecutiveSls
    ),
    reentryCooldownMinutes: clampInt(
      src.reentryCooldownMinutes,
      0,
      240,
      DEFAULT_GLOBAL_STRATEGY_CONFIG.reentryCooldownMinutes
    ),
    lotSizingMode,
    baseLots: clampInt(src.baseLots, 1, 100, DEFAULT_GLOBAL_STRATEGY_CONFIG.baseLots),
    riskPctPerTrade: clampFloat(
      src.riskPctPerTrade,
      0.1,
      10,
      DEFAULT_GLOBAL_STRATEGY_CONFIG.riskPctPerTrade
    ),
    symbolOverrides: {
      NIFTY: normalizeOverride('NIFTY'),
      BANKNIFTY: normalizeOverride('BANKNIFTY'),
      SENSEX: normalizeOverride('SENSEX'),
      'NATURALGAS1!': normalizeOverride('NATURALGAS1!'),
      'CRUDEOIL1!': normalizeOverride('CRUDEOIL1!'),
    },
    initialSlAtrMultiplier: clampFloat(
      src.initialSlAtrMultiplier,
      0.5,
      5.0,
      DEFAULT_GLOBAL_STRATEGY_CONFIG.initialSlAtrMultiplier
    ),
    autoBreakevenEnabled:
      typeof src.autoBreakevenEnabled === 'boolean'
        ? src.autoBreakevenEnabled
        : DEFAULT_GLOBAL_STRATEGY_CONFIG.autoBreakevenEnabled,
    breakevenTriggerRr: clampFloat(
      src.breakevenTriggerRr,
      0.3,
      5.0,
      DEFAULT_GLOBAL_STRATEGY_CONFIG.breakevenTriggerRr
    ),
    partialExitEnabled:
      typeof src.partialExitEnabled === 'boolean'
        ? src.partialExitEnabled
        : DEFAULT_GLOBAL_STRATEGY_CONFIG.partialExitEnabled,
    partialExitPct: clampFloat(
      src.partialExitPct,
      10,
      90,
      DEFAULT_GLOBAL_STRATEGY_CONFIG.partialExitPct
    ),
    partialExitTriggerRr: clampFloat(
      src.partialExitTriggerRr,
      0.5,
      10.0,
      DEFAULT_GLOBAL_STRATEGY_CONFIG.partialExitTriggerRr
    ),
    trailingSlMode,
    trailingAtrMultiplier: clampFloat(
      src.trailingAtrMultiplier,
      0.5,
      5.0,
      DEFAULT_GLOBAL_STRATEGY_CONFIG.trailingAtrMultiplier
    ),
    hardSquareOffIndexIst: sanitizeHhmm(
      src.hardSquareOffIndexIst,
      DEFAULT_GLOBAL_STRATEGY_CONFIG.hardSquareOffIndexIst
    ),
    hardSquareOffMcxIst: sanitizeHhmm(
      src.hardSquareOffMcxIst,
      DEFAULT_GLOBAL_STRATEGY_CONFIG.hardSquareOffMcxIst
    ),
  };
}

export function validateGlobalStrategyConfig(
  raw: Partial<GlobalStrategyConfig>
): GlobalStrategyValidationResult {
  const errors: Record<string, string> = {};

  if (!Number.isFinite(Number(raw.capitalInr)) || Number(raw.capitalInr) < 10_000) {
    errors.capitalInr = 'Capital must be at least ₹10,000.';
  }
  if (raw.dailyLossLimitMode === 'PCT') {
    const pct = Number(raw.dailyLossLimitPct);
    if (!Number.isFinite(pct) || pct < 0.1 || pct > 25) {
      errors.dailyLossLimitPct = 'Daily loss limit % must be between 0.1% and 25%.';
    }
  } else {
    const inr = Number(raw.dailyLossLimitInr);
    if (!Number.isFinite(inr) || inr < 100 || inr > 10_000_000) {
      errors.dailyLossLimitInr = 'Daily loss limit (₹) must be between ₹100 and ₹1,00,00,000.';
    }
  }

  const lockR = Number(raw.profitLockTriggerR);
  if (!Number.isFinite(lockR) || lockR < 0.5 || lockR > 20) {
    errors.profitLockTriggerR = 'Profit-lock trigger R must be between 0.5R and 20R.';
  }
  const lockPct = Number(raw.profitLockPct);
  if (!Number.isFinite(lockPct) || lockPct < 10 || lockPct > 95) {
    errors.profitLockPct = 'Locked peak profit % must be between 10% and 95%.';
  }
  const chargesPct = Number(raw.estimatedChargesBufferPct);
  if (!Number.isFinite(chargesPct) || chargesPct < 0 || chargesPct > 50) {
    errors.estimatedChargesBufferPct = 'Estimated charges buffer must be between 0% and 50%.';
  }
  const maxSl = Number(raw.maxConsecutiveSls);
  if (!Number.isFinite(maxSl) || maxSl < 1 || maxSl > 10 || !Number.isInteger(maxSl)) {
    errors.maxConsecutiveSls = 'Max consecutive SLs must be a whole number between 1 and 10.';
  }
  const cooldown = Number(raw.reentryCooldownMinutes);
  if (!Number.isFinite(cooldown) || cooldown < 0 || cooldown > 240) {
    errors.reentryCooldownMinutes = 'Re-entry cooldown must be between 0 and 240 minutes.';
  }
  const baseLots = Number(raw.baseLots);
  if (!Number.isFinite(baseLots) || baseLots < 1 || baseLots > 100 || !Number.isInteger(baseLots)) {
    errors.baseLots = 'Base lots must be a whole number between 1 and 100.';
  }
  const riskPct = Number(raw.riskPctPerTrade);
  if (!Number.isFinite(riskPct) || riskPct < 0.1 || riskPct > 10) {
    errors.riskPctPerTrade = 'Risk % per trade must be between 0.1% and 10%.';
  }
  const atrMult = Number(raw.initialSlAtrMultiplier);
  if (!Number.isFinite(atrMult) || atrMult < 0.5 || atrMult > 5) {
    errors.initialSlAtrMultiplier = 'Initial SL ATR multiplier must be between 0.5x and 5.0x.';
  }
  const beRr = Number(raw.breakevenTriggerRr);
  if (!Number.isFinite(beRr) || beRr < 0.3 || beRr > 5) {
    errors.breakevenTriggerRr = 'Breakeven trigger R:R must be between 0.3 and 5.0.';
  }
  const partialPct = Number(raw.partialExitPct);
  if (!Number.isFinite(partialPct) || partialPct < 10 || partialPct > 90) {
    errors.partialExitPct = 'Partial exit % must be between 10% and 90%.';
  }
  const partialRr = Number(raw.partialExitTriggerRr);
  if (!Number.isFinite(partialRr) || partialRr < 0.5 || partialRr > 10) {
    errors.partialExitTriggerRr = 'Partial exit R:R must be between 0.5 and 10.0.';
  }
  const trailMult = Number(raw.trailingAtrMultiplier);
  if (!Number.isFinite(trailMult) || trailMult < 0.5 || trailMult > 5) {
    errors.trailingAtrMultiplier = 'Trailing ATR multiplier must be between 0.5x and 5.0x.';
  }

  for (const sym of MANAGED_ENGINE_SYMBOLS) {
    const ov = raw.symbolOverrides?.[sym.key];
    if (ov) {
      if (
        !Number.isFinite(Number(ov.lotMultiplier)) ||
        Number(ov.lotMultiplier) < 0.25 ||
        Number(ov.lotMultiplier) > 10
      ) {
        errors[`symbolOverrides.${sym.key}.lotMultiplier`] =
          `${sym.label} lot multiplier must be between 0.25x and 10x.`;
      }
      if (
        !Number.isFinite(Number(ov.maxSlippagePct)) ||
        Number(ov.maxSlippagePct) < 0.05 ||
        Number(ov.maxSlippagePct) > 5
      ) {
        errors[`symbolOverrides.${sym.key}.maxSlippagePct`] =
          `${sym.label} max slippage % must be between 0.05% and 5%.`;
      }
    }
  }

  return {
    valid: Object.keys(errors).length === 0,
    errors,
  };
}

export function resolveEffectiveDailyLossLimitInr(cfg: GlobalStrategyConfig): number {
  if (cfg.dailyLossLimitMode === 'PCT') {
    return round2(Math.max(100, (cfg.capitalInr * cfg.dailyLossLimitPct) / 100));
  }
  return round2(Math.max(100, cfg.dailyLossLimitInr));
}

export function resolveRiskUnitInr(cfg: GlobalStrategyConfig): number {
  const fromRiskPct = (cfg.capitalInr * cfg.riskPctPerTrade) / 100;
  return round2(Math.max(100, fromRiskPct));
}

export function resolveSymbolEffectiveLotsAndSlippage(
  cfg: GlobalStrategyConfig,
  symbol: string,
  maxAllowedLotsCap = 10
): {
  managedSymbol: ManagedEngineSymbol;
  effectiveLots: number;
  lotMultiplier: number;
  maxSlippagePct: number;
} {
  const managedSymbol = normalizeManagedEngineSymbol(symbol);
  const ov = cfg.symbolOverrides?.[managedSymbol] || {
    lotMultiplier: 1,
    maxSlippagePct: 0.5,
  };
  const scaled = Math.max(1, Math.round(cfg.baseLots * ov.lotMultiplier));
  const capped = Math.max(1, Math.min(scaled, Math.max(1, Math.floor(maxAllowedLotsCap))));
  return {
    managedSymbol,
    effectiveLots: capped,
    lotMultiplier: ov.lotMultiplier,
    maxSlippagePct: ov.maxSlippagePct,
  };
}

/**
 * Derives legacy `admin_inputs` synchronized from `global_strategy` so all
 * existing modules reading `admin_inputs` / `auto_computed` stay coherent.
 */
export function syncAdminInputsFromGlobalStrategy(
  currentInputs: AdminStrategyInputs,
  globalStrategy: GlobalStrategyConfig
): AdminStrategyInputs {
  const safeG = sanitizeGlobalStrategyConfig(globalStrategy);
  const maxDailyLoss = resolveEffectiveDailyLossLimitInr(safeG);
  const dailyTarget = Math.max(100, currentInputs.daily_profit_target || 5000);
  const rrRatio = clampFloat(maxDailyLoss / dailyTarget, 0.05, 2.0, 0.5);

  return sanitizeAdminStrategyInputs({
    ...currentInputs,
    charges_buffer_pct: safeG.estimatedChargesBufferPct,
    risk_reward_ratio: rrRatio,
    pause_after_target: !safeG.disableDailyTargetCap,
    pause_after_max_loss: safeG.enforceDailyLossLimit,
    monotonic_tsl_enforced: true,
  });
}

/**
 * Strict fail-closed validation — rejects negative/zero targets, lot sizes,
 * average target points, or out-of-range ratios/percentages.
 */
export function validateAdminStrategyInputs(
  inputs: Partial<AdminStrategyInputs>
): StrategyValidationResult {
  const errors: Partial<Record<keyof AdminStrategyInputs, string>> = {};

  const dailyTarget = Number(inputs.daily_profit_target);
  if (!Number.isFinite(dailyTarget) || dailyTarget <= 0) {
    errors.daily_profit_target = 'Daily profit target must be greater than ₹0.';
  } else if (dailyTarget > 10_000_000) {
    errors.daily_profit_target = 'Daily profit target cannot exceed ₹1,00,00,000.';
  }

  if (!inputs.instrument || !ALLOWED_STRATEGY_INSTRUMENTS.has(inputs.instrument)) {
    errors.instrument = 'Select a supported NSE/BSE F&O or MCX instrument.';
  }

  const lotSize = Number(inputs.lot_size);
  if (!Number.isFinite(lotSize) || lotSize <= 0 || !Number.isInteger(lotSize)) {
    errors.lot_size = 'Lot size must be a positive whole number.';
  } else if (lotSize > 50_000) {
    errors.lot_size = 'Lot size cannot exceed 50,000 units.';
  }

  const avgPoints = Number(inputs.avg_target_points);
  if (!Number.isFinite(avgPoints) || avgPoints <= 0) {
    errors.avg_target_points = 'Avg target points must be greater than 0.';
  } else if (avgPoints > 50_000) {
    errors.avg_target_points = 'Avg target points cannot exceed 50,000.';
  }

  const rr = Number(inputs.risk_reward_ratio);
  if (!Number.isFinite(rr) || rr <= 0 || rr > 2.0) {
    errors.risk_reward_ratio = 'Risk-to-reward multiplier must be between 0.05 and 2.00.';
  } else if (rr < 0.05) {
    errors.risk_reward_ratio = 'Risk-to-reward multiplier must be at least 0.05.';
  }

  const bufferPct = Number(inputs.charges_buffer_pct);
  if (!Number.isFinite(bufferPct) || bufferPct < 0 || bufferPct > 50) {
    errors.charges_buffer_pct = 'Brokerage & slippage buffer must be between 0% and 50%.';
  }

  const maxLots = Number(inputs.max_allowed_lots);
  if (!Number.isFinite(maxLots) || maxLots < 1 || !Number.isInteger(maxLots)) {
    errors.max_allowed_lots = 'Max allowed lots cap must be a whole number >= 1.';
  } else if (maxLots > 500) {
    errors.max_allowed_lots = 'Max allowed lots cap cannot exceed 500 lots.';
  }

  const minScore = Number(inputs.min_signal_score_pct);
  if (!Number.isFinite(minScore) || minScore < 50 || minScore > 100) {
    errors.min_signal_score_pct = 'Minimum signal score must be between 50% and 100%.';
  }

  return {
    valid: Object.keys(errors).length === 0,
    errors,
  };
}

/**
 * Normalizes and clamps raw/stored values into safe AdminStrategyInputs.
 */
export function sanitizeAdminStrategyInputs(
  raw?: Partial<AdminStrategyInputs> | null
): AdminStrategyInputs {
  const src = raw && typeof raw === 'object' ? raw : {};
  const instrument: StrategyInstrumentKey = ALLOWED_STRATEGY_INSTRUMENTS.has(
    String(src.instrument || '')
  )
    ? (src.instrument as StrategyInstrumentKey)
    : DEFAULT_ADMIN_STRATEGY_INPUTS.instrument;
  const preset = getInstrumentPreset(instrument);

  return {
    daily_profit_target: clampFloat(
      src.daily_profit_target,
      1,
      10_000_000,
      DEFAULT_ADMIN_STRATEGY_INPUTS.daily_profit_target
    ),
    instrument,
    lot_size: clampInt(src.lot_size, 1, 50_000, preset.defaultLotSize),
    avg_target_points: clampFloat(
      src.avg_target_points,
      0.05,
      50_000,
      preset.defaultAvgTargetPoints
    ),
    risk_reward_ratio: clampFloat(
      src.risk_reward_ratio,
      0.05,
      2.0,
      DEFAULT_ADMIN_STRATEGY_INPUTS.risk_reward_ratio
    ),
    charges_buffer_pct: clampFloat(
      src.charges_buffer_pct,
      0,
      50,
      DEFAULT_ADMIN_STRATEGY_INPUTS.charges_buffer_pct
    ),
    max_allowed_lots: clampInt(
      src.max_allowed_lots,
      1,
      500,
      DEFAULT_ADMIN_STRATEGY_INPUTS.max_allowed_lots
    ),
    min_signal_score_pct: clampInt(
      src.min_signal_score_pct,
      50,
      100,
      DEFAULT_ADMIN_STRATEGY_INPUTS.min_signal_score_pct
    ),
    pause_after_target:
      typeof src.pause_after_target === 'boolean'
        ? src.pause_after_target
        : DEFAULT_ADMIN_STRATEGY_INPUTS.pause_after_target,
    pause_after_max_loss:
      typeof src.pause_after_max_loss === 'boolean'
        ? src.pause_after_max_loss
        : DEFAULT_ADMIN_STRATEGY_INPUTS.pause_after_max_loss,
    monotonic_tsl_enforced: true,
  };
}

/**
 * Deterministic real-time auto-calculation engine.
 */
export function computeAutoStrategyParameters(
  inputs: AdminStrategyInputs
): AutoComputedStrategyParams {
  const safe = sanitizeAdminStrategyInputs(inputs);

  const gross_target = round2(safe.daily_profit_target * (1 + safe.charges_buffer_pct / 100));
  const perLotTargetValue = safe.avg_target_points * safe.lot_size;
  const rawLots = perLotTargetValue > 0 ? Math.floor(gross_target / perLotTargetValue) : 1;
  const calculated_lots = Math.max(1, Math.min(rawLots, safe.max_allowed_lots));
  const total_quantity = calculated_lots * safe.lot_size;
  const max_daily_loss = round2(safe.daily_profit_target * safe.risk_reward_ratio);
  const sl_points_per_trade = round2(max_daily_loss / total_quantity);
  const breakeven_trigger_pnl = round2(safe.daily_profit_target * 0.45);
  const profit_lock_trigger_pnl = round2(safe.daily_profit_target * 0.75);
  const max_lots_cap_hit = calculated_lots >= safe.max_allowed_lots;

  return {
    gross_target,
    calculated_lots,
    total_quantity,
    max_daily_loss,
    sl_points_per_trade,
    breakeven_trigger_pnl,
    profit_lock_trigger_pnl,
    max_lots_cap_hit,
  };
}

/**
 * Fail-closed monotonic trailing stop-loss guard:
 * SL can ONLY move in favor of the trade, never backward.
 */
export function enforceMonotonicTrailingSl(
  side: 'LONG' | 'SHORT',
  currentSl: number,
  candidateSl: number
): number {
  if (!Number.isFinite(currentSl)) return round2(candidateSl);
  if (!Number.isFinite(candidateSl)) return round2(currentSl);
  return side === 'LONG'
    ? round2(Math.max(currentSl, candidateSl))
    : round2(Math.min(currentSl, candidateSl));
}
