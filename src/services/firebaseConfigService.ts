import { getApp, getApps, initializeApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  User,
} from 'firebase/auth';
import {
  collection,
  doc,
  getDoc,
  getDocFromServer,
  getFirestore,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
} from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';
import type { GlobalTradingMode, SystemTradingConfig } from '../types/scanner';

// Initialize Firebase SDK with explicit firestoreDatabaseId
export const FIRESTORE_DATABASE_ID = firebaseConfig.firestoreDatabaseId;
const firebaseApp = getApps().length ? getApp() : initializeApp(firebaseConfig);
export const db = getFirestore(firebaseApp, FIRESTORE_DATABASE_ID);
export const firebaseAuth = getAuth(firebaseApp);

export const GLOBAL_SETTINGS_COLLECTION = 'app_config';
export const GLOBAL_SETTINGS_DOC_ID = 'global_admin_settings';
export const GLOBAL_SETTINGS_PATH = `${GLOBAL_SETTINGS_COLLECTION}/${GLOBAL_SETTINGS_DOC_ID}`;
export const SUBSCRIBER_EXECUTION_STATE_COLLECTION = 'subscriber_execution_state';
export const SUBSCRIBER_EXECUTION_STATUS_COLLECTION = 'subscriber_execution_status';
export const WEBHOOK_LOGS_COLLECTION = 'webhook_logs';

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  code?: string | null;
  error: string;
  operationType: OperationType;
  path: string | null;
  databaseId?: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errCode =
    typeof error === 'object' && error !== null && 'code' in error && (error as any).code != null
      ? String((error as any).code)
      : null;
  const errMessage = error instanceof Error ? error.message : String(error);
  const currentUser = firebaseAuth.currentUser;
  const errInfo: FirestoreErrorInfo = {
    code: errCode,
    error: errMessage,
    authInfo: {
      userId: currentUser?.uid ?? null,
      email: currentUser?.email ?? null,
      emailVerified: currentUser?.emailVerified ?? null,
      isAnonymous: currentUser?.isAnonymous ?? null,
      tenantId: currentUser?.tenantId ?? null,
      providerInfo:
        currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
    databaseId: FIRESTORE_DATABASE_ID,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo), {
    code: errCode,
    message: errMessage,
    email: currentUser?.email ?? null,
    uid: currentUser?.uid ?? null,
    databaseId: FIRESTORE_DATABASE_ID,
    path,
    operationType,
  });
  const wrapped = new Error(JSON.stringify(errInfo));
  if (errCode) {
    (wrapped as any).code = errCode;
  }
  throw wrapped;
}

// Mandatory startup connection probe to detect offline / misconfigured Firestore early
let connectionTested = false;
let lastFirestoreSyncError: string | null = null;

export function getLastFirestoreSyncError(): string | null {
  return lastFirestoreSyncError;
}

export async function testFirestoreConnection(): Promise<boolean> {
  if (connectionTested) return lastFirestoreSyncError === null;
  connectionTested = true;
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
    lastFirestoreSyncError = null;
    return true;
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    if (msg.includes('the client is offline')) {
      lastFirestoreSyncError = 'Firestore client is offline. Operating with server-synced fallback.';
      console.error('Please check your Firebase configuration.');
    }
    return false;
  }
}

void testFirestoreConnection();

export interface PersistedGlobalSettingsSnapshot {
  config: Partial<SystemTradingConfig>;
  globalTradingMode: GlobalTradingMode;
  version: number;
  updatedAt: string | null;
  source: 'firestore';
}

const HHMM_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

function clampNum(val: unknown, min: number, max: number, fallback: number, roundInt = false): number {
  const n = typeof val === 'number' ? val : Number(val);
  if (!Number.isFinite(n)) return fallback;
  const clamped = Math.min(max, Math.max(min, n));
  return roundInt ? Math.round(clamped) : Number(clamped.toFixed(2));
}

function sanitizeHhmm(val: unknown, fallback: string): string {
  const s = String(val ?? '').trim();
  return HHMM_RE.test(s) ? s : fallback;
}

function toIsoTimestamp(val: unknown): string | null {
  if (!val) return null;
  if (val instanceof Timestamp) return val.toDate().toISOString();
  if (typeof val === 'object' && val !== null && 'toDate' in val && typeof (val as any).toDate === 'function') {
    try {
      return (val as any).toDate().toISOString();
    } catch {
      return null;
    }
  }
  if (typeof val === 'string') return val;
  return null;
}

export function subscribeFirebaseAdminAuth(callback: (user: User | null) => void): () => void {
  try {
    return onAuthStateChanged(
      firebaseAuth,
      (user) => {
        try {
          callback(user);
        } catch (err) {
          console.error('[FirebaseAuth] Auth subscriber callback error:', err);
        }
      },
      (error) => {
        lastFirestoreSyncError = error?.message || 'Firebase auth listener failed.';
        console.error('[FirebaseAuth] Auth listener error:', error);
        callback(null);
      }
    );
  } catch (err) {
    console.error('[FirebaseAuth] Failed to attach auth listener:', err);
    return () => {};
  }
}

export function getCurrentFirebaseAdminUser(): User | null {
  try {
    return firebaseAuth.currentUser ?? null;
  } catch {
    return null;
  }
}

export function waitForFirebaseAuthReady(timeoutMs = 2500): Promise<User | null> {
  return new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        resolve(getCurrentFirebaseAdminUser());
      }
    }, timeoutMs);
    const unsubscribe = subscribeFirebaseAdminAuth((user) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        unsubscribe();
        resolve(user);
      }
    });
  });
}

/**
 * Authenticates the administrator with Google via Firebase Auth popup so
 * Firestore security rules can verify identity (`email_verified == true` + admin check).
 */
