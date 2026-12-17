// ============================================================================
// CENTRALIZED ADMIN STRATEGY CONTROL PANEL — TYPES, PRESETS & AUTO-CALCULATION
// Dedicated Firestore Document: admin_config/trading_strategy
// Strictly additive module; does not alter any existing strategy/execution logic.
// ============================================================================

export type StrategyInstrumentKey =
  | 'NIFTY'
  | 'BANKNIFTY'
  | 'SENSEX'
  | 'FINNIFTY'
  | 'MCX_CRUDEOIL'
  | 'MCX_GOLDM'
  | 'MCX_NATURALGAS';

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
  updated_by: string;
  updated_by_uid?: string;
  created_at?: string | null;
  updated_at: string | null;
}

export interface StrategyValidationResult {
  valid: boolean;
  errors: Partial<Record<keyof AdminStrategyInputs, string>>;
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
  pause_after_target: true,
  pause_after_max_loss: true,
  monotonic_tsl_enforced: true,
};

function round2(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

export function getInstrumentPreset(instrument: string): StrategyInstrumentPreset {
  return (
    STRATEGY_INSTRUMENT_PRESETS.find((p) => p.key === instrument) ||
    STRATEGY_INSTRUMENT_PRESETS[0]
  );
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

  const clampFloat = (v: unknown, min: number, max: number, fallback: number): number => {
    const n = Number(v);
    if (!Number.isFinite(n)) return fallback;
    return round2(Math.min(max, Math.max(min, n)));
  };

  const clampInt = (v: unknown, min: number, max: number, fallback: number): number => {
    const n = Number(v);
    if (!Number.isFinite(n)) return fallback;
    return Math.round(Math.min(max, Math.max(min, n)));
  };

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
    // Fail-closed: monotonic trailing SL is strictly enforced
    monotonic_tsl_enforced: true,
  };
}

/**
 * Deterministic real-time auto-calculation engine.
 * Implements exact required formulas:
 *   gross_target = daily_profit_target * (1 + charges_buffer_pct / 100)
 *   calculated_lots = max(1, min(floor(gross_target / (avg_target_points * lot_size)), max_allowed_lots))
 *   max_daily_loss = daily_profit_target * risk_reward_ratio
 *   sl_points_per_trade = round(max_daily_loss / (calculated_lots * lot_size), 2)
 *   breakeven_trigger_pnl = daily_profit_target * 0.45
 *   profit_lock_trigger_pnl = daily_profit_target * 0.75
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
