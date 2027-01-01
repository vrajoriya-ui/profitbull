import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { getApp, getApps, initializeApp, type App } from 'firebase-admin/app';
import {
  FieldValue,
  getFirestore,
  Timestamp,
  type Firestore,
} from 'firebase-admin/firestore';
import type {
  GlobalTradingMode,
  SystemTradingConfig,
} from '../src/types/scanner';

// ============================================================================
// CENTRALIZED SERVER-SIDE FIREBASE ADMIN FIRESTORE CONNECTOR
// Always connects to the explicit Firestore database ID configured for ProfitBull
// (`ai-studio-profitbull-159a3a41-f553-4b3a-bcb5-5cabebffbe0c`), never `(default)`.
// Uses Application Default Credentials (ADC) with projectId only.
// ============================================================================

export const APP_CONFIG_COLLECTION = 'app_config';
export const GLOBAL_ADMIN_SETTINGS_DOC_ID = 'global_admin_settings';
export const ADMIN_CONSOLE_STATE_DOC_ID = 'admin_console_state';
export const TRADING_STATE_DOC_ID = 'trading_state';
export const SUBSCRIBERS_COLLECTION = 'subscribers';
export const SUBSCRIBER_EXECUTION_STATE_COLLECTION = 'subscriber_execution_state';
export const SUBSCRIBER_EXECUTION_STATUS_COLLECTION = 'subscriber_execution_status';

const MAX_SUBSCRIBERS_QUERY_LIMIT = 1000;
const HHMM_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

export type FirestorePersistenceErrorCode =
  | 'FIRESTORE_CONFIG_INVALID'
  | 'FIRESTORE_PERMISSION_DENIED'
  | 'FIRESTORE_UNAVAILABLE'
  | 'FIRESTORE_READ_FAILED'
  | 'FIRESTORE_WRITE_FAILED';

export class FirestorePersistenceError extends Error {
  public readonly statusCode: number;
  public readonly errorCode: FirestorePersistenceErrorCode;
  public readonly path: string;

  constructor(
    message: string,
    options: {
      statusCode?: number;
      errorCode?: FirestorePersistenceErrorCode;
      path: string;
      cause?: unknown;
    }
  ) {
    super(message);
    this.name = 'FirestorePersistenceError';
    this.statusCode = options.statusCode ?? 503;
    this.errorCode = options.errorCode ?? 'FIRESTORE_UNAVAILABLE';
    this.path = options.path;
    if (options.cause !== undefined) {
      (this as any).cause = options.cause;
    }
  }
}

export interface FirestoreAdminConsoleBrokerState {
  clientId: string;
  apiKeyEnc: string | null;
  mpinEnc: string | null;
  totpSecretEnc: string | null;
  verifiedStaticIpv4: string;
  staticIpVerified: boolean;
  verifiedAt: string | null;
  isConnected: boolean;
  accountName: string | null;
  lastConnectedAt: string | null;
  updatedBy: string;
  updatedAt: string;
}

export interface FirestoreAdminConsoleTradingModeState {
  tradingMode: GlobalTradingMode;
  previousMode: GlobalTradingMode | null;
  updatedBy: string;
  updatedAt: string;
  switchCount: number;
  lastSwitchReason: string | null;
}

export interface FirestoreAdminConsoleDrawdownState {
  is_enabled: boolean;
  drawdown_trade_count: number;
  drawdown_lot_size: number;
  updatedBy: string;
  updatedAt: string;
}

export interface FirestoreAdminConsoleManualLimitsState {
  dailyTradeLimit: number;
  tradeQuantityLots: number;
  applyToAllRules: boolean;
  updatedBy: string;
  updatedAt: string;
}

export interface FirestoreAdminConsoleBrokerMarketDataState {
  provider: string;
  enabled: boolean;
  updatedBy: string;
  updatedAt: string;
}

export interface FirestoreAdminConsoleStateDoc {
  tradingMode?: FirestoreAdminConsoleTradingModeState;
  brokerVault?: FirestoreAdminConsoleBrokerState;
  drawdownTradeSettings?: FirestoreAdminConsoleDrawdownState;
  manualTradeLimits?: FirestoreAdminConsoleManualLimitsState;
  brokerMarketData?: FirestoreAdminConsoleBrokerMarketDataState;
  nifty50SectorOptionsConfig?: Record<string, unknown>;
  subscribersInitialized?: boolean;
  version?: number;
  updatedBy?: string;
  updatedAt?: string;
}

export interface FirestoreSubscriberDoc {
  id: string;
  subscriberId: string | null;
  name: string | null;
  email: string;
  mobileNumber: string | null;
  subscriptionPlan: 'MONTHLY' | 'QUARTERLY' | null;
  subscriptionPlanName: string | null;
  validityMonths: 1 | 3 | null;
  subscriptionId: string | null;
  subscriptionStatus: 'ACTIVE' | 'EXPIRED' | 'SUSPENDED' | 'CANCELLED' | null;
  startDate: string | null;
  expiryDate: string | null;
  approvalStatus: 'APPROVED' | 'PENDING' | 'BLOCKED' | 'REJECTED';
  isActive: boolean;
  status: 'ACTIVE' | 'BLOCKED' | 'PENDING' | 'REJECTED' | 'EXPIRED';
  registeredDeviceId: string | null;
  registeredDeviceLabel: string | null;
  approvedAt: string | null;
  addedBy: string;
  notes: string | null;
  amountPaid: number;
  transactionId: string | null;
  passwordHash?: string | null;
  passwordUpdatedAt?: string | null;
  autoTradingEnabled?: boolean;
  autoTradingUpdatedAt?: string | null;
  autoTradingUpdatedBy?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface FirestoreSubscriberExecutionStateDoc {
  subscriberId: string;
  autoTradingEnabled: boolean;
  globalAutoTradingEnabled: boolean;
  executionMode: GlobalTradingMode;
  updatedBy: string;
  updatedAt: string;
}

interface FirebaseAppletConfigShape {
  projectId?: string;
  firestoreDatabaseId?: string;
}

let cachedAppletConfig: FirebaseAppletConfigShape | null = null;

function loadFirebaseAppletConfig(): FirebaseAppletConfigShape {
  if (cachedAppletConfig) return cachedAppletConfig;
  const moduleDir = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(moduleDir, '../firebase-applet-config.json'),
    path.resolve(process.cwd(), 'firebase-applet-config.json'),
  ];
  for (const filePath of candidates) {
    try {
      if (fs.existsSync(filePath)) {
        const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
        if (parsed && typeof parsed === 'object') {
          cachedAppletConfig = parsed as FirebaseAppletConfigShape;
          return cachedAppletConfig;
        }
      }
    } catch (err: any) {
      console.warn(
        `[Firestore Config] Failed to parse ${filePath}, falling back to env vars:`,
        err?.message || err
      );
    }
  }
  cachedAppletConfig = {};
  return cachedAppletConfig;
}