export async function signInFirebaseAdminWithGoogle(): Promise<User> {
  try {
    const provider = new GoogleAuthProvider();
    provider.setCustomParameters({ prompt: 'select_account' });
    const result = await signInWithPopup(firebaseAuth, provider);
    if (!result?.user) {
      throw new Error('Google sign-in did not return a user profile.');
    }
    if (!result.user.emailVerified) {
      throw new Error('Your Google account email must be verified to update global Admin Settings.');
    }
    lastFirestoreSyncError = null;
    return result.user;
  } catch (error: any) {
    const code = String(error?.code || '');
    if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
      throw new Error('Google sign-in popup was closed before completion. Please try again.');
    }
    if (code === 'auth/popup-blocked') {
      throw new Error('Browser blocked the Google sign-in popup. Please allow popups for this site.');
    }
    throw error instanceof Error ? error : new Error('Failed to authenticate with Google.');
  }
}

/**
 * Fetches the single global configuration document directly from Firestore.
 * Guards against null/undefined snapshots and race conditions without crashing the UI.
 */
export async function fetchGlobalAdminSettingsFromFirestore(): Promise<PersistedGlobalSettingsSnapshot | null> {
  await waitForFirebaseAuthReady(1500);
  const ref = doc(db, GLOBAL_SETTINGS_COLLECTION, GLOBAL_SETTINGS_DOC_ID);
  try {
    const snap = await getDoc(ref);
    if (!snap || !snap.exists()) {
      return null;
    }
    const rawData = snap.data();
    if (!rawData || typeof rawData !== 'object') {
      return null;
    }
    const data = rawData as Record<string, any>;
    const seg =
      data.enabled_segments && typeof data.enabled_segments === 'object'
        ? (data.enabled_segments as Record<string, unknown>)
        : {};
    const modRaw =
      data.strategy_modules && typeof data.strategy_modules === 'object'
        ? (data.strategy_modules as Record<string, unknown>)
        : {};
    const sensexRaw =
      data.sensex_scalping && typeof data.sensex_scalping === 'object'
        ? (data.sensex_scalping as Record<string, unknown>)
        : {};
    const foConfluenceRaw =
      data.fo_entry_confluence && typeof data.fo_entry_confluence === 'object'
        ? (data.fo_entry_confluence as Record<string, unknown>)
        : {};
    const ruleSetsRaw =
      data.rule_sets && typeof data.rule_sets === 'object'
        ? (data.rule_sets as Record<string, unknown>)
        : null;
    const ruleSetItemsRaw =
      ruleSetsRaw &&
      ruleSetsRaw.new_rules_items &&
      typeof ruleSetsRaw.new_rules_items === 'object'
        ? (ruleSetsRaw.new_rules_items as Record<string, unknown>)
        : {};
    const rawLotOverride = data.custom_lot_size_override;
    const parsedLotOverride =
      rawLotOverride === null || rawLotOverride === undefined || Number(rawLotOverride) === 0
        ? null
        : clampNum(rawLotOverride, 1, 100, 1, true);

    const config: Partial<SystemTradingConfig> = {
      strategy_modules: {
        precision_rules_engine: Boolean(modRaw.precision_rules_engine ?? true),
        qualified_stocks_options: Boolean(modRaw.qualified_stocks_options ?? true),
        directional_momentum: Boolean(modRaw.directional_momentum ?? true),
        high_vol_options_trail_sl: Boolean(modRaw.high_vol_options_trail_sl ?? true),
        sensex_options_scalping: Boolean(modRaw.sensex_options_scalping ?? true),
      },
      sensex_scalping: {
        sl_mode: sensexRaw.sl_mode === 'ATR_1X' ? 'ATR_1X' : 'FIXED_POINTS',
        fixed_sl_points: clampNum(sensexRaw.fixed_sl_points, 10, 40, 20),
        limit_buffer_points: clampNum(sensexRaw.limit_buffer_points, 0.05, 10, 1.5),
        max_spread_points: clampNum(sensexRaw.max_spread_points, 0.5, 10, 2.5),
        post_sl_cooldown_min: clampNum(sensexRaw.post_sl_cooldown_min, 5, 15, 7, true),
        scalping_timeframe: sensexRaw.scalping_timeframe === '3m' ? '3m' : '1m',
        adx_min_threshold: clampNum(sensexRaw.adx_min_threshold, 10, 35, 18),
        volume_multiplier_min: clampNum(sensexRaw.volume_multiplier_min, 1.0, 3.0, 1.2),
        partial_exit_enabled: Boolean(sensexRaw.partial_exit_enabled ?? true),
      },
      fo_entry_confluence: {
        enabled: Boolean(foConfluenceRaw.enabled ?? true),
        breakout_body_atr_min: clampNum(foConfluenceRaw.breakout_body_atr_min, 0.5, 3.0, 1.3),
        wick_rejection_min_pct: clampNum(foConfluenceRaw.wick_rejection_min_pct, 20, 70, 40, true),
        max_extension_atr: clampNum(foConfluenceRaw.max_extension_atr, 0.5, 5.0, 2.0),
        require_vwap_alignment: Boolean(foConfluenceRaw.require_vwap_alignment ?? true),
        volume_lookback_candles: clampNum(foConfluenceRaw.volume_lookback_candles, 5, 50, 20, true),
        volume_surge_multiplier: clampNum(foConfluenceRaw.volume_surge_multiplier, 1.0, 5.0, 1.8),
        pullback_contraction_max_ratio: clampNum(
          foConfluenceRaw.pullback_contraction_max_ratio,
          0.4,
          1.5,
          1.0
        ),
        adx_min_threshold: clampNum(foConfluenceRaw.adx_min_threshold, 10, 45, 20),
        require_adx_rising: Boolean(foConfluenceRaw.require_adx_rising ?? true),
        rsi_ce_min: clampNum(foConfluenceRaw.rsi_ce_min, 45, 68, 58),
        rsi_ce_max: clampNum(foConfluenceRaw.rsi_ce_max, 62, 85, 72),
        rsi_pe_min: clampNum(foConfluenceRaw.rsi_pe_min, 15, 40, 28),
        rsi_pe_max: clampNum(foConfluenceRaw.rsi_pe_max, 32, 55, 42),
        require_ema9_ema21_alignment: Boolean(foConfluenceRaw.require_ema9_ema21_alignment ?? true),
        swing_lookback_candles: clampNum(foConfluenceRaw.swing_lookback_candles, 3, 20, 8, true),
      },
      rule_sets: ruleSetsRaw
        ? (() => {
            const foItem = Boolean(
              ruleSetItemsRaw.fo_price_action_confluence ?? foConfluenceRaw.enabled ?? true
            );
            const first5mItem = Boolean(ruleSetItemsRaw.first_5m_orb ?? true);
            const tvItem = Boolean(ruleSetItemsRaw.tradingview_jay_ganesh_v3 ?? false);
            const anyOld =
              Boolean(modRaw.precision_rules_engine ?? true) ||
              Boolean(modRaw.qualified_stocks_options ?? true) ||
              Boolean(modRaw.directional_momentum ?? true) ||
              Boolean(modRaw.high_vol_options_trail_sl ?? true) ||
              Boolean(modRaw.sensex_options_scalping ?? true);
            const anyNew = foItem || first5mItem || tvItem;
            return {
              old_rules_enabled: anyOld,
              new_rules_enabled: anyNew,
              active_rule_set:
                anyOld && anyNew
                  ? ('BOTH' as const)
                  : anyOld
                  ? ('OLD_RULES' as const)
                  : anyNew
                  ? ('NEW_RULES' as const)
                  : ('NONE' as const),
              new_rules_items: {
                fo_price_action_confluence: foItem,
                first_5m_orb: first5mItem,
                tradingview_jay_ganesh_v3: tvItem,
              },
            };
          })()
        : undefined,
      require_candle_close_confirmation: Boolean(data.require_candle_close_confirmation ?? true),
      require_vwap_alignment: Boolean(data.require_vwap_alignment ?? true),
      sideways_market_filter_enabled: Boolean(data.sideways_market_filter_enabled ?? true),
      min_risk_reward_ratio: clampNum(data.min_risk_reward_ratio, 2.0, 10.0, 2.0),
      adx_period: clampNum(data.adx_period, 7, 30, 14, true),
      adx_min_threshold: clampNum(data.adx_min_threshold, 10, 45, 20),
      breakout_body_atr_multiplier: clampNum(data.breakout_body_atr_multiplier, 0.5, 3.0, 1.2),
      min_signal_score: clampNum(data.min_signal_score, 50, 100, 85, true),
      volume_surge_multiplier: clampNum(data.volume_surge_multiplier, 1.0, 5.0, 1.5),
      rsi_bullish_min: clampNum(data.rsi_bullish_min, 45, 65, 58),
      rsi_bullish_max: clampNum(data.rsi_bullish_max, 62, 85, 68),
      rsi_bearish_min: clampNum(data.rsi_bearish_min, 15, 40, 32),
      rsi_bearish_max: clampNum(data.rsi_bearish_max, 35, 55, 42),
      block_opening_start_ist: sanitizeHhmm(data.block_opening_start_ist, '09:15'),
      block_opening_end_ist: sanitizeHhmm(data.block_opening_end_ist, '09:30'),
      nse_last_entry_time_ist: sanitizeHhmm(data.nse_last_entry_time_ist, '14:45'),
      mcx_last_entry_time_ist: sanitizeHhmm(data.mcx_last_entry_time_ist, '22:45'),
      auto_square_off_time_ist: sanitizeHhmm(data.auto_square_off_time_ist, '15:15'),
      mcx_square_off_time_ist: sanitizeHhmm(data.mcx_square_off_time_ist, '23:15'),
      enabled_segments: {
        NIFTY: Boolean(seg.NIFTY ?? true),
        BANKNIFTY: Boolean(seg.BANKNIFTY ?? true),
        SENSEX: Boolean(seg.SENSEX ?? true),
        FINNIFTY: Boolean(seg.FINNIFTY ?? true),
        FO_STOCKS: Boolean(seg.FO_STOCKS ?? true),
        MCX_COMMODITY: Boolean(seg.MCX_COMMODITY ?? true),
      },
      strike_selection_mode: 'ATM_OR_1_ITM',
      target_delta_min: clampNum(data.target_delta_min, 0.25, 0.75, 0.5),
      target_delta_max: clampNum(data.target_delta_max, 0.3, 0.9, 0.6),
      expiry_rollover_to_next_week: Boolean(data.expiry_rollover_to_next_week ?? true),
      expiry_rollover_time_ist: sanitizeHhmm(data.expiry_rollover_time_ist, '13:00'),
      max_bid_ask_spread_pct: clampNum(data.max_bid_ask_spread_pct, 0.2, 10.0, 1.5),
      order_execution_type:
        data.order_execution_type === 'MARKET' ? 'MARKET' : 'LIMIT_WITH_CHASE',
      limit_chase_tick_offset: clampNum(data.limit_chase_tick_offset, 1, 5, 1, true),
      limit_chase_max_pct: clampNum(data.limit_chase_max_pct, 0.1, 2.0, 0.5),
      limit_chase_timeout_sec: clampNum(data.limit_chase_timeout_sec, 1, 10, 2, true),
      enableSpreadGuard: Boolean(data.enableSpreadGuard ?? true),
      maxSpreadIndex: clampNum(data.maxSpreadIndex, 0.05, 100, 1.5),
      maxSpreadMcx: clampNum(data.maxSpreadMcx, 0.05, 100, 3.0),
      useLimitEntry: Boolean(data.useLimitEntry ?? true),
      limitEntryBuffer: clampNum(data.limitEntryBuffer, 0, 50, 1.0),
      limitCancelTimeoutSec: clampNum(data.limitCancelTimeoutSec, 1, 60, 4, true),
      auto_trading_enabled: Boolean(data.auto_trading_enabled ?? true),
      scanner_enabled: Boolean(data.scanner_enabled ?? true),
      initial_sl_atr_multiplier: clampNum(data.initial_sl_atr_multiplier, 0.5, 3.5, 1.5),
      breakeven_trigger_rr: clampNum(data.breakeven_trigger_rr, 0.5, 2.0, 1.0),
      breakeven_brokerage_buffer_inr: clampNum(data.breakeven_brokerage_buffer_inr, 0.5, 15.0, 2.0),
      partial_book_pct: clampNum(data.partial_book_pct, 25, 75, 50, true),
      partial_book_rr: clampNum(data.partial_book_rr, 1.0, 4.0, 1.5),
      runner_trail_mode:
        data.runner_trail_mode === '5m_EMA_9' ? '5m_EMA_9' : 'EMA9_OR_CHANDELIER_1ATR',
      chandelier_atr_multiplier: clampNum(data.chandelier_atr_multiplier, 0.5, 3.0, 1.0),
      time_exit_enabled: Boolean(data.time_exit_enabled ?? true),
      time_exit_candles: clampNum(data.time_exit_candles, 3, 25, 8, true),
      time_exit_min_rr: clampNum(data.time_exit_min_rr, 0.2, 1.5, 0.5),
      trailing_sl_enabled: Boolean(data.trailing_sl_enabled ?? true),
      account_capital_inr: clampNum(data.account_capital_inr, 10000, 100000000, 100000, true),
      risk_per_trade_pct: clampNum(data.risk_per_trade_pct, 0.25, 5.0, 1.0),
      max_risk_per_trade_inr: clampNum(data.max_risk_per_trade_inr, 200, 100000, 1000, true),
      max_trades_per_day: clampNum(data.max_trades_per_day, 1, 100, 3, true),
      max_open_positions: clampNum(data.max_open_positions, 1, 10, 2, true),
      max_concurrent_trades: clampNum(data.max_open_positions, 1, 10, 2, true),
      max_consecutive_losses: clampNum(data.max_consecutive_losses, 1, 5, 2, true),
      cooldown_after_2_losses_min: clampNum(data.cooldown_after_2_losses_min, 5, 240, 60, true),
      daily_max_loss_inr: clampNum(data.daily_max_loss_inr, 300, 500000, 1500, true),
      daily_profit_target_inr: clampNum(data.daily_profit_target_inr, 100, 1000000, 2000, true),
      daily_profit_lock_trigger_pct: clampNum(data.daily_profit_lock_trigger_pct, 0.5, 20.0, 3.0),
      daily_profit_lock_protect_pct: clampNum(data.daily_profit_lock_protect_pct, 20, 90, 50, true),
      no_recovery_averaging: Boolean(data.no_recovery_averaging ?? true),
      drawdown_mode_enabled: Boolean(data.drawdown_mode_enabled ?? false),
      drawdown_trade_count: clampNum(data.drawdown_trade_count, 1, 50, 5, true),
      drawdown_lot_size: clampNum(data.drawdown_lot_size, 1, 100, 1, true),
      custom_lot_size_override: parsedLotOverride,
      quantity_multiplier: clampNum(data.quantity_multiplier, 1, 20, 1, true),
      auto_refresh_interval_sec: clampNum(data.auto_refresh_interval_sec, 5, 60, 10, true),
      notifications_audio_enabled: Boolean(data.notifications_audio_enabled ?? true),
      notifications_vibration_enabled: Boolean(data.notifications_vibration_enabled ?? true),
      notifications_browser_enabled: Boolean(data.notifications_browser_enabled ?? false),
      version: Math.max(1, Math.round(Number(data.version || 1))),
      updatedAt: toIsoTimestamp(data.updatedAt) || new Date().toISOString(),
    };

    lastFirestoreSyncError = null;
    return {
      config,
      globalTradingMode: data.global_trading_mode === 'LIVE' ? 'LIVE' : 'PAPER',
      version: config.version || 1,
      updatedAt: config.updatedAt || null,
      source: 'firestore',
    };
  } catch (error) {
    lastFirestoreSyncError = error instanceof Error ? error.message : String(error);
    if (error instanceof Error && error.message.toLowerCase().includes('permission')) {
      handleFirestoreError(error, OperationType.GET, GLOBAL_SETTINGS_PATH);
    }
    return null;
  }
}

