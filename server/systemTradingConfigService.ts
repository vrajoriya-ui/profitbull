import { getDb } from './db';
import { foTradingEngine } from './foTradingEngine';
import { algoEngine } from './algoEngine';
import { sensexOptionsEngine } from './sensexOptionsEngine';
import { highVolumeOptionsEngine } from './highVolumeOptionsEngine';
import { directionalMomentumEngine } from './directionalMomentumEngine';
import { precisionTradingEngine } from './precisionTradingEngine';
import { drawdownTradeSettingsService } from './drawdownTradeSettingsService';
import { nifty50SectorOptionsEngine } from './nifty50SectorOptionsEngine';
import {
  mergeAdminConsoleStateInFirestore,
  readAdminConsoleStateFromFirestore,
  readGlobalAdminSettingsFromFirestore,
  writeGlobalAdminSettingsToFirestore,
  type FirestoreAdminConsoleStateDoc,
} from './firebaseAdminFirestore';
import type {
  CentralizedConfigReadiness,
  FoEntryConfluenceConfig,
  GlobalTradingMode,
  RuleSetsConfig,
  SensexScalpingSettingsConfig,
  StrategyModulesConfig,
  SystemTradingConfig,
} from '../src/types/scanner';
import {
  DEFAULT_RULE_SETS,
  DEFAULT_STRATEGY_MODULES,
  sanitizeRuleSets,
  sanitizeStrategyModules,
  setRuleSetsState,
  setStrategyModulesState,
} from './strategyModuleGate';
import {
  DEFAULT_FO_ENTRY_CONFLUENCE_CONFIG,
  sanitizeFoEntryConfluenceConfig,
} from './foEntryConfluenceRules';
import { adminTradingStrategyStore } from './adminTradingStrategyStore';
import { syncTradingViewRuleToggleFromGlobalConfig } from './tradingViewWebhookService';

// ============================================================================
// DEFAULT FINE-TUNED PROFIT EFFICIENCY SYSTEM TRADING CONFIG
// Persisted in SQLite `system_trading_config` table — survives admin logout & restarts
// ============================================================================

export const DEFAULT_SENSEX_SCALPING_CONFIG: SensexScalpingSettingsConfig = {
  sl_mode: 'FIXED_POINTS',
  fixed_sl_points: 20,
  limit_buffer_points: 1.5,
  max_spread_points: 2.5,
  post_sl_cooldown_min: 7,
  scalping_timeframe: '1m',
  adx_min_threshold: 18,
  volume_multiplier_min: 1.2,
  partial_exit_enabled: true,
};

export const DEFAULT_SYSTEM_TRADING_CONFIG: SystemTradingConfig = {
  // 0. Centralized Strategy Modules, Sensex Scalping & F&O Entry Confluence Controls
  strategy_modules: { ...DEFAULT_STRATEGY_MODULES },
  sensex_scalping: { ...DEFAULT_SENSEX_SCALPING_CONFIG },
  fo_entry_confluence: { ...DEFAULT_FO_ENTRY_CONFLUENCE_CONFIG },
  rule_sets: {
    ...DEFAULT_RULE_SETS,
    new_rules_items: { ...DEFAULT_RULE_SETS.new_rules_items },
  },

  // 1. Entry & Filters
  require_candle_close_confirmation: true,
  require_vwap_alignment: true,
  sideways_market_filter_enabled: true,
  min_risk_reward_ratio: 2.0,
  adx_period: 14,
  adx_min_threshold: 20,
  breakout_body_atr_multiplier: 1.2,
  min_signal_score: 85,
  volume_surge_multiplier: 1.5,
  rsi_bullish_min: 58,
  rsi_bullish_max: 68,
  rsi_bearish_min: 32,
  rsi_bearish_max: 42,
  block_opening_start_ist: '09:15',
  block_opening_end_ist: '09:25',
  nse_last_entry_time_ist: '15:10',
  mcx_last_entry_time_ist: '22:45',
  auto_square_off_time_ist: '15:15',
  mcx_square_off_time_ist: '23:15',
  enabled_segments: {
    NIFTY: true,
    BANKNIFTY: true,
    SENSEX: true,
    FINNIFTY: true,
    FO_STOCKS: true,
    MCX_COMMODITY: true,
  },

  // 2. Strike & Execution
  strike_selection_mode: 'ATM_OR_1_ITM',
  target_delta_min: 0.5,
  target_delta_max: 0.6,
  expiry_rollover_to_next_week: true,
  expiry_rollover_time_ist: '13:30',
  max_bid_ask_spread_pct: 0.5,
  order_execution_type: 'LIMIT_WITH_CHASE',
  limit_chase_tick_offset: 1,
  limit_chase_max_pct: 0.5,
  limit_chase_timeout_sec: 2,
  enableSpreadGuard: true,
  maxSpreadIndex: 1.5,
  maxSpreadMcx: 3.0,
  useLimitEntry: true,
  limitEntryBuffer: 1.0,
  limitCancelTimeoutSec: 4,
  auto_trading_enabled: true,
  scanner_enabled: true,

  // 3. Exits & Trailing
  initial_sl_atr_multiplier: 1.5,
  breakeven_trigger_rr: 1.0,
  breakeven_brokerage_buffer_inr: 2.0,
  partial_book_pct: 50,
  partial_book_rr: 1.5,
  runner_trail_mode: 'EMA9_OR_CHANDELIER_1ATR',
  chandelier_atr_multiplier: 1.0,
  time_exit_enabled: true,
  time_exit_candles: 4,
  time_exit_min_rr: 0.5,
  trailing_sl_enabled: true,

  // 4. Risk & Capital
  account_capital_inr: 100000,
  risk_per_trade_pct: 1.0,
  max_risk_per_trade_inr: 1000,
  max_trades_per_day: 3,
  max_open_positions: 2,
  max_concurrent_trades: 2,
  max_consecutive_losses: 2,
  cooldown_after_2_losses_min: 60,
  daily_max_loss_inr: 1500,
  daily_profit_target_inr: 5000,
  daily_profit_lock_trigger_pct: 3.0,
  daily_profit_lock_protect_pct: 50,
  profit_trail_mode: 'STEP_TRAIL',
  trail_step_trigger_inr: 1000,
  trail_step_raise_inr: 500,
  trailing_buffer_inr: 500,
  slippage_buffer_inr: 50,
  admin_target_enforced: false,
  no_recovery_averaging: true,
  drawdown_mode_enabled: false,
  drawdown_trade_count: 5,
  drawdown_lot_size: 1,
  custom_lot_size_override: null,
  quantity_multiplier: 1,

  // 5. System & Polling Preferences
  auto_refresh_interval_sec: 10,
  notifications_audio_enabled: true,
  notifications_vibration_enabled: true,
  notifications_browser_enabled: false,

  // Metadata
  version: 1,
  updatedBy: 'system',
  updatedAt: new Date().toISOString(),
};

