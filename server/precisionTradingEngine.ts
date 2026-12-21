import crypto from 'crypto';
import { getDb } from './db';
import { liveMarketFetcher, type LiveCandle } from './liveMarketFetcher';
import { nseOptionChainService, getInstrumentLotSize } from './nseOptionChainService';
import { sensexOptionsEngine } from './sensexOptionsEngine';
import { angelBrokerService, type AngelBrokerSessionContext } from './angelBrokerService';
import {
  assertStrategyModuleEnabled,
  isStrategyModuleEnabled,
} from './strategyModuleGate';
import {
  DEFAULT_MAX_CONCURRENT_TRADES,
  STAGED_MAX_LOTS_PER_TRADE,
  TRANCHE_1_INITIAL_LOTS,
  applyTrancheFill,
  canOpenNewConcurrentTrade,
  clampMaxConcurrentTrades,
  createInitialTrancheState,
  evaluateNextTrancheScale,
  normalizeTrancheState,
  type StagedTrancheState,
} from './stagedLotScalingRules';
import {
  CLOSING_ENTRY_HARD_CUTOFF_MIN,
  DAILY_KILL_SWITCH_CONSECUTIVE_SL,
  DAILY_KILL_SWITCH_LOSS_PCT,
  DAILY_PROFIT_REDUCE_SIZE_PCT,
  EXPIRY_SHIFT_CUTOFF_MIN,
  MTF_15M_ADX_DEADZONE_MIN,
  OPENING_VOLATILITY_BLOCK_END_MIN,
  STRICT_MAX_BID_ASK_SPREAD_PCT,
  SYMBOL_SL_REENTRY_COOLDOWN_MIN,
  THETA_SHIELD_DEFAULT_CANDLES,
  applyProfitLockLotReduction,
  evaluateChopDeadZone,
  evaluateDailyKillSwitchAndProfitSizing,
  evaluateMtf15mAlignment,
  evaluateOptionChainOiIvGuard,
  evaluateStrictLiquidityAndSpread,
  evaluateThetaShieldStagnation,
  type IvSample,
} from './tradingSafeguardsRules';
import {
  DEFAULT_PROFIT_LOCK_RULE_CONFIG,
  evaluateProfitLockTsl,
  sanitizeProfitLockConfig,
  type ProfitLockRuleConfig,
} from './profitLockTslRule';
import {
  DEFAULT_FO_ENTRY_CONFLUENCE_CONFIG,
  evaluateFoEntryConfluence,
  getFoSkippedSignalDiagnostics,
  recordFoSkippedSignalDiagnostic,
  sanitizeFoEntryConfluenceConfig,
} from './foEntryConfluenceRules';
import type {
  FoEntryConfluenceConfig,
  FoSkippedSignalDiagnostic,
  NseOptionChainSnapshot,
  NseOptionChainStrikeData,
  PrecisionAlertEntry,
  PrecisionCooldownItem,
  PrecisionDailyGuardrailState,
  PrecisionDashboardData,
  PrecisionExitStage,
  PrecisionIndicatorSnapshot,
  PrecisionRuleCheckItem,
  PrecisionSessionWindowStatus,
  PrecisionSignalEvaluation,
  PrecisionStrikeCandidate,
  PrecisionTradePosition,
  PrecisionTradingConfig,
  PrecisionTradingMode,
  SystemTradingConfig,
} from '../src/types/scanner';

// ============================================================================
// CONSTANTS & FINE-TUNED PROFIT EFFICIENCY RULESET DEFAULTS
// ============================================================================

export const DEFAULT_PRECISION_CONFIG: PrecisionTradingConfig = {
  trading_mode: 'PAPER_FIRST_5_DAYS',
  auto_trading_enabled: true,
  max_trades_per_day: 3,
  max_concurrent_trades: DEFAULT_MAX_CONCURRENT_TRADES,
  max_consecutive_losses: DAILY_KILL_SWITCH_CONSECUTIVE_SL,
  max_risk_per_trade_inr: 1000,
  account_capital_inr: 100000,
  risk_per_trade_pct: 1.0,
  daily_max_loss_inr: 1500,
  daily_profit_lock_trigger_inr: 3000, // +3% of ₹1,00,000
  daily_profit_floor_inr: 1500, // 50% of peak intraday profit once > +3%
  daily_profit_lock_trigger_pct: 3.0,
  daily_profit_lock_protect_pct: 50,
  cooldown_minutes_after_sl: SYMBOL_SL_REENTRY_COOLDOWN_MIN, // 15-min symbol/strike re-entry cooldown after SL
  cooldown_after_2_losses_min: 60,
  min_signal_score: 85,
  adx_min_threshold: 20, // 5m ADX > 20 + 15m ADX >= 22 dead-zone guard
  breakout_body_atr_multiplier: 1.2, // Breakout candle body >= 1.2x ATR(14)
  require_candle_close_confirmation: true,
  require_vwap_alignment: true,
  sideways_market_filter_enabled: true,
  min_risk_reward_ratio: 2.0,
  trailing_sl_enabled: true,
  custom_lot_size_override: null,
  quantity_multiplier: 1,
  rsi_bullish_min: 58,
  rsi_bullish_max: 68,
  rsi_bearish_min: 32,
  rsi_bearish_max: 42,
  volume_surge_multiplier: 1.5,
  max_bid_ask_spread: STRICT_MAX_BID_ASK_SPREAD_PCT,
  max_bid_ask_spread_pct: STRICT_MAX_BID_ASK_SPREAD_PCT, // Strict liquidity cap: bid-ask spread <= 0.5%
  target_delta_min: 0.5, // ATM or 1-strike ITM (Delta 0.50-0.60)
  target_delta_max: 0.6,
  expiry_rollover_time_ist: '13:30', // Expiry day after 01:30 PM IST: block current-week ATM/OTM, route to next-week
  expiry_rollover_to_next_week: true,
  order_execution_type: 'LIMIT_WITH_CHASE', // Best Bid + 1 tick, max 0.5% chase for 2s
  limit_chase_tick_offset: 1,
  limit_chase_max_pct: 0.5,
  limit_chase_timeout_sec: 2,
  sl_atr_multiplier: 1.5, // Initial SL at 1.5x ATR(14)
  breakeven_plus_inr: 2.0, // Cost-to-cost breakeven (+ brokerage/taxes) at 1:1 R:R
  partial_book_50pct_at_rr: 1.5, // Book 50% quantity at 1:1.5 R:R
  trail_remaining_with: 'EMA9_OR_CHANDELIER_1ATR', // 9-EMA / Supertrend / 1.0x ATR Chandelier stop
  chandelier_atr_multiplier: 1.0,
  time_exit_enabled: true,
  time_exit_candles: THETA_SHIELD_DEFAULT_CANDLES, // Theta Shield: 3-4 candles (15-20 min on 5m chart)
  time_exit_min_rr: 0.5,
  morning_session_start: '09:25', // Block opening volatility 09:15-09:25 IST
  morning_session_end: '15:10',
  afternoon_session_start: '13:30',
  afternoon_session_end: '15:10', // Hard closing entry cutoff: 03:10 PM IST
  nse_last_entry_time_ist: '15:10',
  mcx_last_entry_time_ist: '22:45', // Block after 22:45 IST (MCX)
  auto_square_off_time: '15:15',
  expiry_afternoon_strike_mode: 'NEXT_WEEK_EXPIRY',
  fo_entry_confluence: { ...DEFAULT_FO_ENTRY_CONFLUENCE_CONFIG },
  updatedBy: 'system',
  updatedAt: new Date().toISOString(),
};

interface PrecisionUniverseItem {
  symbol: string;
  exchange: 'NFO' | 'BFO';
  yahooTicker: string;
  strikeStep: number;
  defaultLotSize: number;
  approxDeltaAtm: number;
}

export const PRECISION_UNIVERSE: readonly PrecisionUniverseItem[] = Object.freeze([
  {
    symbol: 'NIFTY',
    exchange: 'NFO',
    yahooTicker: '^NSEI',
    strikeStep: 50,
    defaultLotSize: 75,
    approxDeltaAtm: 0.52,
  },
  {
    symbol: 'BANKNIFTY',
    exchange: 'NFO',
    yahooTicker: '^NSEBANK',
    strikeStep: 100,
    defaultLotSize: 30,
    approxDeltaAtm: 0.52,
  },
  {
    symbol: 'SENSEX',
    exchange: 'BFO',
    yahooTicker: '^BSESN',
    strikeStep: 100,
    defaultLotSize: 20,
    approxDeltaAtm: 0.52,
  },
  {
    symbol: 'FINNIFTY',
    exchange: 'NFO',
    yahooTicker: 'NIFTY_FIN_SERVICE.NS',
    strikeStep: 50,
    defaultLotSize: 65,
    approxDeltaAtm: 0.52,
  },
]);

export interface PrecisionActor {
  subscriberId: string;
  email: string;
  fullName: string;
  role: 'ADMIN' | 'SUBSCRIBER';
}

const CANDLE_CACHE_TTL_MS = 25_000;
const TICK_INTERVAL_MS = 12_000;
const TICK_SIZE = 0.05;

// ============================================================================
// PURE UTILITY & TECHNICAL INDICATOR FUNCTIONS (EXPORTED FOR VERIFICATION)
// ============================================================================

export function roundToTick(price: number): number {
  if (!Number.isFinite(price) || price <= 0) return TICK_SIZE;
  return Math.max(TICK_SIZE, Number((Math.round(price * 20) / 20).toFixed(2)));
}