/**
 * Writes the complete sanitized global configuration document directly to Firestore
 * (`/app_config/global_admin_settings`), adhering strictly to firebase-blueprint.json
 * and firestore.rules validation boundaries.
 */
export async function saveGlobalAdminSettingsToFirestore(
  config: SystemTradingConfig,
  globalTradingMode: GlobalTradingMode = 'PAPER'
): Promise<{ version: number; updatedByUid: string }> {
  let user = firebaseAuth.currentUser;
  if (!user) {
    user = await signInFirebaseAdminWithGoogle();
  }
  if (!user || !user.emailVerified) {
    throw new Error('Please sign in with your verified Administrator Google account to persist settings to Firestore.');
  }

  const ref = doc(db, GLOBAL_SETTINGS_COLLECTION, GLOBAL_SETTINGS_DOC_ID);
  const deltaMin = clampNum(config.target_delta_min, 0.25, 0.75, 0.5);
  const deltaMax = Math.min(0.9, Math.max(deltaMin + 0.05, clampNum(config.target_delta_max, 0.3, 0.9, 0.6)));
  const safeLotOverride =
    config.custom_lot_size_override === null ||
    config.custom_lot_size_override === undefined ||
    Number(config.custom_lot_size_override) === 0
      ? null
      : clampNum(config.custom_lot_size_override, 1, 100, 1, true);

  let existingSnap = null;
  try {
    existingSnap = await getDoc(ref);
  } catch {
    existingSnap = null;
  }

  const existingVersion =
    existingSnap && existingSnap.exists()
      ? Math.max(1, Math.round(Number(existingSnap.data()?.version || 1)))
      : 0;
  const nextVersion = Math.max(existingVersion + 1, Math.round(Number(config.version || 1)));

  const mutablePayload = {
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
    block_opening_end_ist: sanitizeHhmm(config.block_opening_end_ist, '09:30'),
    nse_last_entry_time_ist: sanitizeHhmm(config.nse_last_entry_time_ist, '14:45'),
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
      sl_mode: config.sensex_scalping?.sl_mode === 'ATR_1X' ? ('ATR_1X' as const) : ('FIXED_POINTS' as const),
      fixed_sl_points: clampNum(config.sensex_scalping?.fixed_sl_points, 10, 40, 20),
      limit_buffer_points: clampNum(config.sensex_scalping?.limit_buffer_points, 0.05, 10, 1.5),
      max_spread_points: clampNum(config.sensex_scalping?.max_spread_points, 0.5, 10, 2.5),
      post_sl_cooldown_min: clampNum(config.sensex_scalping?.post_sl_cooldown_min, 5, 15, 7, true),
      scalping_timeframe: config.sensex_scalping?.scalping_timeframe === '3m' ? ('3m' as const) : ('1m' as const),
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
          ? ('BOTH' as const)
          : anyOld
          ? ('OLD_RULES' as const)
          : anyNew
          ? ('NEW_RULES' as const)
          : ('NONE' as const);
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
    strike_selection_mode: 'ATM_OR_1_ITM' as const,
    target_delta_min: deltaMin,
    target_delta_max: Number(deltaMax.toFixed(2)),
    expiry_rollover_to_next_week: Boolean(config.expiry_rollover_to_next_week),
    expiry_rollover_time_ist: sanitizeHhmm(config.expiry_rollover_time_ist, '13:00'),
    max_bid_ask_spread_pct: clampNum(config.max_bid_ask_spread_pct, 0.2, 10.0, 1.5),
    order_execution_type:
      config.order_execution_type === 'MARKET' ? ('MARKET' as const) : ('LIMIT_WITH_CHASE' as const),
    limit_chase_tick_offset: clampNum(config.limit_chase_tick_offset, 1, 5, 1, true),
    limit_chase_max_pct: clampNum(config.limit_chase_max_pct, 0.1, 2.0, 0.5),
    limit_chase_timeout_sec: clampNum(config.limit_chase_timeout_sec, 1, 10, 2, true),
    enableSpreadGuard: Boolean(config.enableSpreadGuard ?? true),
    maxSpreadIndex: clampNum(config.maxSpreadIndex, 0.05, 100, 1.5),
    maxSpreadMcx: clampNum(config.maxSpreadMcx, 0.05, 100, 3.0),
    useLimitEntry: Boolean(config.useLimitEntry ?? true),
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
      config.runner_trail_mode === '5m_EMA_9'
        ? ('5m_EMA_9' as const)
        : ('EMA9_OR_CHANDELIER_1ATR' as const),
    chandelier_atr_multiplier: clampNum(config.chandelier_atr_multiplier, 0.5, 3.0, 1.0),
    time_exit_enabled: Boolean(config.time_exit_enabled),
    time_exit_candles: clampNum(config.time_exit_candles, 3, 25, 8, true),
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
    global_trading_mode: globalTradingMode === 'LIVE' ? ('LIVE' as const) : ('PAPER' as const),
    version: nextVersion,
    updatedByUid: user.uid,
    updatedAt: serverTimestamp(),
  };

  try {
    // Force-refresh Firebase ID token right before writing so email_verified & claims are current
    await firebaseAuth.currentUser?.getIdToken(true);
    if (existingSnap && existingSnap.exists()) {
      await setDoc(ref, mutablePayload, { merge: true });
    } else {
      await setDoc(ref, {
        ...mutablePayload,
        configKey: GLOBAL_SETTINGS_DOC_ID,
        createdAt: serverTimestamp(),
      });
    }
    return { version: nextVersion, updatedByUid: user.uid };
  } catch (error) {
    handleFirestoreError(
      error,
      existingSnap && existingSnap.exists() ? OperationType.UPDATE : OperationType.CREATE,
      GLOBAL_SETTINGS_PATH
    );
  }
}