const HHMM_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

function sanitizeHhmm(val: unknown, fallback: string): string {
  const s = String(val ?? '').trim();
  return HHMM_RE.test(s) ? s : fallback;
}

function clampNum(
  val: unknown,
  min: number,
  max: number,
  fallback: number,
  roundInt = false
): number {
  const n = typeof val === 'number' ? val : Number(val);
  if (!Number.isFinite(n)) return fallback;
  const clamped = Math.min(max, Math.max(min, n));
  return roundInt ? Math.round(clamped) : Number(clamped.toFixed(2));
}

function sanitizeBool(val: unknown, fallback: boolean): boolean {
  return typeof val === 'boolean' ? val : fallback;
}

class SystemTradingConfigService {
  private schemaReady = false;
  private lastCloudHydratedAt: string | null = null;
  private persistentConfigReady = false;
  private persistentConfigError: string | null = null;

  public isPersistentConfigReady(): boolean {
    return this.persistentConfigReady;
  }

  public markPersistentConfigFailed(errorMessage: string): void {
    this.persistentConfigReady = false;
    this.persistentConfigError = String(errorMessage || 'Persistent configuration failed to load.');
  }

  public getConfigReadiness(): CentralizedConfigReadiness {
    const cfg = this.getConfig();
    return {
      ready: this.persistentConfigReady,
      failClosedBlocked: !this.persistentConfigReady,
      source: this.persistentConfigReady ? 'FIRESTORE_SYNCED' : 'FAIL_CLOSED_UNLOADED',
      lastSyncedAt: this.lastCloudHydratedAt,
      error: this.persistentConfigError,
      configVersion: Number(cfg.version || 1),
      dailyProfitTargetInr: Number(cfg.daily_profit_target_inr || 5000),
    };
  }

  public ensureSchema(): void {
    if (this.schemaReady) return;
    const db = getDb();
    db.exec(`
      CREATE TABLE IF NOT EXISTS system_trading_config (
        id TEXT PRIMARY KEY,
        config_json TEXT NOT NULL,
        version INTEGER NOT NULL DEFAULT 1,
        updated_by TEXT NOT NULL DEFAULT 'system',
        updated_at TEXT NOT NULL
      );
    `);

    const existing = db
      .prepare(`SELECT id FROM system_trading_config WHERE id = 'global' LIMIT 1`)
      .get() as { id: string } | undefined;

    if (!existing) {
      const nowIso = new Date().toISOString();
      const seeded: SystemTradingConfig = {
        ...DEFAULT_SYSTEM_TRADING_CONFIG,
        updatedAt: nowIso,
      };
      // Seed drawdown fields from existing Drawdown_Trade_Settings if already configured
      try {
        const dd = drawdownTradeSettingsService.getSettings();
        seeded.drawdown_mode_enabled = dd.is_enabled;
        seeded.drawdown_trade_count = dd.drawdown_trade_count;
        seeded.drawdown_lot_size = dd.drawdown_lot_size;
      } catch {
        // Use defaults
      }
      db.prepare(
        `INSERT INTO system_trading_config (id, config_json, version, updated_by, updated_at)
         VALUES ('global', ?, 1, 'system', ?)`
      ).run(JSON.stringify(seeded), nowIso);
    }

    this.schemaReady = true;
  }

  public getConfig(): SystemTradingConfig {
    this.ensureSchema();
    const db = getDb();
    const row = db
      .prepare(`SELECT config_json, version, updated_by, updated_at FROM system_trading_config WHERE id = 'global' LIMIT 1`)
      .get() as
      | { config_json: string; version: number; updated_by: string; updated_at: string }
      | undefined;

    if (!row) {
      return { ...DEFAULT_SYSTEM_TRADING_CONFIG, updatedAt: new Date().toISOString() };
    }

    try {
      const parsed = JSON.parse(row.config_json) as Partial<SystemTradingConfig>;
      return this.mergeAndSanitize(parsed, DEFAULT_SYSTEM_TRADING_CONFIG, {
        version: Number(row.version || 1),
        updatedBy: String(row.updated_by || 'system'),
        updatedAt: String(row.updated_at || new Date().toISOString()),
      });
    } catch {
      return {
        ...DEFAULT_SYSTEM_TRADING_CONFIG,
        version: Number(row.version || 1),
        updatedBy: String(row.updated_by || 'system'),
        updatedAt: String(row.updated_at || new Date().toISOString()),
      };
    }
  }