export function getIstDateMeta(now = new Date()): {
  dateStr: string;
  timeStr: string;
  hhmm: string;
  minutesOfDay: number;
  dayOfWeek: number;
  isWeekday: boolean;
  iso: string;
} {
  const ist = new Date(now.getTime() + 330 * 60 * 1000);
  const yyyy = ist.getUTCFullYear();
  const mm = String(ist.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(ist.getUTCDate()).padStart(2, '0');
  const hh = String(ist.getUTCHours()).padStart(2, '0');
  const min = String(ist.getUTCMinutes()).padStart(2, '0');
  const sec = String(ist.getUTCSeconds()).padStart(2, '0');
  const minutesOfDay = ist.getUTCHours() * 60 + ist.getUTCMinutes();
  const dayOfWeek = ist.getUTCDay();
  return {
    dateStr: `${yyyy}-${mm}-${dd}`,
    timeStr: `${hh}:${min}:${sec} IST`,
    hhmm: `${hh}:${min}`,
    minutesOfDay,
    dayOfWeek,
    isWeekday: dayOfWeek >= 1 && dayOfWeek <= 5,
    iso: now.toISOString(),
  };
}

function parseHhMmToMinutes(hhmm: string, fallbackMinutes: number): number {
  const m = String(hhmm || '')
    .trim()
    .match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return fallbackMinutes;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (!Number.isFinite(h) || !Number.isFinite(min) || h < 0 || h > 23 || min < 0 || min > 59) {
    return fallbackMinutes;
  }
  return h * 60 + min;
}

/**
 * Fine-tuned IST Trading Window Gate:
 * - Blocks opening volatility between 09:15 and 09:30 IST.
 * - Allows NSE/BSE entries from 09:30 to 14:45 IST (blocks after 14:45 IST).
 * - Allows MCX entries from 09:30 to 22:45 IST (blocks after 22:45 IST).
 * - Flags expiry-day rollover window after 13:00 IST to switch to next-week expiry.
 * - Triggers mandatory NSE intraday square-off at 15:15 IST.
 */
export function getPrecisionSessionWindow(
  cfg: PrecisionTradingConfig = DEFAULT_PRECISION_CONFIG,
  now = new Date(),
  segment: 'NSE' | 'MCX' = 'NSE'
): PrecisionSessionWindowStatus {
  const ist = getIstDateMeta(now);
  const marketOpenMin = 9 * 60 + 15;
  const nseCloseMin = 15 * 60 + 30;
  const mcxCloseMin = 23 * 60 + 30;
  // Deduplicated Opening Volatility Guard: always block at least 09:15–09:25 IST (honors stricter admin setting like 09:30)
  const openingEndMin = Math.max(
    OPENING_VOLATILITY_BLOCK_END_MIN,
    parseHhMmToMinutes(cfg.morning_session_start, OPENING_VOLATILITY_BLOCK_END_MIN)
  );
  // Deduplicated Closing Entry Cutoff: never allow fresh NSE entries after 15:10 IST (03:10 PM)
  const nseLastEntryMin = Math.min(
    CLOSING_ENTRY_HARD_CUTOFF_MIN,
    parseHhMmToMinutes(cfg.nse_last_entry_time_ist, CLOSING_ENTRY_HARD_CUTOFF_MIN)
  );
  const mcxLastEntryMin = parseHhMmToMinutes(cfg.mcx_last_entry_time_ist, 22 * 60 + 45);
  // Deduplicated Expiry Day Contract Shift: default 13:30 IST (01:30 PM), capped so never later than 13:30 IST
  const expiryRolloverMin = Math.min(
    EXPIRY_SHIFT_CUTOFF_MIN,
    parseHhMmToMinutes(cfg.expiry_rollover_time_ist, EXPIRY_SHIFT_CUTOFF_MIN)
  );
  const squareOffMin = parseHhMmToMinutes(cfg.auto_square_off_time, 15 * 60 + 15);
  const fmtMin = (m: number) =>
    `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
  const effectiveOpenLabel = fmtMin(openingEndMin);
  const effectiveNseCutoffLabel = fmtMin(nseLastEntryMin);
  const effectiveRolloverLabel = fmtMin(expiryRolloverMin);

  const isExpiryRolloverWindow = ist.isWeekday && ist.minutesOfDay >= expiryRolloverMin;
  const mcxEntriesAllowed =
    ist.isWeekday && ist.minutesOfDay >= openingEndMin && ist.minutesOfDay <= mcxLastEntryMin;

  if (segment === 'MCX') {
    if (!ist.isWeekday || ist.minutesOfDay < 9 * 60 || ist.minutesOfDay > mcxCloseMin) {
      return {
        code: 'MARKET_CLOSED',
        label: 'MCX Market Closed',
        entriesAllowed: false,
        shouldSquareOff: false,
        isAfternoonSession: false,
        isExpiryRolloverWindow,
        mcxEntriesAllowed: false,
        istTime: ist.timeStr,
        istDate: ist.dateStr,
        activeWindowLabel: `MCX ${effectiveOpenLabel}–${cfg.mcx_last_entry_time_ist} IST`,
        strikeRuleLabel: 'ATM / 1-Strike ITM (Delta 0.50–0.60)',
        reason: 'Outside MCX trading hours (Mon–Fri 09:00–23:30 IST).',
      };
    }
    if (ist.minutesOfDay >= marketOpenMin && ist.minutesOfDay < openingEndMin) {
      return {
        code: 'OPENING_VOLATILITY_BLOCKED',
        label: `Opening Volatility Blocked (09:15–${effectiveOpenLabel})`,
        entriesAllowed: false,
        shouldSquareOff: false,
        isAfternoonSession: false,
        isExpiryRolloverWindow: false,
        mcxEntriesAllowed: false,
        istTime: ist.timeStr,
        istDate: ist.dateStr,
        activeWindowLabel: `Opens ${effectiveOpenLabel} IST`,
        strikeRuleLabel: `Blocked (09:15–${effectiveOpenLabel} IST)`,
        reason: `New entries blocked during opening volatility (09:15–${effectiveOpenLabel} IST).`,
      };
    }
    if (ist.minutesOfDay > mcxLastEntryMin) {
      return {
        code: 'SQUARE_OFF_CUTOFF',
        label: `MCX Cutoff (${cfg.mcx_last_entry_time_ist} IST)`,
        entriesAllowed: false,
        shouldSquareOff: ist.minutesOfDay >= 23 * 60 + 15,
        isAfternoonSession: true,
        isExpiryRolloverWindow,
        mcxEntriesAllowed: false,
        istTime: ist.timeStr,
        istDate: ist.dateStr,
        activeWindowLabel: `MCX Cutoff @ ${cfg.mcx_last_entry_time_ist} IST`,
        strikeRuleLabel: `No New MCX Entries After ${cfg.mcx_last_entry_time_ist} IST`,
        reason: `MCX new entries blocked after ${cfg.mcx_last_entry_time_ist} IST.`,
      };
    }
    return {
      code: 'AFTERNOON_ACTIVE',
      label: 'MCX Session Active',
      entriesAllowed: true,
      shouldSquareOff: false,
      isAfternoonSession: ist.minutesOfDay >= expiryRolloverMin,
      isExpiryRolloverWindow,
      mcxEntriesAllowed: true,
      istTime: ist.timeStr,
      istDate: ist.dateStr,
      activeWindowLabel: `MCX ${effectiveOpenLabel}–${cfg.mcx_last_entry_time_ist} IST`,
      strikeRuleLabel: 'ATM / 1-Strike ITM (Delta 0.50–0.60)',
      reason: `Active MCX trading window until ${cfg.mcx_last_entry_time_ist} IST.`,
    };
  }

  // NSE / BSE Intraday Session
  const strikeRuleLabel = isExpiryRolloverWindow
    ? `ATM / 1-ITM (Δ 0.50–0.60) · Expiry ≥ ${effectiveRolloverLabel}: Next-Week Only`
    : 'ATM / 1-Strike ITM (Delta 0.50–0.60)';

  if (!ist.isWeekday || ist.minutesOfDay < marketOpenMin || ist.minutesOfDay > nseCloseMin) {
    return {
      code: 'MARKET_CLOSED',
      label: 'Market Closed',
      entriesAllowed: false,
      shouldSquareOff: false,
      isAfternoonSession: false,
      isExpiryRolloverWindow: false,
      mcxEntriesAllowed,
      istTime: ist.timeStr,
      istDate: ist.dateStr,
      activeWindowLabel: `NSE ${effectiveOpenLabel}–${effectiveNseCutoffLabel} · MCX ≤${cfg.mcx_last_entry_time_ist}`,
      strikeRuleLabel,
      reason: 'Outside NSE/BSE intraday trading hours (Mon–Fri 09:15–15:30 IST).',
    };
  }

  if (ist.minutesOfDay < openingEndMin) {
    return {
      code: 'OPENING_VOLATILITY_BLOCKED',
      label: `Opening Blocked (09:15–${effectiveOpenLabel})`,
      entriesAllowed: false,
      shouldSquareOff: false,
      isAfternoonSession: false,
      isExpiryRolloverWindow: false,
      mcxEntriesAllowed: false,
      istTime: ist.timeStr,
      istDate: ist.dateStr,
      activeWindowLabel: `Entries open ${effectiveOpenLabel} IST`,
      strikeRuleLabel,
      reason: `Opening volatility filter active (09:15–${effectiveOpenLabel} IST). New entries blocked.`,
    };
  }

  if (ist.minutesOfDay <= nseLastEntryMin) {
    const isAfternoon = ist.minutesOfDay >= expiryRolloverMin;
    return {
      code: isAfternoon ? 'AFTERNOON_ACTIVE' : 'MORNING_ACTIVE',
      label: isAfternoon ? 'Afternoon Session Active' : 'Morning Session Active',
      entriesAllowed: true,
      shouldSquareOff: false,
      isAfternoonSession: isAfternoon,
      isExpiryRolloverWindow,
      mcxEntriesAllowed,
      istTime: ist.timeStr,
      istDate: ist.dateStr,
      activeWindowLabel: `NSE ${effectiveOpenLabel}–${effectiveNseCutoffLabel} IST`,
      strikeRuleLabel,
      reason: isAfternoon
        ? `Active NSE Afternoon Window (cutoff ${effectiveNseCutoffLabel} IST; expiry days block current-week ATM/OTM and route to next-week after ${effectiveRolloverLabel} IST).`
        : `Active NSE Morning Window (${effectiveOpenLabel}–${effectiveNseCutoffLabel} IST).`,
    };
  }

  return {
    code: 'SQUARE_OFF_CUTOFF',
    label:
      ist.minutesOfDay >= squareOffMin
        ? `Auto Square-Off (${cfg.auto_square_off_time} IST)`
        : `NSE Entry Cutoff (${effectiveNseCutoffLabel} IST)`,
    entriesAllowed: false,
    shouldSquareOff: ist.minutesOfDay >= squareOffMin,
    isAfternoonSession: true,
    isExpiryRolloverWindow,
    mcxEntriesAllowed,
    istTime: ist.timeStr,
    istDate: ist.dateStr,
    activeWindowLabel: `Auto Square-Off @ ${cfg.auto_square_off_time} IST`,
    strikeRuleLabel: `No New NSE Entries After ${effectiveNseCutoffLabel} IST`,
    reason:
      ist.minutesOfDay >= squareOffMin
        ? `Force-closing all open intraday positions at ${cfg.auto_square_off_time} IST.`
        : `New NSE entries strictly blocked after ${effectiveNseCutoffLabel} IST (closing square-off window); open positions square off at ${cfg.auto_square_off_time} IST.`,
  };
}

export function aggregateCandlesByMinutes(
  candles: LiveCandle[],
  bucketMinutes: number
): LiveCandle[] {
  if (!Array.isArray(candles) || candles.length === 0) return [];
  const bucketMs = Math.max(1, bucketMinutes) * 60 * 1000;
  const sorted = [...candles].sort((a, b) => a.timestamp - b.timestamp);
  const buckets = new Map<number, LiveCandle>();

  for (const c of sorted) {
    if (!Number.isFinite(c.close) || c.close <= 0) continue;
    const key = Math.floor(c.timestamp / bucketMs) * bucketMs;
    const existing = buckets.get(key);
    if (!existing) {
      buckets.set(key, {
        timestamp: key,
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
        volume: Math.max(0, Number(c.volume) || 0),
      });
    } else {
      existing.high = Math.max(existing.high, c.high);
      existing.low = Math.min(existing.low, c.low);
      existing.close = c.close;
      existing.volume += Math.max(0, Number(c.volume) || 0);
    }
  }

  return Array.from(buckets.values()).sort((a, b) => a.timestamp - b.timestamp);
}

export function computeEmaSeries(values: number[], period: number): number[] {
  if (!values.length) return [];
  const k = 2 / (period + 1);
  const out: number[] = [];
  let ema = values[0];
  out.push(ema);
  for (let i = 1; i < values.length; i++) {
    ema = values[i] * k + ema * (1 - k);
    out.push(ema);
  }
  return out;
}

export function computeIntradayVwap(candles: LiveCandle[]): number {
  if (!candles.length) return 0;
  const latestIstDate = getIstDateMeta(new Date(candles[candles.length - 1].timestamp)).dateStr;
  const sessionBars = candles.filter(
    (c) => getIstDateMeta(new Date(c.timestamp)).dateStr === latestIstDate
  );
  const target = sessionBars.length > 0 ? sessionBars : candles.slice(-26);

  let cumPV = 0;
  let cumVol = 0;
  let cumTypical = 0;
  for (const c of target) {
    const typical = (c.high + c.low + c.close) / 3;
    const vol = Math.max(0, Number(c.volume) || 0);
    cumTypical += typical;
    if (vol > 0) {
      cumPV += typical * vol;
      cumVol += vol;
    }
  }
  if (cumVol > 0) return Number((cumPV / cumVol).toFixed(2));
  return Number((cumTypical / target.length).toFixed(2));
}

export function computeRsi14(closes: number[], period = 14): number {
  if (closes.length < period + 1) return 50;
  let gains = 0;
  let losses = 0;
  for (let i = 1; i <= period; i++) {
    const diff = closes[i] - closes[i - 1];
    if (diff >= 0) gains += diff;
    else losses += Math.abs(diff);
  }
  let avgGain = gains / period;
  let avgLoss = losses / period;
  for (let i = period + 1; i < closes.length; i++) {
    const diff = closes[i] - closes[i - 1];
    const gain = diff > 0 ? diff : 0;
    const loss = diff < 0 ? Math.abs(diff) : 0;
    avgGain = (avgGain * (period - 1) + gain) / period;
    avgLoss = (avgLoss * (period - 1) + loss) / period;
  }
  if (avgLoss === 0) return avgGain > 0 ? 100 : 50;
  const rs = avgGain / avgLoss;
  return Number((100 - 100 / (1 + rs)).toFixed(2));
}

export function computeAtrSeries(candles: LiveCandle[], period = 14): number[] {
  if (candles.length === 0) return [];
  const trs: number[] = [];
  for (let i = 0; i < candles.length; i++) {
    const cur = candles[i];
    if (i === 0) {
      trs.push(Math.max(0.01, cur.high - cur.low));
    } else {
      const prevClose = candles[i - 1].close;
      const tr = Math.max(
        cur.high - cur.low,
        Math.abs(cur.high - prevClose),
        Math.abs(cur.low - prevClose)
      );
      trs.push(Math.max(0.01, tr));
    }
  }

  const atr: number[] = new Array(candles.length).fill(0);
  if (candles.length < period) {
    let sum = 0;
    for (let i = 0; i < trs.length; i++) {
      sum += trs[i];
      atr[i] = sum / (i + 1);
    }
    return atr;
  }

  let initial = 0;
  for (let i = 0; i < period; i++) {
    initial += trs[i];
    atr[i] = initial / (i + 1);
  }
  let prevAtr = initial / period;
  atr[period - 1] = prevAtr;
  for (let i = period; i < trs.length; i++) {
    prevAtr = (prevAtr * (period - 1) + trs[i]) / period;
    atr[i] = prevAtr;
  }
  return atr;
}

export function computeSupertrend(
  candles: LiveCandle[],
  atrPeriod = 10,
  multiplier = 2
): { trend: 'GREEN' | 'RED' | 'NEUTRAL'; value: number } {
  if (candles.length < atrPeriod + 2) {
    return { trend: 'NEUTRAL', value: 0 };
  }
  const atr = computeAtrSeries(candles, atrPeriod);
  const finalUpper: number[] = new Array(candles.length).fill(0);
  const finalLower: number[] = new Array(candles.length).fill(0);
  const trend: ('GREEN' | 'RED')[] = new Array(candles.length).fill('GREEN');

  for (let i = 0; i < candles.length; i++) {
    const hl2 = (candles[i].high + candles[i].low) / 2;
    const basicUpper = hl2 + multiplier * atr[i];
    const basicLower = hl2 - multiplier * atr[i];

    if (i === 0) {
      finalUpper[i] = basicUpper;
      finalLower[i] = basicLower;
      trend[i] = candles[i].close >= hl2 ? 'GREEN' : 'RED';
      continue;
    }

    finalUpper[i] =
      basicUpper < finalUpper[i - 1] || candles[i - 1].close > finalUpper[i - 1]
        ? basicUpper
        : finalUpper[i - 1];
    finalLower[i] =
      basicLower > finalLower[i - 1] || candles[i - 1].close < finalLower[i - 1]
        ? basicLower
        : finalLower[i - 1];

    if (trend[i - 1] === 'GREEN') {
      trend[i] = candles[i].close < finalLower[i] ? 'RED' : 'GREEN';
    } else {
      trend[i] = candles[i].close > finalUpper[i] ? 'GREEN' : 'RED';
    }
  }

  const last = candles.length - 1;
  return {
    trend: trend[last],
    value: Number((trend[last] === 'GREEN' ? finalLower[last] : finalUpper[last]).toFixed(2)),
  };
}

export function computeAdx14(
  candles: LiveCandle[],
  period = 14
): { adx: number; plusDi: number; minusDi: number } {
  if (candles.length < period * 2 + 1) {
    return { adx: 0, plusDi: 0, minusDi: 0 };
  }

  const trList: number[] = [];
  const plusDmList: number[] = [];
  const minusDmList: number[] = [];

  for (let i = 1; i < candles.length; i++) {
    const cur = candles[i];
    const prev = candles[i - 1];
    const upMove = cur.high - prev.high;
    const downMove = prev.low - cur.low;
    const plusDm = upMove > downMove && upMove > 0 ? upMove : 0;
    const minusDm = downMove > upMove && downMove > 0 ? downMove : 0;
    const tr = Math.max(
      cur.high - cur.low,
      Math.abs(cur.high - prev.close),
      Math.abs(cur.low - prev.close)
    );
    trList.push(Math.max(0.0001, tr));
    plusDmList.push(plusDm);
    minusDmList.push(minusDm);
  }

  let smoothTr = 0;
  let smoothPlus = 0;
  let smoothMinus = 0;
  for (let i = 0; i < period; i++) {
    smoothTr += trList[i];
    smoothPlus += plusDmList[i];
    smoothMinus += minusDmList[i];
  }

  const dxValues: number[] = [];
  let lastPlusDi = smoothTr > 0 ? (smoothPlus / smoothTr) * 100 : 0;
  let lastMinusDi = smoothTr > 0 ? (smoothMinus / smoothTr) * 100 : 0;
  const initialDiSum = lastPlusDi + lastMinusDi;
  dxValues.push(initialDiSum > 0 ? (Math.abs(lastPlusDi - lastMinusDi) / initialDiSum) * 100 : 0);

  for (let i = period; i < trList.length; i++) {
    smoothTr = smoothTr - smoothTr / period + trList[i];
    smoothPlus = smoothPlus - smoothPlus / period + plusDmList[i];
    smoothMinus = smoothMinus - smoothMinus / period + minusDmList[i];

    const plusDi = smoothTr > 0 ? (smoothPlus / smoothTr) * 100 : 0;
    const minusDi = smoothTr > 0 ? (smoothMinus / smoothTr) * 100 : 0;
    lastPlusDi = plusDi;
    lastMinusDi = minusDi;
    const diSum = plusDi + minusDi;
    const dx = diSum > 0 ? (Math.abs(plusDi - minusDi) / diSum) * 100 : 0;
    dxValues.push(dx);
  }

  if (dxValues.length < period) {
    const avg = dxValues.length
      ? dxValues.reduce((s, v) => s + v, 0) / dxValues.length
      : 0;
    return {
      adx: Number(avg.toFixed(2)),
      plusDi: Number(lastPlusDi.toFixed(2)),
      minusDi: Number(lastMinusDi.toFixed(2)),
    };
  }

  let adx = 0;
  for (let i = 0; i < period; i++) adx += dxValues[i];
  adx /= period;
  for (let i = period; i < dxValues.length; i++) {
    adx = (adx * (period - 1) + dxValues[i]) / period;
  }

  return {
    adx: Number(adx.toFixed(2)),
    plusDi: Number(lastPlusDi.toFixed(2)),
    minusDi: Number(lastMinusDi.toFixed(2)),
  };
}

export function computeVolumeRatio10(candles5m: LiveCandle[]): {
  ratio: number;
  currentVolume: number;
  avg10Volume: number;
} {
  if (candles5m.length < 11) {
    const cur = candles5m[candles5m.length - 1]?.volume || 0;
    return { ratio: 0, currentVolume: cur, avg10Volume: 0 };
  }
  const current = candles5m[candles5m.length - 1];
  const prev10 = candles5m.slice(candles5m.length - 11, candles5m.length - 1);
  const nonZero = prev10.map((c) => Math.max(0, Number(c.volume) || 0));
  const avg10 = nonZero.reduce((s, v) => s + v, 0) / prev10.length;
  const curVol = Math.max(0, Number(current.volume) || 0);
  if (avg10 <= 0) {
    return { ratio: 0, currentVolume: curVol, avg10Volume: 0 };
  }
  return {
    ratio: Number((curVol / avg10).toFixed(2)),
    currentVolume: Math.round(curVol),
    avg10Volume: Math.round(avg10),
  };
}

/**
 * Estimates absolute option Delta (0.05 – 0.95) for ATM / ITM / OTM strikes
 * so the engine strictly targets Delta 0.50–0.60 (ATM or 1-strike ITM).
 */
export function estimateOptionDelta(
  spotPrice: number,
  strikePrice: number,
  strikeStep: number,
  optionType: 'CE' | 'PE'
): number {
  if (spotPrice <= 0 || strikeStep <= 0) return 0.52;
  const stepsItm =
    optionType === 'CE'
      ? (spotPrice - strikePrice) / strikeStep
      : (strikePrice - spotPrice) / strikeStep;
  // Smooth logistic approximation around ATM (~0.52), 1-step ITM (~0.59), 2-step ITM (~0.68), 1-step OTM (~0.42)
  const raw = 1 / (1 + Math.exp(-(stepsItm * 0.34 + 0.08)));
  return Number(Math.max(0.05, Math.min(0.95, raw)).toFixed(2));
}

/**
 * Computes Limit-with-Chase entry quote:
 * - Initial limit price = Best Bid + 1 tick (₹0.05)
 * - Max chase cap = initial limit * (1 + maxChasePct / 100) (max 0.5%)
 */
export function computeLimitWithChaseQuote(params: {
  bidPrice: number;
  askPrice: number;
  ltp: number;
  tickOffset: number;
  maxChasePct: number;
}): {
  initialLimitPrice: number;
  maxChasePrice: number;
  expectedFillPrice: number;
  spreadPct: number;
} {
  const ltp = roundToTick(params.ltp);
  const bid = params.bidPrice > 0 ? roundToTick(params.bidPrice) : roundToTick(ltp - TICK_SIZE);
  const ask = params.askPrice > 0 ? roundToTick(params.askPrice) : roundToTick(ltp + TICK_SIZE);
  const ticks = Math.max(1, Math.round(params.tickOffset || 1));
  const maxChasePct = Math.max(0.1, Number(params.maxChasePct || 0.5));
  const initialLimitPrice = roundToTick(bid + ticks * TICK_SIZE);
  const maxChasePrice = roundToTick(initialLimitPrice * (1 + maxChasePct / 100));
  const expectedFillPrice = roundToTick(Math.min(ask, maxChasePrice));
  const spreadPct = ltp > 0 ? Number((((ask - bid) / ltp) * 100).toFixed(2)) : 99;
  return { initialLimitPrice, maxChasePrice, expectedFillPrice, spreadPct };
}

/**
 * Estimates round-trip brokerage + STT + exchange/SEBI/GST charges per option unit
 * so Breakeven SL at 1:1 R:R genuinely covers brokerage & statutory taxes.
 */
export function estimateBrokerageBufferPerUnit(
  entryPremium: number,
  quantity: number,
  configuredMinInr = 2.0
): number {
  const flatBrokerage = 40; // ₹20 buy + ₹20 sell
  const turnover = entryPremium * Math.max(1, quantity) * 2;
  const statutoryTaxes = turnover * 0.0012; // STT + Exchange + GST + Stamp
  const perUnit = (flatBrokerage + statutoryTaxes) / Math.max(1, quantity);
  return roundToTick(Math.max(configuredMinInr, perUnit));
}

export function isExpiryTodayIst(
  expiryDateStr: string | null | undefined,
  istDateStr: string
): boolean {
  if (!expiryDateStr) return false;
  const raw = String(expiryDateStr).trim().toUpperCase();
  if (!raw) return false;
  if (raw.startsWith(istDateStr)) return true;

  const months: Record<string, string> = {
    JAN: '01',
    FEB: '02',
    MAR: '03',
    APR: '04',
    MAY: '05',
    JUN: '06',
    JUL: '07',
    AUG: '08',
    SEP: '09',
    OCT: '10',
    NOV: '11',
    DEC: '12',
  };

  const m = raw.match(/^(\d{1,2})[-\s]?([A-Z]{3})[-\s]?(\d{2,4})$/);
  if (m) {
    const dd = m[1].padStart(2, '0');
    const mm = months[m[2]];
    const yyyy = m[3].length === 2 ? `20${m[3]}` : m[3];
    if (mm) {
      return `${yyyy}-${mm}-${dd}` === istDateStr;
    }
  }
  return false;
}

/**
 * Dynamic ATR-based lot sizing (risk % per trade):
 * - Computes risk budget from account_capital_inr * (risk_per_trade_pct / 100), bounded by max_risk_per_trade_inr
 * - Sets initial SL at 1.5x ATR(14) translated via option delta
 * - Sizes lots so total SL risk stays within budget (minimum 1 lot)
 */
export function computeDynamicAtrSizing(params: {
  entryPremium: number;
  atr14Underlying: number;
  optionDelta: number;
  slAtrMultiplier: number;
  lotSize: number;
  accountCapitalInr: number;
  riskPerTradePct: number;
  maxRiskInr: number;
  customLotSizeOverride?: number | null;
  quantityMultiplier?: number;
}): {
  lots: number;
  quantity: number;
  initialStopLoss: number;
  initialRiskPerUnit: number;
  maxRiskInr: number;
  riskBudgetInr: number;
} {
  const entry = roundToTick(params.entryPremium);
  const lotSize = Math.max(1, Math.round(params.lotSize));
  const pctBudget = Math.max(
    200,
    (Math.max(10000, Number(params.accountCapitalInr) || 100000) *
      Math.max(0.25, Number(params.riskPerTradePct) || 1.0)) /
      100
  );
  const riskBudgetInr = Math.min(pctBudget, Math.max(200, Number(params.maxRiskInr) || pctBudget));

  // Initial SL at 1.5x ATR(14) translated into option premium via delta
  const rawAtrRiskPoints =
    params.atr14Underlying > 0
      ? params.atr14Underlying *
        Math.max(0.5, params.slAtrMultiplier || 1.5) *
        Math.max(0.45, Math.min(0.75, params.optionDelta))
      : Math.max(5, entry * 0.14);

  const maxRiskPerUnitFor1Lot = Math.max(2.0, riskBudgetInr / lotSize);
  const boundedRiskPerUnit = Math.min(
    Math.max(2.5, roundToTick(rawAtrRiskPoints)),
    roundToTick(maxRiskPerUnitFor1Lot),
    roundToTick(entry * 0.45)
  );
  const initialStopLoss = roundToTick(Math.max(TICK_SIZE, entry - boundedRiskPerUnit));
  const actualRiskPerUnit = Math.max(0.5, Number((entry - initialStopLoss).toFixed(2)));
  const riskPerLot = actualRiskPerUnit * lotSize;
  const baseLots =
    typeof params.customLotSizeOverride === 'number' &&
    Number.isFinite(params.customLotSizeOverride) &&
    params.customLotSizeOverride >= 1
      ? Math.max(1, Math.min(100, Math.round(params.customLotSizeOverride)))
      : Math.max(1, Math.floor(riskBudgetInr / Math.max(1, riskPerLot)));
  const multiplier =
    typeof params.quantityMultiplier === 'number' &&
    Number.isFinite(params.quantityMultiplier) &&
    params.quantityMultiplier >= 1
      ? Math.max(1, Math.min(20, Math.round(params.quantityMultiplier)))
      : 1;
  const lots = Math.max(1, Math.min(200, baseLots * multiplier));
  const quantity = lots * lotSize;

  return {
    lots,
    quantity,
    initialStopLoss,
    initialRiskPerUnit: actualRiskPerUnit,
    maxRiskInr: Number((actualRiskPerUnit * quantity).toFixed(2)),
    riskBudgetInr: Number(riskBudgetInr.toFixed(2)),
  };
}

/**
 * Exact lot-size-multiple 50% partial booking calculation — guarantees zero fractional lot errors.
 */
export function computePartialBookingLots(
  remainingLots: number,
  lotSize: number
): {
  partialLots: number;
  partialQuantity: number;
  afterLots: number;
  afterQuantity: number;
} {
  const cleanLots = Math.max(1, Math.floor(remainingLots));
  const cleanLotSize = Math.max(1, Math.floor(lotSize));
  if (cleanLots < 2) {
    return {
      partialLots: 0,
      partialQuantity: 0,
      afterLots: cleanLots,
      afterQuantity: cleanLots * cleanLotSize,
    };
  }
  const partialLots = Math.floor(cleanLots / 2);
  const afterLots = cleanLots - partialLots;
  return {
    partialLots,
    partialQuantity: partialLots * cleanLotSize,
    afterLots,
    afterQuantity: afterLots * cleanLotSize,
  };
}

/**
 * Fine-tuned Strike Selection:
 * - Auto-selects ATM or 1-strike ITM targeting Delta 0.50–0.60.
 * - On expiry days after 13:30 IST, strictly blocks current-week ATM/OTM contracts and routes to next-week expiry (fail-closed).
 * - Computes percentage Bid-Ask spread (strict cap <= 0.5%) and Limit-with-Chase entry quote (Best Bid + 1 tick, max 0.5%).
 */
export function selectPrecisionOptionStrike(params: {
  item: PrecisionUniverseItem;
  spotPrice: number;
  optionType: 'CE' | 'PE';
  optionChain: NseOptionChainSnapshot | null;
  istDateStr: string;
  isExpiryRolloverWindow: boolean;
  atr14_5m: number;
  cfg: PrecisionTradingConfig;
  forceExpiryRollover?: boolean;
  reduceSizing50Pct?: boolean;
}): PrecisionStrikeCandidate | null {
  const {
    item,
    spotPrice,
    optionType,
    optionChain,
    istDateStr,
    isExpiryRolloverWindow,
    atr14_5m,
    cfg,
  } = params;
  if (!optionChain || !optionChain.strikes || optionChain.strikes.length === 0 || spotPrice <= 0) {
    return null;
  }

  const step = item.strikeStep;
  const atmStrike = Math.round(spotPrice / step) * step;
  const itm1Strike = optionType === 'CE' ? atmStrike - step : atmStrike + step;

  const isExpiryDay =
    params.forceExpiryRollover === true ||
    isExpiryTodayIst(optionChain.activeExpiry, istDateStr) ||
    (optionChain.expiryDates || []).some((d) => isExpiryTodayIst(d, istDateStr));

  const shouldRollToNextWeek =
    cfg.expiry_rollover_to_next_week &&
    (params.forceExpiryRollover === true || (isExpiryDay && isExpiryRolloverWindow));

  // Identify next-week expiry date (first expiry date strictly after today)
  const nextWeekExpiry =
    (optionChain.expiryDates || []).find((d) => !isExpiryTodayIst(d, istDateStr)) ||
    (optionChain.strikes.find((s) => s.expiryDate && !isExpiryTodayIst(s.expiryDate, istDateStr))
      ?.expiryDate ?? null);

  // Expiry Day Safeguard (Fail-Closed): after 01:30 PM IST on expiry day, NEVER route into expiring current-week contract
  if (shouldRollToNextWeek && !nextWeekExpiry) {
    return null;
  }

  const targetExpiry = shouldRollToNextWeek && nextWeekExpiry ? nextWeekExpiry : optionChain.activeExpiry || '';

  const targetDefs: Array<{ strike: number; moneyness: 'ATM' | '1_STEP_ITM' }> = [
    { strike: atmStrike, moneyness: 'ATM' },
    { strike: itm1Strike, moneyness: '1_STEP_ITM' },
  ];

  const candidates: Array<{
    row: NseOptionChainStrikeData;
    moneyness: 'ATM' | '1_STEP_ITM';
    delta: number;
    deltaInRange: boolean;
    spreadInr: number;
    spreadPct: number;
    limitEntryPrice: number;
    limitChaseMaxPrice: number;
    rolledToNextWeekExpiry: boolean;
  }> = [];

  for (const def of targetDefs) {
    // Prefer strikes matching targetExpiry; when expiry-day rollover is active, strictly require a non-today next-week expiry contract
    const exactExpiryMatch = optionChain.strikes.find(
      (s) =>
        s.optionType === optionType &&
        Math.abs(s.strikePrice - def.strike) < 0.01 &&
        s.ltp > 0 &&
        (!targetExpiry || s.expiryDate === targetExpiry)
    );
    const nextWeekFallbackMatch = shouldRollToNextWeek
      ? optionChain.strikes.find(
          (s) =>
            s.optionType === optionType &&
            Math.abs(s.strikePrice - def.strike) < 0.01 &&
            s.ltp > 0 &&
            Boolean(s.expiryDate) &&
            !isExpiryTodayIst(s.expiryDate, istDateStr)
        )
      : optionChain.strikes.find(
          (s) => s.optionType === optionType && Math.abs(s.strikePrice - def.strike) < 0.01 && s.ltp > 0
        );
    const match = exactExpiryMatch || nextWeekFallbackMatch;
    if (!match) continue;
    if (shouldRollToNextWeek && isExpiryTodayIst(match.expiryDate, istDateStr)) {
      continue;
    }

    const delta = estimateOptionDelta(spotPrice, def.strike, step, optionType);
    const deltaInRange = delta >= cfg.target_delta_min && delta <= cfg.target_delta_max;
    const bid = match.bidPrice > 0 ? match.bidPrice : roundToTick(match.ltp - 0.5);
    const ask = match.askPrice > 0 ? match.askPrice : roundToTick(match.ltp + 0.5);
    const spreadInr = Number(Math.max(0, ask - bid).toFixed(2));
    const quote = computeLimitWithChaseQuote({
      bidPrice: bid,
      askPrice: ask,
      ltp: match.ltp,
      tickOffset: cfg.limit_chase_tick_offset,
      maxChasePct: cfg.limit_chase_max_pct,
    });

    candidates.push({
      row: match,
      moneyness: def.moneyness,
      delta,
      deltaInRange,
      spreadInr,
      spreadPct: quote.spreadPct,
      limitEntryPrice: quote.initialLimitPrice,
      limitChaseMaxPrice: quote.maxChasePrice,
      rolledToNextWeekExpiry: shouldRollToNextWeek && Boolean(nextWeekExpiry),
    });
  }

  if (candidates.length === 0) return null;

  const strictSpreadCap = Math.min(STRICT_MAX_BID_ASK_SPREAD_PCT, cfg.max_bid_ask_spread_pct || STRICT_MAX_BID_ASK_SPREAD_PCT);

  // Prefer strikes inside Delta 0.50-0.60, strict spread <= 0.5%, and highest liquidity
  candidates.sort((a, b) => {
    const aDeltaOk = a.deltaInRange ? 1 : 0;
    const bDeltaOk = b.deltaInRange ? 1 : 0;
    if (aDeltaOk !== bDeltaOk) return bDeltaOk - aDeltaOk;
    const aSpreadOk = a.spreadPct <= strictSpreadCap ? 1 : 0;
    const bSpreadOk = b.spreadPct <= strictSpreadCap ? 1 : 0;
    if (aSpreadOk !== bSpreadOk) return bSpreadOk - aSpreadOk;
    if (a.spreadPct !== b.spreadPct) return a.spreadPct - b.spreadPct;
    return b.row.volume + b.row.openInterest - (a.row.volume + a.row.openInterest);
  });

  const best = candidates[0];
  const lotSize =
    best.row.lotSize > 0 ? best.row.lotSize : getInstrumentLotSize(item.symbol) || item.defaultLotSize;
  const sizing = computeDynamicAtrSizing({
    entryPremium: best.limitEntryPrice > 0 ? best.limitEntryPrice : best.row.ltp,
    atr14Underlying: atr14_5m,
    optionDelta: best.delta,
    slAtrMultiplier: cfg.sl_atr_multiplier,
    lotSize,
    accountCapitalInr: cfg.account_capital_inr,
    riskPerTradePct: cfg.risk_per_trade_pct,
    maxRiskInr: cfg.max_risk_per_trade_inr,
    customLotSizeOverride: cfg.custom_lot_size_override,
    quantityMultiplier: cfg.quantity_multiplier,
  });

  // Staged 2 + 1 + 1 Lot Scaling (with automatic 50% size reduction once daily realized profit >= +4%)
  const baseStagedInitialLots =
    cfg.custom_lot_size_override !== null && cfg.custom_lot_size_override !== undefined
      ? Math.max(1, Math.min(STAGED_MAX_LOTS_PER_TRADE, Math.round(cfg.custom_lot_size_override)))
      : TRANCHE_1_INITIAL_LOTS;
  const stagedInitialLots = applyProfitLockLotReduction(
    baseStagedInitialLots,
    Boolean(params.reduceSizing50Pct)
  );
  const stagedInitialQuantity = stagedInitialLots * lotSize;
  const stagedMaxRiskInr = Number((sizing.initialRiskPerUnit * stagedInitialQuantity).toFixed(2));

  const entryRef = roundToTick(best.row.ltp);
  const oiChangePct = Number(best.row.pchangeInOpenInterest || 0);
  const oiConfirmed = oiChangePct > 0 || best.row.changeInOpenInterest > 0;
  const beBuffer = estimateBrokerageBufferPerUnit(entryRef, stagedInitialQuantity, cfg.breakeven_plus_inr);
  const stage1BreakevenTrigger = roundToTick(entryRef + sizing.initialRiskPerUnit);
  const stage1BreakevenSl = roundToTick(entryRef + beBuffer);
  const stage2PartialTrigger = roundToTick(
    entryRef + sizing.initialRiskPerUnit * cfg.partial_book_50pct_at_rr
  );
  const stage2SlLevel = roundToTick(entryRef + sizing.initialRiskPerUnit * 0.5);
  const targetRr = Math.max(2.0, Number(cfg.min_risk_reward_ratio || 2.0));
  const targetPremium = roundToTick(entryRef + sizing.initialRiskPerUnit * targetRr);
  const riskRewardRatio = Number(
    ((targetPremium - entryRef) / Math.max(0.5, sizing.initialRiskPerUnit)).toFixed(2)
  );

  const effectiveExpiry =
    best.rolledToNextWeekExpiry && nextWeekExpiry
      ? nextWeekExpiry
      : best.row.expiryDate || optionChain.activeExpiry || '';

  return {
    symbol: item.symbol,
    exchange: item.exchange,
    tradingsymbol: best.rolledToNextWeekExpiry
      ? best.row.tradingsymbol ||
        `${item.symbol}_${effectiveExpiry.replace(/[^A-Z0-9]/gi, '')}_${best.row.strikePrice}${optionType}`
      : best.row.tradingsymbol || `${item.symbol}${best.row.strikePrice}${optionType}`,
    symboltoken: best.row.symboltoken || null,
    optionType,
    strikePrice: best.row.strikePrice,
    moneyness: best.moneyness,
    expiryDate: effectiveExpiry,
    isExpiryDay,
    isExpiryAfternoonRuleApplied: best.rolledToNextWeekExpiry,
    rolledToNextWeekExpiry: best.rolledToNextWeekExpiry,
    estimatedDelta: best.delta,
    deltaInRange: best.deltaInRange,
    lotSize,
    ltp: entryRef,
    bidPrice: roundToTick(best.row.bidPrice > 0 ? best.row.bidPrice : entryRef - best.spreadInr / 2),
    askPrice: roundToTick(best.row.askPrice > 0 ? best.row.askPrice : entryRef + best.spreadInr / 2),
    bidAskSpreadInr: best.spreadInr,
    bidAskSpreadPct: best.spreadPct,
    limitEntryPrice: best.limitEntryPrice,
    limitChaseMaxPrice: best.limitChaseMaxPrice,
    volume: Math.max(0, Number(best.row.volume || 0)),
    openInterest: Math.max(0, Number(best.row.openInterest || 0)),
    oiChangePercent: Number(oiChangePct.toFixed(2)),
    oiConfirmed,
    suggestedLots: stagedInitialLots,
    suggestedQuantity: stagedInitialQuantity,
    initialSlPremium: sizing.initialStopLoss,
    initialRiskPerUnit: sizing.initialRiskPerUnit,
    maxRiskInr: stagedMaxRiskInr,
    stage1BreakevenTrigger,
    stage1BreakevenSl,
    stage2PartialTrigger,
    stage2SlLevel,
    targetPremium,
    riskRewardRatio,
  };
}

// ============================================================================
// MAIN PRECISION AUTO-TRADING ENGINE CLASS
// ============================================================================

interface CachedMultiTfCandles {
  fetchedAt: number;
  candles5m: LiveCandle[];
  candles15m: LiveCandle[];
  spotPrice: number;
  prevClose: number;
  source: string;
}

class PrecisionTradingEngine {
  private schemaReady = false;
  private isRefreshing = false;
  private lastRefreshedAt: string | null = null;
  private schedulerTimer: NodeJS.Timeout | null = null;
  private candleCache = new Map<string, CachedMultiTfCandles>();
  private latestEvaluations = new Map<string, PrecisionSignalEvaluation>();
  private atmIvHistory = new Map<string, IvSample[]>();
  private inFlightExecutions = new Set<string>();
  private inFlightTrancheAdds = new Set<string>();

  private safeAddColumn(table: string, colDef: string): void {
    const db = getDb();
    try {
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${colDef}`);
    } catch {
      // Column already exists
    }
  }

  private ensureSchema(): void {
    if (this.schemaReady) return;
    const db = getDb();
    db.exec(`
      CREATE TABLE IF NOT EXISTS Precision_Engine_Config (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        trading_mode TEXT NOT NULL DEFAULT 'PAPER_FIRST_5_DAYS',
        auto_trading_enabled INTEGER NOT NULL DEFAULT 1,
        max_trades_per_day INTEGER NOT NULL DEFAULT 3,
        max_consecutive_losses INTEGER NOT NULL DEFAULT 2,
        max_risk_per_trade_inr REAL NOT NULL DEFAULT 1000,
        daily_max_loss_inr REAL NOT NULL DEFAULT 1500,
        daily_profit_lock_trigger_inr REAL NOT NULL DEFAULT 3000,
        daily_profit_floor_inr REAL NOT NULL DEFAULT 1500,
        cooldown_minutes_after_sl INTEGER NOT NULL DEFAULT 30,
        min_signal_score INTEGER NOT NULL DEFAULT 85,
        adx_min_threshold REAL NOT NULL DEFAULT 20,
        rsi_bullish_min REAL NOT NULL DEFAULT 58,
        rsi_bullish_max REAL NOT NULL DEFAULT 68,
        rsi_bearish_min REAL NOT NULL DEFAULT 32,
        rsi_bearish_max REAL NOT NULL DEFAULT 42,
        volume_surge_multiplier REAL NOT NULL DEFAULT 1.5,
        max_bid_ask_spread REAL NOT NULL DEFAULT 1.5,
        sl_atr_multiplier REAL NOT NULL DEFAULT 1.5,
        breakeven_plus_inr REAL NOT NULL DEFAULT 2,
        partial_book_50pct_at_rr REAL NOT NULL DEFAULT 1.5,
        trail_remaining_with TEXT NOT NULL DEFAULT 'EMA9_OR_CHANDELIER_1ATR',
        morning_session_start TEXT NOT NULL DEFAULT '09:30',
        morning_session_end TEXT NOT NULL DEFAULT '14:45',
        afternoon_session_start TEXT NOT NULL DEFAULT '13:00',
        afternoon_session_end TEXT NOT NULL DEFAULT '14:45',
        auto_square_off_time TEXT NOT NULL DEFAULT '15:15',
        expiry_afternoon_strike_mode TEXT NOT NULL DEFAULT 'NEXT_WEEK_EXPIRY',
        updated_by TEXT NOT NULL DEFAULT 'system',
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS Precision_Engine_Daily_State (
        subscriber_id TEXT NOT NULL,
        trade_date TEXT NOT NULL,
        trades_completed INTEGER NOT NULL DEFAULT 0,
        consecutive_losses INTEGER NOT NULL DEFAULT 0,
        auto_trading_locked INTEGER NOT NULL DEFAULT 0,
        lock_reason TEXT,
        daily_realized_pnl REAL NOT NULL DEFAULT 0,
        profit_lock_armed INTEGER NOT NULL DEFAULT 0,
        profit_lock_peak_pnl REAL NOT NULL DEFAULT 0,
        profit_lock_triggered INTEGER NOT NULL DEFAULT 0,
        cooldowns_json TEXT NOT NULL DEFAULT '{}',
        updated_at TEXT NOT NULL,
        PRIMARY KEY (subscriber_id, trade_date)
      );

      CREATE TABLE IF NOT EXISTS Precision_Engine_Trades (
        id TEXT PRIMARY KEY,
        subscriber_id TEXT NOT NULL,
        subscriber_email TEXT NOT NULL,
        trade_date TEXT NOT NULL,
        trading_mode TEXT NOT NULL,
        symbol TEXT NOT NULL,
        exchange TEXT NOT NULL DEFAULT 'NFO',
        tradingsymbol TEXT NOT NULL,
        symboltoken TEXT,
        option_type TEXT NOT NULL,
        strike_price REAL NOT NULL,
        moneyness TEXT NOT NULL DEFAULT 'ATM',
        expiry_date TEXT NOT NULL,
        lot_size INTEGER NOT NULL,
        initial_lots INTEGER NOT NULL,
        initial_quantity INTEGER NOT NULL,
        remaining_lots INTEGER NOT NULL,
        remaining_quantity INTEGER NOT NULL,
        booked_partial_lots INTEGER NOT NULL DEFAULT 0,
        booked_partial_quantity INTEGER NOT NULL DEFAULT 0,
        entry_price REAL NOT NULL,
        current_premium REAL NOT NULL,
        highest_premium REAL NOT NULL,
        atr14_at_entry REAL NOT NULL DEFAULT 0,
        initial_stop_loss REAL NOT NULL,
        initial_risk_per_unit REAL NOT NULL,
        active_stop_loss REAL NOT NULL,
        stage1_trigger_price REAL NOT NULL,
        stage2_trigger_price REAL NOT NULL,
        exit_stage TEXT NOT NULL DEFAULT 'INITIAL_ATR_SL',
        partial_booked_at TEXT,
        partial_booked_price REAL,
        realized_partial_pnl REAL NOT NULL DEFAULT 0,
        current_ema9_5m REAL,
        last_closed_5m_close REAL,
        signal_score INTEGER NOT NULL DEFAULT 85,
        unrealized_pnl REAL NOT NULL DEFAULT 0,
        total_pnl REAL NOT NULL DEFAULT 0,
        pnl_percent REAL NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'OPEN',
        broker_order_id TEXT,
        partial_broker_order_id TEXT,
        exit_broker_order_id TEXT,
        entry_time TEXT NOT NULL,
        exit_time TEXT,
        exit_price REAL,
        exit_reason TEXT,
        is_simulation INTEGER NOT NULL DEFAULT 0
      );

      CREATE TABLE IF NOT EXISTS Precision_Engine_Alerts (
        id TEXT PRIMARY KEY,
        timestamp TEXT NOT NULL,
        severity TEXT NOT NULL,
        category TEXT NOT NULL,
        message TEXT NOT NULL,
        details TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_precision_trades_sub_date
        ON Precision_Engine_Trades (subscriber_id, trade_date, status);
      CREATE INDEX IF NOT EXISTS idx_precision_trades_status
        ON Precision_Engine_Trades (status);
    `);

    // Idempotent schema extensions for fine-tuned trading rules
    const configCols = [
      `account_capital_inr REAL NOT NULL DEFAULT 100000`,
      `risk_per_trade_pct REAL NOT NULL DEFAULT 1.0`,
      `daily_profit_lock_trigger_pct REAL NOT NULL DEFAULT 3.0`,
      `daily_profit_lock_protect_pct REAL NOT NULL DEFAULT 50`,
      `cooldown_after_2_losses_min INTEGER NOT NULL DEFAULT 60`,
      `breakout_body_atr_multiplier REAL NOT NULL DEFAULT 1.2`,
      `require_candle_close_confirmation INTEGER NOT NULL DEFAULT 1`,
      `require_vwap_alignment INTEGER NOT NULL DEFAULT 1`,
      `max_bid_ask_spread_pct REAL NOT NULL DEFAULT 1.5`,
      `target_delta_min REAL NOT NULL DEFAULT 0.5`,
      `target_delta_max REAL NOT NULL DEFAULT 0.6`,
      `expiry_rollover_time_ist TEXT NOT NULL DEFAULT '13:00'`,
      `expiry_rollover_to_next_week INTEGER NOT NULL DEFAULT 1`,
      `order_execution_type TEXT NOT NULL DEFAULT 'LIMIT_WITH_CHASE'`,
      `limit_chase_tick_offset INTEGER NOT NULL DEFAULT 1`,
      `limit_chase_max_pct REAL NOT NULL DEFAULT 0.5`,
      `limit_chase_timeout_sec INTEGER NOT NULL DEFAULT 2`,
      `chandelier_atr_multiplier REAL NOT NULL DEFAULT 1.0`,
      `time_exit_enabled INTEGER NOT NULL DEFAULT 1`,
      `time_exit_candles INTEGER NOT NULL DEFAULT 8`,
      `time_exit_min_rr REAL NOT NULL DEFAULT 0.5`,
      `nse_last_entry_time_ist TEXT NOT NULL DEFAULT '14:45'`,
      `mcx_last_entry_time_ist TEXT NOT NULL DEFAULT '22:45'`,
      `sideways_market_filter_enabled INTEGER NOT NULL DEFAULT 1`,
      `min_risk_reward_ratio REAL NOT NULL DEFAULT 2.0`,
      `trailing_sl_enabled INTEGER NOT NULL DEFAULT 1`,
      `custom_lot_size_override INTEGER`,
      `quantity_multiplier INTEGER NOT NULL DEFAULT 1`,
      `max_concurrent_trades INTEGER NOT NULL DEFAULT 2`,
    ];
    for (const col of configCols) {
      this.safeAddColumn('Precision_Engine_Config', col);
    }

    const tradeCols = [
      `chandelier_stop_price REAL`,
      `candles_elapsed INTEGER NOT NULL DEFAULT 0`,
      `reached_half_r INTEGER NOT NULL DEFAULT 0`,
      `execution_method TEXT NOT NULL DEFAULT 'LIMIT_WITH_CHASE'`,
      `target_price REAL`,
      `trailing_sl_enabled INTEGER NOT NULL DEFAULT 1`,
      `tranche_state_json TEXT`,
      `protective_sl_order_id TEXT`,
    ];
    for (const col of tradeCols) {
      this.safeAddColumn('Precision_Engine_Trades', col);
    }

    this.safeAddColumn('Precision_Engine_Daily_State', `portfolio_cooldown_until TEXT`);

    const existing = db
      .prepare('SELECT id FROM Precision_Engine_Config WHERE id = 1')
      .get() as { id: number } | undefined;

    if (!existing) {
      db.prepare(
        `INSERT INTO Precision_Engine_Config (
          id, trading_mode, auto_trading_enabled,
          max_trades_per_day, max_consecutive_losses, max_risk_per_trade_inr,
          daily_max_loss_inr, daily_profit_lock_trigger_inr, daily_profit_floor_inr,
          cooldown_minutes_after_sl, min_signal_score, adx_min_threshold,
          rsi_bullish_min, rsi_bullish_max, rsi_bearish_min, rsi_bearish_max,
          volume_surge_multiplier, max_bid_ask_spread, sl_atr_multiplier,
          breakeven_plus_inr, partial_book_50pct_at_rr, trail_remaining_with,
          morning_session_start, morning_session_end, afternoon_session_start,
          afternoon_session_end, auto_square_off_time, expiry_afternoon_strike_mode,
          updated_by, updated_at
        ) VALUES (
          1, ?, ?,
          ?, ?, ?,
          ?, ?, ?,
          ?, ?, ?,
          ?, ?, ?, ?,
          ?, ?, ?,
          ?, ?, ?,
          ?, ?, ?,
          ?, ?, ?,
          ?, ?
        )`
      ).run(
        DEFAULT_PRECISION_CONFIG.trading_mode,
        DEFAULT_PRECISION_CONFIG.auto_trading_enabled ? 1 : 0,
        DEFAULT_PRECISION_CONFIG.max_trades_per_day,
        DEFAULT_PRECISION_CONFIG.max_consecutive_losses,
        DEFAULT_PRECISION_CONFIG.max_risk_per_trade_inr,
        DEFAULT_PRECISION_CONFIG.daily_max_loss_inr,
        DEFAULT_PRECISION_CONFIG.daily_profit_lock_trigger_inr,
        DEFAULT_PRECISION_CONFIG.daily_profit_floor_inr,
        DEFAULT_PRECISION_CONFIG.cooldown_minutes_after_sl,
        DEFAULT_PRECISION_CONFIG.min_signal_score,
        DEFAULT_PRECISION_CONFIG.adx_min_threshold,
        DEFAULT_PRECISION_CONFIG.rsi_bullish_min,
        DEFAULT_PRECISION_CONFIG.rsi_bullish_max,
        DEFAULT_PRECISION_CONFIG.rsi_bearish_min,
        DEFAULT_PRECISION_CONFIG.rsi_bearish_max,
        DEFAULT_PRECISION_CONFIG.volume_surge_multiplier,
        DEFAULT_PRECISION_CONFIG.max_bid_ask_spread,
        DEFAULT_PRECISION_CONFIG.sl_atr_multiplier,
        DEFAULT_PRECISION_CONFIG.breakeven_plus_inr,
        DEFAULT_PRECISION_CONFIG.partial_book_50pct_at_rr,
        DEFAULT_PRECISION_CONFIG.trail_remaining_with,
        DEFAULT_PRECISION_CONFIG.morning_session_start,
        DEFAULT_PRECISION_CONFIG.morning_session_end,
        DEFAULT_PRECISION_CONFIG.afternoon_session_start,
        DEFAULT_PRECISION_CONFIG.afternoon_session_end,
        DEFAULT_PRECISION_CONFIG.auto_square_off_time,
        DEFAULT_PRECISION_CONFIG.expiry_afternoon_strike_mode,
        DEFAULT_PRECISION_CONFIG.updatedBy,
        new Date().toISOString()
      );
    }

    this.schemaReady = true;
  }

  public getConfig(): PrecisionTradingConfig {
    this.ensureSchema();
    const db = getDb();
    const r = db.prepare('SELECT * FROM Precision_Engine_Config WHERE id = 1').get() as any;
    if (!r) return { ...DEFAULT_PRECISION_CONFIG, updatedAt: new Date().toISOString() };

    const accountCapital = Number(
      r.account_capital_inr ?? DEFAULT_PRECISION_CONFIG.account_capital_inr
    );
    const triggerPct = Number(
      r.daily_profit_lock_trigger_pct ?? DEFAULT_PRECISION_CONFIG.daily_profit_lock_trigger_pct
    );
    const protectPct = Number(
      r.daily_profit_lock_protect_pct ?? DEFAULT_PRECISION_CONFIG.daily_profit_lock_protect_pct
    );
    const triggerInr = Math.round((accountCapital * triggerPct) / 100);
    const floorInr = Math.round((triggerInr * protectPct) / 100);

    return {
      trading_mode: r.trading_mode === 'LIVE' ? 'LIVE' : 'PAPER_FIRST_5_DAYS',
      auto_trading_enabled: Boolean(r.auto_trading_enabled),
      max_trades_per_day: Number(r.max_trades_per_day ?? DEFAULT_PRECISION_CONFIG.max_trades_per_day),
      max_concurrent_trades: clampMaxConcurrentTrades(
        r.max_concurrent_trades ?? DEFAULT_MAX_CONCURRENT_TRADES
      ),
      max_consecutive_losses: Number(
        r.max_consecutive_losses ?? DEFAULT_PRECISION_CONFIG.max_consecutive_losses
      ),
      max_risk_per_trade_inr: Number(
        r.max_risk_per_trade_inr ?? DEFAULT_PRECISION_CONFIG.max_risk_per_trade_inr
      ),
      account_capital_inr: accountCapital,
      risk_per_trade_pct: Number(
        r.risk_per_trade_pct ?? DEFAULT_PRECISION_CONFIG.risk_per_trade_pct
      ),
      daily_max_loss_inr: Number(r.daily_max_loss_inr ?? DEFAULT_PRECISION_CONFIG.daily_max_loss_inr),
      daily_profit_lock_trigger_inr: triggerInr,
      daily_profit_floor_inr: floorInr,
      daily_profit_lock_trigger_pct: triggerPct,
      daily_profit_lock_protect_pct: protectPct,
      cooldown_minutes_after_sl: Number(
        r.cooldown_minutes_after_sl ?? DEFAULT_PRECISION_CONFIG.cooldown_minutes_after_sl
      ),
      cooldown_after_2_losses_min: Number(
        r.cooldown_after_2_losses_min ?? DEFAULT_PRECISION_CONFIG.cooldown_after_2_losses_min
      ),
      min_signal_score: Number(r.min_signal_score ?? DEFAULT_PRECISION_CONFIG.min_signal_score),
      adx_min_threshold: Number(r.adx_min_threshold ?? DEFAULT_PRECISION_CONFIG.adx_min_threshold),
      breakout_body_atr_multiplier: Number(
        r.breakout_body_atr_multiplier ?? DEFAULT_PRECISION_CONFIG.breakout_body_atr_multiplier
      ),
      require_candle_close_confirmation:
        r.require_candle_close_confirmation !== undefined
          ? Boolean(r.require_candle_close_confirmation)
          : true,
      require_vwap_alignment:
        r.require_vwap_alignment !== undefined ? Boolean(r.require_vwap_alignment) : true,
      sideways_market_filter_enabled:
        r.sideways_market_filter_enabled !== undefined
          ? Boolean(r.sideways_market_filter_enabled)
          : true,
      min_risk_reward_ratio: Math.max(
        2.0,
        Number(r.min_risk_reward_ratio ?? DEFAULT_PRECISION_CONFIG.min_risk_reward_ratio)
      ),
      trailing_sl_enabled:
        r.trailing_sl_enabled !== undefined ? Boolean(r.trailing_sl_enabled) : true,
      custom_lot_size_override:
        r.custom_lot_size_override !== null && r.custom_lot_size_override !== undefined
          ? Math.max(1, Math.round(Number(r.custom_lot_size_override)))
          : null,
      quantity_multiplier: Math.max(
        1,
        Math.round(Number(r.quantity_multiplier ?? DEFAULT_PRECISION_CONFIG.quantity_multiplier))
      ),
      rsi_bullish_min: Number(r.rsi_bullish_min ?? DEFAULT_PRECISION_CONFIG.rsi_bullish_min),
      rsi_bullish_max: Number(r.rsi_bullish_max ?? DEFAULT_PRECISION_CONFIG.rsi_bullish_max),
      rsi_bearish_min: Number(r.rsi_bearish_min ?? DEFAULT_PRECISION_CONFIG.rsi_bearish_min),
      rsi_bearish_max: Number(r.rsi_bearish_max ?? DEFAULT_PRECISION_CONFIG.rsi_bearish_max),
      volume_surge_multiplier: Number(
        r.volume_surge_multiplier ?? DEFAULT_PRECISION_CONFIG.volume_surge_multiplier
      ),
      max_bid_ask_spread: Number(r.max_bid_ask_spread ?? DEFAULT_PRECISION_CONFIG.max_bid_ask_spread),
      max_bid_ask_spread_pct: Number(
        r.max_bid_ask_spread_pct ?? DEFAULT_PRECISION_CONFIG.max_bid_ask_spread_pct
      ),
      target_delta_min: Number(r.target_delta_min ?? DEFAULT_PRECISION_CONFIG.target_delta_min),
      target_delta_max: Number(r.target_delta_max ?? DEFAULT_PRECISION_CONFIG.target_delta_max),
      expiry_rollover_time_ist: String(
        r.expiry_rollover_time_ist || DEFAULT_PRECISION_CONFIG.expiry_rollover_time_ist
      ),
      expiry_rollover_to_next_week:
        r.expiry_rollover_to_next_week !== undefined
          ? Boolean(r.expiry_rollover_to_next_week)
          : true,
      order_execution_type: r.order_execution_type === 'MARKET' ? 'MARKET' : 'LIMIT_WITH_CHASE',
      limit_chase_tick_offset: Number(
        r.limit_chase_tick_offset ?? DEFAULT_PRECISION_CONFIG.limit_chase_tick_offset
      ),
      limit_chase_max_pct: Number(
        r.limit_chase_max_pct ?? DEFAULT_PRECISION_CONFIG.limit_chase_max_pct
      ),
      limit_chase_timeout_sec: Number(
        r.limit_chase_timeout_sec ?? DEFAULT_PRECISION_CONFIG.limit_chase_timeout_sec
      ),
      sl_atr_multiplier: Number(r.sl_atr_multiplier ?? DEFAULT_PRECISION_CONFIG.sl_atr_multiplier),
      breakeven_plus_inr: Number(r.breakeven_plus_inr ?? DEFAULT_PRECISION_CONFIG.breakeven_plus_inr),
      partial_book_50pct_at_rr: Number(
        r.partial_book_50pct_at_rr ?? DEFAULT_PRECISION_CONFIG.partial_book_50pct_at_rr
      ),
      trail_remaining_with:
        r.trail_remaining_with === '5m_EMA_9' ? '5m_EMA_9' : 'EMA9_OR_CHANDELIER_1ATR',
      chandelier_atr_multiplier: Number(
        r.chandelier_atr_multiplier ?? DEFAULT_PRECISION_CONFIG.chandelier_atr_multiplier
      ),
      time_exit_enabled:
        r.time_exit_enabled !== undefined ? Boolean(r.time_exit_enabled) : true,
      time_exit_candles: Number(r.time_exit_candles ?? DEFAULT_PRECISION_CONFIG.time_exit_candles),
      time_exit_min_rr: Number(r.time_exit_min_rr ?? DEFAULT_PRECISION_CONFIG.time_exit_min_rr),
      morning_session_start: String(
        r.morning_session_start || DEFAULT_PRECISION_CONFIG.morning_session_start
      ),
      morning_session_end: String(
        r.morning_session_end || DEFAULT_PRECISION_CONFIG.morning_session_end
      ),
      afternoon_session_start: String(
        r.afternoon_session_start || DEFAULT_PRECISION_CONFIG.afternoon_session_start
      ),
      afternoon_session_end: String(
        r.afternoon_session_end || DEFAULT_PRECISION_CONFIG.afternoon_session_end
      ),
      nse_last_entry_time_ist: String(
        r.nse_last_entry_time_ist || DEFAULT_PRECISION_CONFIG.nse_last_entry_time_ist
      ),
      mcx_last_entry_time_ist: String(
        r.mcx_last_entry_time_ist || DEFAULT_PRECISION_CONFIG.mcx_last_entry_time_ist
      ),
      auto_square_off_time: String(
        r.auto_square_off_time || DEFAULT_PRECISION_CONFIG.auto_square_off_time
      ),
      expiry_afternoon_strike_mode:
        r.expiry_afternoon_strike_mode === '2_STEP_ITM_ONLY'
          ? '2_STEP_ITM_ONLY'
          : 'NEXT_WEEK_EXPIRY',
      fo_entry_confluence: { ...this.foEntryConfluenceConfig },
      updatedBy: String(r.updated_by || 'system'),
      updatedAt: String(r.updated_at || new Date().toISOString()),
    };
  }

  public applyGlobalExecutionMode(
    simpleMode: 'PAPER_TRADING' | 'LIVE',
    updatedBy: string
  ): PrecisionTradingConfig {
    this.ensureSchema();
    const db = getDb();
    const mappedMode: PrecisionTradingMode = simpleMode === 'LIVE' ? 'LIVE' : 'PAPER_FIRST_5_DAYS';
    db.prepare(
      `UPDATE Precision_Engine_Config
       SET trading_mode = ?, updated_by = ?, updated_at = ?
       WHERE id = 1`
    ).run(mappedMode, String(updatedBy || 'system').slice(0, 120), new Date().toISOString());
    return this.getConfig();
  }

  private profitLockRuleConfig: ProfitLockRuleConfig = { ...DEFAULT_PROFIT_LOCK_RULE_CONFIG };
  private profitFloorExitInFlight = new Set<string>();
  private activeProfitFloorBySubDate = new Map<string, number>();
  private foEntryConfluenceConfig: FoEntryConfluenceConfig = {
    ...DEFAULT_FO_ENTRY_CONFLUENCE_CONFIG,
  };

  public getFoSkippedDiagnostics(limit = 60): FoSkippedSignalDiagnostic[] {
    return getFoSkippedSignalDiagnostics(limit);
  }

  public recordExternalFoSkippedDiagnostic(
    entry: Omit<FoSkippedSignalDiagnostic, 'id' | 'timestamp' | 'istTime'>
  ): void {
    recordFoSkippedSignalDiagnostic(entry);
  }

  public setProfitLockConfig(cfg: Partial<ProfitLockRuleConfig>): void {
    this.profitLockRuleConfig = sanitizeProfitLockConfig({
      ...this.profitLockRuleConfig,
      ...cfg,
    });
  }

  /**
   * Synchronizes all parameters from the centralized persistent `system_trading_config` table.
   * Live-reloads F&O entry confluence thresholds immediately without touching open trades or TSL.
   */
  public applySystemTradingConfig(
    sysCfg: SystemTradingConfig,
    updatedBy: string
  ): PrecisionTradingConfig {
    this.ensureSchema();
    if (sysCfg.fo_entry_confluence) {
      this.foEntryConfluenceConfig = sanitizeFoEntryConfluenceConfig(
        sysCfg.fo_entry_confluence,
        this.foEntryConfluenceConfig
      );
    }
    const db = getDb();
    const nowIso = new Date().toISOString();
    const triggerInr =
      typeof sysCfg.daily_profit_target_inr === 'number' && sysCfg.daily_profit_target_inr >= 100
        ? Math.round(sysCfg.daily_profit_target_inr)
        : Math.round((sysCfg.account_capital_inr * sysCfg.daily_profit_lock_trigger_pct) / 100);
    this.setProfitLockConfig({
      dailyTargetAmount: triggerInr,
      trailingMode: sysCfg.profit_trail_mode,
      trailStepTriggerInr: sysCfg.trail_step_trigger_inr,
      trailStepRaiseInr: sysCfg.trail_step_raise_inr,
      trailingBufferInr: sysCfg.trailing_buffer_inr,
      slippageBufferInr: sysCfg.slippage_buffer_inr,
      adminEnforced: sysCfg.admin_target_enforced,
    });
    // Mandatory hard floor is at least the Set Target Limit once achieved
    const floorInr = triggerInr;

    db.prepare(
      `UPDATE Precision_Engine_Config SET
        auto_trading_enabled = ?,
        max_trades_per_day = ?,
        max_concurrent_trades = ?,
        max_consecutive_losses = ?,
        max_risk_per_trade_inr = ?,
        account_capital_inr = ?,
        risk_per_trade_pct = ?,
        daily_max_loss_inr = ?,
        daily_profit_lock_trigger_inr = ?,
        daily_profit_floor_inr = ?,
        daily_profit_lock_trigger_pct = ?,
        daily_profit_lock_protect_pct = ?,
        cooldown_after_2_losses_min = ?,
        min_signal_score = ?,
        adx_min_threshold = ?,
        breakout_body_atr_multiplier = ?,
        require_candle_close_confirmation = ?,
        require_vwap_alignment = ?,
        sideways_market_filter_enabled = ?,
        min_risk_reward_ratio = ?,
        trailing_sl_enabled = ?,
        custom_lot_size_override = ?,
        quantity_multiplier = ?,
        rsi_bullish_min = ?,
        rsi_bullish_max = ?,
        rsi_bearish_min = ?,
        rsi_bearish_max = ?,
        volume_surge_multiplier = ?,
        max_bid_ask_spread_pct = ?,
        target_delta_min = ?,
        target_delta_max = ?,
        expiry_rollover_time_ist = ?,
        expiry_rollover_to_next_week = ?,
        order_execution_type = ?,
        limit_chase_tick_offset = ?,
        limit_chase_max_pct = ?,
        limit_chase_timeout_sec = ?,
        sl_atr_multiplier = ?,
        breakeven_plus_inr = ?,
        partial_book_50pct_at_rr = ?,
        trail_remaining_with = ?,
        chandelier_atr_multiplier = ?,
        time_exit_enabled = ?,
        time_exit_candles = ?,
        time_exit_min_rr = ?,
        morning_session_start = ?,
        nse_last_entry_time_ist = ?,
        mcx_last_entry_time_ist = ?,
        auto_square_off_time = ?,
        updated_by = ?,
        updated_at = ?
       WHERE id = 1`
    ).run(
      sysCfg.auto_trading_enabled ? 1 : 0,
      sysCfg.max_trades_per_day,
      clampMaxConcurrentTrades(sysCfg.max_concurrent_trades ?? sysCfg.max_open_positions ?? DEFAULT_MAX_CONCURRENT_TRADES),
      sysCfg.max_consecutive_losses,
      sysCfg.max_risk_per_trade_inr,
      sysCfg.account_capital_inr,
      sysCfg.risk_per_trade_pct,
      sysCfg.daily_max_loss_inr,
      triggerInr,
      floorInr,
      sysCfg.daily_profit_lock_trigger_pct,
      sysCfg.daily_profit_lock_protect_pct,
      sysCfg.cooldown_after_2_losses_min,
      sysCfg.min_signal_score,
      sysCfg.adx_min_threshold,
      sysCfg.breakout_body_atr_multiplier,
      sysCfg.require_candle_close_confirmation ? 1 : 0,
      sysCfg.require_vwap_alignment ? 1 : 0,
      sysCfg.sideways_market_filter_enabled ? 1 : 0,
      Math.max(2.0, Number(sysCfg.min_risk_reward_ratio || 2.0)),
      sysCfg.trailing_sl_enabled ? 1 : 0,
      sysCfg.custom_lot_size_override !== null && sysCfg.custom_lot_size_override !== undefined
        ? Math.max(1, Math.round(sysCfg.custom_lot_size_override))
        : null,
      Math.max(1, Math.round(sysCfg.quantity_multiplier || 1)),
      sysCfg.rsi_bullish_min,
      sysCfg.rsi_bullish_max,
      sysCfg.rsi_bearish_min,
      sysCfg.rsi_bearish_max,
      sysCfg.volume_surge_multiplier,
      sysCfg.max_bid_ask_spread_pct,
      sysCfg.target_delta_min,
      sysCfg.target_delta_max,
      sysCfg.expiry_rollover_time_ist,
      sysCfg.expiry_rollover_to_next_week ? 1 : 0,
      sysCfg.order_execution_type,
      sysCfg.limit_chase_tick_offset,
      sysCfg.limit_chase_max_pct,
      sysCfg.limit_chase_timeout_sec,
      sysCfg.initial_sl_atr_multiplier,
      sysCfg.breakeven_brokerage_buffer_inr,
      sysCfg.partial_book_rr,
      sysCfg.runner_trail_mode,
      sysCfg.chandelier_atr_multiplier,
      sysCfg.time_exit_enabled ? 1 : 0,
      sysCfg.time_exit_candles,
      sysCfg.time_exit_min_rr,
      sysCfg.block_opening_end_ist,
      sysCfg.nse_last_entry_time_ist,
      sysCfg.mcx_last_entry_time_ist,
      sysCfg.auto_square_off_time_ist,
      String(updatedBy || 'system').slice(0, 120),
      nowIso
    );
    return this.getConfig();
  }

  public updateConfig(
    patch: Partial<PrecisionTradingConfig>,
    updatedBy: string
  ): PrecisionTradingConfig {
    this.ensureSchema();
    const cur = this.getConfig();

    const clampNum = (
      val: unknown,
      min: number,
      max: number,
      fallback: number,
      roundInt = false
    ): number => {
      if (typeof val !== 'number' || !Number.isFinite(val)) return fallback;
      const clamped = Math.min(max, Math.max(min, val));
      return roundInt ? Math.round(clamped) : Number(clamped.toFixed(2));
    };

    const next: PrecisionTradingConfig = {
      ...cur,
      trading_mode: cur.trading_mode,
      auto_trading_enabled:
        typeof patch.auto_trading_enabled === 'boolean'
          ? patch.auto_trading_enabled
          : cur.auto_trading_enabled,
      max_trades_per_day: clampNum(patch.max_trades_per_day, 1, 15, cur.max_trades_per_day, true),
      max_concurrent_trades: clampMaxConcurrentTrades(
        patch.max_concurrent_trades !== undefined
          ? patch.max_concurrent_trades
          : cur.max_concurrent_trades ?? DEFAULT_MAX_CONCURRENT_TRADES
      ),
      max_consecutive_losses: clampNum(
        patch.max_consecutive_losses,
        1,
        5,
        cur.max_consecutive_losses,
        true
      ),
      max_risk_per_trade_inr: clampNum(
        patch.max_risk_per_trade_inr,
        200,
        100000,
        cur.max_risk_per_trade_inr
      ),
      account_capital_inr: clampNum(
        patch.account_capital_inr,
        10000,
        100000000,
        cur.account_capital_inr,
        true
      ),
      risk_per_trade_pct: clampNum(patch.risk_per_trade_pct, 0.25, 5.0, cur.risk_per_trade_pct),
      daily_max_loss_inr: clampNum(patch.daily_max_loss_inr, 300, 500000, cur.daily_max_loss_inr),
      daily_profit_lock_trigger_pct: clampNum(
        patch.daily_profit_lock_trigger_pct,
        0.5,
        20.0,
        cur.daily_profit_lock_trigger_pct
      ),
      daily_profit_lock_protect_pct: clampNum(
        patch.daily_profit_lock_protect_pct,
        20,
        90,
        cur.daily_profit_lock_protect_pct,
        true
      ),
      cooldown_after_2_losses_min: clampNum(
        patch.cooldown_after_2_losses_min,
        5,
        240,
        cur.cooldown_after_2_losses_min,
        true
      ),
      min_signal_score: clampNum(patch.min_signal_score, 50, 100, cur.min_signal_score, true),
      adx_min_threshold: clampNum(patch.adx_min_threshold, 10, 45, cur.adx_min_threshold),
      breakout_body_atr_multiplier: clampNum(
        patch.breakout_body_atr_multiplier,
        0.5,
        3.0,
        cur.breakout_body_atr_multiplier
      ),
      max_bid_ask_spread_pct: clampNum(
        patch.max_bid_ask_spread_pct,
        0.2,
        10.0,
        cur.max_bid_ask_spread_pct
      ),
      sl_atr_multiplier: clampNum(patch.sl_atr_multiplier, 0.5, 3.5, cur.sl_atr_multiplier),
      breakeven_plus_inr: clampNum(patch.breakeven_plus_inr, 0.5, 15, cur.breakeven_plus_inr),
      partial_book_50pct_at_rr: clampNum(
        patch.partial_book_50pct_at_rr,
        1.0,
        4.0,
        cur.partial_book_50pct_at_rr
      ),
      chandelier_atr_multiplier: clampNum(
        patch.chandelier_atr_multiplier,
        0.5,
        3.0,
        cur.chandelier_atr_multiplier
      ),
      time_exit_candles: clampNum(patch.time_exit_candles, 3, 25, cur.time_exit_candles, true),
      time_exit_min_rr: clampNum(patch.time_exit_min_rr, 0.2, 1.5, cur.time_exit_min_rr),
      updatedBy: String(updatedBy || 'admin').slice(0, 120),
      updatedAt: new Date().toISOString(),
    };

    const db = getDb();
    db.prepare(
      `UPDATE Precision_Engine_Config SET
        auto_trading_enabled = ?,
        max_trades_per_day = ?,
        max_concurrent_trades = ?,
        max_consecutive_losses = ?,
        max_risk_per_trade_inr = ?,
        account_capital_inr = ?,
        risk_per_trade_pct = ?,
        daily_max_loss_inr = ?,
        daily_profit_lock_trigger_pct = ?,
        daily_profit_lock_protect_pct = ?,
        cooldown_after_2_losses_min = ?,
        min_signal_score = ?,
        adx_min_threshold = ?,
        breakout_body_atr_multiplier = ?,
        max_bid_ask_spread_pct = ?,
        sl_atr_multiplier = ?,
        breakeven_plus_inr = ?,
        partial_book_50pct_at_rr = ?,
        chandelier_atr_multiplier = ?,
        time_exit_candles = ?,
        time_exit_min_rr = ?,
        updated_by = ?,
        updated_at = ?
       WHERE id = 1`
    ).run(
      next.auto_trading_enabled ? 1 : 0,
      next.max_trades_per_day,
      clampMaxConcurrentTrades(next.max_concurrent_trades ?? DEFAULT_MAX_CONCURRENT_TRADES),
      next.max_consecutive_losses,
      next.max_risk_per_trade_inr,
      next.account_capital_inr,
      next.risk_per_trade_pct,
      next.daily_max_loss_inr,
      next.daily_profit_lock_trigger_pct,
      next.daily_profit_lock_protect_pct,
      next.cooldown_after_2_losses_min,
      next.min_signal_score,
      next.adx_min_threshold,
      next.breakout_body_atr_multiplier,
      next.max_bid_ask_spread_pct,
      next.sl_atr_multiplier,
      next.breakeven_plus_inr,
      next.partial_book_50pct_at_rr,
      next.chandelier_atr_multiplier,
      next.time_exit_candles,
      next.time_exit_min_rr,
      next.updatedBy,
      next.updatedAt
    );

    return this.getConfig();
  }

  public logAlert(
    severity: PrecisionAlertEntry['severity'],
    category: PrecisionAlertEntry['category'],
    message: string,
    details: string | null = null
  ): void {
    this.ensureSchema();
    const db = getDb();
    db.prepare(
      `INSERT INTO Precision_Engine_Alerts (id, timestamp, severity, category, message, details)
       VALUES (?, ?, ?, ?, ?, ?)`
    ).run(
      `PA-${crypto.randomUUID().slice(0, 10).toUpperCase()}`,
      new Date().toISOString(),
      severity,
      category,
      message.slice(0, 260),
      details ? details.slice(0, 500) : null
    );
    db.prepare(
      `DELETE FROM Precision_Engine_Alerts
       WHERE id NOT IN (
         SELECT id FROM Precision_Engine_Alerts ORDER BY timestamp DESC LIMIT 120
       )`
    ).run();
  }

  private ensureDailyStateRow(subscriberId: string, tradeDate: string): any {
    this.ensureSchema();
    const db = getDb();
    let row = db
      .prepare(
        `SELECT * FROM Precision_Engine_Daily_State
         WHERE subscriber_id = ? AND trade_date = ?`
      )
      .get(subscriberId, tradeDate) as any;

    if (!row) {
      const nowIso = new Date().toISOString();
      db.prepare(
        `INSERT INTO Precision_Engine_Daily_State (
          subscriber_id, trade_date, trades_completed, consecutive_losses,
          auto_trading_locked, lock_reason, daily_realized_pnl,
          profit_lock_armed, profit_lock_peak_pnl, profit_lock_triggered,
          cooldowns_json, portfolio_cooldown_until, updated_at
        ) VALUES (?, ?, 0, 0, 0, NULL, 0, 0, 0, 0, '{}', NULL, ?)`
      ).run(subscriberId, tradeDate, nowIso);
      row = db
        .prepare(
          `SELECT * FROM Precision_Engine_Daily_State
           WHERE subscriber_id = ? AND trade_date = ?`
        )
        .get(subscriberId, tradeDate) as any;
    }
    return row;
  }

  private parseCooldowns(
    cooldownsJson: string | null | undefined,
    nowMs = Date.now()
  ): {
    rawMap: Record<string, { triggeredAt: string; expiresAt: string }>;
    active: PrecisionCooldownItem[];
  } {
    const rawMap: Record<string, { triggeredAt: string; expiresAt: string }> = {};
    const active: PrecisionCooldownItem[] = [];
    try {
      const parsed = JSON.parse(String(cooldownsJson || '{}'));
      if (parsed && typeof parsed === 'object') {
        for (const [key, entry] of Object.entries(parsed)) {
          const rec = entry as any;
          const expiresMs = Date.parse(String(rec?.expiresAt || ''));
          if (Number.isFinite(expiresMs) && expiresMs > nowMs) {
            rawMap[key] = {
              triggeredAt: String(rec.triggeredAt || new Date().toISOString()),
              expiresAt: String(rec.expiresAt),
            };
            const parts = key.split(':');
            const symbol = parts[0] || key;
            const lastPart = parts[parts.length - 1];
            active.push({
              key,
              symbol,
              direction: lastPart === 'PE' ? 'PE' : lastPart === 'ALL' ? 'ALL' : 'CE',
              triggeredAt: rawMap[key].triggeredAt,
              expiresAt: rawMap[key].expiresAt,
              remainingMinutes: Math.max(1, Math.ceil((expiresMs - nowMs) / 60000)),
            });
          }
        }
      }
    } catch {
      // ignore malformed JSON
    }
    return { rawMap, active };
  }

  /**
   * Daily Kill-Switch Enforcement:
   * Automatically pause Live Trading and revert backend mode to Paper Trading for the rest of the day
   * when daily realized loss hits 2.5% of allocated capital OR 2 consecutive Stop-Losses occur.
   */
  private autoPauseLiveToPaperMode(reason: string, subscriberId: string): boolean {
    const db = getDb();
    const nowIso = new Date().toISOString();
    let switched = false;
    try {
      const cfg = this.getConfig();
      if (cfg.trading_mode === 'LIVE') {
        db.prepare(
          `UPDATE Precision_Engine_Config
           SET trading_mode = 'PAPER_FIRST_5_DAYS', updated_by = 'kill_switch', updated_at = ?
           WHERE id = 1`
        ).run(nowIso);
        switched = true;
      }
    } catch {
      // best-effort DB sync
    }
    try {
      const res = db
        .prepare(
          `UPDATE Global_Trading_Mode
           SET trading_mode = 'PAPER', updated_by = 'kill_switch', updated_at = ?
           WHERE id = 1 AND trading_mode = 'LIVE'`
        )
        .run(nowIso);
      if (res.changes > 0) switched = true;
    } catch {
      // table may not be initialized yet
    }
    try {
      const res = db
        .prepare(
          `UPDATE FO_Strategy_Config
           SET execution_mode = 'PAPER_TRADING', updated_at = ?
           WHERE execution_mode = 'BROKER_LIVE'`
        )
        .run(nowIso);
      if (res.changes > 0) switched = true;
    } catch {
      // table may not be initialized yet
    }
    this.logAlert(
      'CRITICAL',
      'CIRCUIT_BREAKER',
      switched
        ? `LIVE TRADING AUTO-PAUSED -> PAPER MODE (${reason})`
        : `DAILY KILL-SWITCH ACTIVE (${reason})`,
      `Subscriber=${subscriberId} | ModeSwitchedToPaper=${switched}`
    );
    return switched;
  }

  public getDailyGuardrailState(
    subscriberId: string,
    tradeDate = getIstDateMeta().dateStr,
    nowMs = Date.now()
  ): PrecisionDailyGuardrailState {
    const cfg = this.getConfig();
    const row = this.ensureDailyStateRow(subscriberId, tradeDate);
    const db = getDb();

    const openRows = db
      .prepare(
        `SELECT unrealized_pnl, realized_partial_pnl FROM Precision_Engine_Trades
         WHERE subscriber_id = ? AND trade_date = ? AND status = 'OPEN' AND is_simulation = 0`
      )
      .all(subscriberId, tradeDate) as Array<{ unrealized_pnl: number; realized_partial_pnl: number }>;

    const closedRows = db
      .prepare(
        `SELECT total_pnl FROM Precision_Engine_Trades
         WHERE subscriber_id = ? AND trade_date = ? AND status != 'OPEN' AND is_simulation = 0`
      )
      .all(subscriberId, tradeDate) as Array<{ total_pnl: number }>;

    const realizedFromClosed = closedRows.reduce((s, r) => s + Number(r.total_pnl || 0), 0);
    const realizedFromPartial = openRows.reduce((s, r) => s + Number(r.realized_partial_pnl || 0), 0);
    const unrealized = openRows.reduce((s, r) => s + Number(r.unrealized_pnl || 0), 0);
    const dailyRealized = Number((realizedFromClosed + realizedFromPartial).toFixed(2));
    const dailyMtm = Number((dailyRealized + unrealized).toFixed(2));
    const dailyMtmPct =
      cfg.account_capital_inr > 0
        ? Number(((dailyMtm / cfg.account_capital_inr) * 100).toFixed(2))
        : 0;

    const { active } = this.parseCooldowns(row.cooldowns_json, nowMs);
    const tradesCompleted = Number(row.trades_completed || 0);
    const consecutiveLosses = Number(row.consecutive_losses || 0);
    const tradeCapReached = tradesCompleted >= cfg.max_trades_per_day;

    // Unified Daily Kill-Switch (2.5% capital loss OR 2 consecutive SLs -> pause Live to Paper) & +4% profit 50% size reduction
    const cb = evaluateDailyKillSwitchAndProfitSizing({
      accountCapitalInr: cfg.account_capital_inr,
      dailyRealizedPnl: dailyRealized,
      dailyMtmPnl: dailyMtm,
      configuredMaxLossInr: cfg.daily_max_loss_inr,
      consecutiveLosses,
    });

    const portCdIso = row.portfolio_cooldown_until ? String(row.portfolio_cooldown_until) : null;
    const portCdMs = portCdIso ? Date.parse(portCdIso) : 0;
    const portfolioCooldownActive = Number.isFinite(portCdMs) && portCdMs > nowMs;
    const portfolioCooldownRemainingMin = portfolioCooldownActive
      ? Math.max(1, Math.ceil((portCdMs - nowMs) / 60000))
      : 0;
    const consecutiveLossLocked = cb.consecutiveSlKillSwitchHit || portfolioCooldownActive;
    const dailyLossLocked = cb.dailyLossKillSwitchHit;

    // Monotonic Daily Profit Lock & Dynamic TSL evaluation
    const triggerInr =
      typeof cfg.daily_profit_lock_trigger_inr === 'number' && cfg.daily_profit_lock_trigger_inr >= 100
        ? Math.round(cfg.daily_profit_lock_trigger_inr)
        : this.profitLockRuleConfig.dailyTargetAmount;
    const subDateKey = `${subscriberId}:${tradeDate}`;
    const prevFloorStored = this.activeProfitFloorBySubDate.get(subDateKey) ?? null;
    const lockEval = evaluateProfitLockTsl({
      currentMTM: dailyMtm,
      state: {
        isProfitLocked: Boolean(row.profit_lock_armed),
        peakMTM: row.profit_lock_peak_pnl !== null && row.profit_lock_peak_pnl !== undefined ? Number(row.profit_lock_peak_pnl) : null,
        activeProfitFloor: prevFloorStored,
        isExiting: this.profitFloorExitInFlight.has(subDateKey),
      },
      config: { ...this.profitLockRuleConfig, dailyTargetAmount: triggerInr },
      hasOpenPositions: openRows.length > 0,
    });
    const peakPnl = Number((lockEval.peakMTM ?? Math.max(Number(row.profit_lock_peak_pnl || 0), dailyMtm)).toFixed(2));
    const profitLockArmed = lockEval.isProfitLocked;
    const dynamicFloorInr = lockEval.activeProfitFloor;
    const profitLockTriggered = Boolean(row.profit_lock_triggered);

    let autoTradingLocked = Boolean(row.auto_trading_locked);
    let lockReason: string | null = row.lock_reason ? String(row.lock_reason) : null;

    if (!autoTradingLocked) {
      if (cb.shouldAutoPauseLiveToPaper) {
        autoTradingLocked = true;
        lockReason =
          cb.killSwitchReason ||
          `Daily Kill-Switch active (${DAILY_KILL_SWITCH_LOSS_PCT}% loss cap or ${DAILY_KILL_SWITCH_CONSECUTIVE_SL} consecutive SLs).`;
      } else if (profitLockTriggered) {
        autoTradingLocked = true;
        lockReason = `Active Profit Floor ₹${dynamicFloorInr.toFixed(0)} (Peak ₹${peakPnl.toFixed(0)}, Target ₹${triggerInr.toLocaleString('en-IN')}) triggered.`;
      } else if (portfolioCooldownActive) {
        lockReason = `${cfg.cooldown_after_2_losses_min}-min cooldown active after ${cfg.max_consecutive_losses} consecutive losses (${portfolioCooldownRemainingMin}m left).`;
      } else if (tradeCapReached) {
        lockReason = `Daily trade cap reached (${tradesCompleted}/${cfg.max_trades_per_day}).`;
      }
    }

    return {
      tradeDate,
      tradesCompleted,
      maxTradesPerDay: cfg.max_trades_per_day,
      tradeCapReached,
      consecutiveLosses,
      maxConsecutiveLosses: cfg.max_consecutive_losses,
      consecutiveLossLocked,
      portfolioCooldownUntil: portfolioCooldownActive ? portCdIso : null,
      portfolioCooldownRemainingMin,
      dailyRealizedPnl: dailyRealized,
      dailyUnrealizedPnl: Number(unrealized.toFixed(2)),
      dailyMtmPnl: dailyMtm,
      dailyMtmPct,
      accountCapitalInr: cfg.account_capital_inr,
      dailyMaxLossInr: cb.effectiveDailyLossCapInr,
      dailyLossLocked,
      capitalLossKillSwitchInr: cb.capitalLoss25PctLimitInr,
      profitSizingReduced50Pct: cb.reducePositionSizeBy50Pct,
      liveAutoPausedToPaper: cb.shouldAutoPauseLiveToPaper && cfg.trading_mode !== 'LIVE',
      profitLockTriggerInr: triggerInr,
      profitLockFloorInr: dynamicFloorInr,
      profitLockTriggerPct: cfg.daily_profit_lock_trigger_pct,
      profitLockProtectPct: cfg.daily_profit_lock_protect_pct,
      profitLockArmed,
      profitLockPeakPnl: peakPnl,
      profitLockTriggered,
      autoTradingLocked,
      lockReason,
      activeCooldowns: active,
    };
  }

  public resetDailyLock(subscriberId: string, actorEmail: string): PrecisionDailyGuardrailState {
    const tradeDate = getIstDateMeta().dateStr;
    this.ensureDailyStateRow(subscriberId, tradeDate);
    const db = getDb();
    db.prepare(
      `UPDATE Precision_Engine_Daily_State
       SET auto_trading_locked = 0,
           lock_reason = NULL,
           consecutive_losses = 0,
           profit_lock_triggered = 0,
           cooldowns_json = '{}',
           portfolio_cooldown_until = NULL,
           updated_at = ?
       WHERE subscriber_id = ? AND trade_date = ?`
    ).run(new Date().toISOString(), subscriberId, tradeDate);
    this.logAlert(
      'WARNING',
      'GUARDRAIL',
      `Daily circuit breaker lock & 60-min cooldown manually reset by ${actorEmail}.`,
      `Subscriber=${subscriberId}, Date=${tradeDate}`
    );
    return this.getDailyGuardrailState(subscriberId, tradeDate);
  }

  public evaluateLiveSafety(): PrecisionDashboardData['liveSafety'] {
    const cfg = this.getConfig();
    const brokerStatus = angelBrokerService.getStatus();
    const staticIpVerified = angelBrokerService.isStaticIpVerified();
    const smartApiAuthenticated = Boolean(
      brokerStatus.isConnected && brokerStatus.isRealSessionAuthenticated
    );
    const blockingReasons: string[] = [];

    if (cfg.trading_mode === 'LIVE') {
      if (!smartApiAuthenticated) {
        blockingReasons.push(
          'Angel One SmartAPI live session is not authenticated. Live broker order calls are blocked.'
        );
      }
      if (!staticIpVerified) {
        blockingReasons.push(
          'Approved Static Outbound IP verification failed. Live broker order calls are blocked fail-closed.'
        );
      }
    }

    return {
      masterMode: cfg.trading_mode === 'LIVE' ? 'LIVE' : 'PAPER',
      staticIpVerified,
      smartApiAuthenticated,
      liveOrderExecutionAllowed:
        cfg.trading_mode === 'LIVE' && smartApiAuthenticated && staticIpVerified,
      blockingReasons,
    };
  }

  // ============================================================================
  // FINE-TUNED MULTI-TIMEFRAME SIGNAL EVALUATOR
  // ============================================================================

  public evaluateSymbolSetup(params: {
    item: PrecisionUniverseItem;
    spotPrice: number;
    spotChangePercent: number;
    candles5m: LiveCandle[];
    candles15m: LiveCandle[];
    optionChain: NseOptionChainSnapshot | null;
    dataSource: string;
    cfg?: PrecisionTradingConfig;
    now?: Date;
    activeCooldowns?: PrecisionCooldownItem[];
    forceExpiryRollover?: boolean;
  }): PrecisionSignalEvaluation {
    const cfg = params.cfg || this.getConfig();
    const now = params.now || new Date();
    const ist = getIstDateMeta(now);
    const sessionWindow = getPrecisionSessionWindow(cfg, now, 'NSE');
    const { item, spotPrice, spotChangePercent, optionChain, dataSource } = params;
    const nowMs = now.getTime();
    // Strip actively forming (unclosed) trailing 5m / 15m bar during live market hours
    // to prevent intra-bar repainting and artificially low partial-bar volume ratios.
    const raw5m = params.candles5m;
    const candles5m =
      raw5m.length > 52 &&
      nowMs >= raw5m[raw5m.length - 1].timestamp &&
      nowMs - raw5m[raw5m.length - 1].timestamp < 5 * 60 * 1000
        ? raw5m.slice(0, -1)
        : raw5m;
    const raw15m =
      params.candles15m.length >= 22
        ? params.candles15m
        : aggregateCandlesByMinutes(candles5m, 15);
    const candles15m =
      raw15m.length > 22 &&
      nowMs >= raw15m[raw15m.length - 1].timestamp &&
      nowMs - raw15m[raw15m.length - 1].timestamp < 15 * 60 * 1000
        ? raw15m.slice(0, -1)
        : raw15m;

    const emptyIndicators: PrecisionIndicatorSnapshot = {
      spotPrice: Number(spotPrice.toFixed(2)),
      spotChangePercent: Number(spotChangePercent.toFixed(2)),
      close15m: 0,
      ema21_15m: 0,
      vwap_15m: 0,
      trend15m: 'NEUTRAL',
      close5m: 0,
      open5m: 0,
      candleBody5m: 0,
      candleBodyAtrRatio: 0,
      candleCloseConfirmed: false,
      spotVsVwapAligned: false,
      ema9_5m: 0,
      ema21_5m: 0,
      ema50_5m: 0,
      emaStack5m: 'MIXED',
      supertrend10_2: 'NEUTRAL',
      supertrendValue: 0,
      adx14_5m: 0,
      plusDi14: 0,
      minusDi14: 0,
      rsi14_5m: 50,
      atr14_5m: 0,
      volumeRatio10: 0,
      current5mVolume: 0,
      avg10Volume: 0,
      candleCount5m: candles5m.length,
      candleCount15m: candles15m.length,
    };

    if (candles5m.length < 52 || candles15m.length < 22 || spotPrice <= 0) {
      return {
        signalId: `PREC-${item.symbol}-${Date.now()}`,
        symbol: item.symbol,
        exchange: item.exchange,
        direction: 'NO_TRADE',
        qualified: false,
        signalScore: 0,
        minScoreRequired: cfg.min_signal_score,
        statusLabel: 'NO_TRADE',
        indicators: emptyIndicators,
        selectedStrike: null,
        ruleChecks: [
          {
            key: 'candles_ready',
            label: 'Multi-Timeframe 5m & 15m Data',
            passed: false,
            weight: 100,
            scoreEarned: 0,
            detail: `Need ≥52 5m & ≥22 15m candles (got 5m=${candles5m.length}, 15m=${candles15m.length}).`,
          },
        ],
        rejectionReasons: ['Insufficient 5m/15m candle history for multi-timeframe trend confirmation.'],
        cooldownActiveUntil: null,
        dataSource,
        scannedAt: ist.iso,
      };
    }

    // 1. 15-min Higher Timeframe Trend (EMA 21/50 + Supertrend(10,2) + ADX(14) + ATR Squeeze)
    const closes15m = candles15m.map((c) => c.close);
    const ema21Series15m = computeEmaSeries(closes15m, 21);
    const ema50Series15m = computeEmaSeries(closes15m, 50);
    const close15m = Number(closes15m[closes15m.length - 1].toFixed(2));
    const ema21_15m = Number(ema21Series15m[ema21Series15m.length - 1].toFixed(2));
    const ema50_15m = Number(ema50Series15m[ema50Series15m.length - 1].toFixed(2));
    const vwap_15m = computeIntradayVwap(candles15m);
    const supertrend15m = computeSupertrend(candles15m, 10, 2);
    const adxInfo15m = computeAdx14(candles15m, 14);
    const atrSeries15m = computeAtrSeries(candles15m, 14);

    // 2. 5m Execution Timeframe (Closed breakout candle, EMA 9/21/50, Supertrend, ADX(14), RSI(14), ATR(14), Vol)
    const closes5m = candles5m.map((c) => c.close);
    const lastClosed5m = candles5m[candles5m.length - 1];
    const ema9Series5m = computeEmaSeries(closes5m, 9);
    const ema21Series5m = computeEmaSeries(closes5m, 21);
    const ema50Series5m = computeEmaSeries(closes5m, 50);

    const close5m = Number(lastClosed5m.close.toFixed(2));
    const open5m = Number(lastClosed5m.open.toFixed(2));
    const candleBody5m = Number(Math.abs(close5m - open5m).toFixed(2));
    const ema9_5m = Number(ema9Series5m[ema9Series5m.length - 1].toFixed(2));
    const ema21_5m = Number(ema21Series5m[ema21Series5m.length - 1].toFixed(2));
    const ema50_5m = Number(ema50Series5m[ema50Series5m.length - 1].toFixed(2));

    const bullEmaStack5m = ema9_5m > ema21_5m && ema21_5m > ema50_5m;
    const bearEmaStack5m = ema9_5m < ema21_5m && ema21_5m < ema50_5m;
    const emaStack5m: 'BULLISH' | 'BEARISH' | 'MIXED' = bullEmaStack5m
      ? 'BULLISH'
      : bearEmaStack5m
      ? 'BEARISH'
      : 'MIXED';

    const supertrend = computeSupertrend(candles5m, 10, 2);
    const adxInfo = computeAdx14(candles5m, 14);
    const adxInfoPrev =
      candles5m.length >= 30 ? computeAdx14(candles5m.slice(0, -1), 14) : adxInfo;
    const rsi14_5m = computeRsi14(closes5m, 14);
    const atrSeries = computeAtrSeries(candles5m, 14);
    const atr14_5m = Number((atrSeries[atrSeries.length - 1] || 0).toFixed(2));
    const vwap_5m = computeIntradayVwap(candles5m);
    const candleBodyAtrRatio =
      atr14_5m > 0 ? Number((candleBody5m / atr14_5m).toFixed(2)) : 0;
    const volInfo = computeVolumeRatio10(candles5m);

    // Determine 5m execution signal direction first so MTF check explicitly blocks counter-trend 5m setups
    const candidateOptionType: 'CE' | 'PE' =
      emaStack5m === 'BULLISH' || supertrend.trend === 'GREEN'
        ? 'CE'
        : emaStack5m === 'BEARISH' || supertrend.trend === 'RED'
        ? 'PE'
        : close15m >= ema21_15m
        ? 'CE'
        : 'PE';
    const isBull = candidateOptionType === 'CE';

    // Strict F&O Options 3-Pillar Entry Confluence (Price Action + Volume + Momentum)
    // Scoped strictly to Index Options (NIFTY, BANKNIFTY, SENSEX, FINNIFTY) & NSE F&O Options; never MCX.
    const activeFoConfluenceCfg = sanitizeFoEntryConfluenceConfig(
      cfg.fo_entry_confluence ?? this.foEntryConfluenceConfig,
      DEFAULT_FO_ENTRY_CONFLUENCE_CONFIG
    );
    const foConfluence = evaluateFoEntryConfluence({
      symbol: item.symbol,
      exchange: item.exchange,
      direction: candidateOptionType,
      candles5m,
      spotPrice,
      vwap5m: vwap_5m,
      vwap15m: vwap_15m,
      atr14_5m,
      ema9Series5m,
      ema21Series5m,
      adx14Current: adxInfo.adx,
      adx14Prev: adxInfoPrev.adx,
      rsi14_5m,
      config: activeFoConfluenceCfg,
    });

    // Deduplicated Gate 1A: Multi-Timeframe Alignment (15m EMA 21/50 + 15m Supertrend must confirm 5m direction)
    const mtfEval = evaluateMtf15mAlignment({
      close15m,
      ema21_15m,
      ema50_15m,
      supertrend15m: supertrend15m.trend,
      executionDirection: candidateOptionType,
    });
    const trend15m = mtfEval.trend15m;

    // Deduplicated Gate 1B: Sideways / Chop Dead-Zone Filter (15m ADX < 22 OR ATR squeeze -> hard NO_TRADE lock)
    const chopEval = evaluateChopDeadZone({
      adx15m: adxInfo15m.adx,
      adx5m: adxInfo.adx,
      plusDi5m: adxInfo.plusDi,
      minusDi5m: adxInfo.minusDi,
      atrSeries15m,
      atrSeries5m: atrSeries,
      adx15mThreshold: MTF_15M_ADX_DEADZONE_MIN,
      adx5mMinThreshold: foConfluence.applied
        ? activeFoConfluenceCfg.adx_min_threshold
        : cfg.adx_min_threshold,
    });

    // Deduplicated Gate 1C: Option Chain Opposing-Side OI Unwinding (Short Covering) & ATM IV Crush Guard
    const prevIvHistory = this.atmIvHistory.get(item.symbol) || [];
    const oiIvEval = evaluateOptionChainOiIvGuard({
      optionChain,
      spotPrice,
      strikeStep: item.strikeStep,
      optionType: candidateOptionType,
      ivHistory: prevIvHistory,
      nowMs: now.getTime(),
    });
    this.atmIvHistory.set(item.symbol, oiIvEval.updatedIvHistory);

    // Fine-tuned Entry Filters:
    // 1. Candle-close confirmation: closed 5m candle matches trade direction
    const candleCloseConfirmed = isBull ? close5m > open5m : close5m < open5m;
    // 2. Spot > VWAP for Calls / Spot < VWAP for Puts
    const effectiveVwapRef = vwap_5m > 0 ? vwap_5m : vwap_15m;
    const spotVsVwapAligned = isBull ? spotPrice > effectiveVwapRef : spotPrice < effectiveVwapRef;
    // 3. Breakout candle body >= threshold ATR(14)
    const bodyAtrPass = foConfluence.applied
      ? foConfluence.priceActionPassed
      : candleBodyAtrRatio >= cfg.breakout_body_atr_multiplier;

    const indicators: PrecisionIndicatorSnapshot = {
      spotPrice: Number(spotPrice.toFixed(2)),
      spotChangePercent: Number(spotChangePercent.toFixed(2)),
      close15m,
      ema21_15m,
      ema50_15m,
      supertrend15m: supertrend15m.trend,
      adx14_15m: adxInfo15m.adx,
      atrSqueezeRatio: chopEval.atrSqueezeRatio,
      inNoTradeDeadZone: chopEval.inDeadZone,
      vwap_15m,
      trend15m,
      close5m,
      open5m,
      candleBody5m,
      candleBodyAtrRatio,
      candleCloseConfirmed,
      spotVsVwapAligned,
      ema9_5m,
      ema21_5m,
      ema50_5m,
      emaStack5m,
      supertrend10_2: supertrend.trend,
      supertrendValue: supertrend.value,
      adx14_5m: adxInfo.adx,
      adx14_5m_prev: adxInfoPrev.adx,
      adxRising: foConfluence.adxRising,
      plusDi14: adxInfo.plusDi,
      minusDi14: adxInfo.minusDi,
      rsi14_5m,
      atr14_5m,
      volumeRatio10: volInfo.ratio,
      volumeRatio20: foConfluence.volumeRatio20,
      avg20Volume: foConfluence.avg20Volume,
      extensionAtr: foConfluence.extensionAtr,
      wickRejectionPct: foConfluence.wickRejectionPct,
      ema9SlopeAligned: foConfluence.emaAligned,
      current5mVolume: volInfo.currentVolume,
      avg10Volume: volInfo.avg10Volume,
      opposingOiChange: oiIvEval.opposingOiChange,
      opposingOiUnwinding: oiIvEval.opposingOiUnwinding,
      atmIv: oiIvEval.atmIv,
      ivCrushDetected: oiIvEval.ivCrushDetected,
      candleCount5m: candles5m.length,
      candleCount15m: candles15m.length,
    };

    // Strike selection (ATM or 1-strike ITM Delta 0.50–0.60; fail-closed next-week shift after 13:30 IST on expiry days)
    const selectedStrike = selectPrecisionOptionStrike({
      item,
      spotPrice,
      optionType: candidateOptionType,
      optionChain,
      istDateStr: ist.dateStr,
      isExpiryRolloverWindow: sessionWindow.isExpiryRolloverWindow,
      atr14_5m,
      cfg,
      forceExpiryRollover: params.forceExpiryRollover,
    });

    const cooldownKey = `${item.symbol}:${candidateOptionType}`;
    const strikeCooldownKey = selectedStrike
      ? `${item.symbol}:${selectedStrike.strikePrice}:${candidateOptionType}`
      : null;
    const matchingCooldown = (params.activeCooldowns || []).find(
      (c) =>
        c.key === cooldownKey ||
        (strikeCooldownKey !== null && c.key === strikeCooldownKey) ||
        c.direction === 'ALL'
    );

    // Deduplicated Gate 1D: Strict Liquidity & Spread (<= 0.5% of option premium + minimum 1-min volume)
    const liquidityEval = selectedStrike
      ? evaluateStrictLiquidityAndSpread({
          bidAskSpreadPct: selectedStrike.bidAskSpreadPct,
          configuredMaxSpreadPct: cfg.max_bid_ask_spread_pct,
          optionVolume: selectedStrike.volume,
          underlying5mVolume: volInfo.currentVolume,
        })
      : {
          passed: false,
          spreadPassed: false,
          volumePassed: false,
          effectiveMaxSpreadPct: STRICT_MAX_BID_ASK_SPREAD_PCT,
          estimated1mVolume: 0,
          detail: 'Option quote unavailable for liquidity/spread verification',
        };

    const checkCandleClosePass = !cfg.require_candle_close_confirmation || candleCloseConfirmed;
    const checkVwapPass = !cfg.require_vwap_alignment || spotVsVwapAligned;
    // Unified Sideways / Chop Dead-Zone Check: 15m ADX >= 22 + no ATR squeeze + 5m ADX >= threshold
    const checkSidewaysAdxPass =
      !chopEval.inDeadZone &&
      (!cfg.sideways_market_filter_enabled ||
        (adxInfo.adx >= (foConfluence.applied ? activeFoConfluenceCfg.adx_min_threshold : cfg.adx_min_threshold) &&
          Math.abs(adxInfo.plusDi - adxInfo.minusDi) >= 3));
    const checkBodyAtrPass = bodyAtrPass;
    // Unified MTF Trend Stack Check: 15m EMA21/50 + 15m Supertrend AND 5m EMA9/21/50 + 5m Supertrend
    const check5mTrendPass =
      (isBull ? bullEmaStack5m : bearEmaStack5m) &&
      (isBull ? supertrend.trend === 'GREEN' : supertrend.trend === 'RED');
    const checkMtfTrendPass = mtfEval.aligned && check5mTrendPass;
    const checkOiIvPass = oiIvEval.passed;
    const checkRsiVolPass = foConfluence.applied
      ? foConfluence.volumePassed && foConfluence.momentumPassed
      : (isBull
          ? rsi14_5m >= cfg.rsi_bullish_min && rsi14_5m <= cfg.rsi_bullish_max
          : rsi14_5m >= cfg.rsi_bearish_min && rsi14_5m <= cfg.rsi_bearish_max) &&
        volInfo.ratio >= cfg.volume_surge_multiplier;
    const checkDeltaPass = Boolean(selectedStrike && selectedStrike.deltaInRange);
    const checkSpreadPctPass = liquidityEval.passed;
    const requiredMinRr = Math.max(2.0, Number(cfg.min_risk_reward_ratio || 2.0));
    const computedStrikeRr = selectedStrike
      ? Number(
          (
            ((selectedStrike.targetPremium ??
              selectedStrike.ltp + selectedStrike.initialRiskPerUnit * requiredMinRr) -
              selectedStrike.ltp) /
            Math.max(0.5, selectedStrike.initialRiskPerUnit)
          ).toFixed(2)
        )
      : 0;
    const checkRiskRewardPass = Boolean(selectedStrike && computedStrikeRr >= requiredMinRr);

    // Weights sum cleanly to 100 across deduplicated checks
    const ruleChecks: PrecisionRuleCheckItem[] = foConfluence.applied
      ? [
          {
            key: 'fo_price_action_structure',
            label: `Pillar A · Price Action (Body≥${activeFoConfluenceCfg.breakout_body_atr_min}x ATR / Pullback≥${activeFoConfluenceCfg.wick_rejection_min_pct}% Wick, Ext≤${activeFoConfluenceCfg.max_extension_atr}x ATR)`,
            passed: foConfluence.priceActionPassed,
            weight: 16,
            scoreEarned: foConfluence.priceActionPassed ? 16 : 0,
            detail: foConfluence.priceActionPassed
              ? `${foConfluence.entrySetupType} · Body ${foConfluence.bodyAtrRatio}x ATR · Wick ${foConfluence.wickRejectionPct}% · Ext ${foConfluence.extensionAtr}x ATR · Spot ${spotPrice} vs VWAP ${effectiveVwapRef}`
              : foConfluence.skippedReasons.find(
                  (r) =>
                    r.includes('Breakout') ||
                    r.includes('swing') ||
                    r.includes('VWAP') ||
                    r.includes('Extended') ||
                    r.includes('doji') ||
                    r.includes('closed against')
                ) || foConfluence.summary,
          },
          {
            key: 'fo_volume_confirmation',
            label: `Pillar B · Volume Surge ≥ ${activeFoConfluenceCfg.volume_surge_multiplier}x (${activeFoConfluenceCfg.volume_lookback_candles}-bar Avg)`,
            passed: foConfluence.volumePassed,
            weight: 12,
            scoreEarned: foConfluence.volumePassed ? 12 : 0,
            detail: `Vol ${foConfluence.volumeRatio20}x ${activeFoConfluenceCfg.volume_lookback_candles}-bar avg${
              foConfluence.entrySetupType === 'PULLBACK_REJECTION'
                ? ` · Pullback contraction ${foConfluence.pullbackContractingVol ? 'Confirmed' : 'Failed'}`
                : ''
            }`,
          },
          {
            key: 'fo_momentum_confirmation',
            label: `Pillar C · Momentum (ADX≥${activeFoConfluenceCfg.adx_min_threshold}↑, RSI ${isBull ? `${activeFoConfluenceCfg.rsi_ce_min}–${activeFoConfluenceCfg.rsi_ce_max}` : `${activeFoConfluenceCfg.rsi_pe_min}–${activeFoConfluenceCfg.rsi_pe_max}`}, EMA 9/21)`,
            passed: foConfluence.momentumPassed,
            weight: 14,
            scoreEarned: foConfluence.momentumPassed ? 14 : 0,
            detail: `ADX ${foConfluence.adx14} (prev ${foConfluence.adx14Prev}, ${foConfluence.adxRising ? 'Rising' : 'Flat/Falling'}) · RSI ${foConfluence.rsi14} · EMA9 ${foConfluence.ema9} (${foConfluence.emaAligned ? 'Aligned' : 'Misaligned'})`,
          },
          {
            key: 'mtf_trend_stack',
            label: '15m HTF Trend Bias + 5m Stack',
            passed: checkMtfTrendPass,
            weight: 14,
            scoreEarned: checkMtfTrendPass ? 14 : 0,
            detail: `${mtfEval.detail} · 5m Stack ${emaStack5m} / ST ${supertrend.trend}`,
          },
          {
            key: 'sideways_market_filter',
            label: `Sideways / Chop Dead-Zone (15m ADX ≥ ${MTF_15M_ADX_DEADZONE_MIN} & ATR Squeeze)`,
            passed: checkSidewaysAdxPass,
            weight: 12,
            scoreEarned: checkSidewaysAdxPass ? 12 : 0,
            detail: chopEval.reason,
          },
          {
            key: 'option_chain_oi_iv_guard',
            label: 'Option Chain Opposing OI Unwinding & ATM IV Crush Guard',
            passed: checkOiIvPass,
            weight: 10,
            scoreEarned: checkOiIvPass ? 10 : 0,
            detail: oiIvEval.detail,
          },
          {
            key: 'strike_delta_band',
            label: `Strike Δ [${cfg.target_delta_min}–${cfg.target_delta_max}] & Expiry Shift`,
            passed: checkDeltaPass,
            weight: 7,
            scoreEarned: checkDeltaPass ? 7 : 0,
            detail: selectedStrike
              ? `${selectedStrike.strikePrice} ${selectedStrike.optionType} (${selectedStrike.moneyness}) · Δ ${selectedStrike.estimatedDelta}${
                  selectedStrike.rolledToNextWeekExpiry ? ' · Next-Week Roll' : ''
                }`
              : sessionWindow.isExpiryRolloverWindow
                ? 'Current-week ATM/OTM blocked after 13:30 IST on expiry day (next-week chain unavailable)'
                : 'Option chain unavailable',
          },
          {
            key: 'bid_ask_spread_pct',
            label: `Strict Liquidity & Spread ≤ ${liquidityEval.effectiveMaxSpreadPct}%`,
            passed: checkSpreadPctPass,
            weight: 8,
            scoreEarned: checkSpreadPctPass ? 8 : 0,
            detail: selectedStrike
              ? `${liquidityEval.detail} · Limit ₹${selectedStrike.limitEntryPrice} (Max chase ₹${selectedStrike.limitChaseMaxPrice})`
              : 'Quote unavailable',
          },
          {
            key: 'min_risk_reward_ratio',
            label: `Minimum 1:${requiredMinRr} Risk-Reward Ratio`,
            passed: checkRiskRewardPass,
            weight: 7,
            scoreEarned: checkRiskRewardPass ? 7 : 0,
            detail: selectedStrike
              ? `R:R 1:${computedStrikeRr} (Entry ₹${selectedStrike.ltp}, SL ₹${selectedStrike.initialSlPremium}, Target ₹${selectedStrike.targetPremium ?? roundToTick(selectedStrike.ltp + selectedStrike.initialRiskPerUnit * requiredMinRr)})`
              : 'Option strike required to compute R:R',
          },
        ]
      : [
          {
            key: 'candle_close_vwap',
            label: 'Candle-Close Confirmation + Spot vs VWAP',
            passed: checkCandleClosePass && checkVwapPass,
            weight: 14,
            scoreEarned: checkCandleClosePass && checkVwapPass ? 14 : 0,
            detail: `Close ${close5m} vs Open ${open5m} (${candleCloseConfirmed ? 'Confirmed' : 'Unconfirmed'}) · Spot ${spotPrice} ${
              isBull ? '>' : '<'
            } VWAP ${vwap_15m} (${spotVsVwapAligned ? 'Aligned' : 'Misaligned'})`,
          },
          {
            key: 'mtf_trend_stack',
            label: 'MTF Alignment (15m EMA21/50 + ST & 5m Stack)',
            passed: checkMtfTrendPass,
            weight: 15,
            scoreEarned: checkMtfTrendPass ? 15 : 0,
            detail: `${mtfEval.detail} · 5m Stack ${emaStack5m} / ST ${supertrend.trend}`,
          },
          {
            key: 'sideways_market_filter',
            label: `Sideways / Chop Dead-Zone (15m ADX ≥ ${MTF_15M_ADX_DEADZONE_MIN} & ATR Squeeze)`,
            passed: checkSidewaysAdxPass,
            weight: 14,
            scoreEarned: checkSidewaysAdxPass ? 14 : 0,
            detail: chopEval.reason,
          },
          {
            key: 'breakout_body_atr',
            label: `Breakout Body ≥ ${cfg.breakout_body_atr_multiplier}x ATR(14)`,
            passed: checkBodyAtrPass,
            weight: 12,
            scoreEarned: checkBodyAtrPass ? 12 : 0,
            detail: `Body ${candleBody5m} pts = ${candleBodyAtrRatio}x ATR(14) (${atr14_5m} pts)`,
          },
          {
            key: 'option_chain_oi_iv_guard',
            label: 'Option Chain Opposing OI Unwinding & ATM IV Crush Guard',
            passed: checkOiIvPass,
            weight: 12,
            scoreEarned: checkOiIvPass ? 12 : 0,
            detail: oiIvEval.detail,
          },
          {
            key: 'rsi_volume',
            label: `RSI Band & Vol ≥ ${cfg.volume_surge_multiplier}x`,
            passed: checkRsiVolPass,
            weight: 10,
            scoreEarned: checkRsiVolPass ? 10 : 0,
            detail: `RSI(14)=${rsi14_5m} · Vol=${volInfo.ratio}x Avg(10)`,
          },
          {
            key: 'strike_delta_band',
            label: `Strike Δ [${cfg.target_delta_min}–${cfg.target_delta_max}] & Expiry Shift`,
            passed: checkDeltaPass,
            weight: 7,
            scoreEarned: checkDeltaPass ? 7 : 0,
            detail: selectedStrike
              ? `${selectedStrike.strikePrice} ${selectedStrike.optionType} (${selectedStrike.moneyness}) · Δ ${selectedStrike.estimatedDelta}${
                  selectedStrike.rolledToNextWeekExpiry ? ' · Next-Week Roll' : ''
                }`
              : sessionWindow.isExpiryRolloverWindow
                ? 'Current-week ATM/OTM blocked after 13:30 IST on expiry day (next-week chain unavailable)'
                : 'Option chain unavailable',
          },
          {
            key: 'bid_ask_spread_pct',
            label: `Strict Liquidity & Spread ≤ ${liquidityEval.effectiveMaxSpreadPct}%`,
            passed: checkSpreadPctPass,
            weight: 8,
            scoreEarned: checkSpreadPctPass ? 8 : 0,
            detail: selectedStrike
              ? `${liquidityEval.detail} · Limit ₹${selectedStrike.limitEntryPrice} (Max chase ₹${selectedStrike.limitChaseMaxPrice})`
              : 'Quote unavailable',
          },
          {
            key: 'min_risk_reward_ratio',
            label: `Minimum 1:${requiredMinRr} Risk-Reward Ratio`,
            passed: checkRiskRewardPass,
            weight: 8,
            scoreEarned: checkRiskRewardPass ? 8 : 0,
            detail: selectedStrike
              ? `R:R 1:${computedStrikeRr} (Entry ₹${selectedStrike.ltp}, SL ₹${selectedStrike.initialSlPremium}, Target ₹${selectedStrike.targetPremium ?? roundToTick(selectedStrike.ltp + selectedStrike.initialRiskPerUnit * requiredMinRr)})`
              : 'Option strike required to compute R:R',
          },
        ];

    const signalScore = ruleChecks.reduce((sum, c) => sum + c.scoreEarned, 0);
    const allMandatoryPassed = ruleChecks.every((c) => c.passed);
    const rejectionReasons: string[] = [];

    if (foConfluence.applied && !foConfluence.passed && foConfluence.skippedReasons.length > 0) {
      rejectionReasons.push(...foConfluence.skippedReasons);
    }

    for (const c of ruleChecks) {
      if (!c.passed) {
        const msg = `${c.label}: ${c.detail}`;
        if (!rejectionReasons.includes(msg)) {
          rejectionReasons.push(msg);
        }
      }
    }

    // Hard Dead-Zone Override: even if qualification score >= 80–85%+, lock engine into NO_TRADE
    if (chopEval.inDeadZone && !rejectionReasons.includes(chopEval.reason)) {
      rejectionReasons.unshift(chopEval.reason);
    }

    if (signalScore < cfg.min_signal_score) {
      rejectionReasons.push(
        `Signal Score Threshold: Score ${signalScore}/100 < required minimum ${cfg.min_signal_score}/100.`
      );
    }

    if (matchingCooldown) {
      rejectionReasons.push(
        `Re-Entry Cooldown: Active for ${matchingCooldown.key} (${matchingCooldown.remainingMinutes}m remaining).`
      );
    }

    const qualified =
      !chopEval.inDeadZone &&
      mtfEval.aligned &&
      !oiIvEval.ivCrushDetected &&
      (!foConfluence.applied || foConfluence.passed) &&
      allMandatoryPassed &&
      signalScore >= cfg.min_signal_score &&
      Boolean(selectedStrike) &&
      !matchingCooldown;

    // Record exact pass/fail diagnostic for every skipped F&O signal
    if (foConfluence.applied && !qualified) {
      const failedPillars: Array<'PRICE_ACTION' | 'VOLUME' | 'MOMENTUM' | 'OTHER'> = [];
      if (!foConfluence.priceActionPassed) failedPillars.push('PRICE_ACTION');
      if (!foConfluence.volumePassed) failedPillars.push('VOLUME');
      if (!foConfluence.momentumPassed) failedPillars.push('MOMENTUM');
      if (failedPillars.length === 0) failedPillars.push('OTHER');

      const allDiagReasons =
        foConfluence.skippedReasons.length > 0
          ? foConfluence.skippedReasons
          : rejectionReasons.slice(0, 4);

      this.recordExternalFoSkippedDiagnostic({
        symbol: item.symbol,
        exchange: item.exchange,
        direction: candidateOptionType,
        entrySetupType: foConfluence.entrySetupType,
        failedPillars,
        primaryReason:
          allDiagReasons[0] || `Skipped ${candidateOptionType}: Confluence criteria not met`,
        allReasons: allDiagReasons,
        metrics: {
          spotPrice: Number(spotPrice.toFixed(2)),
          vwap: Number(effectiveVwapRef.toFixed(2)),
          bodyAtrRatio: foConfluence.bodyAtrRatio,
          wickRejectionPct: foConfluence.wickRejectionPct,
          extensionAtr: foConfluence.extensionAtr,
          volumeRatio20: foConfluence.volumeRatio20,
          adx14: foConfluence.adx14,
          adx14Prev: foConfluence.adx14Prev,
          rsi14: foConfluence.rsi14,
        },
      });
    }

    return {
      signalId: `PREC-${item.symbol}-${candidateOptionType}-${Date.now()}`,
      symbol: item.symbol,
      exchange: item.exchange,
      direction: qualified ? (isBull ? 'BUY_CE' : 'BUY_PE') : 'NO_TRADE',
      qualified,
      signalScore,
      minScoreRequired: cfg.min_signal_score,
      statusLabel: chopEval.inDeadZone
        ? 'NO_TRADE'
        : qualified
          ? 'QUALIFIED'
          : matchingCooldown
            ? 'BLOCKED'
            : 'NO_TRADE',
      indicators,
      selectedStrike,
      ruleChecks,
      rejectionReasons,
      foEntryConfluence: foConfluence,
      cooldownActiveUntil: matchingCooldown?.expiresAt || null,
      dataSource,
      scannedAt: ist.iso,
    };
  }

  private async fetchMultiTfCandles(item: PrecisionUniverseItem): Promise<{
    candles5m: LiveCandle[];
    candles15m: LiveCandle[];
    spotPrice: number;
    spotChangePercent: number;
    source: string;
  }> {
    const cached = this.candleCache.get(item.symbol);
    if (cached && Date.now() - cached.fetchedAt < CANDLE_CACHE_TTL_MS) {
      const changePct =
        cached.prevClose > 0 ? ((cached.spotPrice - cached.prevClose) / cached.prevClose) * 100 : 0;
      return {
        candles5m: cached.candles5m,
        candles15m: cached.candles15m,
        spotPrice: cached.spotPrice,
        spotChangePercent: changePct,
        source: cached.source,
      };
    }

    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5000);
      timer.unref?.();
      try {
        const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(
          item.yahooTicker
        )}?interval=5m&range=5d`;
        const res = await fetch(url, {
          signal: controller.signal,
          headers: {
            'User-Agent':
              'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
            Accept: 'application/json',
          },
        });
        if (res.ok) {
          const json: any = await res.json();
          const result = json?.chart?.result?.[0];
          const meta = result?.meta || {};
          const timestamps: number[] = result?.timestamp || [];
          const quote = result?.indicators?.quote?.[0] || {};
          const candles5m: LiveCandle[] = [];
          for (let i = 0; i < timestamps.length; i++) {
            const o = Number(quote.open?.[i]);
            const h = Number(quote.high?.[i]);
            const l = Number(quote.low?.[i]);
            const c = Number(quote.close?.[i]);
            const v = Math.max(0, Number(quote.volume?.[i] || 0));
            if (
              Number.isFinite(o) &&
              Number.isFinite(h) &&
              Number.isFinite(l) &&
              Number.isFinite(c) &&
              c > 0
            ) {
              candles5m.push({
                timestamp: timestamps[i] * 1000,
                open: o,
                high: h,
                low: l,
                close: c,
                volume: v,
              });
            }
          }
          const spotPrice =
            Number(meta.regularMarketPrice) ||
            (candles5m.length > 0 ? candles5m[candles5m.length - 1].close : 0);
          const prevClose = Number(meta.chartPreviousClose || meta.previousClose || spotPrice);
          const candles15m = aggregateCandlesByMinutes(candles5m, 15);
          if (candles5m.length > 0 && spotPrice > 0) {
            this.candleCache.set(item.symbol, {
              fetchedAt: Date.now(),
              candles5m,
              candles15m,
              spotPrice,
              prevClose,
              source: 'LIVE_5M_15M_CHART',
            });
            return {
              candles5m,
              candles15m,
              spotPrice,
              spotChangePercent: prevClose > 0 ? ((spotPrice - prevClose) / prevClose) * 100 : 0,
              source: 'LIVE_5M_15M_CHART',
            };
          }
        }
      } finally {
        clearTimeout(timer);
      }
    } catch {
      // Fallback cleanly
    }

    const live = liveMarketFetcher.getCachedData();
    const fallbackSpot =
      item.symbol === 'NIFTY'
        ? live.nifty?.ltp || 0
        : item.symbol === 'BANKNIFTY'
        ? live.bankNifty?.ltp || 0
        : live.stocks.get(item.symbol)?.ltp || 0;
    const fallbackPct =
      item.symbol === 'NIFTY'
        ? live.nifty?.changePercent || 0
        : item.symbol === 'BANKNIFTY'
        ? live.bankNifty?.changePercent || 0
        : live.stocks.get(item.symbol)?.changePercent || 0;

    return {
      candles5m: [],
      candles15m: [],
      spotPrice: fallbackSpot,
      spotChangePercent: fallbackPct,
      source: 'UNAVAILABLE',
    };
  }

  private async fetchOptionChain(
    item: PrecisionUniverseItem,
    spotPrice: number,
    spotChangePercent: number
  ): Promise<NseOptionChainSnapshot | null> {
    if (item.symbol === 'SENSEX') {
      try {
        const dash = await sensexOptionsEngine.getDashboardData(
          { subscriberId: 'system', email: 'system@profitbull.local', fullName: 'System', role: 'ADMIN' },
          { forceRefresh: false }
        );
        const strikes: NseOptionChainStrikeData[] = [];
        for (const row of dash.optionChain || []) {
          for (const q of [row.ce, row.pe]) {
            if (!q || q.ltp <= 0) continue;
            strikes.push({
              symbol: 'SENSEX',
              expiryDate: q.contract.expiryRaw,
              strikePrice: q.contract.strike,
              optionType: q.contract.optionType,
              tradingsymbol: q.contract.tradingsymbol,
              symboltoken: q.contract.symboltoken,
              lotSize: q.contract.lotSize,
              ltp: q.ltp,
              change: Number((q.ltp - q.prevClose).toFixed(2)),
              changePercent: q.changePct,
              volume: q.volume,
              openInterest: q.openInterest,
              changeInOpenInterest: Math.round((q.openInterest * q.oiChangePct) / 100),
              pchangeInOpenInterest: q.oiChangePct,
              bidPrice: q.bidPrice,
              askPrice: q.askPrice,
              bidQty: q.bidQty,
              askQty: q.askQty,
              impliedVolatility: 0,
            });
          }
        }
        return {
          symbol: 'SENSEX',
          isIndex: true,
          spotPrice: dash.indexQuote.ltp || spotPrice,
          spotChange: dash.indexQuote.change || 0,
          spotChangePercent: dash.indexQuote.changePercent || spotChangePercent,
          expiryDates: dash.contractMaster.selectedExpiry
            ? [dash.contractMaster.selectedExpiry.expiryRaw]
            : [],
          activeExpiry: dash.contractMaster.selectedExpiry?.expiryRaw || null,
          timestamp: dash.lastRefreshedAt,
          fetchedAt: new Date().toISOString(),
          source: strikes.length > 0 ? 'ANGEL_SMARTAPI_LIVE' : 'UNAVAILABLE',
          liveDataAvailable: strikes.length > 0,
          error: strikes.length > 0 ? null : 'SENSEX option chain unavailable',
          strikes,
        };
      } catch {
        return null;
      }
    }

    return nseOptionChainService
      .fetchOptionChain(item.symbol, {
        forceRefresh: false,
        spotPriceHint: spotPrice,
        spotChangePctHint: spotChangePercent,
      })
      .catch(() => null);
  }

  // ============================================================================
  // TRADE EXECUTION WITH LIMIT-WITH-CHASE (BEST BID + 1 TICK, MAX 0.5% FOR 2s)
  // ============================================================================

  public async executeQualifiedSignal(params: {
    symbol: string;
    actor: PrecisionActor;
    overrideEvaluation?: PrecisionSignalEvaluation;
    bypassSessionCheckForPaperSim?: boolean;
  }): Promise<PrecisionTradePosition> {
    this.ensureSchema();
    assertStrategyModuleEnabled('precision_rules_engine');
    const cfg = this.getConfig();
    const ist = getIstDateMeta();
    const symbolUpper = String(params.symbol || '').trim().toUpperCase();
    const dedupeKey = `${params.actor.subscriberId}:${symbolUpper}:${ist.dateStr}`;

    if (this.inFlightExecutions.has(dedupeKey)) {
      throw new Error(`An order for ${symbolUpper} is already being processed.`);
    }

    this.inFlightExecutions.add(dedupeKey);
    try {
      const logAndThrowBlocked = (ruleName: string, reason: string): never => {
        if (!params.bypassSessionCheckForPaperSim) {
          this.logAlert(
            'WARNING',
            'RULE_BLOCKED',
            `BLOCKED [${symbolUpper}] — Failed ${ruleName}`,
            reason
          );
        }
        throw new Error(reason);
      };

      const sessionWindow = getPrecisionSessionWindow(cfg, new Date(), 'NSE');
      if (!sessionWindow.entriesAllowed && !params.bypassSessionCheckForPaperSim) {
        logAndThrowBlocked(
          'Session Time-Window Filter',
          `Entry blocked by IST Time-of-Day Guardrail: ${sessionWindow.reason}`
        );
      }

      const guardrails = this.getDailyGuardrailState(params.actor.subscriberId, ist.dateStr);
      if (guardrails.dailyLossLocked && !params.bypassSessionCheckForPaperSim) {
        logAndThrowBlocked(
          'Daily Loss Limit',
          `Daily Loss Limit (-₹${cfg.daily_max_loss_inr}) breached (MTM: ₹${guardrails.dailyMtmPnl.toFixed(0)}). New orders blocked.`
        );
      }
      if (guardrails.autoTradingLocked && !params.bypassSessionCheckForPaperSim) {
        logAndThrowBlocked(
          'Daily Guardrail Lock',
          `Auto-trading is locked for today: ${guardrails.lockReason || 'Daily guardrail active.'}`
        );
      }
      if (guardrails.consecutiveLossLocked && !params.bypassSessionCheckForPaperSim) {
        logAndThrowBlocked(
          'Consecutive-Loss Cooldown',
          `${cfg.cooldown_after_2_losses_min}-min cooldown active after ${cfg.max_consecutive_losses} consecutive losses (${guardrails.portfolioCooldownRemainingMin}m remaining).`
        );
      }
      if (guardrails.tradeCapReached && !params.bypassSessionCheckForPaperSim) {
        logAndThrowBlocked(
          'Daily Trade Cap',
          `Hard daily trade cap reached (${guardrails.tradesCompleted}/${cfg.max_trades_per_day}).`
        );
      }

      const evaluation =
        params.overrideEvaluation || this.latestEvaluations.get(symbolUpper);
      if (!evaluation || !evaluation.qualified || !evaluation.selectedStrike) {
        const failedLabels = (evaluation?.ruleChecks || [])
          .filter((c) => !c.passed)
          .map((c) => c.label);
        const failedRuleSummary =
          failedLabels.length > 0
            ? failedLabels.join(', ')
            : evaluation && evaluation.signalScore < cfg.min_signal_score
            ? `Signal Scoring Threshold (${evaluation.signalScore} < ${cfg.min_signal_score})`
            : 'Signal Qualification Rules';
        const reason =
          evaluation?.rejectionReasons?.slice(0, 4).join(' | ') ||
          `Signal score below ${cfg.min_signal_score} or entry filters failed.`;
        logAndThrowBlocked(failedRuleSummary, `${symbolUpper} is NOT qualified for entry: ${reason}`);
      }
      if (!evaluation || !evaluation.selectedStrike) {
        throw new Error(`${symbolUpper} evaluation or option strike is unavailable.`);
      }

      // Double-check 100% of active rules cannot be bypassed even via overrideEvaluation
      if (!params.bypassSessionCheckForPaperSim) {
        if (evaluation.indicators?.inNoTradeDeadZone) {
          logAndThrowBlocked(
            'Sideways / Chop Dead-Zone Filter',
            `NO-TRADE DEAD-ZONE LOCKED for ${symbolUpper}: 15m ADX(14)=${evaluation.indicators.adx14_15m ?? 'N/A'} (< ${MTF_15M_ADX_DEADZONE_MIN}) or ATR Squeeze (${evaluation.indicators.atrSqueezeRatio ?? 'N/A'}x).`
          );
        }
        if (evaluation.indicators?.ivCrushDetected) {
          logAndThrowBlocked(
            'Option Chain ATM IV Crush Guard',
            `Fresh option buying blocked for ${symbolUpper}: ATM Implied Volatility crush detected (${evaluation.indicators.atmIv ?? 'N/A'}%).`
          );
        }
        if (
          cfg.require_candle_close_confirmation &&
          evaluation.indicators &&
          evaluation.indicators.candleCloseConfirmed === false
        ) {
          logAndThrowBlocked(
            'Candle-Close Confirmation',
            `Candle-Close Confirmation failed for ${symbolUpper} (5m close ${evaluation.indicators.close5m} vs open ${evaluation.indicators.open5m}).`
          );
        }
        if (
          cfg.sideways_market_filter_enabled &&
          evaluation.indicators &&
          evaluation.indicators.adx14_5m <= cfg.adx_min_threshold
        ) {
          logAndThrowBlocked(
            'Sideways-Market Filter',
            `Sideways-Market Filter blocked ${symbolUpper}: 5m ADX(14) ${evaluation.indicators.adx14_5m} <= minimum ${cfg.adx_min_threshold}.`
          );
        }
        if (evaluation.signalScore < cfg.min_signal_score) {
          logAndThrowBlocked(
            'Signal Scoring Threshold',
            `Signal Score ${evaluation.signalScore}/100 is below configured threshold ${cfg.min_signal_score}/100.`
          );
        }
      }

      const strike = evaluation.selectedStrike!;

      // Enforce 15-minute symbol/strike re-entry cooldown after SL hit
      if (!params.bypassSessionCheckForPaperSim) {
        const symKey = `${symbolUpper}:${strike.optionType}`;
        const strikeKey = `${symbolUpper}:${strike.strikePrice}:${strike.optionType}`;
        const activeSymbolCooldown = guardrails.activeCooldowns.find(
          (c) => c.key === symKey || c.key === strikeKey || c.direction === 'ALL'
        );
        if (activeSymbolCooldown) {
          logAndThrowBlocked(
            '15-Min SL Re-Entry Cooldown',
            `Re-entry blocked for ${symbolUpper} ${strike.strikePrice}${strike.optionType}: cooldown active (${activeSymbolCooldown.remainingMinutes}m remaining until ${activeSymbolCooldown.expiresAt}).`
          );
        }

        // Expiry Day Contract Shift Guard: never execute current-week ATM/OTM after 13:30 IST on expiry day
        if (
          cfg.expiry_rollover_to_next_week &&
          sessionWindow.isExpiryRolloverWindow &&
          isExpiryTodayIst(strike.expiryDate, ist.dateStr)
        ) {
          logAndThrowBlocked(
            'Expiry Day Contract Shift (13:30 IST)',
            `Current-week expiry contract (${strike.expiryDate}) blocked after 13:30 IST on expiry day. Route to Next-Week Expiry contract only.`
          );
        }
      }

      // Enforce Minimum 1:2 Risk-Reward Ratio (never bypassable)
      const requiredMinRr = Math.max(2.0, Number(cfg.min_risk_reward_ratio || 2.0));
      const strikeRisk = Math.max(0.5, Number((strike.ltp - strike.initialSlPremium).toFixed(2)));
      const strikeTarget =
        strike.targetPremium ?? roundToTick(strike.ltp + strikeRisk * requiredMinRr);
      const actualRr = Number(((strikeTarget - strike.ltp) / strikeRisk).toFixed(2));
      if (!params.bypassSessionCheckForPaperSim && actualRr < requiredMinRr) {
        logAndThrowBlocked(
          `Minimum 1:${requiredMinRr} Risk-Reward Ratio`,
          `Risk-Reward ratio 1:${actualRr} is below mandatory minimum 1:${requiredMinRr} (Entry ₹${strike.ltp}, SL ₹${strike.initialSlPremium}, Target ₹${strikeTarget}).`
        );
      }

      // Strict Liquidity & Spread Check: Bid-Ask spread <= 0.5% of premium + minimum 1-min volume
      const liquidityGate = evaluateStrictLiquidityAndSpread({
        bidAskSpreadPct: strike.bidAskSpreadPct,
        configuredMaxSpreadPct: cfg.max_bid_ask_spread_pct,
        optionVolume: strike.volume,
        underlying5mVolume: evaluation.indicators?.current5mVolume,
      });
      if (!liquidityGate.spreadPassed) {
        logAndThrowBlocked(
          'Strict Bid-Ask Spread Filter (≤ 0.5%)',
          `Order rejected: Bid-Ask spread ${strike.bidAskSpreadPct}% exceeds strict maximum allowed ${liquidityGate.effectiveMaxSpreadPct}%.`
        );
      }
      if (!params.bypassSessionCheckForPaperSim && !liquidityGate.volumePassed) {
        logAndThrowBlocked(
          'Strict Liquidity (Minimum 1-Min Volume)',
          `Order rejected: ${liquidityGate.detail}`
        );
      }

      const db = getDb();
      const simFlag = params.bypassSessionCheckForPaperSim ? 1 : 0;
      const openCountRow = db
        .prepare(
          `SELECT COUNT(*) AS cnt FROM Precision_Engine_Trades
           WHERE subscriber_id = ? AND status = 'OPEN' AND is_simulation = ?`
        )
        .get(params.actor.subscriberId, simFlag) as { cnt: number } | undefined;
      const activeOpenCount = Number(openCountRow?.cnt || 0);
      const concurrentGate = canOpenNewConcurrentTrade(
        activeOpenCount,
        cfg.max_concurrent_trades ?? DEFAULT_MAX_CONCURRENT_TRADES
      );
      if (!concurrentGate.allowed) {
        logAndThrowBlocked('Concurrent Trade Limit', concurrentGate.reason!);
      }

      if (!params.bypassSessionCheckForPaperSim) {
        const existingOpen = db
          .prepare(
            `SELECT id FROM Precision_Engine_Trades
             WHERE subscriber_id = ? AND symbol = ? AND status = 'OPEN' AND is_simulation = 0 LIMIT 1`
          )
          .get(params.actor.subscriberId, symbolUpper) as { id: string } | undefined;
        if (existingOpen) {
          throw new Error(`An open Precision position already exists for ${symbolUpper}.`);
        }
      }

      // Compute Limit-with-Chase price (Best Bid + 1 tick, max 0.5% chase for 2s)
      const chaseQuote = computeLimitWithChaseQuote({
        bidPrice: strike.bidPrice,
        askPrice: strike.askPrice,
        ltp: strike.ltp,
        tickOffset: cfg.limit_chase_tick_offset,
        maxChasePct: cfg.limit_chase_max_pct,
      });

      let entryPrice =
        cfg.order_execution_type === 'LIMIT_WITH_CHASE'
          ? chaseQuote.expectedFillPrice
          : strike.ltp;
      let executionMethod: PrecisionTradePosition['executionMethod'] =
        cfg.order_execution_type === 'LIMIT_WITH_CHASE'
          ? params.bypassSessionCheckForPaperSim || cfg.trading_mode !== 'LIVE'
            ? 'PAPER_LIMIT_CHASE'
            : 'LIMIT_WITH_CHASE'
          : 'MARKET';

      let resolvedTradingsymbol = strike.tradingsymbol;
      let resolvedToken = strike.symboltoken;
      let brokerOrderId: string | null = null;
      // Staged 2 + 1 + 1 Lot Scaling + automatic 50% size reduction when daily realized profit >= +4% of capital
      const baseLots =
        cfg.custom_lot_size_override !== null && cfg.custom_lot_size_override !== undefined
          ? Math.max(1, Math.min(STAGED_MAX_LOTS_PER_TRADE, Math.round(cfg.custom_lot_size_override)))
          : TRANCHE_1_INITIAL_LOTS;
      const reduceSizing50Pct = Boolean(
        !params.bypassSessionCheckForPaperSim && guardrails.profitSizingReduced50Pct
      );
      const lots = applyProfitLockLotReduction(baseLots, reduceSizing50Pct);
      const lotSize = strike.lotSize;
      const quantity = lots * lotSize;

      const brokerCtx: AngelBrokerSessionContext = {
        role: params.actor.role,
        subscriberEmail: params.actor.role === 'SUBSCRIBER' ? params.actor.email : undefined,
      };

      // MASTER LIVE SAFETY ENFORCEMENT
      if (cfg.trading_mode === 'LIVE' && !params.bypassSessionCheckForPaperSim) {
        const liveSafety = this.evaluateLiveSafety();
        if (!liveSafety.liveOrderExecutionAllowed) {
          logAndThrowBlocked(
            'Live Static IP / Angel One SmartAPI Verification',
            `LIVE ORDER BLOCKED: ${liveSafety.blockingReasons.join(' ')}`
          );
        }

        const resolved = await angelBrokerService.resolveContractToken(
          `${symbolUpper} ${strike.strikePrice} ${strike.optionType}`,
          strike.exchange,
          resolvedToken || undefined,
          brokerCtx
        );
        if (!resolved.resolved || !resolved.symboltoken) {
          throw new Error(
            `Unable to resolve Angel One ${strike.exchange} contract for ${symbolUpper} ${strike.strikePrice} ${strike.optionType}.`
          );
        }
        resolvedToken = resolved.symboltoken;
        resolvedTradingsymbol = resolved.tradingsymbol;

        const orderRes = await angelBrokerService.placeOrderLive(
          {
            symbol: resolvedTradingsymbol,
            exchange: strike.exchange,
            symboltoken: resolvedToken,
            side: 'BUY',
            quantity: lots * (resolved.lotsize || lotSize),
            ordertype: cfg.order_execution_type === 'LIMIT_WITH_CHASE' ? 'LIMIT' : 'MARKET',
            producttype: 'INTRADAY',
            variety: 'NORMAL',
            duration: 'DAY',
            price:
              cfg.order_execution_type === 'LIMIT_WITH_CHASE'
                ? chaseQuote.maxChasePrice
                : entryPrice,
            orderPurpose: 'ENTRY',
            idempotencyKey: `PREC-BUY-${params.actor.subscriberId}-${resolvedTradingsymbol}-${ist.dateStr}-${Date.now()}`,
          },
          brokerCtx
        );
        if (!orderRes.success || !orderRes.isRealBrokerOrder || !orderRes.orderId) {
          throw new Error(
            `Angel One SmartAPI order rejected: ${orderRes.message || orderRes.errorCode || 'Unknown error'}`
          );
        }
        brokerOrderId = orderRes.orderId;
        if (orderRes.executionPrice > 0) {
          entryPrice = roundToTick(orderRes.executionPrice);
        }
      } else {
        brokerOrderId = `PAPER-LMT-${crypto.randomUUID().slice(0, 6).toUpperCase()}`;
      }

      const initialRiskPerUnit = Math.max(
        0.5,
        Number((entryPrice - strike.initialSlPremium).toFixed(2))
      );
      const initialStopLoss = roundToTick(Math.max(TICK_SIZE, entryPrice - initialRiskPerUnit));
      const stage1TriggerPrice = roundToTick(entryPrice + initialRiskPerUnit); // 1:1 R:R
      const stage2TriggerPrice = roundToTick(
        entryPrice + initialRiskPerUnit * cfg.partial_book_50pct_at_rr
      ); // 1:1.5 R:R
      const targetPrice = roundToTick(
        entryPrice + initialRiskPerUnit * Math.max(2.0, Number(cfg.min_risk_reward_ratio || 2.0))
      );
      const trailingSlEnabled = cfg.trailing_sl_enabled !== false;

      const initialTrancheState = createInitialTrancheState(
        entryPrice,
        evaluation.indicators?.spotPrice ?? null,
        lots
      );
      // If +4% daily realized profit sizing reduction is active, halve the total staged budget too (4 -> 2 lots max)
      if (reduceSizing50Pct) {
        const reducedMaxBudget = applyProfitLockLotReduction(STAGED_MAX_LOTS_PER_TRADE, true);
        initialTrancheState.reserve_lots = Math.max(0, reducedMaxBudget - initialTrancheState.active_lots);
      }

      const tradeId = `PRC-${crypto.randomUUID().slice(0, 10).toUpperCase()}`;
      const effectiveMode = params.bypassSessionCheckForPaperSim ? 'PAPER_FIRST_5_DAYS' : cfg.trading_mode;

      // Broker-Side Execution Failsafe: Immediately place protective SL order (SL / STOPLOSS_LIMIT) upon entry fill
      let protectiveSlOrderId: string | null = null;
      try {
        const psl = await angelBrokerService.placeProtectiveStopLossOrderLive(
          {
            tradeId,
            tradingsymbol: resolvedTradingsymbol,
            symboltoken: resolvedToken || undefined,
            positionSide: 'BUY',
            quantity,
            lots,
            exchange: strike.exchange,
            stopLossPrice: initialStopLoss,
            targetPrice,
            producttype: 'INTRADAY',
            executionMode:
              effectiveMode === 'LIVE' && !params.bypassSessionCheckForPaperSim
                ? 'BROKER_LIVE'
                : 'PAPER_TRADING',
          },
          brokerCtx
        );
        protectiveSlOrderId = psl.orderId || null;
      } catch {
        protectiveSlOrderId = null;
      }

      const trade: PrecisionTradePosition = {
        id: tradeId,
        subscriberId: params.actor.subscriberId,
        subscriberEmail: params.actor.email,
        tradeDate: ist.dateStr,
        tradingMode: effectiveMode,
        symbol: symbolUpper,
        exchange: strike.exchange,
        tradingsymbol: resolvedTradingsymbol,
        symboltoken: resolvedToken,
        optionType: strike.optionType,
        strikePrice: strike.strikePrice,
        moneyness: strike.moneyness,
        expiryDate: strike.expiryDate,
        lotSize,
        initialLots: lots,
        initialQuantity: quantity,
        remainingLots: lots,
        remainingQuantity: quantity,
        bookedPartialLots: 0,
        bookedPartialQuantity: 0,
        entryPrice,
        currentPremium: entryPrice,
        highestPremium: entryPrice,
        atr14AtEntry: evaluation.indicators.atr14_5m,
        initialStopLoss,
        initialRiskPerUnit,
        activeStopLoss: initialStopLoss,
        targetPrice,
        trailingSlEnabled,
        chandelierStopPrice: null,
        stage1TriggerPrice,
        stage2TriggerPrice,
        exitStage: 'INITIAL_ATR_SL',
        candlesElapsed: 0,
        reachedHalfR: false,
        executionMethod,
        partialBookedAt: null,
        partialBookedPrice: null,
        realizedPartialPnl: 0,
        currentEma9_5m: evaluation.indicators.ema9_5m || null,
        lastClosed5mClose: evaluation.indicators.close5m || null,
        signalScore: evaluation.signalScore,
        unrealizedPnl: 0,
        totalPnl: 0,
        pnlPercent: 0,
        status: 'OPEN',
        brokerOrderId,
        protectiveSlOrderId,
        partialBrokerOrderId: null,
        exitBrokerOrderId: null,
        entryTime: ist.iso,
        exitTime: null,
        exitPrice: null,
        exitReason: null,
        isSimulation: Boolean(params.bypassSessionCheckForPaperSim),
        tranche_stage: initialTrancheState.tranche_stage,
        active_lots: initialTrancheState.active_lots,
        reserve_lots: initialTrancheState.reserve_lots,
        weighted_avg_price: initialTrancheState.weighted_avg_price,
        tranche_completed_keys: initialTrancheState.completed_tranche_keys,
      };

      db.prepare(
        `INSERT INTO Precision_Engine_Trades (
          id, subscriber_id, subscriber_email, trade_date, trading_mode,
          symbol, exchange, tradingsymbol, symboltoken, option_type,
          strike_price, moneyness, expiry_date, lot_size,
          initial_lots, initial_quantity, remaining_lots, remaining_quantity,
          booked_partial_lots, booked_partial_quantity,
          entry_price, current_premium, highest_premium, atr14_at_entry,
          initial_stop_loss, initial_risk_per_unit, active_stop_loss, target_price, trailing_sl_enabled, chandelier_stop_price,
          stage1_trigger_price, stage2_trigger_price, exit_stage,
          candles_elapsed, reached_half_r, execution_method,
          partial_booked_at, partial_booked_price, realized_partial_pnl,
          current_ema9_5m, last_closed_5m_close, signal_score,
          unrealized_pnl, total_pnl, pnl_percent, status,
          broker_order_id, protective_sl_order_id, partial_broker_order_id, exit_broker_order_id,
          entry_time, exit_time, exit_price, exit_reason, is_simulation,
          tranche_state_json
        ) VALUES (
          ?, ?, ?, ?, ?,
          ?, ?, ?, ?, ?,
          ?, ?, ?, ?,
          ?, ?, ?, ?,
          ?, ?,
          ?, ?, ?, ?,
          ?, ?, ?, ?, ?, ?,
          ?, ?, ?,
          ?, ?, ?,
          ?, ?, ?,
          ?, ?, ?,
          ?, ?, ?, ?,
          ?, ?, ?, ?,
          ?, ?, ?, ?, ?,
          ?
        )`
      ).run(
        trade.id,
        trade.subscriberId,
        trade.subscriberEmail,
        trade.tradeDate,
        trade.tradingMode,
        trade.symbol,
        trade.exchange,
        trade.tradingsymbol,
        trade.symboltoken,
        trade.optionType,
        trade.strikePrice,
        trade.moneyness,
        trade.expiryDate,
        trade.lotSize,
        trade.initialLots,
        trade.initialQuantity,
        trade.remainingLots,
        trade.remainingQuantity,
        trade.bookedPartialLots,
        trade.bookedPartialQuantity,
        trade.entryPrice,
        trade.currentPremium,
        trade.highestPremium,
        trade.atr14AtEntry,
        trade.initialStopLoss,
        trade.initialRiskPerUnit,
        trade.activeStopLoss,
        trade.targetPrice ?? null,
        trade.trailingSlEnabled !== false ? 1 : 0,
        trade.chandelierStopPrice,
        trade.stage1TriggerPrice,
        trade.stage2TriggerPrice,
        trade.exitStage,
        trade.candlesElapsed,
        trade.reachedHalfR ? 1 : 0,
        trade.executionMethod,
        trade.partialBookedAt,
        trade.partialBookedPrice,
        trade.realizedPartialPnl,
        trade.currentEma9_5m,
        trade.lastClosed5mClose,
        trade.signalScore,
        trade.unrealizedPnl,
        trade.totalPnl,
        trade.pnlPercent,
        trade.status,
        trade.brokerOrderId,
        trade.protectiveSlOrderId ?? null,
        trade.partialBrokerOrderId,
        trade.exitBrokerOrderId,
        trade.entryTime,
        trade.exitTime,
        trade.exitPrice,
        trade.exitReason,
        trade.isSimulation ? 1 : 0,
        JSON.stringify(initialTrancheState)
      );

      if (!params.bypassSessionCheckForPaperSim) {
        const modeLabel = trade.tradingMode === 'LIVE' ? 'ANGEL ONE LIVE' : 'PAPER MODE';
        const sizeNote = reduceSizing50Pct ? ` [50% Profit-Lock Size Reduction Active]` : '';
        this.logAlert(
          'INFO',
          'AUTO_EXECUTION',
          `EXECUTED [${modeLabel}] ${trade.tradingsymbol} — Tranche 1 (${trade.initialLots} lots, ${initialTrancheState.reserve_lots} reserve)${sizeNote} · Entry Order: ${trade.brokerOrderId || 'N/A'} · Broker SL Order: ${trade.protectiveSlOrderId || 'LOCAL'}`,
          `Qty: ${trade.initialQuantity} (${trade.initialLots} lots) @ ₹${trade.entryPrice} | SL: ₹${trade.activeStopLoss} | Target: ₹${trade.targetPrice} (1:${requiredMinRr} R:R) | Trailing SL: ${trade.trailingSlEnabled ? 'ON' : 'OFF'}`
        );
      }

      return trade;
    } finally {
      this.inFlightExecutions.delete(dedupeKey);
    }
  }

  // ============================================================================
  // DYNAMIC EXITS: 1.5x ATR SL, 1:1 BE+CHARGES, 1:1.5 50% BOOK,
  // 9-EMA OR 1.0x ATR CHANDELIER TRAIL, & 8-CANDLE +0.5R TIME EXIT
  // ============================================================================

  private readPersistedTrancheState(trade: PrecisionTradePosition): StagedTrancheState {
    const db = getDb();
    const row = db
      .prepare(`SELECT tranche_state_json FROM Precision_Engine_Trades WHERE id = ? LIMIT 1`)
      .get(trade.id) as { tranche_state_json?: string | null } | undefined;
    let parsed: Partial<StagedTrancheState> | null = null;
    if (row?.tranche_state_json) {
      try {
        parsed = JSON.parse(row.tranche_state_json) as Partial<StagedTrancheState>;
      } catch {
        parsed = null;
      }
    }
    return normalizeTrancheState(parsed, trade.entryPrice, trade.remainingLots || trade.initialLots);
  }

  public async processPositionTick(params: {
    trade: PrecisionTradePosition;
    currentPremium: number;
    currentSpotPrice?: number | null;
    trendValid?: boolean;
    momentumActive?: boolean;
    currentEma9_5m?: number | null;
    currentSupertrend5m?: 'GREEN' | 'RED' | 'NEUTRAL' | null;
    closed5mCandleClose?: number | null;
    currentAtr14_5m?: number | null;
    candlesElapsedOverride?: number;
    forceCloseStatus?: PrecisionTradePosition['status'];
    forceCloseReason?: string;
  }): Promise<{
    trade: PrecisionTradePosition;
    events: string[];
  }> {
    this.ensureSchema();
    const cfg = this.getConfig();
    const nowIso = new Date().toISOString();
    const events: string[] = [];

    const trade: PrecisionTradePosition = { ...params.trade };
    if (trade.status !== 'OPEN') return { trade, events };

    const ltp = roundToTick(params.currentPremium);
    trade.currentPremium = ltp;
    trade.highestPremium = Math.max(trade.highestPremium, ltp);

    // Track candles elapsed since entry (1 candle = 5 minutes)
    const elapsedMinutes = Math.max(0, (Date.now() - Date.parse(trade.entryTime)) / 60000);
    const computedCandles = Math.max(trade.candlesElapsed, Math.floor(elapsedMinutes / 5));
    trade.candlesElapsed =
      typeof params.candlesElapsedOverride === 'number'
        ? Math.max(0, Math.floor(params.candlesElapsedOverride))
        : computedCandles;

    // Check whether trade ever reached +0.5R
    const halfRTrigger = roundToTick(
      trade.entryPrice + trade.initialRiskPerUnit * cfg.time_exit_min_rr
    );
    if (trade.highestPremium >= halfRTrigger) {
      trade.reachedHalfR = true;
    }

    if (typeof params.currentEma9_5m === 'number' && params.currentEma9_5m > 0) {
      trade.currentEma9_5m = Number(params.currentEma9_5m.toFixed(2));
    }
    if (typeof params.closed5mCandleClose === 'number' && params.closed5mCandleClose > 0) {
      trade.lastClosed5mClose = Number(params.closed5mCandleClose.toFixed(2));
    }

    const brokerCtx: AngelBrokerSessionContext = {
      role: trade.subscriberId === 'admin' ? 'ADMIN' : 'SUBSCRIBER',
      subscriberEmail: trade.subscriberId === 'admin' ? undefined : trade.subscriberEmail,
    };
    const isLiveOrder = trade.tradingMode === 'LIVE' && !trade.isSimulation;

    const syncBrokerProtectiveSl = async (newSl: number, qty: number, lotsCount: number): Promise<void> => {
      if (qty <= 0) return;
      try {
        const res = await angelBrokerService.syncProtectiveStopLossOrderLive(
          {
            tradeId: trade.id,
            existingOrderId: trade.protectiveSlOrderId,
            tradingsymbol: trade.tradingsymbol,
            symboltoken: trade.symboltoken || undefined,
            positionSide: 'BUY',
            quantity: qty,
            lots: lotsCount,
            exchange: trade.exchange,
            stopLossPrice: newSl,
            targetPrice: trade.targetPrice || roundToTick(trade.entryPrice + trade.initialRiskPerUnit * 2),
            producttype: 'INTRADAY',
            executionMode: isLiveOrder ? 'BROKER_LIVE' : 'PAPER_TRADING',
          },
          brokerCtx
        );
        if (res.orderId) {
          trade.protectiveSlOrderId = res.orderId;
        }
      } catch {
        // Non-fatal: local SL enforcement still protects the position
      }
    };

    const placeBrokerSellIfLive = async (
      sellQty: number,
      purpose: 'PARTIAL' | 'EXIT'
    ): Promise<{ orderId: string | null; fillPrice: number }> => {
      if (!isLiveOrder) {
        if (purpose === 'EXIT') {
          angelBrokerService.clearProtectiveStopLossOrder(trade.id);
        }
        return {
          orderId: `PAPER-${purpose}-${crypto.randomUUID().slice(0, 6).toUpperCase()}`,
          fillPrice: ltp,
        };
      }
      if (purpose === 'EXIT') {
        const cancelRes = await angelBrokerService
          .cancelProtectiveStopLossOrderLive(trade.id, trade.protectiveSlOrderId, brokerCtx)
          .catch(() => ({ alreadyExecuted: false, orderId: null, averagePrice: 0 }));
        if (cancelRes.alreadyExecuted) {
          return {
            orderId: cancelRes.orderId,
            fillPrice: cancelRes.averagePrice > 0 ? roundToTick(cancelRes.averagePrice) : ltp,
          };
        }
      }
      if (!trade.symboltoken) return { orderId: null, fillPrice: ltp };
      const res = await angelBrokerService
        .placeOrderLive(
          {
            symbol: trade.tradingsymbol,
            exchange: trade.exchange,
            symboltoken: trade.symboltoken,
            side: 'SELL',
            quantity: sellQty,
            ordertype: 'MARKET',
            producttype: 'INTRADAY',
            variety: 'NORMAL',
            duration: 'DAY',
            price: ltp,
            orderPurpose: purpose === 'PARTIAL' ? 'TARGET_EXIT' : 'SQUARE_OFF',
            idempotencyKey: `PREC-${purpose}-${trade.id}-${sellQty}-${Date.now()}`,
          },
          brokerCtx
        )
        .catch(() => null);
      return {
        orderId: res?.orderId || null,
        fillPrice: res?.executionPrice && res.executionPrice > 0 ? roundToTick(res.executionPrice) : ltp,
      };
    };

    const placeTrancheBuyAddOn = async (
      addQty: number,
      idempotencyKey: string
    ): Promise<{ ok: boolean; orderId: string | null; fillPrice: number }> => {
      if (!isLiveOrder) {
        return {
          ok: true,
          orderId: `PAPER-ADD-${idempotencyKey}`,
          fillPrice: ltp,
        };
      }
      if (!trade.symboltoken) {
        return { ok: false, orderId: null, fillPrice: ltp };
      }
      const liveSafety = this.evaluateLiveSafety();
      if (!liveSafety.liveOrderExecutionAllowed) {
        return { ok: false, orderId: null, fillPrice: ltp };
      }
      const res = await angelBrokerService
        .placeOrderLive(
          {
            symbol: trade.tradingsymbol,
            exchange: trade.exchange,
            symboltoken: trade.symboltoken,
            side: 'BUY',
            quantity: addQty,
            ordertype: 'MARKET',
            producttype: 'INTRADAY',
            variety: 'NORMAL',
            duration: 'DAY',
            price: ltp,
            orderPurpose: 'ENTRY',
            idempotencyKey,
          },
          brokerCtx
        )
        .catch(() => null);

      if (!res?.success || !res.isRealBrokerOrder || !res.orderId) {
        return { ok: false, orderId: null, fillPrice: ltp };
      }
      return {
        ok: true,
        orderId: res.orderId,
        fillPrice: res.executionPrice > 0 ? roundToTick(res.executionPrice) : ltp,
      };
    };

    // Force close override
    if (params.forceCloseStatus) {
      const sellRes = await placeBrokerSellIfLive(trade.remainingQuantity, 'EXIT');
      const exitFill = sellRes.fillPrice;
      const finalRemainingPnl = (exitFill - trade.entryPrice) * trade.remainingQuantity;
      trade.unrealizedPnl = 0;
      trade.totalPnl = Number((trade.realizedPartialPnl + finalRemainingPnl).toFixed(2));
      const initialNotional = Math.max(1, trade.entryPrice * trade.initialQuantity);
      trade.pnlPercent = Number(((trade.totalPnl / initialNotional) * 100).toFixed(2));
      trade.status = params.forceCloseStatus;
      trade.exitPrice = exitFill;
      trade.exitTime = nowIso;
      trade.exitBrokerOrderId = sellRes.orderId;
      trade.exitReason = params.forceCloseReason || `Closed (${params.forceCloseStatus})`;
      trade.remainingLots = 0;
      trade.remainingQuantity = 0;
      events.push(trade.exitReason);
      this.persistTradeUpdate(trade);
      if (!trade.isSimulation) {
        this.recordTradeClosedStats(trade);
      }
      return { trade, events };
    }

    let slModifiedOnTick = false;

    // ========================================================================
    // STAGED 2 + 1 + 1 WIN-SIDE PYRAMIDING (Tranche 2 & Tranche 3)
    // Hard cap: 4 Lots per trade_id | Strictly disabled in loss (no avg down)
    // ========================================================================
    {
      const persistedState = this.readPersistedTrancheState(trade);
      const inferredTrendValid =
        typeof params.trendValid === 'boolean'
          ? params.trendValid
          : trade.currentEma9_5m && trade.lastClosed5mClose
            ? trade.optionType === 'CE'
              ? trade.lastClosed5mClose >= trade.currentEma9_5m
              : trade.lastClosed5mClose <= trade.currentEma9_5m
            : ltp > persistedState.tranche1_entry_price;
      const inferredMomentumActive =
        typeof params.momentumActive === 'boolean'
          ? params.momentumActive
          : inferredTrendValid && ltp >= trade.highestPremium * 0.985;

      const scaleDecision = evaluateNextTrancheScale({
        tradeId: trade.id,
        state: persistedState,
        currentPremium: ltp,
        optionType: trade.optionType,
        currentSpotPrice: params.currentSpotPrice ?? null,
        atr14Underlying:
          typeof params.currentAtr14_5m === 'number' && params.currentAtr14_5m > 0
            ? params.currentAtr14_5m
            : trade.atr14AtEntry,
        trendValid: inferredTrendValid,
        momentumActive: inferredMomentumActive,
        currentStopLoss: trade.activeStopLoss,
      });

      if (
        scaleDecision.shouldAdd &&
        scaleDecision.addLots &&
        scaleDecision.nextStage &&
        scaleDecision.idempotencyKey &&
        !this.inFlightTrancheAdds.has(scaleDecision.idempotencyKey)
      ) {
        const idemKey = scaleDecision.idempotencyKey;
        this.inFlightTrancheAdds.add(idemKey);
        try {
          const freshState = this.readPersistedTrancheState(trade);
          if (
            !freshState.completed_tranche_keys.includes(idemKey) &&
            freshState.active_lots + scaleDecision.addLots <= STAGED_MAX_LOTS_PER_TRADE
          ) {
            const addQty = scaleDecision.addLots * trade.lotSize;
            const buyRes = await placeTrancheBuyAddOn(addQty, idemKey);
            if (buyRes.ok) {
              const { nextState, newStopLoss } = applyTrancheFill(
                freshState,
                scaleDecision,
                buyRes.fillPrice,
                buyRes.orderId,
                trade.activeStopLoss,
                nowIso
              );

              trade.initialLots = nextState.active_lots;
              trade.initialQuantity = nextState.active_lots * trade.lotSize;
              trade.remainingLots = Math.max(0, nextState.active_lots - trade.bookedPartialLots);
              trade.remainingQuantity = trade.remainingLots * trade.lotSize;
              trade.entryPrice = nextState.weighted_avg_price;
              trade.activeStopLoss = Math.max(trade.activeStopLoss, newStopLoss);
              trade.tranche_stage = nextState.tranche_stage;
              trade.active_lots = nextState.active_lots;
              trade.reserve_lots = nextState.reserve_lots;
              trade.weighted_avg_price = nextState.weighted_avg_price;
              trade.tranche_completed_keys = nextState.completed_tranche_keys;
              slModifiedOnTick = true;

              const db = getDb();
              db.prepare(
                `UPDATE Precision_Engine_Trades
                 SET initial_lots = ?, initial_quantity = ?,
                     remaining_lots = ?, remaining_quantity = ?,
                     entry_price = ?, active_stop_loss = ?,
                     tranche_state_json = ?
                 WHERE id = ?`
              ).run(
                trade.initialLots,
                trade.initialQuantity,
                trade.remainingLots,
                trade.remainingQuantity,
                trade.entryPrice,
                trade.activeStopLoss,
                JSON.stringify(nextState),
                trade.id
              );

              const slLabel =
                nextState.tranche_stage === 2
                  ? 'Weighted Avg +2% (Breakeven+Charges)'
                  : 'Weighted Avg +15% Net Gain Lock';
              const msg = `Tranche ${nextState.tranche_stage} (+${scaleDecision.addLots} Lot -> ${nextState.active_lots} Lots, ${nextState.reserve_lots} reserve) filled @ ₹${buyRes.fillPrice} [${idemKey}]. Weighted Avg: ₹${nextState.weighted_avg_price}, SL shifted to ₹${trade.activeStopLoss} (${slLabel}).`;
              events.push(msg);
              this.logAlert(
                'INFO',
                'AUTO_EXECUTION',
                `${trade.tradingsymbol} — ${msg}`,
                `TradeId=${trade.id} | OrderId=${buyRes.orderId || 'N/A'} | Trigger=${scaleDecision.triggerMetric || scaleDecision.reason}`
              );
            }
          }
        } finally {
          this.inFlightTrancheAdds.delete(idemKey);
        }
      } else {
        trade.tranche_stage = persistedState.tranche_stage;
        trade.active_lots = persistedState.active_lots;
        trade.reserve_lots = persistedState.reserve_lots;
        trade.weighted_avg_price = persistedState.weighted_avg_price;
        trade.tranche_completed_keys = persistedState.completed_tranche_keys;
      }
    }

    const trailingActive = trade.trailingSlEnabled !== false && cfg.trailing_sl_enabled !== false;

    // STAGE 1: Cost-to-Cost Breakeven Lock (Entry + estimated brokerage/taxes) at 1:1 R:R
    if (trailingActive && trade.exitStage === 'INITIAL_ATR_SL' && ltp >= trade.stage1TriggerPrice) {
      const beBuffer = estimateBrokerageBufferPerUnit(
        trade.entryPrice,
        trade.initialQuantity,
        cfg.breakeven_plus_inr
      );
      const breakevenSl = roundToTick(trade.entryPrice + beBuffer);
      if (breakevenSl > trade.activeStopLoss) {
        trade.activeStopLoss = breakevenSl;
        slModifiedOnTick = true;
      }
      trade.exitStage = 'STAGE_1_BREAKEVEN_PLUS_2';
      const msg = `Stage 1 (1:1 R:R hit @ ₹${ltp}): Cost-to-Cost Breakeven SL locked at ₹${trade.activeStopLoss} (Entry + brokerage/taxes).`;
      events.push(msg);
      this.logAlert('INFO', 'EXIT_STAGE', `${trade.tradingsymbol} — ${msg}`, `TradeId=${trade.id}`);
    }

    // STAGE 2: Partial Booking 50% at 1:1.5 R:R + Activate Runner Trail (9-EMA / Supertrend / 1.0x ATR Chandelier)
    if (
      trailingActive &&
      (trade.exitStage === 'INITIAL_ATR_SL' || trade.exitStage === 'STAGE_1_BREAKEVEN_PLUS_2') &&
      ltp >= trade.stage2TriggerPrice
    ) {
      const split = computePartialBookingLots(trade.remainingLots, trade.lotSize);
      const beBuffer = estimateBrokerageBufferPerUnit(
        trade.entryPrice,
        trade.initialQuantity,
        cfg.breakeven_plus_inr
      );
      const protectedSl = roundToTick(
        Math.max(trade.entryPrice + beBuffer, trade.entryPrice + trade.initialRiskPerUnit * 0.5)
      );

      if (split.partialQuantity > 0) {
        const partialSell = await placeBrokerSellIfLive(split.partialQuantity, 'PARTIAL');
        const bookedPnl = Number(((partialSell.fillPrice - trade.entryPrice) * split.partialQuantity).toFixed(2));
        trade.bookedPartialLots += split.partialLots;
        trade.bookedPartialQuantity += split.partialQuantity;
        trade.remainingLots = split.afterLots;
        trade.remainingQuantity = split.afterQuantity;
        trade.partialBookedAt = nowIso;
        trade.partialBookedPrice = partialSell.fillPrice;
        trade.partialBrokerOrderId = partialSell.orderId;
        trade.realizedPartialPnl = Number((trade.realizedPartialPnl + bookedPnl).toFixed(2));
        trade.activeStopLoss = Math.max(trade.activeStopLoss, protectedSl);
        trade.exitStage = 'STAGE_3_5M_EMA9_RUNNER';
        slModifiedOnTick = true;

        const msg = `Stage 2 (1:${cfg.partial_book_50pct_at_rr} R:R hit @ ₹${ltp}): Booked 50% (${split.partialLots} lots / ${split.partialQuantity} qty, +₹${bookedPnl.toFixed(0)}). Remaining 50% trailing via 9-EMA / Supertrend / ${cfg.chandelier_atr_multiplier}x ATR Chandelier.`;
        events.push(msg);
        this.logAlert('INFO', 'EXIT_STAGE', `${trade.tradingsymbol} — ${msg}`, `TradeId=${trade.id}`);
      } else {
        trade.activeStopLoss = Math.max(trade.activeStopLoss, protectedSl);
        trade.partialBookedAt = nowIso;
        trade.partialBookedPrice = ltp;
        trade.exitStage = 'STAGE_3_5M_EMA9_RUNNER';
        slModifiedOnTick = true;
        const msg = `Stage 2 (1:${cfg.partial_book_50pct_at_rr} R:R hit @ ₹${ltp}): 1-lot min retained; SL locked at ₹${trade.activeStopLoss} & runner trailing on 9-EMA / Supertrend / ${cfg.chandelier_atr_multiplier}x ATR Chandelier.`;
        events.push(msg);
        this.logAlert('INFO', 'EXIT_STAGE', `${trade.tradingsymbol} — ${msg}`, `TradeId=${trade.id}`);
      }
    }

    // Update 1.0x ATR Chandelier Stop when in Stage 3 Runner
    if (trailingActive && trade.exitStage === 'STAGE_3_5M_EMA9_RUNNER') {
      const atrUnderlying =
        typeof params.currentAtr14_5m === 'number' && params.currentAtr14_5m > 0
          ? params.currentAtr14_5m
          : trade.atr14AtEntry;
      const chandelierDist =
        atrUnderlying > 0
          ? roundToTick(atrUnderlying * cfg.chandelier_atr_multiplier * 0.55)
          : roundToTick(trade.initialRiskPerUnit / Math.max(1, cfg.sl_atr_multiplier));
      const candidateChandelier = roundToTick(Math.max(TICK_SIZE, trade.highestPremium - chandelierDist));
      const nextChandelier = Math.max(
        trade.chandelierStopPrice || 0,
        candidateChandelier,
        trade.activeStopLoss
      );
      if (nextChandelier > (trade.chandelierStopPrice || 0)) {
        trade.chandelierStopPrice = nextChandelier;
        if (nextChandelier > trade.activeStopLoss) {
          trade.activeStopLoss = nextChandelier;
          slModifiedOnTick = true;
        }
      }
    }

    // Sync broker-side protective SL order whenever SL or open quantity changed
    if (slModifiedOnTick && trade.remainingQuantity > 0) {
      await syncBrokerProtectiveSl(trade.activeStopLoss, trade.remainingQuantity, trade.remainingLots);
    }

    // Evaluate exit triggers
    let shouldExit = false;
    let exitStatus: PrecisionTradePosition['status'] = 'SL_EXIT';
    let exitReason = '';

    // 0. Profit-Protection Trailing Mode on Target Price Achievement (DO NOT auto-exit on target activation tick):
    // Lock targetPrice as the mandatory minimum SL floor and trail upward dynamically to capture extended momentum.
    let justArmedTargetFloor = false;
    if (
      typeof trade.targetPrice === 'number' &&
      trade.targetPrice > 0 &&
      ltp >= trade.targetPrice
    ) {
      justArmedTargetFloor = trade.activeStopLoss < trade.targetPrice;
      const trailStep = roundToTick(Math.min(10, Math.max(TICK_SIZE * 10, trade.highestPremium * 0.03)));
      const targetProtectedFloor = roundToTick(
        Math.max(trade.activeStopLoss, trade.targetPrice, trade.highestPremium - trailStep)
      );
      if (targetProtectedFloor > trade.activeStopLoss) {
        trade.activeStopLoss = targetProtectedFloor;
        slModifiedOnTick = true;
        if (trade.remainingQuantity > 0) {
          await syncBrokerProtectiveSl(trade.activeStopLoss, trade.remainingQuantity, trade.remainingLots);
        }
      }
      if (trade.exitStage !== 'STAGE_3_5M_EMA9_RUNNER') {
        trade.exitStage = 'STAGE_3_5M_EMA9_RUNNER';
        const msg = `Target ₹${trade.targetPrice} achieved @ ₹${ltp} — Profit-Protection Trailing Mode ARMED (hard SL floor locked at ₹${trade.activeStopLoss}).`;
        events.push(msg);
        this.logAlert('INFO', 'PROFIT_LOCK', `${trade.tradingsymbol} — ${msg}`, `TradeId=${trade.id}`);
      }
    }

    // 1. Time-Based Stagnation Exit (Theta Shield): 3–4 candles (15–20 min on 5m chart) without progress toward target
    if (!shouldExit && cfg.time_exit_enabled && !trade.reachedHalfR) {
      const thetaEval = evaluateThetaShieldStagnation({
        entryPrice: trade.entryPrice,
        highestPremium: trade.highestPremium,
        currentPremium: ltp,
        initialRiskPerUnit: trade.initialRiskPerUnit,
        candlesElapsed5m: trade.candlesElapsed,
        elapsedMinutes:
          typeof params.candlesElapsedOverride === 'number'
            ? params.candlesElapsedOverride * 5
            : elapsedMinutes,
        maxStagnationCandles: cfg.time_exit_candles,
        minProgressRr: cfg.time_exit_min_rr,
      });
      if (thetaEval.shouldExit) {
        shouldExit = true;
        exitStatus = 'TIME_EXIT_8_CANDLES';
        exitReason = thetaEval.reason;
      }
    }

    // 2. Stage 3 Runner Exit: 9-EMA candle-close OR 5m Supertrend flip OR 1.0x ATR Chandelier Stop
    if (!shouldExit && trailingActive && trade.exitStage === 'STAGE_3_5M_EMA9_RUNNER') {
      if (trade.currentEma9_5m && trade.lastClosed5mClose) {
        const ema9Broken =
          trade.optionType === 'CE'
            ? trade.lastClosed5mClose < trade.currentEma9_5m
            : trade.lastClosed5mClose > trade.currentEma9_5m;
        if (ema9Broken) {
          shouldExit = true;
          exitStatus = 'STAGE_3_EMA9_EXIT';
          exitReason = `Stage 3 Runner Exit: 5m candle closed ${
            trade.optionType === 'CE' ? 'below' : 'above'
          } 9-EMA (${trade.lastClosed5mClose} vs EMA9 ${trade.currentEma9_5m}).`;
        }
      }
      if (!shouldExit && params.currentSupertrend5m) {
        const supertrendFlipped =
          (trade.optionType === 'CE' && params.currentSupertrend5m === 'RED') ||
          (trade.optionType === 'PE' && params.currentSupertrend5m === 'GREEN');
        if (supertrendFlipped) {
          shouldExit = true;
          exitStatus = 'STAGE_3_EMA9_EXIT';
          exitReason = `Stage 3 Runner Exit: 5m Supertrend flipped ${params.currentSupertrend5m} against ${trade.optionType} runner @ ₹${ltp}.`;
        }
      }
      if (
        !shouldExit &&
        cfg.trail_remaining_with === 'EMA9_OR_CHANDELIER_1ATR' &&
        trade.chandelierStopPrice &&
        ltp <= trade.chandelierStopPrice
      ) {
        shouldExit = true;
        exitStatus = 'STAGE_3_CHANDELIER_EXIT';
        exitReason = `Stage 3 Runner Exit: ${cfg.chandelier_atr_multiplier}x ATR Chandelier stop hit @ ₹${ltp} (Chandelier SL ₹${trade.chandelierStopPrice}).`;
      }
    }

    // 3. Hard / Breakeven / Protected Stop-Loss check (skip on exact target-activation tick)
    if (!shouldExit && !justArmedTargetFloor && ltp <= trade.activeStopLoss) {
      shouldExit = true;
      if (trade.exitStage === 'STAGE_1_BREAKEVEN_PLUS_2') {
        exitStatus = 'STAGE_1_BE_EXIT';
        exitReason = `Stage 1 Cost-to-Cost Breakeven SL triggered @ ₹${ltp} (SL ₹${trade.activeStopLoss}).`;
      } else if (
        trade.exitStage === 'STAGE_2_PARTIAL_50PCT_BOOKED' ||
        trade.exitStage === 'STAGE_3_5M_EMA9_RUNNER'
      ) {
        exitStatus = 'STAGE_2_1R_SL_EXIT';
        exitReason = `Protected Trailing SL triggered @ ₹${ltp} (SL ₹${trade.activeStopLoss}).`;
      } else {
        exitStatus = 'SL_EXIT';
        exitReason = `Initial ${cfg.sl_atr_multiplier}x ATR Stop-Loss hit @ ₹${ltp} (SL ₹${trade.activeStopLoss}).`;
      }
    }

    const initialNotional = Math.max(1, trade.entryPrice * trade.initialQuantity);
    if (shouldExit) {
      const sellRes = await placeBrokerSellIfLive(trade.remainingQuantity, 'EXIT');
      const exitFill = sellRes.fillPrice;
      const remainingPnl = (exitFill - trade.entryPrice) * trade.remainingQuantity;
      trade.unrealizedPnl = 0;
      trade.totalPnl = Number((trade.realizedPartialPnl + remainingPnl).toFixed(2));
      trade.pnlPercent = Number(((trade.totalPnl / initialNotional) * 100).toFixed(2));
      trade.status = exitStatus;
      trade.exitPrice = exitFill;
      trade.exitTime = nowIso;
      trade.exitBrokerOrderId = sellRes.orderId;
      trade.exitReason = exitReason;
      trade.remainingLots = 0;
      trade.remainingQuantity = 0;
      events.push(exitReason);
      this.logAlert(
        exitStatus === 'SL_EXIT' ? 'WARNING' : 'INFO',
        'EXIT_STAGE',
        `${trade.tradingsymbol} closed (${exitStatus}) · Total PnL: ₹${trade.totalPnl.toFixed(0)} · Exit Order: ${sellRes.orderId || 'N/A'}`,
        exitReason
      );
      this.persistTradeUpdate(trade);
      if (!trade.isSimulation) {
        this.recordTradeClosedStats(trade);
      }
      return { trade, events };
    }

    trade.unrealizedPnl = Number(((ltp - trade.entryPrice) * trade.remainingQuantity).toFixed(2));
    trade.totalPnl = Number((trade.realizedPartialPnl + trade.unrealizedPnl).toFixed(2));
    trade.pnlPercent = Number(((trade.totalPnl / initialNotional) * 100).toFixed(2));
    this.persistTradeUpdate(trade);
    return { trade, events };
  }

  private persistTradeUpdate(trade: PrecisionTradePosition): void {
    const db = getDb();
    db.prepare(
      `UPDATE Precision_Engine_Trades SET
        initial_lots = ?, initial_quantity = ?, entry_price = ?,
        remaining_lots = ?, remaining_quantity = ?,
        booked_partial_lots = ?, booked_partial_quantity = ?,
        current_premium = ?, highest_premium = ?, active_stop_loss = ?,
        target_price = ?, trailing_sl_enabled = ?,
        chandelier_stop_price = ?, exit_stage = ?,
        candles_elapsed = ?, reached_half_r = ?,
        partial_booked_at = ?, partial_booked_price = ?,
        realized_partial_pnl = ?, current_ema9_5m = ?, last_closed_5m_close = ?,
        unrealized_pnl = ?, total_pnl = ?, pnl_percent = ?,
        status = ?, protective_sl_order_id = ?, partial_broker_order_id = ?, exit_broker_order_id = ?,
        exit_time = ?, exit_price = ?, exit_reason = ?
       WHERE id = ?`
    ).run(
      trade.initialLots,
      trade.initialQuantity,
      trade.entryPrice,
      trade.remainingLots,
      trade.remainingQuantity,
      trade.bookedPartialLots,
      trade.bookedPartialQuantity,
      trade.currentPremium,
      trade.highestPremium,
      trade.activeStopLoss,
      trade.targetPrice ?? null,
      trade.trailingSlEnabled !== false ? 1 : 0,
      trade.chandelierStopPrice,
      trade.exitStage,
      trade.candlesElapsed,
      trade.reachedHalfR ? 1 : 0,
      trade.partialBookedAt,
      trade.partialBookedPrice,
      trade.realizedPartialPnl,
      trade.currentEma9_5m,
      trade.lastClosed5mClose,
      trade.unrealizedPnl,
      trade.totalPnl,
      trade.pnlPercent,
      trade.status,
      trade.protectiveSlOrderId ?? null,
      trade.partialBrokerOrderId,
      trade.exitBrokerOrderId,
      trade.exitTime,
      trade.exitPrice,
      trade.exitReason,
      trade.id
    );
  }

  private recordTradeClosedStats(trade: PrecisionTradePosition): void {
    const cfg = this.getConfig();
    const db = getDb();
    const row = this.ensureDailyStateRow(trade.subscriberId, trade.tradeDate);
    const nowIso = new Date().toISOString();

    const nextTradesCompleted = Number(row.trades_completed || 0) + 1;
    const isSlHit = trade.status === 'SL_EXIT' || trade.totalPnl < 0;
    const nextConsecLosses = isSlHit ? Number(row.consecutive_losses || 0) + 1 : 0;

    const { rawMap } = this.parseCooldowns(row.cooldowns_json);
    let portfolioCooldownUntil: string | null = row.portfolio_cooldown_until
      ? String(row.portfolio_cooldown_until)
      : null;

    // 15-Minute Symbol/Strike Re-Entry Cooldown after any Stop-Loss hit
    if (isSlHit) {
      const symbolCdMin = Math.max(
        SYMBOL_SL_REENTRY_COOLDOWN_MIN,
        Number(cfg.cooldown_minutes_after_sl || SYMBOL_SL_REENTRY_COOLDOWN_MIN)
      );
      const symbolCdUntil = new Date(Date.now() + symbolCdMin * 60 * 1000).toISOString();
      rawMap[`${trade.symbol}:${trade.optionType}`] = {
        triggeredAt: nowIso,
        expiresAt: symbolCdUntil,
      };
      rawMap[`${trade.symbol}:${trade.strikePrice}:${trade.optionType}`] = {
        triggeredAt: nowIso,
        expiresAt: symbolCdUntil,
      };
      this.logAlert(
        'WARNING',
        'COOLDOWN',
        `15-Min Re-Entry Cooldown active for ${trade.symbol} ${trade.strikePrice}${trade.optionType} after SL hit.`,
        `CooldownUntil=${symbolCdUntil} | Duration=${symbolCdMin}m`
      );
    }

    // Recompute today's realized P&L including this newly closed trade
    const closedRows = db
      .prepare(
        `SELECT total_pnl FROM Precision_Engine_Trades
         WHERE subscriber_id = ? AND trade_date = ? AND status != 'OPEN' AND is_simulation = 0`
      )
      .all(trade.subscriberId, trade.tradeDate) as Array<{ total_pnl: number }>;
    const dailyRealizedPnl = Number(
      closedRows.reduce((s, r) => s + Number(r.total_pnl || 0), 0).toFixed(2)
    );

    const cb = evaluateDailyKillSwitchAndProfitSizing({
      accountCapitalInr: cfg.account_capital_inr,
      dailyRealizedPnl,
      dailyMtmPnl: dailyRealizedPnl,
      configuredMaxLossInr: cfg.daily_max_loss_inr,
      consecutiveLosses: nextConsecLosses,
    });

    let autoTradingLocked = Number(row.auto_trading_locked || 0);
    let lockReason: string | null = row.lock_reason ? String(row.lock_reason) : null;

    if (cb.shouldAutoPauseLiveToPaper) {
      autoTradingLocked = 1;
      lockReason = cb.killSwitchReason;
      if (cb.consecutiveSlKillSwitchHit) {
        portfolioCooldownUntil = new Date(
          Date.now() + cfg.cooldown_after_2_losses_min * 60 * 1000
        ).toISOString();
        rawMap['PORTFOLIO:ALL'] = {
          triggeredAt: nowIso,
          expiresAt: portfolioCooldownUntil,
        };
      }
      this.autoPauseLiveToPaperMode(
        cb.killSwitchReason || 'Daily Kill-Switch Triggered',
        trade.subscriberId
      );
    } else if (cb.reducePositionSizeBy50Pct) {
      this.logAlert(
        'INFO',
        'PROFIT_LOCK',
        `Daily Profit +${cb.dailyRealizedProfitPct}% (>= +${DAILY_PROFIT_REDUCE_SIZE_PCT}%): Subsequent position sizing automatically reduced by 50%.`,
        `Subscriber=${trade.subscriberId}, DailyRealized=₹${dailyRealizedPnl}`
      );
    }

    db.prepare(
      `UPDATE Precision_Engine_Daily_State SET
        trades_completed = ?,
        consecutive_losses = ?,
        daily_realized_pnl = ?,
        auto_trading_locked = ?,
        lock_reason = ?,
        cooldowns_json = ?,
        portfolio_cooldown_until = ?,
        updated_at = ?
       WHERE subscriber_id = ? AND trade_date = ?`
    ).run(
      nextTradesCompleted,
      nextConsecLosses,
      dailyRealizedPnl,
      autoTradingLocked,
      lockReason,
      JSON.stringify(rawMap),
      portfolioCooldownUntil,
      nowIso,
      trade.subscriberId,
      trade.tradeDate
    );
  }

  /**
   * Portfolio Protection Enforcement:
   * - Daily Kill-Switch (2.5% capital loss OR hard daily_max_loss_inr OR 2 consecutive SLs) -> Square off & auto-pause Live to Paper
   * - Trailing Daily Profit Lock (once daily P&L > +3% of capital, protect 50% of peak intraday profit)
   * - 15:15 IST Auto Square-Off
   */
  public async enforcePortfolioGuardrails(
    subscriberId: string,
    livePremiumMap?: Map<string, number>
  ): Promise<{ squaredOffCount: number; reason: string | null }> {
    const cfg = this.getConfig();
    const ist = getIstDateMeta();
    const sessionWindow = getPrecisionSessionWindow(cfg, new Date(), 'NSE');
    const db = getDb();

    const openTrades = this.getTradesForSubscriber(subscriberId, ist.dateStr, 'OPEN', false);
    const state = this.getDailyGuardrailState(subscriberId, ist.dateStr);
    const row = this.ensureDailyStateRow(subscriberId, ist.dateStr);

    const triggerInr =
      typeof cfg.daily_profit_lock_trigger_inr === 'number' && cfg.daily_profit_lock_trigger_inr >= 100
        ? Math.round(cfg.daily_profit_lock_trigger_inr)
        : this.profitLockRuleConfig.dailyTargetAmount;
    const subDateKey = `${subscriberId}:${ist.dateStr}`;
    const prevFloorStored = this.activeProfitFloorBySubDate.get(subDateKey) ?? null;
    const isExitingNow = this.profitFloorExitInFlight.has(subDateKey);

    const lockEval = evaluateProfitLockTsl({
      currentMTM: state.dailyMtmPnl,
      state: {
        isProfitLocked: Boolean(row.profit_lock_armed),
        peakMTM: row.profit_lock_peak_pnl !== null && row.profit_lock_peak_pnl !== undefined ? Number(row.profit_lock_peak_pnl) : null,
        activeProfitFloor: prevFloorStored,
        isExiting: isExitingNow,
      },
      config: { ...this.profitLockRuleConfig, dailyTargetAmount: triggerInr },
      hasOpenPositions: openTrades.length > 0,
    });

    const profitLockArmed = lockEval.isProfitLocked;
    const peakPnl = Number((lockEval.peakMTM ?? Math.max(Number(row.profit_lock_peak_pnl || 0), state.dailyMtmPnl)).toFixed(2));
    const dynamicProfitFloor = lockEval.activeProfitFloor;
    if (profitLockArmed) {
      this.activeProfitFloorBySubDate.set(subDateKey, dynamicProfitFloor);
    }

    if (lockEval.activatedNow) {
      this.logAlert(
        'INFO',
        'PROFIT_LOCK',
        `Profit-Lock Trailing ARMED at +₹${state.dailyMtmPnl.toFixed(0)} (Daily Target ₹${triggerInr.toLocaleString('en-IN')} reached). Active Profit Floor initialized at ₹${dynamicProfitFloor.toLocaleString('en-IN')} — unlimited upside active.`,
        `Subscriber=${subscriberId}`
      );
    }

    db.prepare(
      `UPDATE Precision_Engine_Daily_State
       SET profit_lock_armed = ?, profit_lock_peak_pnl = ?, daily_realized_pnl = ?, updated_at = ?
       WHERE subscriber_id = ? AND trade_date = ?`
    ).run(
      profitLockArmed ? 1 : 0,
      peakPnl,
      state.dailyRealizedPnl,
      ist.iso,
      subscriberId,
      ist.dateStr
    );

    const cb = evaluateDailyKillSwitchAndProfitSizing({
      accountCapitalInr: cfg.account_capital_inr,
      dailyRealizedPnl: state.dailyRealizedPnl,
      dailyMtmPnl: state.dailyMtmPnl,
      configuredMaxLossInr: cfg.daily_max_loss_inr,
      consecutiveLosses: state.consecutiveLosses,
    });

    let triggerStatus: PrecisionTradePosition['status'] | null = null;
    let triggerReason: string | null = null;
    let lockForDay = false;
    let pauseLiveToPaper = false;
    let markProfitLockTriggered = false;

    if (cb.dailyLossKillSwitchHit) {
      triggerStatus = 'DAILY_LOSS_LOCK_EXIT';
      triggerReason =
        cb.killSwitchReason ||
        `Hard Daily Loss Cap (-₹${cb.effectiveDailyLossCapInr}) breached (MTM ₹${state.dailyMtmPnl.toFixed(0)}). All open positions squared off and Live Trading auto-paused to Paper Mode.`;
      lockForDay = true;
      pauseLiveToPaper = true;
    } else if (lockEval.shouldSquareOffAll) {
      triggerStatus = 'PROFIT_LOCK_FLOOR_EXIT';
      triggerReason =
        lockEval.triggerReason ||
        `Active Profit Floor ₹${dynamicProfitFloor.toFixed(0)} (Target ₹${triggerInr.toLocaleString('en-IN')}, Peak ₹${peakPnl.toFixed(0)}) touched. Immediately squared off all open positions.`;
      lockForDay = true;
      markProfitLockTriggered = true;
    } else if (sessionWindow.shouldSquareOff && openTrades.length > 0) {
      triggerStatus = 'AUTO_SQUARE_OFF_1515';
      triggerReason = `Mandatory Intraday Auto Square-Off at ${cfg.auto_square_off_time} IST.`;
    }

    if (!triggerStatus) {
      return { squaredOffCount: 0, reason: null };
    }

    // Atomic in-flight lock so concurrent rapid ticks never fire duplicate SQUARE_OFF_ALL orders
    if (this.profitFloorExitInFlight.has(subDateKey)) {
      return { squaredOffCount: 0, reason: triggerReason };
    }
    this.profitFloorExitInFlight.add(subDateKey);

    let squaredOffCount = 0;
    try {
      for (const trade of openTrades) {
        const ltp =
          livePremiumMap?.get(trade.tradingsymbol) ||
          livePremiumMap?.get(`${trade.symbol}|${trade.strikePrice}|${trade.optionType}`) ||
          trade.currentPremium;
        await this.processPositionTick({
          trade,
          currentPremium: ltp,
          forceCloseStatus: triggerStatus,
          forceCloseReason: triggerReason || undefined,
        });
        squaredOffCount += 1;
      }
    } finally {
      this.profitFloorExitInFlight.delete(subDateKey);
    }

    if (lockForDay) {
      db.prepare(
        `UPDATE Precision_Engine_Daily_State
         SET auto_trading_locked = 1,
             lock_reason = ?,
             profit_lock_triggered = CASE WHEN ? = 1 THEN 1 ELSE profit_lock_triggered END,
             updated_at = ?
         WHERE subscriber_id = ? AND trade_date = ?`
      ).run(triggerReason, markProfitLockTriggered ? 1 : 0, ist.iso, subscriberId, ist.dateStr);
      if (pauseLiveToPaper) {
        this.autoPauseLiveToPaperMode(triggerReason || 'Daily Loss Kill-Switch', subscriberId);
      } else {
        this.logAlert(
          markProfitLockTriggered ? 'WARNING' : 'CRITICAL',
          markProfitLockTriggered ? 'PROFIT_LOCK' : 'CIRCUIT_BREAKER',
          triggerReason || 'Daily guardrail triggered',
          `Subscriber=${subscriberId}, SquaredOff=${squaredOffCount}`
        );
      }
    }

    return { squaredOffCount, reason: triggerReason };
  }

  public async squareOffAllOpenPositions(reason: string): Promise<number> {
    this.ensureSchema();
    const db = getDb();
    const rows = db
      .prepare(`SELECT * FROM Precision_Engine_Trades WHERE status = 'OPEN' AND is_simulation = 0`)
      .all() as any[];
    let closed = 0;
    for (const r of rows) {
      const trade = this.mapTradeRow(r);
      await this.processPositionTick({
        trade,
        currentPremium: trade.currentPremium,
        forceCloseStatus: 'MANUAL_EXIT',
        forceCloseReason: reason,
      });
      closed += 1;
    }
    return closed;
  }

  public async closePositionById(
    tradeId: string,
    actor: PrecisionActor,
    reason = 'Manual Exit by User'
  ): Promise<PrecisionTradePosition> {
    this.ensureSchema();
    const db = getDb();
    const row = db
      .prepare('SELECT * FROM Precision_Engine_Trades WHERE id = ? LIMIT 1')
      .get(tradeId) as any;
    if (!row) {
      throw new Error('Precision trade position not found.');
    }
    const trade = this.mapTradeRow(row);
    if (actor.role !== 'ADMIN' && trade.subscriberId !== actor.subscriberId) {
      throw new Error('Forbidden: You can only close your own Precision positions.');
    }
    if (trade.status !== 'OPEN') {
      throw new Error(`Position is already closed (${trade.status}).`);
    }
    const res = await this.processPositionTick({
      trade,
      currentPremium: trade.currentPremium,
      forceCloseStatus: 'MANUAL_EXIT',
      forceCloseReason: reason,
    });
    return res.trade;
  }

  // ============================================================================
  // REFRESH, MONITOR & AUTONOMOUS CYCLE
  // ============================================================================

  public async refreshAndMonitor(forceRefresh = false): Promise<PrecisionSignalEvaluation[]> {
    this.ensureSchema();
    if (this.isRefreshing && !forceRefresh) {
      return Array.from(this.latestEvaluations.values());
    }
    this.isRefreshing = true;
    try {
      const cfg = this.getConfig();
      const ist = getIstDateMeta();
      const livePremiumMap = new Map<string, number>();
      const ema9Map = new Map<
        string,
        {
          ema9: number;
          close5m: number;
          atr14: number;
          spotPrice: number;
          supertrend5m: 'GREEN' | 'RED' | 'NEUTRAL';
          bullishTrend: boolean;
          bearishTrend: boolean;
          momentumActive: boolean;
        }
      >();

      const adminGuardrails = this.getDailyGuardrailState('admin', ist.dateStr);
      const evaluations = await Promise.all(
        PRECISION_UNIVERSE.map(async (item) => {
          const candleData = await this.fetchMultiTfCandles(item);
          const chain = await this.fetchOptionChain(
            item,
            candleData.spotPrice,
            candleData.spotChangePercent
          );
          if (chain?.strikes?.length) {
            for (const s of chain.strikes) {
              if (s.ltp > 0) {
                livePremiumMap.set(s.tradingsymbol, s.ltp);
                livePremiumMap.set(`${s.symbol}|${s.strikePrice}|${s.optionType}`, s.ltp);
              }
            }
          }
          const evalResult = this.evaluateSymbolSetup({
            item,
            spotPrice: candleData.spotPrice,
            spotChangePercent: candleData.spotChangePercent,
            candles5m: candleData.candles5m,
            candles15m: candleData.candles15m,
            optionChain: chain,
            dataSource: candleData.source,
            cfg,
            activeCooldowns: adminGuardrails.activeCooldowns,
          });
          if (evalResult.indicators.ema9_5m > 0 && evalResult.indicators.close5m > 0) {
            const ind = evalResult.indicators;
            ema9Map.set(item.symbol, {
              ema9: ind.ema9_5m,
              close5m: ind.close5m,
              atr14: ind.atr14_5m,
              spotPrice: ind.spotPrice,
              supertrend5m: ind.supertrend10_2,
              bullishTrend:
                ind.trend15m !== 'BEARISH' &&
                ind.supertrend10_2 !== 'RED' &&
                ind.close5m >= ind.ema9_5m,
              bearishTrend:
                ind.trend15m !== 'BULLISH' &&
                ind.supertrend10_2 !== 'GREEN' &&
                ind.close5m <= ind.ema9_5m,
              momentumActive: ind.adx14_5m >= cfg.adx_min_threshold,
            });
          }
          this.latestEvaluations.set(item.symbol, evalResult);
          return evalResult;
        })
      );

      const db = getDb();
      const openRows = db
        .prepare(`SELECT * FROM Precision_Engine_Trades WHERE status = 'OPEN' AND is_simulation = 0`)
        .all() as any[];

      const touchedSubscribers = new Set<string>();
      for (const r of openRows) {
        const trade = this.mapTradeRow(r);
        touchedSubscribers.add(trade.subscriberId);
        const ltp =
          livePremiumMap.get(trade.tradingsymbol) ||
          livePremiumMap.get(`${trade.symbol}|${trade.strikePrice}|${trade.optionType}`) ||
          trade.currentPremium;
        const emaInfo = ema9Map.get(trade.symbol);
        const trendValid = emaInfo
          ? trade.optionType === 'CE'
            ? emaInfo.bullishTrend
            : emaInfo.bearishTrend
          : undefined;
        await this.processPositionTick({
          trade,
          currentPremium: ltp,
          currentSpotPrice: emaInfo?.spotPrice ?? null,
          trendValid,
          momentumActive: emaInfo ? Boolean(trendValid && emaInfo.momentumActive) : undefined,
          currentEma9_5m: emaInfo?.ema9 ?? null,
          currentSupertrend5m: emaInfo?.supertrend5m ?? null,
          closed5mCandleClose: emaInfo?.close5m ?? null,
          currentAtr14_5m: emaInfo?.atr14 ?? null,
        });
      }

      for (const subId of touchedSubscribers) {
        await this.enforcePortfolioGuardrails(subId, livePremiumMap);
      }

      this.lastRefreshedAt = ist.iso;
      return evaluations;
    } finally {
      this.isRefreshing = false;
    }
  }

  private lastBlockedLogAt = new Map<string, number>();

  public async runAutonomousExecutionIfEligible(): Promise<{ placed: number; symbols: string[] }> {
    this.ensureSchema();
    if (!isStrategyModuleEnabled('precision_rules_engine')) {
      return { placed: 0, symbols: [] };
    }
    const cfg = this.getConfig();
    if (!cfg.auto_trading_enabled) return { placed: 0, symbols: [] };

    const sessionWindow = getPrecisionSessionWindow(cfg, new Date(), 'NSE');
    if (!sessionWindow.entriesAllowed) return { placed: 0, symbols: [] };

    if (cfg.trading_mode === 'LIVE') {
      const liveSafety = this.evaluateLiveSafety();
      if (!liveSafety.liveOrderExecutionAllowed) {
        const lastLog = this.lastBlockedLogAt.get('LIVE_SAFETY') || 0;
        if (Date.now() - lastLog > 5 * 60 * 1000) {
          this.lastBlockedLogAt.set('LIVE_SAFETY', Date.now());
          this.logAlert(
            'WARNING',
            'RULE_BLOCKED',
            'BLOCKED [LIVE AUTO-EXECUTION] — Static IP or Angel One SmartAPI Session Unverified',
            liveSafety.blockingReasons.join(' | ')
          );
        }
        return { placed: 0, symbols: [] };
      }
    }

    const adminActor: PrecisionActor = {
      subscriberId: 'admin',
      email: 'vrajoriya@gmail.com',
      fullName: 'Admin',
      role: 'ADMIN',
    };

    const guardrails = this.getDailyGuardrailState(adminActor.subscriberId);
    if (guardrails.autoTradingLocked || guardrails.consecutiveLossLocked || guardrails.tradeCapReached) {
      return { placed: 0, symbols: [] };
    }

    const allEvals = Array.from(this.latestEvaluations.values());
    for (const ev of allEvals) {
      if (!ev.qualified && ev.rejectionReasons.length > 0) {
        const key = `EVAL:${ev.symbol}`;
        const prev = this.lastBlockedLogAt.get(key) || 0;
        if (Date.now() - prev > 10 * 60 * 1000) {
          this.lastBlockedLogAt.set(key, Date.now());
          const failedNames = ev.ruleChecks
            .filter((r) => !r.passed)
            .map((r) => r.label)
            .join(', ');
          this.logAlert(
            'INFO',
            'RULE_BLOCKED',
            `BLOCKED [${ev.symbol}] — Failed ${failedNames || 'Qualification Rules'} (Score ${ev.signalScore}/${cfg.min_signal_score})`,
            ev.rejectionReasons.slice(0, 3).join(' | ')
          );
        }
      }
    }

    const qualified = allEvals
      .filter((e) => e.qualified && e.signalScore >= cfg.min_signal_score)
      .sort((a, b) => b.signalScore - a.signalScore);

    const db = getDb();
    const maxConcurrent = clampMaxConcurrentTrades(
      cfg.max_concurrent_trades ?? DEFAULT_MAX_CONCURRENT_TRADES
    );
    const getActiveOpenCount = (): number => {
      const row = db
        .prepare(
          `SELECT COUNT(*) AS cnt FROM Precision_Engine_Trades
           WHERE subscriber_id = ? AND status = 'OPEN' AND is_simulation = 0`
        )
        .get(adminActor.subscriberId) as { cnt: number } | undefined;
      return Number(row?.cnt || 0);
    };

    const initialGate = canOpenNewConcurrentTrade(getActiveOpenCount(), maxConcurrent);
    if (!initialGate.allowed) {
      return { placed: 0, symbols: [] };
    }

    let placed = 0;
    const symbols: string[] = [];

    for (const candidate of qualified) {
      const slotGate = canOpenNewConcurrentTrade(getActiveOpenCount(), maxConcurrent);
      if (!slotGate.allowed) {
        break;
      }
      const freshGuard = this.getDailyGuardrailState(adminActor.subscriberId);
      if (freshGuard.autoTradingLocked || freshGuard.consecutiveLossLocked || freshGuard.tradeCapReached) {
        break;
      }
      try {
        await this.executeQualifiedSignal({
          symbol: candidate.symbol,
          actor: adminActor,
          overrideEvaluation: candidate,
        });
        placed += 1;
        symbols.push(candidate.symbol);
      } catch (err: any) {
        const msg = String(err?.message || 'Execution blocked');
        const key = `EXEC:${candidate.symbol}`;
        const prev = this.lastBlockedLogAt.get(key) || 0;
        if (Date.now() - prev > 2 * 60 * 1000) {
          this.lastBlockedLogAt.set(key, Date.now());
          this.logAlert(
            'WARNING',
            'RULE_BLOCKED',
            `BLOCKED [${candidate.symbol}] Auto-Execution`,
            msg
          );
        }
      }
    }

    return { placed, symbols };
  }

  // ============================================================================
  // ADMIN MANUAL TRADE TRIGGER & ACTIVE POSITION PARAMETER OVERRIDE
  // ============================================================================

  public async executeManualAdminTrade(params: {
    symbol: string;
    optionType: 'CE' | 'PE';
    lots?: number;
    entryPrice?: number;
    targetPrice?: number;
    stopLossPrice?: number;
    trailingSlEnabled?: boolean;
    actor: PrecisionActor;
  }): Promise<PrecisionTradePosition> {
    this.ensureSchema();
    const cfg = this.getConfig();
    const ist = getIstDateMeta();
    const symbolUpper = String(params.symbol || 'NIFTY').trim().toUpperCase();
    const optionType: 'CE' | 'PE' = params.optionType === 'PE' ? 'PE' : 'CE';

    const universeItem =
      PRECISION_UNIVERSE.find((u) => u.symbol === symbolUpper) || PRECISION_UNIVERSE[0];
    const lotSize = getInstrumentLotSize(symbolUpper) || universeItem.defaultLotSize;
    const baseLots =
      typeof params.lots === 'number' && Number.isFinite(params.lots) && params.lots >= 1
        ? Math.min(100, Math.round(params.lots))
        : cfg.custom_lot_size_override && cfg.custom_lot_size_override >= 1
        ? cfg.custom_lot_size_override
        : 1;
    const multiplier = Math.max(1, Math.min(20, Math.round(cfg.quantity_multiplier || 1)));
    const lots =
      typeof params.lots === 'number' && Number.isFinite(params.lots) && params.lots >= 1
        ? baseLots
        : Math.min(200, baseLots * multiplier);
    const quantity = lots * lotSize;

    const latestEval = this.latestEvaluations.get(symbolUpper);
    const spotPrice =
      latestEval?.indicators?.spotPrice ||
      (symbolUpper === 'BANKNIFTY'
        ? 51500
        : symbolUpper === 'SENSEX'
        ? 80500
        : symbolUpper === 'FINNIFTY'
        ? 23800
        : 24500);
    const strikePrice =
      latestEval?.selectedStrike?.strikePrice ||
      Math.round(spotPrice / universeItem.strikeStep) * universeItem.strikeStep;

    let entryPrice =
      typeof params.entryPrice === 'number' &&
      Number.isFinite(params.entryPrice) &&
      params.entryPrice > 0
        ? roundToTick(params.entryPrice)
        : latestEval?.selectedStrike?.ltp && latestEval.selectedStrike.ltp > 0
        ? roundToTick(latestEval.selectedStrike.ltp)
        : 120;

    let resolvedTradingsymbol =
      latestEval?.selectedStrike?.tradingsymbol || `${symbolUpper}${strikePrice}${optionType}`;
    let resolvedToken = latestEval?.selectedStrike?.symboltoken || null;
    let brokerOrderId: string | null = null;

    if (cfg.trading_mode === 'LIVE') {
      const liveSafety = this.evaluateLiveSafety();
      if (!liveSafety.liveOrderExecutionAllowed) {
        this.logAlert(
          'WARNING',
          'RULE_BLOCKED',
          `BLOCKED [MANUAL LIVE TRADE ${symbolUpper} ${optionType}] — Static IP or Angel One SmartAPI Unverified`,
          liveSafety.blockingReasons.join(' | ')
        );
        throw new Error(`LIVE MANUAL TRADE BLOCKED: ${liveSafety.blockingReasons.join(' ')}`);
      }
      const brokerCtx: AngelBrokerSessionContext = {
        role: params.actor.role,
        subscriberEmail: params.actor.role === 'SUBSCRIBER' ? params.actor.email : undefined,
      };
      const resolved = await angelBrokerService.resolveContractToken(
        `${symbolUpper} ${strikePrice} ${optionType}`,
        universeItem.exchange,
        resolvedToken || undefined,
        brokerCtx
      );
      if (!resolved.resolved || !resolved.symboltoken) {
        throw new Error(
          `Unable to resolve Angel One ${universeItem.exchange} contract for ${symbolUpper} ${strikePrice} ${optionType}.`
        );
      }
      resolvedToken = resolved.symboltoken;
      resolvedTradingsymbol = resolved.tradingsymbol;

      const orderRes = await angelBrokerService.placeOrderLive(
        {
          symbol: resolvedTradingsymbol,
          exchange: universeItem.exchange,
          symboltoken: resolvedToken,
          side: 'BUY',
          quantity: lots * (resolved.lotsize || lotSize),
          ordertype: cfg.order_execution_type === 'LIMIT_WITH_CHASE' ? 'LIMIT' : 'MARKET',
          producttype: 'INTRADAY',
          variety: 'NORMAL',
          duration: 'DAY',
          price: entryPrice,
          orderPurpose: 'ENTRY',
          idempotencyKey: `MANUAL-BUY-${params.actor.subscriberId}-${resolvedTradingsymbol}-${Date.now()}`,
        },
        brokerCtx
      );
      if (!orderRes.success || !orderRes.isRealBrokerOrder || !orderRes.orderId) {
        throw new Error(
          `Angel One SmartAPI manual order rejected: ${orderRes.message || orderRes.errorCode || 'Unknown error'}`
        );
      }
      brokerOrderId = orderRes.orderId;
      if (orderRes.executionPrice > 0) {
        entryPrice = roundToTick(orderRes.executionPrice);
      }
    } else {
      brokerOrderId = `PAPER-MAN-${crypto.randomUUID().slice(0, 6).toUpperCase()}`;
    }

    const defaultRisk = Math.max(2, roundToTick(entryPrice * 0.12));
    const stopLossPrice =
      typeof params.stopLossPrice === 'number' &&
      Number.isFinite(params.stopLossPrice) &&
      params.stopLossPrice > 0 &&
      params.stopLossPrice < entryPrice
        ? roundToTick(params.stopLossPrice)
        : roundToTick(Math.max(TICK_SIZE, entryPrice - defaultRisk));
    const riskPerUnit = Math.max(0.5, Number((entryPrice - stopLossPrice).toFixed(2)));
    const minRr = Math.max(2.0, Number(cfg.min_risk_reward_ratio || 2.0));
    const targetPrice =
      typeof params.targetPrice === 'number' &&
      Number.isFinite(params.targetPrice) &&
      params.targetPrice > entryPrice
        ? roundToTick(params.targetPrice)
        : roundToTick(entryPrice + riskPerUnit * minRr);
    const trailingSlEnabled =
      typeof params.trailingSlEnabled === 'boolean'
        ? params.trailingSlEnabled
        : cfg.trailing_sl_enabled !== false;

    const manualTradeId = `PRC-MAN-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
    const manualBrokerCtx: AngelBrokerSessionContext = {
      role: params.actor.role,
      subscriberEmail: params.actor.role === 'SUBSCRIBER' ? params.actor.email : undefined,
    };
    let manualProtectiveSlOrderId: string | null = null;
    try {
      const psl = await angelBrokerService.placeProtectiveStopLossOrderLive(
        {
          tradeId: manualTradeId,
          tradingsymbol: resolvedTradingsymbol,
          symboltoken: resolvedToken || undefined,
          positionSide: 'BUY',
          quantity,
          lots,
          exchange: universeItem.exchange,
          stopLossPrice,
          targetPrice,
          producttype: 'INTRADAY',
          executionMode: cfg.trading_mode === 'LIVE' ? 'BROKER_LIVE' : 'PAPER_TRADING',
        },
        manualBrokerCtx
      );
      manualProtectiveSlOrderId = psl.orderId || null;
    } catch {
      manualProtectiveSlOrderId = null;
    }

    const trade: PrecisionTradePosition = {
      id: manualTradeId,
      subscriberId: params.actor.subscriberId,
      subscriberEmail: params.actor.email,
      tradeDate: ist.dateStr,
      tradingMode: cfg.trading_mode,
      symbol: symbolUpper,
      exchange: universeItem.exchange,
      tradingsymbol: resolvedTradingsymbol,
      symboltoken: resolvedToken,
      optionType,
      strikePrice,
      moneyness: 'ATM',
      expiryDate: latestEval?.selectedStrike?.expiryDate || ist.dateStr,
      lotSize,
      initialLots: lots,
      initialQuantity: quantity,
      remainingLots: lots,
      remainingQuantity: quantity,
      bookedPartialLots: 0,
      bookedPartialQuantity: 0,
      entryPrice,
      currentPremium: entryPrice,
      highestPremium: entryPrice,
      atr14AtEntry: latestEval?.indicators?.atr14_5m || 0,
      initialStopLoss: stopLossPrice,
      initialRiskPerUnit: riskPerUnit,
      activeStopLoss: stopLossPrice,
      targetPrice,
      trailingSlEnabled,
      chandelierStopPrice: null,
      stage1TriggerPrice: roundToTick(entryPrice + riskPerUnit),
      stage2TriggerPrice: roundToTick(entryPrice + riskPerUnit * cfg.partial_book_50pct_at_rr),
      exitStage: 'INITIAL_ATR_SL',
      candlesElapsed: 0,
      reachedHalfR: false,
      executionMethod: cfg.trading_mode === 'LIVE' ? cfg.order_execution_type : 'PAPER_LIMIT_CHASE',
      partialBookedAt: null,
      partialBookedPrice: null,
      realizedPartialPnl: 0,
      currentEma9_5m: latestEval?.indicators?.ema9_5m || null,
      lastClosed5mClose: latestEval?.indicators?.close5m || null,
      signalScore: latestEval?.signalScore || 100,
      unrealizedPnl: 0,
      totalPnl: 0,
      pnlPercent: 0,
      status: 'OPEN',
      brokerOrderId,
      protectiveSlOrderId: manualProtectiveSlOrderId,
      partialBrokerOrderId: null,
      exitBrokerOrderId: null,
      entryTime: ist.iso,
      exitTime: null,
      exitPrice: null,
      exitReason: null,
      isSimulation: false,
    };

    const db = getDb();
    db.prepare(
      `INSERT INTO Precision_Engine_Trades (
        id, subscriber_id, subscriber_email, trade_date, trading_mode,
        symbol, exchange, tradingsymbol, symboltoken, option_type,
        strike_price, moneyness, expiry_date, lot_size,
        initial_lots, initial_quantity, remaining_lots, remaining_quantity,
        booked_partial_lots, booked_partial_quantity,
        entry_price, current_premium, highest_premium, atr14_at_entry,
        initial_stop_loss, initial_risk_per_unit, active_stop_loss, target_price, trailing_sl_enabled, chandelier_stop_price,
        stage1_trigger_price, stage2_trigger_price, exit_stage,
        candles_elapsed, reached_half_r, execution_method,
        partial_booked_at, partial_booked_price, realized_partial_pnl,
        current_ema9_5m, last_closed_5m_close, signal_score,
        unrealized_pnl, total_pnl, pnl_percent, status,
        broker_order_id, protective_sl_order_id, partial_broker_order_id, exit_broker_order_id,
        entry_time, exit_time, exit_price, exit_reason, is_simulation
      ) VALUES (
        ?, ?, ?, ?, ?,
        ?, ?, ?, ?, ?,
        ?, ?, ?, ?,
        ?, ?, ?, ?,
        ?, ?,
        ?, ?, ?, ?,
        ?, ?, ?, ?, ?, ?,
        ?, ?, ?,
        ?, ?, ?,
        ?, ?, ?,
        ?, ?, ?,
        ?, ?, ?, ?,
        ?, ?, ?, ?,
        ?, ?, ?, ?, ?
      )`
    ).run(
      trade.id,
      trade.subscriberId,
      trade.subscriberEmail,
      trade.tradeDate,
      trade.tradingMode,
      trade.symbol,
      trade.exchange,
      trade.tradingsymbol,
      trade.symboltoken,
      trade.optionType,
      trade.strikePrice,
      trade.moneyness,
      trade.expiryDate,
      trade.lotSize,
      trade.initialLots,
      trade.initialQuantity,
      trade.remainingLots,
      trade.remainingQuantity,
      trade.bookedPartialLots,
      trade.bookedPartialQuantity,
      trade.entryPrice,
      trade.currentPremium,
      trade.highestPremium,
      trade.atr14AtEntry,
      trade.initialStopLoss,
      trade.initialRiskPerUnit,
      trade.activeStopLoss,
      trade.targetPrice ?? null,
      trade.trailingSlEnabled !== false ? 1 : 0,
      trade.chandelierStopPrice,
      trade.stage1TriggerPrice,
      trade.stage2TriggerPrice,
      trade.exitStage,
      trade.candlesElapsed,
      trade.reachedHalfR ? 1 : 0,
      trade.executionMethod,
      trade.partialBookedAt,
      trade.partialBookedPrice,
      trade.realizedPartialPnl,
      trade.currentEma9_5m,
      trade.lastClosed5mClose,
      trade.signalScore,
      trade.unrealizedPnl,
      trade.totalPnl,
      trade.pnlPercent,
      trade.status,
      trade.brokerOrderId,
      trade.protectiveSlOrderId ?? null,
      trade.partialBrokerOrderId,
      trade.exitBrokerOrderId,
      trade.entryTime,
      trade.exitTime,
      trade.exitPrice,
      trade.exitReason,
      0
    );

    const modeLabel = trade.tradingMode === 'LIVE' ? 'ANGEL ONE LIVE' : 'PAPER MODE';
    this.logAlert(
      'INFO',
      'MANUAL_OVERRIDE',
      `MANUAL TRADE [${modeLabel}] ${trade.tradingsymbol} by ${params.actor.email} · Entry Order: ${trade.brokerOrderId} · Broker SL Order: ${trade.protectiveSlOrderId || 'LOCAL'}`,
      `Lots: ${trade.initialLots} (${trade.initialQuantity} qty) @ ₹${trade.entryPrice} | Target: ₹${trade.targetPrice} | SL: ₹${trade.activeStopLoss} | Trailing SL: ${trade.trailingSlEnabled ? 'ON' : 'OFF'}`
    );

    return trade;
  }

  public modifyActivePosition(params: {
    tradeId: string;
    targetPrice?: number;
    stopLossPrice?: number;
    trailingSlEnabled?: boolean;
    actorEmail: string;
  }): PrecisionTradePosition {
    this.ensureSchema();
    const db = getDb();
    const row = db
      .prepare(`SELECT * FROM Precision_Engine_Trades WHERE id = ? AND status = 'OPEN' LIMIT 1`)
      .get(params.tradeId) as any;
    if (!row) {
      throw new Error('Active open position not found.');
    }

    const trade = this.mapTradeRow(row);
    const nextSl =
      typeof params.stopLossPrice === 'number' &&
      Number.isFinite(params.stopLossPrice) &&
      params.stopLossPrice > 0
        ? roundToTick(params.stopLossPrice)
        : trade.activeStopLoss;
    const nextTarget =
      typeof params.targetPrice === 'number' &&
      Number.isFinite(params.targetPrice) &&
      params.targetPrice > 0
        ? roundToTick(params.targetPrice)
        : trade.targetPrice ?? roundToTick(trade.entryPrice + trade.initialRiskPerUnit * 2);

    if (nextSl >= nextTarget) {
      throw new Error('Stop-Loss price must be strictly lower than Target price.');
    }

    trade.activeStopLoss = nextSl;
    trade.targetPrice = nextTarget;
    if (typeof params.trailingSlEnabled === 'boolean') {
      trade.trailingSlEnabled = params.trailingSlEnabled;
    }

    this.persistTradeUpdate(trade);

    this.logAlert(
      'INFO',
      'MANUAL_OVERRIDE',
      `POSITION OVERRIDE [${trade.tradingsymbol}] updated by ${params.actorEmail}`,
      `New Target: ₹${trade.targetPrice} | New SL: ₹${trade.activeStopLoss} | Trailing SL: ${
        trade.trailingSlEnabled !== false ? 'ON' : 'OFF'
      }`
    );

    return trade;
  }

  public getAllOpenPositions(): PrecisionTradePosition[] {
    this.ensureSchema();
    const db = getDb();
    const rows = db
      .prepare(
        `SELECT * FROM Precision_Engine_Trades
         WHERE status = 'OPEN' AND is_simulation = 0
         ORDER BY entry_time DESC LIMIT 50`
      )
      .all() as any[];
    return rows.map((r) => this.mapTradeRow(r));
  }

  public getRecentRuleActivityLogs(limit = 40): PrecisionAlertEntry[] {
    this.ensureSchema();
    const db = getDb();
    const safeLimit = Math.max(5, Math.min(100, Math.round(limit)));
    const rows = db
      .prepare(`SELECT * FROM Precision_Engine_Alerts ORDER BY timestamp DESC LIMIT ?`)
      .all(safeLimit) as any[];
    return rows.map((a) => ({
      id: String(a.id),
      timestamp: String(a.timestamp),
      severity: (a.severity as PrecisionAlertEntry['severity']) || 'INFO',
      category: (a.category as PrecisionAlertEntry['category']) || 'GUARDRAIL',
      message: String(a.message),
      details: a.details ? String(a.details) : null,
    }));
  }

  /**
   * Full Paper-Mode 3-Stage Exit Simulator (strictly PAPER — never sends live orders).
   * Validates Limit-with-Chase entry -> 1.5x ATR SL -> 1:1 BE+charges -> 1:1.5 50% partial -> 9-EMA / 1.0x ATR Chandelier exit.
   */
  public async runPaperThreeStageSimulation(actor: PrecisionActor): Promise<{
    trade: PrecisionTradePosition;
    stageTimeline: Array<{
      step: string;
      premium: number;
      activeStopLoss: number;
      exitStage: string;
      events: string[];
    }>;
  }> {
    this.ensureSchema();
    const cfg = this.getConfig();
    const ist = getIstDateMeta();

    const entryPrice = 120;
    const riskPerUnit = 10;
    const lotSize = 25;
    const lots = 2; // 2 lots * 25 = 50 qty -> Max Risk = ₹500 <= ₹1,000

    const mockEval: PrecisionSignalEvaluation = {
      signalId: `SIM-${Date.now()}`,
      symbol: 'NIFTY',
      exchange: 'NFO',
      direction: 'BUY_CE',
      qualified: true,
      signalScore: 96,
      minScoreRequired: cfg.min_signal_score,
      statusLabel: 'QUALIFIED',
      indicators: {
        spotPrice: 24500,
        spotChangePercent: 0.65,
        close15m: 24500,
        ema21_15m: 24440,
        vwap_15m: 24455,
        trend15m: 'BULLISH',
        close5m: 24500,
        open5m: 24476,
        candleBody5m: 24,
        candleBodyAtrRatio: 1.5,
        candleCloseConfirmed: true,
        spotVsVwapAligned: true,
        ema9_5m: 24488,
        ema21_5m: 24462,
        ema50_5m: 24420,
        emaStack5m: 'BULLISH',
        supertrend10_2: 'GREEN',
        supertrendValue: 24450,
        adx14_5m: 28.4,
        plusDi14: 34.2,
        minusDi14: 14.8,
        rsi14_5m: 63.5,
        atr14_5m: 16.0,
        volumeRatio10: 1.92,
        current5mVolume: 192000,
        avg10Volume: 100000,
        candleCount5m: 75,
        candleCount15m: 30,
      },
      selectedStrike: {
        symbol: 'NIFTY',
        exchange: 'NFO',
        tradingsymbol: `NIFTY${ist.dateStr.replace(/-/g, '')}24500CE`,
        symboltoken: null,
        optionType: 'CE',
        strikePrice: 24500,
        moneyness: 'ATM',
        expiryDate: ist.dateStr,
        isExpiryDay: false,
        isExpiryAfternoonRuleApplied: false,
        rolledToNextWeekExpiry: false,
        estimatedDelta: 0.54,
        deltaInRange: true,
        lotSize,
        ltp: entryPrice,
        bidPrice: 119.95,
        askPrice: 120.0,
        bidAskSpreadInr: 0.05,
        bidAskSpreadPct: 0.04,
        limitEntryPrice: 120.0,
        limitChaseMaxPrice: 120.6,
        volume: 420000,
        openInterest: 1850000,
        oiChangePercent: 14.2,
        oiConfirmed: true,
        suggestedLots: lots,
        suggestedQuantity: lots * lotSize,
        initialSlPremium: entryPrice - riskPerUnit,
        initialRiskPerUnit: riskPerUnit,
        maxRiskInr: lots * lotSize * riskPerUnit,
        stage1BreakevenTrigger: entryPrice + riskPerUnit,
        stage1BreakevenSl: entryPrice + cfg.breakeven_plus_inr,
        stage2PartialTrigger: entryPrice + riskPerUnit * cfg.partial_book_50pct_at_rr,
        stage2SlLevel: entryPrice + riskPerUnit * 0.5,
      },
      ruleChecks: [],
      rejectionReasons: [],
      cooldownActiveUntil: null,
      dataSource: 'PAPER_SIMULATION',
      scannedAt: ist.iso,
    };

    const opened = await this.executeQualifiedSignal({
      symbol: 'NIFTY',
      actor,
      overrideEvaluation: mockEval,
      bypassSessionCheckForPaperSim: true,
    });

    const timeline: Array<{
      step: string;
      premium: number;
      activeStopLoss: number;
      exitStage: string;
      events: string[];
    }> = [
      {
        step: `Entry (Limit+Chase · ${cfg.sl_atr_multiplier}x ATR SL)`,
        premium: opened.entryPrice,
        activeStopLoss: opened.activeStopLoss,
        exitStage: opened.exitStage,
        events: [
          `Filled ${opened.initialLots} lots (${opened.initialQuantity} qty) @ ₹${opened.entryPrice} via Limit-with-Chase | Initial SL ₹${opened.initialStopLoss}`,
        ],
      },
    ];

    // Tick 1: Hit 1:1 R:R (₹130) -> Breakeven + brokerage/taxes
    const t1 = await this.processPositionTick({
      trade: opened,
      currentPremium: entryPrice + riskPerUnit,
      currentEma9_5m: 24510,
      closed5mCandleClose: 24525,
      candlesElapsedOverride: 2,
    });
    timeline.push({
      step: 'Stage 1 (1:1 R:R -> BE + Charges)',
      premium: t1.trade.currentPremium,
      activeStopLoss: t1.trade.activeStopLoss,
      exitStage: t1.trade.exitStage,
      events: t1.events,
    });

    // Tick 2: Hit 1:1.5 R:R (₹135) -> Book 50% (1 lot / 25 qty) + Trail Remaining 50%
    const t2 = await this.processPositionTick({
      trade: t1.trade,
      currentPremium: roundToTick(entryPrice + riskPerUnit * cfg.partial_book_50pct_at_rr),
      currentEma9_5m: 24535,
      closed5mCandleClose: 24555,
      candlesElapsedOverride: 4,
    });
    timeline.push({
      step: `Stage 2 (1:${cfg.partial_book_50pct_at_rr} R:R -> 50% Booked)`,
      premium: t2.trade.currentPremium,
      activeStopLoss: t2.trade.activeStopLoss,
      exitStage: t2.trade.exitStage,
      events: t2.events,
    });

    // Tick 3: Runner rallies to ₹148 above 9-EMA & 1.0x ATR Chandelier
    const t3 = await this.processPositionTick({
      trade: t2.trade,
      currentPremium: 148,
      currentEma9_5m: 24565,
      closed5mCandleClose: 24580,
      candlesElapsedOverride: 6,
    });
    timeline.push({
      step: 'Stage 3 Runner Trailing (9-EMA / 1.0x ATR Chandelier)',
      premium: t3.trade.currentPremium,
      activeStopLoss: t3.trade.chandelierStopPrice || t3.trade.activeStopLoss,
      exitStage: t3.trade.exitStage,
      events: [
        `Remaining 50% (1 lot) holding above 9-EMA (24580 > 24565) & Chandelier SL ₹${t3.trade.chandelierStopPrice}.`,
      ],
    });

    // Tick 4: 5m candle closes below 9-EMA -> Immediate Runner Exit @ ₹144
    const t4 = await this.processPositionTick({
      trade: t3.trade,
      currentPremium: 144,
      currentEma9_5m: 24568,
      closed5mCandleClose: 24558,
      candlesElapsedOverride: 7,
    });
    timeline.push({
      step: 'Stage 3 Exit (5m Candle Closed Below 9-EMA)',
      premium: t4.trade.currentPremium,
      activeStopLoss: t4.trade.chandelierStopPrice || t4.trade.activeStopLoss,
      exitStage: t4.trade.exitStage,
      events: t4.events,
    });

    this.logAlert(
      'INFO',
      'SIMULATION',
      `Paper 3-Stage Exit Simulation passed for ${actor.email}. Net Simulated PnL: +₹${t4.trade.totalPnl.toFixed(0)}.`,
      `Booked 50% @ ₹${t4.trade.partialBookedPrice} (+₹${t4.trade.realizedPartialPnl}) + Runner Exit @ ₹${t4.trade.exitPrice}`
    );

    return { trade: t4.trade, stageTimeline: timeline };
  }

  public deleteSimulationTrade(tradeId: string): void {
    this.ensureSchema();
    const db = getDb();
    db.prepare(`DELETE FROM Precision_Engine_Trades WHERE id = ? AND is_simulation = 1`).run(tradeId);
  }

  // ============================================================================
  // DASHBOARD PAYLOAD & SCHEDULER
  // ============================================================================

  private mapTradeRow(r: any): PrecisionTradePosition {
    let parsedTranche: Partial<StagedTrancheState> | null = null;
    if (r.tranche_state_json) {
      try {
        parsedTranche = JSON.parse(String(r.tranche_state_json)) as Partial<StagedTrancheState>;
      } catch {
        parsedTranche = null;
      }
    }
    const normalizedTranche = normalizeTrancheState(
      parsedTranche,
      Number(r.entry_price || 0),
      Number(r.remaining_lots || r.initial_lots || TRANCHE_1_INITIAL_LOTS)
    );

    return {
      id: String(r.id),
      subscriberId: String(r.subscriber_id),
      subscriberEmail: String(r.subscriber_email),
      tradeDate: String(r.trade_date),
      tradingMode: r.trading_mode === 'LIVE' ? 'LIVE' : 'PAPER_FIRST_5_DAYS',
      symbol: String(r.symbol),
      exchange: r.exchange === 'BFO' ? 'BFO' : 'NFO',
      tradingsymbol: String(r.tradingsymbol),
      symboltoken: r.symboltoken ? String(r.symboltoken) : null,
      optionType: r.option_type === 'PE' ? 'PE' : 'CE',
      strikePrice: Number(r.strike_price || 0),
      moneyness:
        r.moneyness === '2_STEP_ITM'
          ? '2_STEP_ITM'
          : r.moneyness === '1_STEP_ITM'
          ? '1_STEP_ITM'
          : 'ATM',
      expiryDate: String(r.expiry_date || ''),
      lotSize: Number(r.lot_size || 1),
      initialLots: Number(r.initial_lots || 1),
      initialQuantity: Number(r.initial_quantity || 1),
      remainingLots: Number(r.remaining_lots || 0),
      remainingQuantity: Number(r.remaining_quantity || 0),
      bookedPartialLots: Number(r.booked_partial_lots || 0),
      bookedPartialQuantity: Number(r.booked_partial_quantity || 0),
      entryPrice: Number(r.entry_price || 0),
      currentPremium: Number(r.current_premium || 0),
      highestPremium: Number(r.highest_premium || 0),
      atr14AtEntry: Number(r.atr14_at_entry || 0),
      initialStopLoss: Number(r.initial_stop_loss || 0),
      initialRiskPerUnit: Number(r.initial_risk_per_unit || 0),
      activeStopLoss: Number(r.active_stop_loss || 0),
      targetPrice:
        r.target_price !== null && r.target_price !== undefined
          ? Number(r.target_price)
          : null,
      trailingSlEnabled:
        r.trailing_sl_enabled !== undefined && r.trailing_sl_enabled !== null
          ? Boolean(r.trailing_sl_enabled)
          : true,
      chandelierStopPrice:
        r.chandelier_stop_price !== null && r.chandelier_stop_price !== undefined
          ? Number(r.chandelier_stop_price)
          : null,
      stage1TriggerPrice: Number(r.stage1_trigger_price || 0),
      stage2TriggerPrice: Number(r.stage2_trigger_price || 0),
      exitStage: (r.exit_stage as PrecisionExitStage) || 'INITIAL_ATR_SL',
      candlesElapsed: Number(r.candles_elapsed || 0),
      reachedHalfR: Boolean(r.reached_half_r),
      executionMethod:
        r.execution_method === 'MARKET'
          ? 'MARKET'
          : r.execution_method === 'PAPER_LIMIT_CHASE'
          ? 'PAPER_LIMIT_CHASE'
          : 'LIMIT_WITH_CHASE',
      partialBookedAt: r.partial_booked_at ? String(r.partial_booked_at) : null,
      partialBookedPrice: r.partial_booked_price !== null ? Number(r.partial_booked_price) : null,
      realizedPartialPnl: Number(r.realized_partial_pnl || 0),
      currentEma9_5m: r.current_ema9_5m !== null ? Number(r.current_ema9_5m) : null,
      lastClosed5mClose: r.last_closed_5m_close !== null ? Number(r.last_closed_5m_close) : null,
      signalScore: Number(r.signal_score || 0),
      unrealizedPnl: Number(r.unrealized_pnl || 0),
      totalPnl: Number(r.total_pnl || 0),
      pnlPercent: Number(r.pnl_percent || 0),
      status: (r.status as PrecisionTradePosition['status']) || 'OPEN',
      brokerOrderId: r.broker_order_id ? String(r.broker_order_id) : null,
      protectiveSlOrderId: r.protective_sl_order_id ? String(r.protective_sl_order_id) : null,
      partialBrokerOrderId: r.partial_broker_order_id ? String(r.partial_broker_order_id) : null,
      exitBrokerOrderId: r.exit_broker_order_id ? String(r.exit_broker_order_id) : null,
      entryTime: String(r.entry_time),
      exitTime: r.exit_time ? String(r.exit_time) : null,
      exitPrice: r.exit_price !== null ? Number(r.exit_price) : null,
      exitReason: r.exit_reason ? String(r.exit_reason) : null,
      isSimulation: Boolean(r.is_simulation),
      tranche_stage: normalizedTranche.tranche_stage,
      active_lots: normalizedTranche.active_lots,
      reserve_lots: normalizedTranche.reserve_lots,
      weighted_avg_price: normalizedTranche.weighted_avg_price,
      tranche_completed_keys: normalizedTranche.completed_tranche_keys,
    };
  }

  public getTradesForSubscriber(
    subscriberId: string,
    tradeDate = getIstDateMeta().dateStr,
    statusFilter?: 'OPEN' | 'CLOSED',
    includeSimulations = true
  ): PrecisionTradePosition[] {
    this.ensureSchema();
    const db = getDb();
    let sql = `SELECT * FROM Precision_Engine_Trades WHERE subscriber_id = ? AND trade_date = ?`;
    const params: any[] = [subscriberId, tradeDate];
    if (statusFilter === 'OPEN') {
      sql += ` AND status = 'OPEN'`;
    } else if (statusFilter === 'CLOSED') {
      sql += ` AND status != 'OPEN'`;
    }
    if (!includeSimulations) {
      sql += ` AND is_simulation = 0`;
    }
    sql += ` ORDER BY entry_time DESC LIMIT 50`;
    const rows = db.prepare(sql).all(...params) as any[];
    return rows.map((r) => this.mapTradeRow(r));
  }

  public countOpenPositions(): number {
    this.ensureSchema();
    const db = getDb();
    const row = db
      .prepare(
        `SELECT COUNT(*) as c FROM Precision_Engine_Trades WHERE status = 'OPEN' AND is_simulation = 0`
      )
      .get() as { c: number } | undefined;
    return Number(row?.c || 0);
  }

  public async getDashboardData(
    actor: PrecisionActor,
    options?: { forceRefresh?: boolean }
  ): Promise<PrecisionDashboardData> {
    this.ensureSchema();
    if (options?.forceRefresh || this.latestEvaluations.size === 0) {
      await this.refreshAndMonitor(Boolean(options?.forceRefresh)).catch(() => {});
    }

    const cfg = this.getConfig();
    const ist = getIstDateMeta();
    const sessionWindow = getPrecisionSessionWindow(cfg, new Date(), 'NSE');
    const guardrails = this.getDailyGuardrailState(actor.subscriberId, ist.dateStr);
    const liveSafety = this.evaluateLiveSafety();
    const openPositions = this.getTradesForSubscriber(actor.subscriberId, ist.dateStr, 'OPEN', true);
    const closedToday = this.getTradesForSubscriber(actor.subscriberId, ist.dateStr, 'CLOSED', true);

    const db = getDb();
    const alertRows = db
      .prepare(`SELECT * FROM Precision_Engine_Alerts ORDER BY timestamp DESC LIMIT 15`)
      .all() as any[];

    const recentAlerts: PrecisionAlertEntry[] = alertRows.map((a) => ({
      id: String(a.id),
      timestamp: String(a.timestamp),
      severity: (a.severity as PrecisionAlertEntry['severity']) || 'INFO',
      category: (a.category as PrecisionAlertEntry['category']) || 'GUARDRAIL',
      message: String(a.message),
      details: a.details ? String(a.details) : null,
    }));

    const evaluations = Array.from(this.latestEvaluations.values()).map((ev) => {
      const cd = guardrails.activeCooldowns.find(
        (c) =>
          c.direction === 'ALL' ||
          (c.symbol === ev.symbol && (!ev.selectedStrike || c.direction === ev.selectedStrike.optionType))
      );
      if (cd && !ev.cooldownActiveUntil) {
        return {
          ...ev,
          qualified: false,
          statusLabel: 'BLOCKED' as const,
          cooldownActiveUntil: cd.expiresAt,
          rejectionReasons: [
            ...ev.rejectionReasons,
            `Cooldown active (${cd.remainingMinutes}m remaining).`,
          ],
        };
      }
      return ev;
    });

    const qualifiedCount = evaluations.filter((e) => e.qualified).length;

    return {
      istTime: ist.timeStr,
      lastRefreshedAt: this.lastRefreshedAt,
      config: cfg,
      sessionWindow,
      guardrails,
      liveSafety,
      evaluations,
      openPositions,
      closedToday,
      recentAlerts,
      foSkippedDiagnostics: this.getFoSkippedDiagnostics(60),
      summary: {
        scannedCount: evaluations.length,
        qualifiedCount,
        openPositionsCount: openPositions.length,
        closedTodayCount: closedToday.length,
        totalDailyPnl: guardrails.dailyMtmPnl,
      },
    };
  }

  public startBackgroundScheduler(): void {
    if (this.schedulerTimer) return;
    this.ensureSchema();
    const warmup = setTimeout(() => {
      this.refreshAndMonitor(false).catch(() => {});
    }, 6000);
    warmup.unref?.();

    this.schedulerTimer = setInterval(() => {
      const ist = getIstDateMeta();
      if (ist.isWeekday && ist.minutesOfDay >= 9 * 60 + 15 && ist.minutesOfDay <= 15 * 60 + 30) {
        this.refreshAndMonitor(false).catch(() => {});
      }
    }, TICK_INTERVAL_MS);
    this.schedulerTimer.unref?.();
  }
}

export const precisionTradingEngine = new PrecisionTradingEngine();