export interface GlobalRuleSetsRealtimeSnapshot {
  rule_sets: SystemTradingConfig['rule_sets'] | null;
  strategy_modules: SystemTradingConfig['strategy_modules'] | null;
  tradingview_jay_ganesh_v3: boolean | null;
  version: number;
  updatedAt: string | null;
  hasPendingWrites: boolean;
}

/**
 * Real-time Firestore listener on `app_config/global_admin_settings` for rule toggles
 * (including `rule_sets.new_rules_items.tradingview_jay_ganesh_v3`).
 * Exposes `hasPendingWrites` so UI components can guard against race conditions during local writes.
 */
export function subscribeGlobalAdminSettingsRuleSets(
  onUpdate: (snapshot: GlobalRuleSetsRealtimeSnapshot | null) => void,
  onError?: (error: Error) => void
): () => void {
  const ref = doc(db, GLOBAL_SETTINGS_COLLECTION, GLOBAL_SETTINGS_DOC_ID);
  return onSnapshot(
    ref,
    (snap) => {
      if (!snap.exists()) {
        onUpdate(null);
        return;
      }
      const data = snap.data() as Record<string, any>;
      const modRaw =
        data.strategy_modules && typeof data.strategy_modules === 'object'
          ? (data.strategy_modules as Record<string, unknown>)
          : null;
      const ruleSetsRaw =
        data.rule_sets && typeof data.rule_sets === 'object'
          ? (data.rule_sets as Record<string, unknown>)
          : null;
      const itemsRaw =
        ruleSetsRaw?.new_rules_items && typeof ruleSetsRaw.new_rules_items === 'object'
          ? (ruleSetsRaw.new_rules_items as Record<string, unknown>)
          : null;
      const tvField =
        itemsRaw && typeof itemsRaw.tradingview_jay_ganesh_v3 === 'boolean'
          ? itemsRaw.tradingview_jay_ganesh_v3
          : null;
      const foItem = Boolean(
        itemsRaw?.fo_price_action_confluence ??
          (data.fo_entry_confluence as Record<string, unknown> | undefined)?.enabled ??
          true
      );
      const first5mItem = Boolean(itemsRaw?.first_5m_orb ?? true);
      const tvItem = Boolean(tvField ?? false);
      const strategyModules = modRaw
        ? {
            precision_rules_engine: Boolean(modRaw.precision_rules_engine ?? true),
            qualified_stocks_options: Boolean(modRaw.qualified_stocks_options ?? true),
            directional_momentum: Boolean(modRaw.directional_momentum ?? true),
            high_vol_options_trail_sl: Boolean(modRaw.high_vol_options_trail_sl ?? true),
            sensex_options_scalping: Boolean(modRaw.sensex_options_scalping ?? true),
          }
        : null;
      const anyOld = strategyModules ? Object.values(strategyModules).some(Boolean) : true;
      const anyNew = foItem || first5mItem || tvItem;

      onUpdate({
        rule_sets: ruleSetsRaw
          ? {
              old_rules_enabled: anyOld,
              new_rules_enabled: anyNew,
              active_rule_set:
                anyOld && anyNew
                  ? 'BOTH'
                  : anyOld
                  ? 'OLD_RULES'
                  : anyNew
                  ? 'NEW_RULES'
                  : 'NONE',
              new_rules_items: {
                fo_price_action_confluence: foItem,
                first_5m_orb: first5mItem,
                tradingview_jay_ganesh_v3: tvItem,
              },
            }
          : null,
        strategy_modules: strategyModules,
        tradingview_jay_ganesh_v3: tvField,
        version: Math.max(1, Math.round(Number(data.version || 1))),
        updatedAt: toIsoTimestamp(data.updatedAt),
        hasPendingWrites: snap.metadata.hasPendingWrites,
      });
    },
    (err) => {
      onError?.(err instanceof Error ? err : new Error(String(err)));
    }
  );
}