  private mergeAndSanitize(
    patch: Partial<SystemTradingConfig>,
    base: SystemTradingConfig,
    meta: { version: number; updatedBy: string; updatedAt: string }
  ): SystemTradingConfig {
    const segPatch = (patch.enabled_segments || {}) as Partial<SystemTradingConfig['enabled_segments']>;
    const baseModules: StrategyModulesConfig = sanitizeStrategyModules(
      base.strategy_modules,
      DEFAULT_STRATEGY_MODULES
    );
    const mergedModules: StrategyModulesConfig = sanitizeStrategyModules(
      patch.strategy_modules,
      baseModules
    );
    const baseSensex: SensexScalpingSettingsConfig = {
      ...DEFAULT_SENSEX_SCALPING_CONFIG,
      ...(base.sensex_scalping || {}),
    };
    const sensexPatch = (patch.sensex_scalping || {}) as Partial<SensexScalpingSettingsConfig>;
    const mergedSensex: SensexScalpingSettingsConfig = {
      sl_mode:
        sensexPatch.sl_mode === 'ATR_1X'
          ? 'ATR_1X'
          : sensexPatch.sl_mode === 'FIXED_POINTS'
          ? 'FIXED_POINTS'
          : baseSensex.sl_mode,
      fixed_sl_points: clampNum(sensexPatch.fixed_sl_points, 10, 40, baseSensex.fixed_sl_points),
      limit_buffer_points: clampNum(
        sensexPatch.limit_buffer_points,
        0.05,
        10.0,
        baseSensex.limit_buffer_points
      ),
      max_spread_points: clampNum(
        sensexPatch.max_spread_points,
        0.5,
        10.0,
        baseSensex.max_spread_points
      ),
      post_sl_cooldown_min: clampNum(
        sensexPatch.post_sl_cooldown_min,
        5,
        15,
        baseSensex.post_sl_cooldown_min,
        true
      ),
      scalping_timeframe:
        sensexPatch.scalping_timeframe === '3m'
          ? '3m'
          : sensexPatch.scalping_timeframe === '1m'
          ? '1m'
          : baseSensex.scalping_timeframe,
      adx_min_threshold: clampNum(
        sensexPatch.adx_min_threshold,
        10,
        35,
        baseSensex.adx_min_threshold
      ),
      volume_multiplier_min: clampNum(
        sensexPatch.volume_multiplier_min,
        1.0,
        3.0,
        baseSensex.volume_multiplier_min
      ),
      partial_exit_enabled: sanitizeBool(
        sensexPatch.partial_exit_enabled,
        baseSensex.partial_exit_enabled
      ),
    };
    const baseFoConfluence: FoEntryConfluenceConfig = sanitizeFoEntryConfluenceConfig(
      base.fo_entry_confluence,
      DEFAULT_FO_ENTRY_CONFLUENCE_CONFIG
    );
    const mergedFoConfluence: FoEntryConfluenceConfig = sanitizeFoEntryConfluenceConfig(
      patch.fo_entry_confluence,
      baseFoConfluence
    );
    const baseRuleSets: RuleSetsConfig = sanitizeRuleSets(
      base.rule_sets,
      {
        ...DEFAULT_RULE_SETS,
        new_rules_items: {
          ...DEFAULT_RULE_SETS.new_rules_items,
          fo_price_action_confluence: baseFoConfluence.enabled,
        },
      },
      mergedModules
    );
    const mergedRuleSets: RuleSetsConfig = sanitizeRuleSets(
      patch.rule_sets,
      baseRuleSets,
      mergedModules
    );
    // Keep fo_entry_confluence.enabled cleanly aligned with its independent toggle
    if (
      patch.rule_sets?.new_rules_items?.fo_price_action_confluence !== undefined &&
      patch.fo_entry_confluence?.enabled === undefined
    ) {
      mergedFoConfluence.enabled = Boolean(
        patch.rule_sets.new_rules_items.fo_price_action_confluence
      );
    } else if (
      patch.fo_entry_confluence?.enabled !== undefined &&
      patch.rule_sets?.new_rules_items?.fo_price_action_confluence === undefined
    ) {
      mergedRuleSets.new_rules_items.fo_price_action_confluence = Boolean(
        patch.fo_entry_confluence.enabled
      );
    }
    const deltaMin = clampNum(patch.target_delta_min, 0.25, 0.75, base.target_delta_min);
    const rawDeltaMax = clampNum(patch.target_delta_max, 0.3, 0.9, base.target_delta_max);
    const deltaMax = Math.max(deltaMin + 0.05, rawDeltaMax);

    const capital = clampNum(patch.account_capital_inr, 10000, 100000000, base.account_capital_inr, true);
    const riskPct = clampNum(patch.risk_per_trade_pct, 0.25, 5.0, base.risk_per_trade_pct);
    const computedRiskInr = Math.round((capital * riskPct) / 100);
    const maxRiskInr =
      patch.max_risk_per_trade_inr !== undefined
        ? clampNum(patch.max_risk_per_trade_inr, 200, 100000, computedRiskInr, true)
        : computedRiskInr;
    const rawConcurrentInput =
      patch.max_concurrent_trades !== undefined
        ? patch.max_concurrent_trades
        : patch.max_open_positions;
    const baseConcurrent = base.max_concurrent_trades ?? base.max_open_positions ?? 2;
    const maxConcurrentTrades = clampNum(rawConcurrentInput, 1, 10, baseConcurrent, true);

    return {
      // 0. Centralized Strategy Modules, Sensex Scalping, F&O Entry Confluence & Rule Sets Controls
      strategy_modules: mergedModules,
      sensex_scalping: mergedSensex,
      fo_entry_confluence: mergedFoConfluence,
      rule_sets: mergedRuleSets,

      // 1. Entry & Filters
      require_candle_close_confirmation: sanitizeBool(
        patch.require_candle_close_confirmation,
        base.require_candle_close_confirmation
      ),
      require_vwap_alignment: sanitizeBool(patch.require_vwap_alignment, base.require_vwap_alignment),
      sideways_market_filter_enabled: sanitizeBool(
        patch.sideways_market_filter_enabled,
        base.sideways_market_filter_enabled
      ),
      min_risk_reward_ratio: clampNum(
        patch.min_risk_reward_ratio,
        2.0,
        10.0,
        Math.max(2.0, base.min_risk_reward_ratio)
      ),
      adx_period: clampNum(patch.adx_period, 7, 30, base.adx_period, true),
      adx_min_threshold: clampNum(patch.adx_min_threshold, 10, 45, base.adx_min_threshold),
      breakout_body_atr_multiplier: clampNum(
        patch.breakout_body_atr_multiplier,
        0.5,
        3.0,
        base.breakout_body_atr_multiplier
      ),
      min_signal_score: clampNum(patch.min_signal_score, 50, 100, base.min_signal_score, true),
      volume_surge_multiplier: clampNum(
        patch.volume_surge_multiplier,
        1.0,
        5.0,
        base.volume_surge_multiplier
      ),
      rsi_bullish_min: clampNum(patch.rsi_bullish_min, 45, 65, base.rsi_bullish_min),
      rsi_bullish_max: clampNum(patch.rsi_bullish_max, 62, 85, base.rsi_bullish_max),
      rsi_bearish_min: clampNum(patch.rsi_bearish_min, 15, 40, base.rsi_bearish_min),
      rsi_bearish_max: clampNum(patch.rsi_bearish_max, 35, 55, base.rsi_bearish_max),
      block_opening_start_ist: sanitizeHhmm(
        patch.block_opening_start_ist,
        base.block_opening_start_ist
      ),
      block_opening_end_ist: sanitizeHhmm(patch.block_opening_end_ist, base.block_opening_end_ist),
      nse_last_entry_time_ist: sanitizeHhmm(
        patch.nse_last_entry_time_ist,
        base.nse_last_entry_time_ist
      ),
      mcx_last_entry_time_ist: sanitizeHhmm(
        patch.mcx_last_entry_time_ist,
        base.mcx_last_entry_time_ist
      ),
      auto_square_off_time_ist: sanitizeHhmm(
        patch.auto_square_off_time_ist,
        base.auto_square_off_time_ist
      ),
      mcx_square_off_time_ist: sanitizeHhmm(
        patch.mcx_square_off_time_ist,
        base.mcx_square_off_time_ist
      ),
      enabled_segments: {
        NIFTY: sanitizeBool(segPatch.NIFTY, base.enabled_segments.NIFTY),
        BANKNIFTY: sanitizeBool(segPatch.BANKNIFTY, base.enabled_segments.BANKNIFTY),
        SENSEX: sanitizeBool(segPatch.SENSEX, base.enabled_segments.SENSEX),
        FINNIFTY: sanitizeBool(segPatch.FINNIFTY, base.enabled_segments.FINNIFTY),
        FO_STOCKS: sanitizeBool(segPatch.FO_STOCKS, base.enabled_segments.FO_STOCKS),
        MCX_COMMODITY: sanitizeBool(segPatch.MCX_COMMODITY, base.enabled_segments.MCX_COMMODITY),
      },

      // 2. Strike & Execution
      strike_selection_mode: 'ATM_OR_1_ITM',
      target_delta_min: deltaMin,
      target_delta_max: Number(Math.min(0.9, deltaMax).toFixed(2)),
      expiry_rollover_to_next_week: sanitizeBool(
        patch.expiry_rollover_to_next_week,
        base.expiry_rollover_to_next_week
      ),
      expiry_rollover_time_ist: sanitizeHhmm(
        patch.expiry_rollover_time_ist,
        base.expiry_rollover_time_ist
      ),
      max_bid_ask_spread_pct: clampNum(
        patch.max_bid_ask_spread_pct,
        0.2,
        10.0,
        base.max_bid_ask_spread_pct
      ),
      order_execution_type:
        patch.order_execution_type === 'MARKET' ? 'MARKET' : 'LIMIT_WITH_CHASE',
      limit_chase_tick_offset: clampNum(
        patch.limit_chase_tick_offset,
        1,
        5,
        base.limit_chase_tick_offset,
        true
      ),
      limit_chase_max_pct: clampNum(patch.limit_chase_max_pct, 0.1, 2.0, base.limit_chase_max_pct),
      limit_chase_timeout_sec: clampNum(
        patch.limit_chase_timeout_sec,
        1,
        10,
        base.limit_chase_timeout_sec,
        true
      ),
      enableSpreadGuard: sanitizeBool(patch.enableSpreadGuard, base.enableSpreadGuard ?? true),
      maxSpreadIndex: clampNum(patch.maxSpreadIndex, 0.05, 100, base.maxSpreadIndex ?? 1.5),
      maxSpreadMcx: clampNum(patch.maxSpreadMcx, 0.05, 100, base.maxSpreadMcx ?? 3.0),
      useLimitEntry: sanitizeBool(patch.useLimitEntry, base.useLimitEntry ?? true),
      limitEntryBuffer: clampNum(patch.limitEntryBuffer, 0, 50, base.limitEntryBuffer ?? 1.0),
      limitCancelTimeoutSec: clampNum(
        patch.limitCancelTimeoutSec,
        1,
        60,
        base.limitCancelTimeoutSec ?? 4,
        true
      ),
      auto_trading_enabled: sanitizeBool(patch.auto_trading_enabled, base.auto_trading_enabled),
      scanner_enabled: sanitizeBool(patch.scanner_enabled, base.scanner_enabled),

      // 3. Exits & Trailing
      initial_sl_atr_multiplier: clampNum(
        patch.initial_sl_atr_multiplier,
        0.5,
        3.5,
        base.initial_sl_atr_multiplier
      ),
      breakeven_trigger_rr: clampNum(patch.breakeven_trigger_rr, 0.5, 2.0, base.breakeven_trigger_rr),
      breakeven_brokerage_buffer_inr: clampNum(
        patch.breakeven_brokerage_buffer_inr,
        0.5,
        15.0,
        base.breakeven_brokerage_buffer_inr
      ),
      partial_book_pct: clampNum(patch.partial_book_pct, 25, 75, base.partial_book_pct, true),
      partial_book_rr: clampNum(patch.partial_book_rr, 1.0, 4.0, base.partial_book_rr),
      runner_trail_mode:
        patch.runner_trail_mode === '5m_EMA_9' ? '5m_EMA_9' : 'EMA9_OR_CHANDELIER_1ATR',
      chandelier_atr_multiplier: clampNum(
        patch.chandelier_atr_multiplier,
        0.5,
        3.0,
        base.chandelier_atr_multiplier
      ),
      time_exit_enabled: sanitizeBool(patch.time_exit_enabled, base.time_exit_enabled),
      time_exit_candles: clampNum(patch.time_exit_candles, 3, 25, base.time_exit_candles, true),
      time_exit_min_rr: clampNum(patch.time_exit_min_rr, 0.2, 1.5, base.time_exit_min_rr),
      trailing_sl_enabled: sanitizeBool(patch.trailing_sl_enabled, base.trailing_sl_enabled),

      // 4. Risk & Capital
      account_capital_inr: capital,
      risk_per_trade_pct: riskPct,
      max_risk_per_trade_inr: maxRiskInr,
      max_trades_per_day: clampNum(patch.max_trades_per_day, 1, 100, base.max_trades_per_day, true),
      max_open_positions: maxConcurrentTrades,
      max_concurrent_trades: maxConcurrentTrades,
      max_consecutive_losses: clampNum(
        patch.max_consecutive_losses,
        1,
        5,
        base.max_consecutive_losses,
        true
      ),
      cooldown_after_2_losses_min: clampNum(
        patch.cooldown_after_2_losses_min,
        5,
        240,
        base.cooldown_after_2_losses_min,
        true
      ),
      daily_max_loss_inr: clampNum(patch.daily_max_loss_inr, 300, 500000, base.daily_max_loss_inr, true),
      daily_profit_target_inr: clampNum(
        patch.daily_profit_target_inr,
        100,
        10000000,
        base.daily_profit_target_inr || 5000,
        true
      ),
      daily_profit_lock_trigger_pct: clampNum(
        patch.daily_profit_lock_trigger_pct,
        0.5,
        20.0,
        base.daily_profit_lock_trigger_pct
      ),
      daily_profit_lock_protect_pct: clampNum(
        patch.daily_profit_lock_protect_pct,
        20,
        90,
        base.daily_profit_lock_protect_pct,
        true
      ),
      profit_trail_mode:
        patch.profit_trail_mode === 'FIXED_BUFFER'
          ? 'FIXED_BUFFER'
          : patch.profit_trail_mode === 'STEP_TRAIL'
          ? 'STEP_TRAIL'
          : base.profit_trail_mode || 'STEP_TRAIL',
      trail_step_trigger_inr: clampNum(
        patch.trail_step_trigger_inr,
        100,
        500000,
        base.trail_step_trigger_inr || 1000,
        true
      ),
      trail_step_raise_inr: clampNum(
        patch.trail_step_raise_inr,
        50,
        450000,
        base.trail_step_raise_inr || 500,
        true
      ),
      trailing_buffer_inr: clampNum(
        patch.trailing_buffer_inr,
        50,
        500000,
        base.trailing_buffer_inr || 500,
        true
      ),
      slippage_buffer_inr: clampNum(
        patch.slippage_buffer_inr,
        0,
        5000,
        base.slippage_buffer_inr ?? 50,
        true
      ),
      admin_target_enforced: sanitizeBool(
        patch.admin_target_enforced,
        Boolean(base.admin_target_enforced)
      ),
      no_recovery_averaging: sanitizeBool(patch.no_recovery_averaging, base.no_recovery_averaging),
      drawdown_mode_enabled: sanitizeBool(patch.drawdown_mode_enabled, base.drawdown_mode_enabled),
      drawdown_trade_count: clampNum(
        patch.drawdown_trade_count,
        1,
        50,
        base.drawdown_trade_count,
        true
      ),
      drawdown_lot_size: clampNum(patch.drawdown_lot_size, 1, 100, base.drawdown_lot_size, true),
      custom_lot_size_override:
        patch.custom_lot_size_override === null || patch.custom_lot_size_override === '' as any
          ? null
          : patch.custom_lot_size_override !== undefined
          ? clampNum(patch.custom_lot_size_override, 1, 100, 1, true)
          : base.custom_lot_size_override,
      quantity_multiplier: clampNum(
        patch.quantity_multiplier,
        1,
        20,
        base.quantity_multiplier || 1,
        true
      ),

      // 5. System & Polling Preferences
      auto_refresh_interval_sec: clampNum(
        patch.auto_refresh_interval_sec,
        5,
        60,
        base.auto_refresh_interval_sec || 10,
        true
      ),
      notifications_audio_enabled: sanitizeBool(
        patch.notifications_audio_enabled,
        base.notifications_audio_enabled
      ),
      notifications_vibration_enabled: sanitizeBool(
        patch.notifications_vibration_enabled,
        base.notifications_vibration_enabled
      ),
      notifications_browser_enabled: sanitizeBool(
        patch.notifications_browser_enabled,
        base.notifications_browser_enabled
      ),

      version: meta.version,
      updatedBy: meta.updatedBy,
      updatedAt: meta.updatedAt,
    };
  }