export const NAMED_FIRESTORE_DATABASE_ID =
  'ai-studio-profitbull-159a3a41-f553-4b3a-bcb5-5cabebffbe0c';

let cachedAdminApp: App | null = null;
let cachedAdminDb: Firestore | null = null;

function resolveFirestoreIdentifiers(): { projectId: string; databaseId: string } {
  const fileCfg = loadFirebaseAppletConfig();
  const projectId = String(
    fileCfg?.projectId ||
      process.env.FIREBASE_PROJECT_ID ||
      process.env.GCP_PROJECT_ID ||
      process.env.GOOGLE_CLOUD_PROJECT ||
      process.env.GCLOUD_PROJECT ||
      process.env.VITE_FIREBASE_PROJECT_ID ||
      ''
  ).trim();
  const rawDatabaseId = String(
    fileCfg?.firestoreDatabaseId ||
      process.env.FIRESTORE_DATABASE_ID ||
      process.env.FIREBASE_DATABASE_ID ||
      process.env.VITE_FIREBASE_DATABASE_ID ||
      NAMED_FIRESTORE_DATABASE_ID
  ).trim();
  const databaseId =
    !rawDatabaseId ||
    rawDatabaseId === 'remixed-firestore-database-id' ||
    rawDatabaseId === '(default)'
      ? NAMED_FIRESTORE_DATABASE_ID
      : rawDatabaseId;

  if (!projectId || projectId === 'remixed-project-id' || !databaseId || databaseId === '(default)') {
    throw new FirestorePersistenceError(
      'Firestore is not configured with a valid projectId and dedicated databaseId.',
      {
        statusCode: 503,
        errorCode: 'FIRESTORE_CONFIG_INVALID',
        path: `${APP_CONFIG_COLLECTION}/${GLOBAL_ADMIN_SETTINGS_DOC_ID}`,
      }
    );
  }

  return { projectId, databaseId };
}

export function getAdminFirestore(): Firestore {
  if (cachedAdminDb) {
    return cachedAdminDb;
  }

  const { projectId, databaseId } = resolveFirestoreIdentifiers();

  cachedAdminApp = getApps().length
    ? getApp()
    : initializeApp({
        projectId,
      });

  // Explicit named database ID (never `(default)`)
  cachedAdminDb = getFirestore(cachedAdminApp, databaseId);
  try {
    cachedAdminDb.settings({ ignoreUndefinedProperties: true });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (!msg.toLowerCase().includes('already been initialized')) {
      console.warn('[Firestore Config] Could not apply ignoreUndefinedProperties:', msg);
    }
  }

  return cachedAdminDb;
}

export function getConfiguredFirestoreInfo(): { projectId: string; databaseId: string } {
  return resolveFirestoreIdentifiers();
}