/**
 * Atomically persists the unified TradingView Webhook — Jay-Ganesh Multisignal V3 toggle
 * to `app_config/global_admin_settings` (`rule_sets.new_rules_items.tradingview_jay_ganesh_v3`)
 * using `setDoc(..., { merge: true })` with a refreshed Admin ID token.
 * Falls back to full-document create if `global_admin_settings` has not been created yet.
 */
export async function saveTradingViewWebhookToggleToFirestore(params: {
  enabled: boolean;
  currentConfig: SystemTradingConfig;
  globalTradingMode: GlobalTradingMode;
}): Promise<{ version: number; updatedByUid: string; enabled: boolean }> {
  let user = firebaseAuth.currentUser;
  if (!user) {
    user = await signInFirebaseAdminWithGoogle();
  }
  if (!user || !user.emailVerified) {
    throw new Error(
      'Please sign in with your verified Administrator Google account to persist the TradingView Webhook toggle to Firestore.'
    );
  }

  await user.getIdToken(true);

  const cleanEnabled = Boolean(params.enabled);
  const ref = doc(db, GLOBAL_SETTINGS_COLLECTION, GLOBAL_SETTINGS_DOC_ID);
  let existingSnap = null;
  try {
    existingSnap = await getDoc(ref);
  } catch {
    existingSnap = null;
  }

  const nextNewItems = {
    fo_price_action_confluence: Boolean(
      params.currentConfig.rule_sets?.new_rules_items?.fo_price_action_confluence ??
        params.currentConfig.fo_entry_confluence?.enabled ??
        true
    ),
    first_5m_orb: Boolean(params.currentConfig.rule_sets?.new_rules_items?.first_5m_orb ?? true),
    tradingview_jay_ganesh_v3: cleanEnabled,
  };
  const modules = {
    precision_rules_engine: Boolean(
      params.currentConfig.strategy_modules?.precision_rules_engine ?? true
    ),
    qualified_stocks_options: Boolean(
      params.currentConfig.strategy_modules?.qualified_stocks_options ?? true
    ),
    directional_momentum: Boolean(
      params.currentConfig.strategy_modules?.directional_momentum ?? true
    ),
    high_vol_options_trail_sl: Boolean(
      params.currentConfig.strategy_modules?.high_vol_options_trail_sl ?? true
    ),
    sensex_options_scalping: Boolean(
      params.currentConfig.strategy_modules?.sensex_options_scalping ?? true
    ),
  };
  const anyOld = Object.values(modules).some(Boolean);
  const anyNew = Object.values(nextNewItems).some(Boolean);
  const nextRuleSets = {
    old_rules_enabled: anyOld,
    new_rules_enabled: anyNew,
    active_rule_set:
      anyOld && anyNew
        ? ('BOTH' as const)
        : anyOld
        ? ('OLD_RULES' as const)
        : anyNew
        ? ('NEW_RULES' as const)
        : ('NONE' as const),
    new_rules_items: nextNewItems,
  };

  if (!existingSnap || !existingSnap.exists()) {
    const created = await saveGlobalAdminSettingsToFirestore(
      {
        ...params.currentConfig,
        rule_sets: nextRuleSets,
      },
      params.globalTradingMode
    );
    return {
      version: created.version,
      updatedByUid: created.updatedByUid,
      enabled: cleanEnabled,
    };
  }

  const existingVersion = Math.max(1, Math.round(Number(existingSnap.data()?.version || 1)));
  const nextVersion = Math.max(
    existingVersion + 1,
    Math.round(Number(params.currentConfig.version || 1))
  );

  try {
    await setDoc(
      ref,
      {
        rule_sets: nextRuleSets,
        version: nextVersion,
        updatedByUid: user.uid,
        updatedAt: serverTimestamp(),
      },
      { merge: true }
    );
    return { version: nextVersion, updatedByUid: user.uid, enabled: cleanEnabled };
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, GLOBAL_SETTINGS_PATH);
  }
}