  /**
   * Saves the unified Master Trading Control Panel config to SQLite `system_trading_config`
   * and immediately propagates it across ALL active Paper and Live trading engines.
   */
  public saveAndApplyAll(
    patch: Partial<SystemTradingConfig>,
    actorEmail: string,
    options?: { explicitVersion?: number; updatedAtIso?: string }
  ): SystemTradingConfig {
    this.ensureSchema();
    const cur = this.getConfig();
    const nowIso = options?.updatedAtIso || new Date().toISOString();
    const nextVersion =
      options?.explicitVersion && Number.isFinite(options.explicitVersion)
        ? Math.max(Number(cur.version || 1), Math.round(options.explicitVersion))
        : Number(cur.version || 0) + 1;
    const cleanActor = String(actorEmail || 'admin').slice(0, 120);

    const next = this.mergeAndSanitize(patch, cur, {
      version: nextVersion,
      updatedBy: cleanActor,
      updatedAt: nowIso,
    });

    const db = getDb();
    db.prepare(
      `INSERT INTO system_trading_config (id, config_json, version, updated_by, updated_at)
       VALUES ('global', ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         config_json = excluded.config_json,
         version = excluded.version,
         updated_by = excluded.updated_by,
         updated_at = excluded.updated_at`
    ).run(JSON.stringify(next), next.version, next.updatedBy, next.updatedAt);

    this.syncAllEngines(next, cleanActor);
    return next;
  }