function classifyFirestoreError(
  err: unknown,
  operation: 'read' | 'write',
  path: string
): FirestorePersistenceError {
  if (err instanceof FirestorePersistenceError) {
    return err;
  }
  const rawMessage = err instanceof Error ? err.message : String(err || 'Unknown Firestore error');
  const code = (err as any)?.code;
  const lower = rawMessage.toLowerCase();

  const isPermissionDenied =
    code === 7 ||
    code === 'permission-denied' ||
    lower.includes('permission_denied') ||
    lower.includes('missing or insufficient permissions') ||
    lower.includes('could not load the default credentials') ||
    lower.includes('unauthenticated');

  if (isPermissionDenied) {
    const fileCfg = loadFirebaseAppletConfig();
    const projectLabel =
      String(
        fileCfg?.projectId ||
          process.env.FIREBASE_PROJECT_ID ||
          process.env.GCP_PROJECT_ID ||
          process.env.GOOGLE_CLOUD_PROJECT ||
          'unknown'
      ).trim() || 'unknown';
    return new FirestorePersistenceError(
      `Firestore ${operation} denied on ${path}. Verify Cloud Run / preview service account has roles/datastore.user on project ${projectLabel}.`,
      {
        statusCode: 503,
        errorCode: 'FIRESTORE_PERMISSION_DENIED',
        path,
        cause: err,
      }
    );
  }

  const isUnavailable =
    code === 14 ||
    code === 4 ||
    code === 'unavailable' ||
    code === 'deadline-exceeded' ||
    lower.includes('unavailable') ||
    lower.includes('deadline') ||
    lower.includes('econnreset') ||
    lower.includes('etimedout');

  if (isUnavailable) {
    return new FirestorePersistenceError(
      `Firestore temporarily unavailable during ${operation} on ${path}. Please retry shortly.`,
      {
        statusCode: 503,
        errorCode: 'FIRESTORE_UNAVAILABLE',
        path,
        cause: err,
      }
    );
  }

  return new FirestorePersistenceError(
    `Firestore ${operation} failed on ${path}: ${rawMessage}`,
    {
      statusCode: 500,
      errorCode: operation === 'read' ? 'FIRESTORE_READ_FAILED' : 'FIRESTORE_WRITE_FAILED',
      path,
      cause: err,
    }
  );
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

function sanitizeHhmm(val: unknown, fallback: string): string {
  const s = String(val ?? '').trim();
  return HHMM_RE.test(s) ? s : fallback;
}

function sanitizeDocId(raw: string): string {
  const cleaned = String(raw || '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .slice(0, 128);
  if (!cleaned) {
    throw new FirestorePersistenceError('Invalid Firestore document ID.', {
      statusCode: 400,
      errorCode: 'FIRESTORE_WRITE_FAILED',
      path: SUBSCRIBERS_COLLECTION,
    });
  }
  return cleaned;
}

function sanitizeUpdatedByUid(actor?: string | null): string {
  const cleaned = String(actor || 'server_admin')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .slice(0, 128);
  return cleaned || 'server_admin';
}

function toIsoString(val: unknown, fallback?: string | null): string | null {
  if (!val) return fallback ?? null;
  if (val instanceof Timestamp) {
    return val.toDate().toISOString();
  }
  if (typeof val === 'object' && val !== null && 'toDate' in val && typeof (val as any).toDate === 'function') {
    try {
      return (val as any).toDate().toISOString();
    } catch {
      return fallback ?? null;
    }
  }
  if (typeof val === 'string' && val.trim()) {
    return val.trim();
  }
  return fallback ?? null;
}

/**
 * Builds a strict 69-key payload for `/app_config/global_admin_settings` that matches
 * `firebase-blueprint.json` and `firestore.rules` (`allowedConfigKeys`) verbatim.
 */
function buildGlobalAdminSettingsFirestorePayload(
  config: SystemTradingConfig,
  globalTradingMode: GlobalTradingMode,
  actorEmail: string,
  version: number
): Record<string, unknown> {
  const deltaMin = clampNum(config.target_delta_min, 0.25, 0.75, 0.5);
  const deltaMax = Math.min(
    0.9,
    Math.max(deltaMin + 0.05, clampNum(config.target_delta_max, 0.3, 0.9, 0.6))
  );
  const safeLotOverride =
    config.custom_lot_size_override === null ||
    config.custom_lot_size_override === undefined ||
    Number(config.custom_lot_size_override) === 0
      ? null
      : clampNum(config.custom_lot_size_override, 1, 100, 1, true);

  return {
    configKey: GLOBAL_ADMIN_SETTINGS_DOC_ID,
    require_candle_close_confirmation: Boolean(config.require_candle_close_confirmation),
    require_vwap_alignment: Boolean(config.require_vwap_alignment),
    sideways_market_filter_enabled: Boolean(config.sideways_market_filter_enabled),
    min_risk_reward_ratio: clampNum(config.min_risk_reward_ratio, 2.0, 10.0, 2.0),
    adx_period: clampNum(config.adx_period, 7, 30, 14, true),
    adx_min_threshold: clampNum(config.adx_min_threshold, 10, 45, 20),
    breakout_body_atr_multiplier: clampNum(config.breakout_body_atr_multiplier, 0.5, 3.0, 1.2),
    min_signal_score: clampNum(config.min_signal_score, 50, 100, 85, true),
    volume_surge_multiplier: clampNum(config.volume_surge_multiplier, 1.0, 5.0, 1.5),
    rsi_bullish_min: clampNum(config.rsi_bullish_min, 45, 65, 58),
    rsi_bullish_max: clampNum(config.rsi_bullish_max, 62, 85, 68),
    rsi_bearish_min: clampNum(config.rsi_bearish_min, 15, 40, 32),
    rsi_bearish_max: clampNum(config.rsi_bearish_max, 35, 55, 42),
    block_opening_start_ist: sanitizeHhmm(config.block_opening_start_ist, '09:15'),
    block_opening_end_ist: sanitizeHhmm(config.block_opening_end_ist, '09:25'),
    nse_last_entry_time_ist: sanitizeHhmm(config.nse_last_entry_time_ist, '15:10'),
    mcx_last_entry_time_ist: sanitizeHhmm(config.mcx_last_entry_time_ist, '22:45'),
    auto_square_off_time_ist: sanitizeHhmm(config.auto_square_off_time_ist, '15:15'),
    mcx_square_off_time_ist: sanitizeHhmm(config.mcx_square_off_time_ist, '23:15'),
    enabled_segments: {
      NIFTY: Boolean(config.enabled_segments?.NIFTY ?? true),
      BANKNIFTY: Boolean(config.enabled_segments?.BANKNIFTY ?? true),
      SENSEX: Boolean(config.enabled_segments?.SENSEX ?? true),
      FINNIFTY: Boolean(config.enabled_segments?.FINNIFTY ?? true),
      FO_STOCKS: Boolean(config.enabled_segments?.FO_STOCKS ?? true),
      MCX_COMMODITY: Boolean(config.enabled_segments?.MCX_COMMODITY ?? true),
    },
    strategy_modules: {
      precision_rules_engine: Boolean(config.strategy_modules?.precision_rules_engine ?? true),
      qualified_stocks_options: Boolean(config.strategy_modules?.qualified_stocks_options ?? true),
      directional_momentum: Boolean(config.strategy_modules?.directional_momentum ?? true),
      high_vol_options_trail_sl: Boolean(config.strategy_modules?.high_vol_options_trail_sl ?? true),
      sensex_options_scalping: Boolean(config.strategy_modules?.sensex_options_scalping ?? true),
    },
    sensex_scalping: {
      sl_mode: config.sensex_scalping?.sl_mode === 'ATR_1X' ? 'ATR_1X' : 'FIXED_POINTS',
      fixed_sl_points: clampNum(config.sensex_scalping?.fixed_sl_points, 10, 40, 20),
      limit_buffer_points: clampNum(config.sensex_scalping?.limit_buffer_points, 0.05, 10, 1.5),
      max_spread_points: clampNum(config.sensex_scalping?.max_spread_points, 0.5, 10, 2.5),
      post_sl_cooldown_min: clampNum(config.sensex_scalping?.post_sl_cooldown_min, 5, 15, 7, true),
      scalping_timeframe: config.sensex_scalping?.scalping_timeframe === '3m' ? '3m' : '1m',
      adx_min_threshold: clampNum(config.sensex_scalping?.adx_min_threshold, 10, 35, 18),
      volume_multiplier_min: clampNum(config.sensex_scalping?.volume_multiplier_min, 1.0, 3.0, 1.2),
      partial_exit_enabled: Boolean(config.sensex_scalping?.partial_exit_enabled ?? true),
    },
    fo_entry_confluence: {
      enabled: Boolean(config.fo_entry_confluence?.enabled ?? true),
      breakout_body_atr_min: clampNum(config.fo_entry_confluence?.breakout_body_atr_min, 0.5, 3.0, 1.3),
      wick_rejection_min_pct: clampNum(config.fo_entry_confluence?.wick_rejection_min_pct, 20, 70, 40, true),
      max_extension_atr: clampNum(config.fo_entry_confluence?.max_extension_atr, 0.5, 5.0, 2.0),
      require_vwap_alignment: Boolean(config.fo_entry_confluence?.require_vwap_alignment ?? true),
      volume_lookback_candles: clampNum(config.fo_entry_confluence?.volume_lookback_candles, 5, 50, 20, true),
      volume_surge_multiplier: clampNum(config.fo_entry_confluence?.volume_surge_multiplier, 1.0, 5.0, 1.8),
      pullback_contraction_max_ratio: clampNum(
        config.fo_entry_confluence?.pullback_contraction_max_ratio,
        0.4,
        1.5,
        1.0
      ),
      adx_min_threshold: clampNum(config.fo_entry_confluence?.adx_min_threshold, 10, 45, 20),
      require_adx_rising: Boolean(config.fo_entry_confluence?.require_adx_rising ?? true),
      rsi_ce_min: clampNum(config.fo_entry_confluence?.rsi_ce_min, 45, 68, 58),
      rsi_ce_max: clampNum(config.fo_entry_confluence?.rsi_ce_max, 62, 85, 72),
      rsi_pe_min: clampNum(config.fo_entry_confluence?.rsi_pe_min, 15, 40, 28),
      rsi_pe_max: clampNum(config.fo_entry_confluence?.rsi_pe_max, 32, 55, 42),
      require_ema9_ema21_alignment: Boolean(config.fo_entry_confluence?.require_ema9_ema21_alignment ?? true),
      swing_lookback_candles: clampNum(config.fo_entry_confluence?.swing_lookback_candles, 3, 20, 8, true),
    },
    rule_sets: (() => {
      const foItem = Boolean(
        config.rule_sets?.new_rules_items?.fo_price_action_confluence ??
          config.fo_entry_confluence?.enabled ??
          true
      );
      const first5mItem = Boolean(config.rule_sets?.new_rules_items?.first_5m_orb ?? true);
      const tvItem = Boolean(config.rule_sets?.new_rules_items?.tradingview_jay_ganesh_v3 ?? false);
      const anyOld =
        Boolean(config.strategy_modules?.precision_rules_engine ?? true) ||
        Boolean(config.strategy_modules?.qualified_stocks_options ?? true) ||
        Boolean(config.strategy_modules?.directional_momentum ?? true) ||
        Boolean(config.strategy_modules?.high_vol_options_trail_sl ?? true) ||
        Boolean(config.strategy_modules?.sensex_options_scalping ?? true);
      const anyNew = foItem || first5mItem || tvItem;
      const activeMode =
        anyOld && anyNew
          ? 'BOTH'
          : anyOld
          ? 'OLD_RULES'
          : anyNew
          ? 'NEW_RULES'
          : 'NONE';
      return {
        old_rules_enabled: anyOld,
        new_rules_enabled: anyNew,
        active_rule_set: activeMode,
        new_rules_items: {
          fo_price_action_confluence: foItem,
          first_5m_orb: first5mItem,
          tradingview_jay_ganesh_v3: tvItem,
        },
      };
    })(),
    strike_selection_mode: 'ATM_OR_1_ITM',
    target_delta_min: deltaMin,
    target_delta_max: Number(deltaMax.toFixed(2)),
    expiry_rollover_to_next_week: Boolean(config.expiry_rollover_to_next_week),
    expiry_rollover_time_ist: sanitizeHhmm(config.expiry_rollover_time_ist, '13:30'),
    max_bid_ask_spread_pct: clampNum(config.max_bid_ask_spread_pct, 0.2, 10.0, 0.5),
    order_execution_type:
      config.order_execution_type === 'MARKET' ? 'MARKET' : 'LIMIT_WITH_CHASE',
    limit_chase_tick_offset: clampNum(config.limit_chase_tick_offset, 1, 5, 1, true),
    limit_chase_max_pct: clampNum(config.limit_chase_max_pct, 0.1, 2.0, 0.5),
    limit_chase_timeout_sec: clampNum(config.limit_chase_timeout_sec, 1, 10, 2, true),
    enableSpreadGuard:
      typeof config.enableSpreadGuard === 'boolean' ? config.enableSpreadGuard : true,
    maxSpreadIndex: clampNum(config.maxSpreadIndex, 0.05, 100, 1.5),
    maxSpreadMcx: clampNum(config.maxSpreadMcx, 0.05, 100, 3.0),
    useLimitEntry: typeof config.useLimitEntry === 'boolean' ? config.useLimitEntry : true,
    limitEntryBuffer: clampNum(config.limitEntryBuffer, 0, 50, 1.0),
    limitCancelTimeoutSec: clampNum(config.limitCancelTimeoutSec, 1, 60, 4, true),
    auto_trading_enabled: Boolean(config.auto_trading_enabled),
    scanner_enabled: Boolean(config.scanner_enabled),
    initial_sl_atr_multiplier: clampNum(config.initial_sl_atr_multiplier, 0.5, 3.5, 1.5),
    breakeven_trigger_rr: clampNum(config.breakeven_trigger_rr, 0.5, 2.0, 1.0),
    breakeven_brokerage_buffer_inr: clampNum(config.breakeven_brokerage_buffer_inr, 0.5, 15.0, 2.0),
    partial_book_pct: clampNum(config.partial_book_pct, 25, 75, 50, true),
    partial_book_rr: clampNum(config.partial_book_rr, 1.0, 4.0, 1.5),
    runner_trail_mode:
      config.runner_trail_mode === '5m_EMA_9' ? '5m_EMA_9' : 'EMA9_OR_CHANDELIER_1ATR',
    chandelier_atr_multiplier: clampNum(config.chandelier_atr_multiplier, 0.5, 3.0, 1.0),
    time_exit_enabled: Boolean(config.time_exit_enabled),
    time_exit_candles: clampNum(config.time_exit_candles, 3, 25, 4, true),
    time_exit_min_rr: clampNum(config.time_exit_min_rr, 0.2, 1.5, 0.5),
    trailing_sl_enabled: Boolean(config.trailing_sl_enabled),
    account_capital_inr: clampNum(config.account_capital_inr, 10000, 100000000, 100000, true),
    risk_per_trade_pct: clampNum(config.risk_per_trade_pct, 0.25, 5.0, 1.0),
    max_risk_per_trade_inr: clampNum(config.max_risk_per_trade_inr, 200, 100000, 1000, true),
    max_trades_per_day: clampNum(config.max_trades_per_day, 1, 100, 3, true),
    max_open_positions: clampNum(
      config.max_concurrent_trades ?? config.max_open_positions,
      1,
      10,
      2,
      true
    ),
    max_consecutive_losses: clampNum(config.max_consecutive_losses, 1, 5, 2, true),
    cooldown_after_2_losses_min: clampNum(config.cooldown_after_2_losses_min, 5, 240, 60, true),
    daily_max_loss_inr: clampNum(config.daily_max_loss_inr, 300, 500000, 1500, true),
    daily_profit_target_inr: clampNum(config.daily_profit_target_inr, 100, 1000000, 2000, true),
    daily_profit_lock_trigger_pct: clampNum(config.daily_profit_lock_trigger_pct, 0.5, 20.0, 3.0),
    daily_profit_lock_protect_pct: clampNum(config.daily_profit_lock_protect_pct, 20, 90, 50, true),
    no_recovery_averaging: Boolean(config.no_recovery_averaging),
    drawdown_mode_enabled: Boolean(config.drawdown_mode_enabled),
    drawdown_trade_count: clampNum(config.drawdown_trade_count, 1, 50, 5, true),
    drawdown_lot_size: clampNum(config.drawdown_lot_size, 1, 100, 1, true),
    custom_lot_size_override: safeLotOverride,
    quantity_multiplier: clampNum(config.quantity_multiplier, 1, 20, 1, true),
    auto_refresh_interval_sec: clampNum(config.auto_refresh_interval_sec, 5, 60, 10, true),
    notifications_audio_enabled: Boolean(config.notifications_audio_enabled),
    notifications_vibration_enabled: Boolean(config.notifications_vibration_enabled),
    notifications_browser_enabled: Boolean(config.notifications_browser_enabled),
    global_trading_mode: globalTradingMode === 'LIVE' ? 'LIVE' : 'PAPER',
    version: Math.max(1, Math.round(version)),
    updatedByUid: sanitizeUpdatedByUid(actorEmail),
    updatedAt: FieldValue.serverTimestamp(),
  };
}

// ============================================================================
// APP_CONFIG READ / WRITE OPERATIONS
// ============================================================================

export async function readGlobalAdminSettingsFromFirestore(): Promise<{
  exists: boolean;
  data: Record<string, any> | null;
  globalTradingMode: GlobalTradingMode;
  version: number;
  updatedAt: string | null;
}> {
  const path = `${APP_CONFIG_COLLECTION}/${GLOBAL_ADMIN_SETTINGS_DOC_ID}`;
  try {
    const db = getAdminFirestore();
    const snap = await db
      .collection(APP_CONFIG_COLLECTION)
      .doc(GLOBAL_ADMIN_SETTINGS_DOC_ID)
      .get();

    if (!snap.exists) {
      return {
        exists: false,
        data: null,
        globalTradingMode: 'PAPER',
        version: 0,
        updatedAt: null,
      };
    }

    const raw = snap.data() as Record<string, any>;
    if (!raw || typeof raw !== 'object' || Object.keys(raw).length === 0) {
      throw new FirestorePersistenceError(
        'Firestore returned an empty global admin settings document.',
        {
          statusCode: 503,
          errorCode: 'FIRESTORE_READ_FAILED',
          path,
        }
      );
    }

    const updatedAt = toIsoString(raw.updatedAt, new Date().toISOString());
    const version = Math.max(1, Math.round(Number(raw.version || 1)));
    const globalTradingMode: GlobalTradingMode =
      raw.global_trading_mode === 'LIVE' ? 'LIVE' : 'PAPER';

    return {
      exists: true,
      data: {
        ...raw,
        updatedAt,
        createdAt: toIsoString(raw.createdAt, updatedAt),
        version,
      },
      globalTradingMode,
      version,
      updatedAt,
    };
  } catch (err) {
    throw classifyFirestoreError(err, 'read', path);
  }
}

export async function writeGlobalAdminSettingsToFirestore(
  config: SystemTradingConfig,
  globalTradingMode: GlobalTradingMode,
  actorEmail: string
): Promise<{ version: number; updatedAt: string }> {
  const path = `${APP_CONFIG_COLLECTION}/${GLOBAL_ADMIN_SETTINGS_DOC_ID}`;
  try {
    const db = getAdminFirestore();
    const docRef = db
      .collection(APP_CONFIG_COLLECTION)
      .doc(GLOBAL_ADMIN_SETTINGS_DOC_ID);

    const existingSnap = await docRef.get();
    const existingData = existingSnap.exists ? (existingSnap.data() as Record<string, any>) : null;
    const existingVersion = existingData ? Math.max(1, Math.round(Number(existingData.version || 1))) : 0;
    const nextVersion = Math.max(existingVersion + 1, Math.round(Number(config.version || 1)));

    const payload = buildGlobalAdminSettingsFirestorePayload(
      config,
      globalTradingMode,
      actorEmail,
      nextVersion
    );

    if (existingSnap.exists) {
      const { configKey: _ck, ...mutableFields } = payload;
      await docRef.update(mutableFields);
    } else {
      await docRef.set({
        ...payload,
        createdAt: FieldValue.serverTimestamp(),
      });
    }

    return {
      version: nextVersion,
      updatedAt: new Date().toISOString(),
    };
  } catch (err) {
    throw classifyFirestoreError(err, 'write', path);
  }
}

export async function readAdminConsoleStateFromFirestore(): Promise<{
  exists: boolean;
  data: FirestoreAdminConsoleStateDoc | null;
}> {
  const path = `${APP_CONFIG_COLLECTION}/${ADMIN_CONSOLE_STATE_DOC_ID}`;
  try {
    const db = getAdminFirestore();
    const snap = await db
      .collection(APP_CONFIG_COLLECTION)
      .doc(ADMIN_CONSOLE_STATE_DOC_ID)
      .get();

    if (!snap.exists) {
      return { exists: false, data: null };
    }
    const raw = (snap.data() || {}) as Record<string, any>;
    return {
      exists: true,
      data: {
        ...raw,
        updatedAt: toIsoString(raw.updatedAt, new Date().toISOString()) || undefined,
      } as FirestoreAdminConsoleStateDoc,
    };
  } catch (err) {
    throw classifyFirestoreError(err, 'read', path);
  }
}

export async function mergeAdminConsoleStateInFirestore(
  patch: Partial<FirestoreAdminConsoleStateDoc>,
  actorEmail: string
): Promise<void> {
  const path = `${APP_CONFIG_COLLECTION}/${ADMIN_CONSOLE_STATE_DOC_ID}`;
  try {
    const db = getAdminFirestore();
    const docRef = db
      .collection(APP_CONFIG_COLLECTION)
      .doc(ADMIN_CONSOLE_STATE_DOC_ID);

    const nowIso = new Date().toISOString();
    await docRef.set(
      {
        ...patch,
        updatedBy: String(actorEmail || 'admin').slice(0, 120),
        updatedAt: nowIso,
        firestoreUpdatedAt: FieldValue.serverTimestamp(),
      },
      { merge: true }
    );
  } catch (err) {
    throw classifyFirestoreError(err, 'write', path);
  }
}

// ============================================================================
// SUBSCRIBERS COLLECTION READ / WRITE / DELETE OPERATIONS
// ============================================================================

export async function listSubscribersFromFirestore(): Promise<FirestoreSubscriberDoc[]> {
  const path = SUBSCRIBERS_COLLECTION;
  try {
    const db = getAdminFirestore();
    const snapshot = await db
      .collection(SUBSCRIBERS_COLLECTION)
      .limit(MAX_SUBSCRIBERS_QUERY_LIMIT)
      .get();

    const rows: FirestoreSubscriberDoc[] = [];
    snapshot.forEach((docSnap) => {
      const d = docSnap.data() as Record<string, any>;
      if (!d || typeof d !== 'object') return;
      const email = String(d.email || '').trim().toLowerCase();
      if (!email) return;

      const rawApproval = String(d.approvalStatus || 'PENDING').toUpperCase();
      const approvalStatus: FirestoreSubscriberDoc['approvalStatus'] =
        rawApproval === 'APPROVED' ||
        rawApproval === 'BLOCKED' ||
        rawApproval === 'REJECTED'
          ? (rawApproval as FirestoreSubscriberDoc['approvalStatus'])
          : 'PENDING';

      const rawPlan = String(d.subscriptionPlan || '').toUpperCase();
      const subscriptionPlan: 'MONTHLY' | 'QUARTERLY' | null =
        rawPlan === 'QUARTERLY' ? 'QUARTERLY' : rawPlan === 'MONTHLY' ? 'MONTHLY' : null;

      const rawSubStatus = String(d.subscriptionStatus || '').toUpperCase();
      const subscriptionStatus: FirestoreSubscriberDoc['subscriptionStatus'] =
        rawSubStatus === 'ACTIVE' ||
        rawSubStatus === 'EXPIRED' ||
        rawSubStatus === 'SUSPENDED' ||
        rawSubStatus === 'CANCELLED'
          ? (rawSubStatus as FirestoreSubscriberDoc['subscriptionStatus'])
          : null;

      const rawStatus = String(d.status || '').toUpperCase();
      const status: FirestoreSubscriberDoc['status'] =
        rawStatus === 'ACTIVE' ||
        rawStatus === 'BLOCKED' ||
        rawStatus === 'PENDING' ||
        rawStatus === 'REJECTED' ||
        rawStatus === 'EXPIRED'
          ? (rawStatus as FirestoreSubscriberDoc['status'])
          : approvalStatus === 'BLOCKED'
          ? 'BLOCKED'
          : approvalStatus === 'REJECTED'
          ? 'REJECTED'
          : approvalStatus === 'APPROVED' && Boolean(d.isActive ?? true)
          ? 'ACTIVE'
          : 'PENDING';

      const nowIso = new Date().toISOString();
      rows.push({
        id: String(d.id || docSnap.id),
        subscriberId: d.subscriberId ? String(d.subscriberId) : null,
        name: d.name ? String(d.name) : null,
        email,
        mobileNumber: d.mobileNumber ? String(d.mobileNumber) : null,
        subscriptionPlan,
        subscriptionPlanName: d.subscriptionPlanName ? String(d.subscriptionPlanName) : null,
        validityMonths:
          Number(d.validityMonths) === 3 ? 3 : Number(d.validityMonths) === 1 ? 1 : null,
        subscriptionId: d.subscriptionId ? String(d.subscriptionId) : null,
        subscriptionStatus,
        startDate: toIsoString(d.startDate, null),
        expiryDate: toIsoString(d.expiryDate, null),
        approvalStatus,
        isActive: Boolean(d.isActive ?? (approvalStatus === 'APPROVED')),
        status,
        registeredDeviceId: d.registeredDeviceId ? String(d.registeredDeviceId) : null,
        registeredDeviceLabel: d.registeredDeviceLabel ? String(d.registeredDeviceLabel) : null,
        approvedAt: toIsoString(d.approvedAt, null),
        addedBy: String(d.addedBy || 'admin'),
        notes: d.notes ? String(d.notes) : null,
        amountPaid: Number.isFinite(Number(d.amountPaid)) ? Number(d.amountPaid) : 0,
        transactionId: d.transactionId ? String(d.transactionId) : null,
        passwordHash:
          typeof d.passwordHash === 'string' && d.passwordHash.trim()
            ? d.passwordHash.trim()
            : null,
        passwordUpdatedAt: toIsoString(d.passwordUpdatedAt, null),
        autoTradingEnabled:
          typeof d.autoTradingEnabled === 'boolean' ? d.autoTradingEnabled : true,
        autoTradingUpdatedAt: toIsoString(d.autoTradingUpdatedAt, null),
        autoTradingUpdatedBy: d.autoTradingUpdatedBy ? String(d.autoTradingUpdatedBy) : null,
        createdAt: toIsoString(d.createdAt, nowIso) || nowIso,
        updatedAt: toIsoString(d.updatedAt, nowIso) || nowIso,
      });
    });

    return rows;
  } catch (err) {
    throw classifyFirestoreError(err, 'read', path);
  }
}

export async function upsertSubscriberInFirestore(
  record: FirestoreSubscriberDoc
): Promise<FirestoreSubscriberDoc> {
  const docId = sanitizeDocId(record.id);
  const path = `${SUBSCRIBERS_COLLECTION}/${docId}`;
  try {
    const db = getAdminFirestore();
    const docRef = db.collection(SUBSCRIBERS_COLLECTION).doc(docId);

    const sanitized: FirestoreSubscriberDoc = {
      id: docId,
      subscriberId: record.subscriberId ? String(record.subscriberId).slice(0, 128) : null,
      name: record.name ? String(record.name).trim().slice(0, 160) : null,
      email: String(record.email || '').trim().toLowerCase().slice(0, 180),
      mobileNumber: record.mobileNumber ? String(record.mobileNumber).trim().slice(0, 32) : null,
      subscriptionPlan:
        record.subscriptionPlan === 'QUARTERLY'
          ? 'QUARTERLY'
          : record.subscriptionPlan === 'MONTHLY'
          ? 'MONTHLY'
          : null,
      subscriptionPlanName: record.subscriptionPlanName
        ? String(record.subscriptionPlanName).slice(0, 120)
        : null,
      validityMonths:
        record.validityMonths === 3 ? 3 : record.validityMonths === 1 ? 1 : null,
      subscriptionId: record.subscriptionId ? String(record.subscriptionId).slice(0, 128) : null,
      subscriptionStatus: record.subscriptionStatus || null,
      startDate: record.startDate || null,
      expiryDate: record.expiryDate || null,
      approvalStatus: record.approvalStatus,
      isActive: Boolean(record.isActive),
      status: record.status,
      registeredDeviceId: record.registeredDeviceId
        ? String(record.registeredDeviceId).slice(0, 160)
        : null,
      registeredDeviceLabel: record.registeredDeviceLabel
        ? String(record.registeredDeviceLabel).slice(0, 160)
        : null,
      approvedAt: record.approvedAt || null,
      addedBy: String(record.addedBy || 'admin').slice(0, 160),
      notes: record.notes ? String(record.notes).slice(0, 500) : null,
      amountPaid: Number.isFinite(Number(record.amountPaid)) ? Number(record.amountPaid) : 0,
      transactionId: record.transactionId ? String(record.transactionId).slice(0, 160) : null,
      autoTradingEnabled:
        typeof record.autoTradingEnabled === 'boolean' ? record.autoTradingEnabled : true,
      autoTradingUpdatedAt: record.autoTradingUpdatedAt || null,
      autoTradingUpdatedBy: record.autoTradingUpdatedBy
        ? String(record.autoTradingUpdatedBy).slice(0, 160)
        : null,
      createdAt: record.createdAt || new Date().toISOString(),
      updatedAt: record.updatedAt || new Date().toISOString(),
    };

    const firestorePayload: Record<string, unknown> = {
      ...sanitized,
      firestoreUpdatedAt: FieldValue.serverTimestamp(),
    };
    if (typeof record.passwordHash === 'string' && record.passwordHash.trim()) {
      firestorePayload.passwordHash = record.passwordHash.trim().slice(0, 512);
    }
    if (typeof record.passwordUpdatedAt === 'string' && record.passwordUpdatedAt.trim()) {
      firestorePayload.passwordUpdatedAt = record.passwordUpdatedAt.trim().slice(0, 64);
    }

    await docRef.set(firestorePayload, { merge: true });

    return sanitized;
  } catch (err) {
    throw classifyFirestoreError(err, 'write', path);
  }
}

export async function readSubscriberPasswordHashFromFirestore(
  id: string,
  email?: string | null
): Promise<{
  exists: boolean;
  docId: string;
  passwordHash: string | null;
  passwordUpdatedAt: string | null;
}> {
  const docId = sanitizeDocId(id);
  const path = `${SUBSCRIBERS_COLLECTION}/${docId}`;
  try {
    const db = getAdminFirestore();
    let snap = await db.collection(SUBSCRIBERS_COLLECTION).doc(docId).get();
    let resolvedDocId = docId;

    if (!snap.exists && email && email.trim()) {
      const cleanEmail = email.trim().toLowerCase();
      const querySnap = await db
        .collection(SUBSCRIBERS_COLLECTION)
        .where('email', '==', cleanEmail)
        .limit(1)
        .get();
      if (!querySnap.empty) {
        snap = querySnap.docs[0];
        resolvedDocId = snap.id;
      }
    }

    if (!snap.exists) {
      return { exists: false, docId: resolvedDocId, passwordHash: null, passwordUpdatedAt: null };
    }

    const d = (snap.data() || {}) as Record<string, any>;
    const hash =
      typeof d.passwordHash === 'string' && d.passwordHash.trim()
        ? d.passwordHash.trim()
        : null;
    return {
      exists: true,
      docId: resolvedDocId,
      passwordHash: hash,
      passwordUpdatedAt: toIsoString(d.passwordUpdatedAt, null),
    };
  } catch (err) {
    throw classifyFirestoreError(err, 'read', path);
  }
}

export async function setSubscriberPasswordHashInFirestore(params: {
  id: string;
  passwordHash: string;
  passwordUpdatedAt: string;
}): Promise<void> {
  const docId = sanitizeDocId(params.id);
  const path = `${SUBSCRIBERS_COLLECTION}/${docId}`;
  try {
    const db = getAdminFirestore();
    await db
      .collection(SUBSCRIBERS_COLLECTION)
      .doc(docId)
      .set(
        {
          passwordHash: params.passwordHash.trim().slice(0, 512),
          passwordUpdatedAt: params.passwordUpdatedAt.trim().slice(0, 64),
          updatedAt: params.passwordUpdatedAt.trim().slice(0, 64),
          firestoreUpdatedAt: FieldValue.serverTimestamp(),
        },
        { merge: true }
      );
  } catch (err) {
    throw classifyFirestoreError(err, 'write', path);
  }
}

export async function deleteSubscriberFromFirestore(id: string): Promise<void> {
  const docId = sanitizeDocId(id);
  const path = `${SUBSCRIBERS_COLLECTION}/${docId}`;
  try {
    const db = getAdminFirestore();
    await db.collection(SUBSCRIBERS_COLLECTION).doc(docId).delete();
  } catch (err) {
    throw classifyFirestoreError(err, 'write', path);
  }
}

/**
 * Writes a non-PII execution state document for a subscriber into
 * `subscriber_execution_state/{subscriberId}` so subscriber dashboards receive
 * real-time Admin-controlled auto-trading updates via Firestore onSnapshot.
 */
export async function upsertSubscriberExecutionStateInFirestore(
  record: FirestoreSubscriberExecutionStateDoc
): Promise<void> {
  const docId = sanitizeDocId(record.subscriberId);
  const path = `${SUBSCRIBER_EXECUTION_STATE_COLLECTION}/${docId}`;
  const payload = {
    subscriberId: docId,
    autoTradingEnabled: Boolean(record.autoTradingEnabled),
    globalAutoTradingEnabled: Boolean(record.globalAutoTradingEnabled),
    executionMode: record.executionMode === 'LIVE' ? 'LIVE' : 'PAPER',
    updatedBy: String(record.updatedBy || 'admin').slice(0, 160),
    updatedAt: record.updatedAt || new Date().toISOString(),
    firestoreUpdatedAt: FieldValue.serverTimestamp(),
  };
  try {
    const db = getAdminFirestore();
    await db
      .collection(SUBSCRIBER_EXECUTION_STATE_COLLECTION)
      .doc(docId)
      .set(payload, { merge: true });
    // Keep legacy/alternate `subscriber_execution_status` collection mirrored so mobile UI & webhook engine always match
    await db
      .collection(SUBSCRIBER_EXECUTION_STATUS_COLLECTION)
      .doc(docId)
      .set(payload, { merge: true })
      .catch(() => {});
  } catch (err) {
    throw classifyFirestoreError(err, 'write', path);
  }
}

export interface PersistentTradingStateDoc {
  masterAutoTrading: boolean;
  updatedAt: string;
  updatedBy: string;
}

/**
 * Persists Master Auto-Trading state to `app_config/trading_state`.
 * Always awaited by the API handler before returning HTTP 200.
 */
export async function writeTradingStateToFirestore(params: {
  masterAutoTrading: boolean;
  updatedBy: string;
}): Promise<PersistentTradingStateDoc> {
  const path = `${APP_CONFIG_COLLECTION}/${TRADING_STATE_DOC_ID}`;
  const updatedAt = new Date().toISOString();
  const updatedBy = String(params.updatedBy || 'admin').trim().slice(0, 160);
  const masterAutoTrading = Boolean(params.masterAutoTrading);
  try {
    const db = getAdminFirestore();
    await db
      .collection(APP_CONFIG_COLLECTION)
      .doc(TRADING_STATE_DOC_ID)
      .set(
        {
          masterAutoTrading,
          updatedAt,
          updatedBy,
          firestoreUpdatedAt: FieldValue.serverTimestamp(),
        },
        { merge: true }
      );
    return { masterAutoTrading, updatedAt, updatedBy };
  } catch (err) {
    throw classifyFirestoreError(err, 'write', path);
  }
}

export async function readTradingStateFromFirestore(): Promise<PersistentTradingStateDoc | null> {
  const path = `${APP_CONFIG_COLLECTION}/${TRADING_STATE_DOC_ID}`;
  try {
    const db = getAdminFirestore();
    const snap = await db.collection(APP_CONFIG_COLLECTION).doc(TRADING_STATE_DOC_ID).get();
    if (!snap.exists) return null;
    const data = (snap.data() || {}) as Record<string, any>;
    if (typeof data.masterAutoTrading !== 'boolean') return null;
    return {
      masterAutoTrading: data.masterAutoTrading,
      updatedAt: typeof data.updatedAt === 'string' ? data.updatedAt : new Date().toISOString(),
      updatedBy: typeof data.updatedBy === 'string' ? data.updatedBy : 'system',
    };
  } catch (err) {
    throw classifyFirestoreError(err, 'read', path);
  }
}