export interface GlobalAutoTradingRealtimeSnapshot {
  autoTradingEnabled: boolean;
  isExplicitlyFalse: boolean;
  globalTradingMode: GlobalTradingMode;
  emergencyStopActive: boolean;
  updatedAt: string | null;
}

export interface SubscriberExecutionRealtimeSnapshot {
  subscriberId: string;
  autoTradingEnabled: boolean;
  isExplicitlyFalse: boolean;
  globalAutoTradingEnabled: boolean;
  executionMode: GlobalTradingMode;
  updatedBy: string;
  updatedAt: string | null;
}

/**
 * Real-time Firestore listener on `app_config/global_admin_settings` for Admin global Auto-Trading state.
 * Reads the exact same `auto_trading_enabled` field written by MasterTradingControlPanel.
 * Fires immediately on every Admin Settings toggle without requiring a page reload.
 */
export function subscribeGlobalAutoTradingState(
  onUpdate: (snapshot: GlobalAutoTradingRealtimeSnapshot | null) => void
): () => void {
  const ref = doc(db, GLOBAL_SETTINGS_COLLECTION, GLOBAL_SETTINGS_DOC_ID);
  return onSnapshot(
    ref,
    { includeMetadataChanges: false },
    (snap) => {
      if (!snap.exists()) {
        onUpdate(null);
        return;
      }
      const data = snap.data() as Record<string, any>;
      const rawFlag =
        typeof data?.auto_trading_enabled === 'boolean'
          ? data.auto_trading_enabled
          : typeof data?.masterAutoTrading === 'boolean'
          ? data.masterAutoTrading
          : null;
      const autoTradingEnabled = rawFlag === true;
      const isExplicitlyFalse = rawFlag === false;
      const emergencyStopActive =
        data?.emergencyStop === true ||
        data?.emergencyStopActive === true ||
        data?.emergency_stop_active === true;
      onUpdate({
        autoTradingEnabled,
        isExplicitlyFalse,
        globalTradingMode: data?.global_trading_mode === 'LIVE' ? 'LIVE' : 'PAPER',
        emergencyStopActive,
        updatedAt: toIsoTimestamp(data?.updatedAt),
      });
    },
    () => {
      // Non-fatal: preserve last known state on transient listener errors
    }
  );
}