  /**
   * Awaits confirmation from Google Cloud Firestore (`/app_config/global_admin_settings`
   * and `/app_config/admin_console_state`) BEFORE updating the local SQLite cache and
   * active trading engines, guaranteeing settings survive Cloud Run restarts & scaling.
   */
  public async saveAndApplyAllPersistent(
    patch: Partial<SystemTradingConfig>,
    actorEmail: string,
    options?: {
      explicitVersion?: number;
      updatedAtIso?: string;
      globalTradingMode?: GlobalTradingMode;
    }
  ): Promise<SystemTradingConfig> {
    this.ensureSchema();
    const cur = this.getConfig();
    const nowIso = options?.updatedAtIso || new Date().toISOString();
    const nextVersion =
      options?.explicitVersion && Number.isFinite(options.explicitVersion)
        ? Math.max(Number(cur.version || 1), Math.round(options.explicitVersion))
        : Number(cur.version || 0) + 1;
    const cleanActor = String(actorEmail || 'admin').slice(0, 120);

    const candidate = this.mergeAndSanitize(patch, cur, {
      version: nextVersion,
      updatedBy: cleanActor,
      updatedAt: nowIso,
    });

    // Resolve current global trading mode if not explicitly provided
    let effectiveMode: GlobalTradingMode = options?.globalTradingMode === 'LIVE' ? 'LIVE' : 'PAPER';
    if (!options?.globalTradingMode) {
      try {
        const db = getDb();
        const modeRow = db
          .prepare(`SELECT trading_mode FROM Global_Trading_Mode WHERE id = 'global' LIMIT 1`)
          .get() as { trading_mode?: string } | undefined;
        if (modeRow?.trading_mode === 'LIVE') {
          effectiveMode = 'LIVE';
        }
      } catch {
        effectiveMode = 'PAPER';
      }
    }

    // Write directly to Firestore and await confirmation BEFORE returning success
    const persisted = await writeGlobalAdminSettingsToFirestore(
      candidate,
      effectiveMode,
      cleanActor
    );
    await mergeAdminConsoleStateInFirestore(
      {
        drawdownTradeSettings: {
          is_enabled: candidate.drawdown_mode_enabled,
          drawdown_trade_count: candidate.drawdown_trade_count,
          drawdown_lot_size: candidate.drawdown_lot_size,
          updatedBy: cleanActor,
          updatedAt: persisted.updatedAt,
        },
        version: persisted.version,
      },
      cleanActor
    );

    this.lastCloudHydratedAt = persisted.updatedAt;
    this.persistentConfigReady = true;
    this.persistentConfigError = null;
    return this.saveAndApplyAll(candidate, cleanActor, {
      explicitVersion: persisted.version,
      updatedAtIso: persisted.updatedAt,
    });
  }

  /**
   * Propagates the persistent DB config to every active Paper and Live engine.
   * Called both on server boot AND immediately upon saving in the Settings Console.
   */
  public syncAllEngines(cfg: SystemTradingConfig, actorEmail = 'system'): void {
    const effectiveDailyTargetInr = clampNum(
      cfg.daily_profit_target_inr,
      100,
      1000000,
      Math.max(500, Math.round((cfg.account_capital_inr * cfg.daily_profit_lock_trigger_pct) / 100)),
      true
    );
    const effectiveMaxConcurrent = clampNum(
      cfg.max_concurrent_trades ?? cfg.max_open_positions,
      1,
      10,
      2,
      true
    );
    // Fail-closed: if persistent cloud config has not successfully loaded yet, block auto-trading entries
    const effectiveAutoEnabled = this.persistentConfigReady ? cfg.auto_trading_enabled : false;
    const rawModules = sanitizeStrategyModules(cfg.strategy_modules, DEFAULT_STRATEGY_MODULES);
    const rawFoConfluence: FoEntryConfluenceConfig = sanitizeFoEntryConfluenceConfig(
      cfg.fo_entry_confluence,
      DEFAULT_FO_ENTRY_CONFLUENCE_CONFIG
    );
    const ruleSets: RuleSetsConfig = sanitizeRuleSets(
      cfg.rule_sets,
      {
        ...DEFAULT_RULE_SETS,
        new_rules_items: {
          ...DEFAULT_RULE_SETS.new_rules_items,
          fo_price_action_confluence: rawFoConfluence.enabled,
        },
      },
      rawModules
    );
    setStrategyModulesState(rawModules);
    setRuleSetsState(ruleSets);

    // DECOUPLED INDEPENDENT RULES:
    // Every existing rule and every new rule evaluates strictly by its OWN toggle.
    // Turning any rule OFF cleanly bypasses it without blocking or chaining any other rule.
    const modules: StrategyModulesConfig = { ...rawModules };

    const foConfluence: FoEntryConfluenceConfig = {
      ...rawFoConfluence,
      enabled: Boolean(ruleSets.new_rules_items.fo_price_action_confluence),
    };

    try {
      syncTradingViewRuleToggleFromGlobalConfig(
        Boolean(ruleSets.new_rules_items.tradingview_jay_ganesh_v3),
        actorEmail
      );
    } catch {
      // Non-fatal
    }

    const sensexScalp: SensexScalpingSettingsConfig = {
      ...DEFAULT_SENSEX_SCALPING_CONFIG,
      ...(cfg.sensex_scalping || {}),
    };
    const effectiveRiskPerTradeInr = Math.max(
      200,
      Math.min(
        Math.round((cfg.account_capital_inr * cfg.risk_per_trade_pct) / 100),
        cfg.max_risk_per_trade_inr
      )
    );
    // SINGLE SOURCE OF TRUTH FOR TRADE LOTS: Target & Respective Lots Calculation
    const targetCalculatedLots = adminTradingStrategyStore.getCalculatedLots();

    const effectiveCfg: SystemTradingConfig = {
      ...cfg,
      strategy_modules: rawModules,
      sensex_scalping: sensexScalp,
      fo_entry_confluence: foConfluence,
      rule_sets: ruleSets,
      auto_trading_enabled: effectiveAutoEnabled && modules.precision_rules_engine,
      daily_profit_target_inr: effectiveDailyTargetInr,
      max_concurrent_trades: effectiveMaxConcurrent,
      max_open_positions: effectiveMaxConcurrent,
      custom_lot_size_override: null,
      quantity_multiplier: 1,
    };

    // 1. Sync Upgraded Precision Engine
    try {
      precisionTradingEngine.applySystemTradingConfig(effectiveCfg, actorEmail);
    } catch {
      // Non-fatal
    }

    const profitLockSyncPayload = {
      dailyTargetAmount: effectiveDailyTargetInr,
      trailingMode: cfg.profit_trail_mode || 'STEP_TRAIL',
      trailStepTriggerInr: cfg.trail_step_trigger_inr ?? 1000,
      trailStepRaiseInr: cfg.trail_step_raise_inr ?? 500,
      trailingBufferInr: cfg.trailing_buffer_inr ?? 500,
      slippageBufferInr: cfg.slippage_buffer_inr ?? 50,
      adminEnforced: Boolean(cfg.admin_target_enforced),
    };

    // 2. Sync F&O Trading Engine (Qualified Stocks / Options)
    const qualifiedAutoEnabled = effectiveAutoEnabled && modules.qualified_stocks_options;
    try {
      foTradingEngine.updateStrategyConfig(
        {
          isAutoEnabled: qualifiedAutoEnabled,
          scannerEnabled: cfg.scanner_enabled,
          trailingSlEnabled: cfg.trailing_sl_enabled,
          riskRewardRatio: Math.max(2.0, cfg.min_risk_reward_ratio || 2.0),
          fixedLots: targetCalculatedLots,
          riskAmountPerTradeInr: effectiveRiskPerTradeInr,
          dailyLossLimitInr: cfg.daily_max_loss_inr,
          dailyProfitTargetInr: effectiveDailyTargetInr,
          profitTrailMode: profitLockSyncPayload.trailingMode,
          trailStepTriggerInr: profitLockSyncPayload.trailStepTriggerInr,
          trailStepRaiseInr: profitLockSyncPayload.trailStepRaiseInr,
          trailingBufferInr: profitLockSyncPayload.trailingBufferInr,
          slippageBufferInr: profitLockSyncPayload.slippageBufferInr,
          adminTargetEnforced: profitLockSyncPayload.adminEnforced,
          maxNormalTrades: cfg.max_trades_per_day,
          maxOpenPositions: effectiveMaxConcurrent,
          noRecoveryAveraging: cfg.no_recovery_averaging,
          squareOffTime: cfg.auto_square_off_time_ist,
          instruments: {
            NIFTY: cfg.enabled_segments.NIFTY,
            BANKNIFTY: cfg.enabled_segments.BANKNIFTY,
            FO_STOCKS: cfg.enabled_segments.FO_STOCKS,
            COMMODITY: cfg.enabled_segments.MCX_COMMODITY,
          },
        },
        actorEmail
      );
      foTradingEngine.setFoEntryConfluenceConfig(foConfluence);
    } catch {
      // Non-fatal
    }

    // 3. Sync Algo Engine
    try {
      algoEngine.setAlgoEnabled(qualifiedAutoEnabled);
      algoEngine.updateRiskSettings({
        maxOpenPositions: effectiveMaxConcurrent,
        trailingStopLossEnabled: cfg.trailing_sl_enabled,
        dailyProfitTargetInr: effectiveDailyTargetInr,
        profitLockConfig: profitLockSyncPayload,
      });
    } catch {
      // Non-fatal
    }

    // 4. Sync SENSEX Options Engine (BSE BFO) — strictly bound to Settings Console
    const sensexModuleEnabled = modules.sensex_options_scalping && cfg.enabled_segments.SENSEX;
    const sensexAutoEnabled = effectiveAutoEnabled && sensexModuleEnabled;
    try {
      sensexOptionsEngine.updateConfig(
        {
          enabled: sensexModuleEnabled,
          autoTradingEnabled: sensexAutoEnabled,
          lotQuantity: targetCalculatedLots,
          riskPerTradeInr: effectiveRiskPerTradeInr,
          trailingStopLossEnabled: cfg.trailing_sl_enabled,
          maxDailyLossInr: cfg.daily_max_loss_inr,
          maxOpenPositions: effectiveMaxConcurrent,
          maxDailyTrades: cfg.max_trades_per_day,
          riskRewardRatio: Math.max(2.0, cfg.min_risk_reward_ratio || 2.0),
          slMode: sensexScalp.sl_mode,
          fixedSlPoints: sensexScalp.fixed_sl_points,
          limitBufferPoints: sensexScalp.limit_buffer_points,
          maxSpreadPoints: sensexScalp.max_spread_points,
          postSlCooldownMinutes: sensexScalp.post_sl_cooldown_min,
          scalpingTimeframe: sensexScalp.scalping_timeframe,
          adxMinThreshold: sensexScalp.adx_min_threshold,
          volumeMultiplierMin: sensexScalp.volume_multiplier_min,
          partialExitEnabled: sensexScalp.partial_exit_enabled,
        },
        actorEmail
      );
      if (typeof (sensexOptionsEngine as any).setProfitLockConfig === 'function') {
        (sensexOptionsEngine as any).setProfitLockConfig(profitLockSyncPayload);
      } else if (typeof (sensexOptionsEngine as any).setDailyProfitTargetInr === 'function') {
        (sensexOptionsEngine as any).setDailyProfitTargetInr(effectiveDailyTargetInr);
      }
    } catch {
      // Non-fatal
    }

    // 5. Sync High Volume Options Engine
    const hvModuleEnabled = modules.high_vol_options_trail_sl;
    try {
      highVolumeOptionsEngine.updateConfig(
        {
          enabled: hvModuleEnabled,
          autoExecuteEnabled: effectiveAutoEnabled && hvModuleEnabled,
          defaultLots: targetCalculatedLots,
          maxOpenPositions: effectiveMaxConcurrent,
          maxDailyTrades: cfg.max_trades_per_day,
          maxSpreadPercent: cfg.max_bid_ask_spread_pct,
        },
        actorEmail
      );
      if (typeof (highVolumeOptionsEngine as any).setProfitLockConfig === 'function') {
        (highVolumeOptionsEngine as any).setProfitLockConfig(profitLockSyncPayload);
      } else if (typeof (highVolumeOptionsEngine as any).setDailyProfitTargetInr === 'function') {
        (highVolumeOptionsEngine as any).setDailyProfitTargetInr(effectiveDailyTargetInr);
      }
    } catch {
      // Non-fatal
    }

    // 6. Sync Directional Momentum Engine
    const dmModuleEnabled = modules.directional_momentum;
    try {
      directionalMomentumEngine.updateConfig(
        {
          enabled: dmModuleEnabled,
          autoExecuteEnabled: effectiveAutoEnabled && dmModuleEnabled,
          defaultLots: targetCalculatedLots,
          maxOpenPositions: effectiveMaxConcurrent,
          maxDailyTrades: cfg.max_trades_per_day,
          maxSpreadPercent: cfg.max_bid_ask_spread_pct,
          minVolumeSurgeRatio: cfg.volume_surge_multiplier,
          bullishRsiMin: cfg.rsi_bullish_min,
          bearishRsiMax: cfg.rsi_bearish_max,
        },
        actorEmail
      );
      if (typeof (directionalMomentumEngine as any).setProfitLockConfig === 'function') {
        (directionalMomentumEngine as any).setProfitLockConfig(profitLockSyncPayload);
      } else if (typeof (directionalMomentumEngine as any).setDailyProfitTargetInr === 'function') {
        (directionalMomentumEngine as any).setDailyProfitTargetInr(effectiveDailyTargetInr);
      }
    } catch {
      // Non-fatal
    }

    // 7. Sync Nifty 50 Sector Options Engine
    try {
      nifty50SectorOptionsEngine.updateConfig(
        {
          enabled: qualifiedAutoEnabled && cfg.enabled_segments.FO_STOCKS,
          maxConcurrentTrades: effectiveMaxConcurrent,
        },
        actorEmail
      );
    } catch {
      // Non-fatal
    }

    // 8. Sync Drawdown Trade Settings
    try {
      drawdownTradeSettingsService.updateSettings({
        is_enabled: cfg.drawdown_mode_enabled,
        drawdown_trade_count: cfg.drawdown_trade_count,
        drawdown_lot_size: cfg.drawdown_lot_size,
        actorEmail,
      });
    } catch {
      // Non-fatal
    }
  }