/**
 * Real-time Firestore listener on `subscriber_execution_state` and `subscriber_execution_status`
 * across all canonical subscriber IDs (`usr_...`, `appr_...`, and Angel One `clientId` like `AABP960143`).
 * Picks the freshest existing snapshot so missing docs or partial permissions never override an active state.
 */
export function subscribeSubscriberExecutionState(
  subscriberIds: string | Array<string | null | undefined> | null | undefined,
  onUpdate: (snapshot: SubscriberExecutionRealtimeSnapshot | null) => void
): () => void {
  const rawList = Array.isArray(subscriberIds) ? subscriberIds : [subscriberIds];
  const cleanIds = Array.from(
    new Set(
      rawList
        .map((id) =>
          String(id || '')
            .trim()
            .replace(/[^a-zA-Z0-9_-]/g, '_')
            .slice(0, 128)
        )
        .filter(Boolean)
    )
  );
  if (cleanIds.length === 0) {
    onUpdate(null);
    return () => {};
  }

  const latestBySource = new Map<
    string,
    { updatedAtMs: number; snap: SubscriberExecutionRealtimeSnapshot }
  >();
  const emitBest = () => {
    let best: { updatedAtMs: number; snap: SubscriberExecutionRealtimeSnapshot } | null = null;
    for (const entry of latestBySource.values()) {
      if (!best || entry.updatedAtMs >= best.updatedAtMs) {
        best = entry;
      }
    }
    onUpdate(best ? best.snap : null);
  };

  const collections = [
    SUBSCRIBER_EXECUTION_STATUS_COLLECTION,
    SUBSCRIBER_EXECUTION_STATE_COLLECTION,
  ];
  const unsubs: Array<() => void> = [];

  for (const colName of collections) {
    for (const cleanId of cleanIds) {
      const sourceKey = `${colName}/${cleanId}`;
      const ref = doc(db, colName, cleanId);
      const unsub = onSnapshot(
        ref,
        { includeMetadataChanges: false },
        (snap) => {
          if (!snap.exists()) {
            latestBySource.delete(sourceKey);
            emitBest();
            return;
          }
          const data = snap.data() as Record<string, any>;
          const rawSubFlag =
            typeof data?.autoTradingEnabled === 'boolean' ? data.autoTradingEnabled : null;
          const rawGlobalFlag =
            typeof data?.globalAutoTradingEnabled === 'boolean'
              ? data.globalAutoTradingEnabled
              : null;
          const updatedAtIso =
            typeof data?.updatedAt === 'string'
              ? data.updatedAt
              : toIsoTimestamp(data?.firestoreUpdatedAt);
          const updatedAtMs = (() => {
            if (data?.firestoreUpdatedAt instanceof Timestamp) {
              return data.firestoreUpdatedAt.toMillis();
            }
            if (updatedAtIso) {
              const parsed = Date.parse(updatedAtIso);
              if (Number.isFinite(parsed)) return parsed;
            }
            return 0;
          })();
          latestBySource.set(sourceKey, {
            updatedAtMs,
            snap: {
              subscriberId: cleanId,
              autoTradingEnabled: rawSubFlag === false ? false : true,
              isExplicitlyFalse: rawSubFlag === false,
              globalAutoTradingEnabled: rawGlobalFlag === null ? true : rawGlobalFlag,
              executionMode:
                String(data?.executionMode || '').toUpperCase() === 'LIVE' ? 'LIVE' : 'PAPER',
              updatedBy: String(data?.updatedBy || 'admin'),
              updatedAt: updatedAtIso,
            },
          });
          emitBest();
        },
        () => {
          // Non-fatal: keep any valid state received from other candidate doc IDs/collections
        }
      );
      unsubs.push(unsub);
    }
  }

  return () => {
    for (const fn of unsubs) {
      try {
        fn();
      } catch {
        // ignore unsubscribe errors
      }
    }
  };
}

/**
 * Admin-only client Firestore write for `subscriber_execution_state/{subscriberId}` (mirrored to
 * `subscriber_execution_status/{subscriberId}`) so per-subscriber toggles push immediately to
 * connected subscriber dashboards when Admin is signed in with verified Google Auth.
 */