  /**
   * Reads the latest Admin Console configuration directly from Google Cloud Firestore
   * (`/app_config/global_admin_settings` and `/app_config/admin_console_state`).
   * Throws `FirestorePersistenceError` (HTTP 503/500) on read failure instead of
   * silently falling back to an empty/default object.
   */
  public async readLatestFromFirestoreStrict(
    actorEmail = 'firestore-sync'
  ): Promise<{
    hydrated: boolean;
    config: SystemTradingConfig;
    globalTradingMode: GlobalTradingMode;
    adminConsoleState: FirestoreAdminConsoleStateDoc | null;
  }> {
    this.ensureSchema();
    const [globalDoc, consoleStateDoc] = await Promise.all([
      readGlobalAdminSettingsFromFirestore(),
      readAdminConsoleStateFromFirestore(),
    ]);

    if (!globalDoc.exists || !globalDoc.data) {
      // First-run bootstrap on a brand-new database: seed initial doc in Firestore & await confirmation
      const localSeed = this.getConfig();
      const persisted = await writeGlobalAdminSettingsToFirestore(
        localSeed,
        'PAPER',
        actorEmail
      );
      const seededConfig = this.saveAndApplyAll(localSeed, actorEmail, {
        explicitVersion: persisted.version,
        updatedAtIso: persisted.updatedAt,
      });
      this.lastCloudHydratedAt = persisted.updatedAt;
      this.persistentConfigReady = true;
      this.persistentConfigError = null;
      return {
        hydrated: true,
        config: seededConfig,
        globalTradingMode: 'PAPER',
        adminConsoleState: consoleStateDoc.data,
      };
    }

    const decoded = globalDoc.data;
    const rawLotOverride = decoded.custom_lot_size_override;
    const patch: Partial<SystemTradingConfig> = {
      ...(decoded as Partial<SystemTradingConfig>),
      max_concurrent_trades:
        decoded.max_concurrent_trades !== undefined
          ? Number(decoded.max_concurrent_trades)
          : decoded.max_open_positions !== undefined
          ? Number(decoded.max_open_positions)
          : undefined,
      custom_lot_size_override:
        rawLotOverride === null ||
        rawLotOverride === undefined ||
        Number(rawLotOverride) === 0
          ? null
          : Number(rawLotOverride),
    };

    this.persistentConfigReady = true;
    this.persistentConfigError = null;
    const hydratedConfig = this.saveAndApplyAll(
      patch,
      typeof decoded.updatedByUid === 'string' && decoded.updatedByUid.trim()
        ? decoded.updatedByUid.trim()
        : actorEmail,
      {
        explicitVersion: globalDoc.version,
        updatedAtIso: globalDoc.updatedAt || new Date().toISOString(),
      }
    );
    this.lastCloudHydratedAt = new Date().toISOString();

    const effectiveMode: GlobalTradingMode =
      consoleStateDoc.data?.tradingMode?.tradingMode === 'LIVE' ||
      globalDoc.globalTradingMode === 'LIVE'
        ? 'LIVE'
        : 'PAPER';

    return {
      hydrated: true,
      config: hydratedConfig,
      globalTradingMode: effectiveMode,
      adminConsoleState: consoleStateDoc.data,
    };
  }

  /**
   * Fetches the single global configuration document directly from Firebase Firestore
   * (`/app_config/global_admin_settings`) via Firebase Admin SDK.
   */
  public async hydrateFromFirestoreCloud(
    actorEmail = 'firestore-sync'
  ): Promise<{
    hydrated: boolean;
    config: SystemTradingConfig;
    globalTradingMode?: GlobalTradingMode;
    adminConsoleState?: FirestoreAdminConsoleStateDoc | null;
  }> {
    return this.readLatestFromFirestoreStrict(actorEmail);
  }

  public getLastCloudHydratedAt(): string | null {
    return this.lastCloudHydratedAt;
  }

  public bootstrapAndSyncAllEngines(actorEmail = 'system-boot'): SystemTradingConfig {
    const cfg = this.getConfig();
    this.syncAllEngines(cfg, actorEmail);
    return cfg;
  }

  public async bootstrapAndSyncAllEnginesAsync(
    actorEmail = 'system-boot'
  ): Promise<{
    config: SystemTradingConfig;
    globalTradingMode: GlobalTradingMode;
    adminConsoleState: FirestoreAdminConsoleStateDoc | null;
  }> {
    const cloudResult = await this.readLatestFromFirestoreStrict(actorEmail);
    this.syncAllEngines(cloudResult.config, actorEmail);
    return {
      config: cloudResult.config,
      globalTradingMode: cloudResult.globalTradingMode,
      adminConsoleState: cloudResult.adminConsoleState,
    };
  }
}

export const systemTradingConfigService = new SystemTradingConfigService();