export async function writeSubscriberExecutionStateFromAdmin(params: {
  subscriberIds: string[];
  autoTradingEnabled: boolean;
  globalAutoTradingEnabled: boolean;
  executionMode: GlobalTradingMode;
  updatedBy: string;
}): Promise<boolean> {
  const user = firebaseAuth.currentUser;
  if (!user || !user.emailVerified) {
    return false;
  }
  const nowIso = new Date().toISOString();
  const uniqueIds = Array.from(
    new Set(
      params.subscriberIds
        .map((id) => String(id || '').trim().replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 128))
        .filter(Boolean)
    )
  );
  if (uniqueIds.length === 0) return false;

  try {
    await user.getIdToken(true);
    for (const id of uniqueIds) {
      const payload = {
        subscriberId: id,
        autoTradingEnabled: Boolean(params.autoTradingEnabled),
        globalAutoTradingEnabled: Boolean(params.globalAutoTradingEnabled),
        executionMode: params.executionMode === 'LIVE' ? 'LIVE' : 'PAPER',
        updatedBy: String(params.updatedBy || user.email || 'admin').slice(0, 160),
        updatedAt: nowIso,
        firestoreUpdatedAt: serverTimestamp(),
      };
      await setDoc(doc(db, SUBSCRIBER_EXECUTION_STATE_COLLECTION, id), payload);
      await setDoc(doc(db, SUBSCRIBER_EXECUTION_STATUS_COLLECTION, id), payload).catch(() => {});
    }
    return true;
  } catch {
    return false;
  }
}

export interface RealtimeWebhookLogDoc {
  id: string;
  timestamp: string;
  timestampIso: string;
  createdAtMs: number;
  rawBody: string;
  signal: string;
  message: string;
  rawMessage: string;
  action: string;
  mappedAction: 'CE' | 'PE' | null;
  symbol: string;
  exchange: string;
  strategy: string;
  status: string;
  executionStatus: string;
  errorReason: string | null;
  rejectionReason: string | null;
  tradingsymbol: string | null;
  orderId: string | null;
  lots: number | null;
  quantity: string | null;
  executionMode: 'LIVE' | 'PAPER' | 'DRY_RUN' | null;
  isTest: boolean;
  dryRun: boolean;
  contentType: string;
  accountResults?: Array<{
    account: string;
    role: 'ADMIN' | 'SUBSCRIBER';
    clientId?: string | null;
    proxyIpUsed?: string | null;
    orderStatus?: string | null;
    status: 'ORDER_PLACED' | 'ORDER_FAILED';
    orderId: string | null;
    tradingsymbol: string | null;
    quantity: number | null;
    errorCode: string | null;
    message: string | null;
  }>;
}

/**
 * Real-time Firestore `onSnapshot` listener for `webhook_logs` ordered newest-first (`createdAtMs desc`).
 * Requires a verified Admin Firebase Auth session per `firestore.rules`.
 */
export function subscribeWebhookLogs(
  onUpdate: (logs: RealtimeWebhookLogDoc[]) => void,
  onError?: (error: Error) => void,
  maxItems = 20
): () => void {
  const safeLimit = Math.max(1, Math.min(50, Math.floor(maxItems)));
  const q = query(
    collection(db, WEBHOOK_LOGS_COLLECTION),
    orderBy('createdAtMs', 'desc'),
    limit(safeLimit)
  );

  return onSnapshot(
    q,
    (snapshot) => {
      const items: RealtimeWebhookLogDoc[] = snapshot.docs.map((docSnap) => {
        const d = (docSnap.data() || {}) as Record<string, any>;
        const status = String(d.status || d.executionStatus || 'RECEIVED');
        const errorReason = d.errorReason ?? d.rejectionReason ?? null;
        const message = String(d.message || d.rawMessage || '');
        const symbol = String(d.symbol || 'SENSEX');
        const exchange = String(d.exchange || (symbol.includes('NATURALGAS') ? 'MCX' : 'BFO'));
        const action = String(d.action || '');
        const mappedAction =
          d.mappedAction === 'CE' || d.mappedAction === 'PE' ? d.mappedAction : null;
        const createdAtMs =
          typeof d.createdAtMs === 'number' && Number.isFinite(d.createdAtMs)
            ? d.createdAtMs
            : d.createdAt instanceof Timestamp
            ? d.createdAt.toMillis()
            : 0;
        const timestampIso =
          typeof d.timestampIso === 'string' && d.timestampIso
            ? d.timestampIso
            : createdAtMs > 0
            ? new Date(createdAtMs).toISOString()
            : typeof d.timestamp === 'string'
            ? d.timestamp
            : '';

        return {
          id: docSnap.id,
          timestamp: typeof d.timestamp === 'string' && d.timestamp ? d.timestamp : timestampIso,
          timestampIso,
          createdAtMs,
          rawBody: String(d.rawBody || message),
          signal:
            String(d.signal || '').trim() ||
            `${action || (mappedAction ? `BUY_${mappedAction}` : 'ALERT')} · ${symbol} (${exchange})`,
          message,
          rawMessage: message,
          action,
          mappedAction,
          symbol,
          exchange,
          strategy: String(d.strategy || 'Jay-Ganesh V3'),
          status,
          executionStatus: status,
          errorReason: errorReason ? String(errorReason) : null,
          rejectionReason: errorReason ? String(errorReason) : null,
          tradingsymbol: d.tradingsymbol ? String(d.tradingsymbol) : null,
          orderId: d.orderId ? String(d.orderId) : null,
          lots: typeof d.lots === 'number' && Number.isFinite(d.lots) ? d.lots : null,
          quantity: d.quantity ? String(d.quantity) : null,
          executionMode:
            d.executionMode === 'LIVE' ||
            d.executionMode === 'PAPER' ||
            d.executionMode === 'DRY_RUN'
              ? d.executionMode
              : null,
          isTest: Boolean(d.isTest),
          dryRun: Boolean(d.dryRun ?? d.isTest),
          contentType: String(d.contentType || ''),
          accountResults: Array.isArray(d.accountResults) ? d.accountResults : undefined,
        };
      });
      onUpdate(items);
    },
    (err) => {
      const code = (err as any)?.code ? String((err as any).code) : '';
      const rawMsg = err instanceof Error ? err.message : String(err);
      onError?.(
        new Error(
          code
            ? `Firestore webhook_logs listener error (${code}): ${rawMsg}`
            : `Firestore webhook_logs listener error: ${rawMsg}`
        )
      );
    }
  );
}

