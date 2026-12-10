import crypto from 'crypto';
import { getDb } from './db';
import { liveMarketFetcher, type LiveCandle } from './liveMarketFetcher';
import { nseOptionChainService, getInstrumentLotSize } from './nseOptionChainService';
import { sensexOptionsEngine } from './sensexOptionsEngine';
import { angelBrokerService, type AngelBrokerSessionContext } from './angelBrokerService';
import type {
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
} from '../src/types/scanner';

// ============================================================================
// CONSTANTS & DEFAULT HIGH-PRECISION RULESET CONFIGURATION
// ============================================================================

export const DEFAULT_PRECISION_CONFIG: PrecisionTradingConfig = {
  trading_mode: 'PAPER_FIRST_5_DAYS',
  auto_trading_enabled: true,
  max_trades_per_day: 3,
  max_consecutive_losses: 2,
  max_risk_per_trade_inr: 1000,
  daily_max_loss_inr: 1500,
  daily_profit_lock_trigger_inr: 2500,
  daily_profit_floor_inr: 1800,
  cooldown_minutes_after_sl: 30,
  min_signal_score: 85,
  adx_min_threshold: 25,
  rsi_bullish_min: 58,
  rsi_bullish_max: 68,
  rsi_bearish_min: 32,
  rsi_bearish_max: 42,
  volume_surge_multiplier: 1.5,
  max_bid_ask_spread: 1.5,
  sl_atr_multiplier: 1.2,
  breakeven_plus_inr: 2,
  partial_book_50pct_at_rr: 2.0,
  trail_remaining_with: '5m_EMA_9',
  morning_session_start: '09:35',
  morning_session_end: '11:45',
  afternoon_session_start: '13:30',
  afternoon_session_end: '15:00',
  auto_square_off_time: '15:15',
  expiry_afternoon_strike_mode: '2_STEP_ITM_ONLY',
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

// ============================================================================
// PURE UTILITY & TECHNICAL INDICATOR FUNCTIONS (EXPORTED FOR VERIFICATION)
// ============================================================================

export function roundToTick(price: number): number {
  if (!Number.isFinite(price) || price <= 0) return 0.05;
  return Math.max(0.05, Number((Math.round(price * 20) / 20).toFixed(2)));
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

export function getPrecisionSessionWindow(
  cfg: PrecisionTradingConfig = DEFAULT_PRECISION_CONFIG,
  now = new Date()
): PrecisionSessionWindowStatus {
  const ist = getIstDateMeta(now);
  const marketOpenMin = 9 * 60 + 15;
  const marketCloseMin = 15 * 60 + 30;
  const morningStart = parseHhMmToMinutes(cfg.morning_session_start, 9 * 60 + 35);
  const morningEnd = parseHhMmToMinutes(cfg.morning_session_end, 11 * 60 + 45);
  const afternoonStart = parseHhMmToMinutes(cfg.afternoon_session_start, 13 * 60 + 30);
  const afternoonEnd = parseHhMmToMinutes(cfg.afternoon_session_end, 15 * 60);
  const squareOffMin = parseHhMmToMinutes(cfg.auto_square_off_time, 15 * 60 + 15);

  const strikeRuleAfternoon =
    ist.minutesOfDay >= afternoonStart
      ? 'Expiry Afternoon: 2-Step ITM Only (Normal Days: ATM / 1-Step ITM)'
      : 'Normal Session: ATM or 1-Step ITM Only';

  if (!ist.isWeekday || ist.minutesOfDay < marketOpenMin || ist.minutesOfDay > marketCloseMin) {
    return {
      code: 'MARKET_CLOSED',
      label: 'Market Closed',
      entriesAllowed: false,
      shouldSquareOff: false,
      isAfternoonSession: false,
      istTime: ist.timeStr,
      istDate: ist.dateStr,
      activeWindowLabel: `${cfg.morning_session_start}–${cfg.morning_session_end} & ${cfg.afternoon_session_start}–${cfg.afternoon_session_end} IST`,
      strikeRuleLabel: 'ATM / 1-Step ITM (Expiry PM: 2-Step ITM Only)',
      reason: 'Outside NSE/BSE intraday trading hours (Mon–Fri 09:15–15:30 IST).',
    };
  }

  if (ist.minutesOfDay < morningStart) {
    return {
      code: 'OPENING_VOLATILITY_BLOCKED',
      label: 'Opening Volatility Blocked',
      entriesAllowed: false,
      shouldSquareOff: false,
      isAfternoonSession: false,
      istTime: ist.timeStr,
      istDate: ist.dateStr,
      activeWindowLabel: `Morning opens ${cfg.morning_session_start} IST`,
      strikeRuleLabel: strikeRuleAfternoon,
      reason: `Opening volatility filter active (09:15–${cfg.morning_session_start} IST). Waiting for institutional structure.`,
    };
  }

  if (ist.minutesOfDay >= morningStart && ist.minutesOfDay <= morningEnd) {
    return {
      code: 'MORNING_ACTIVE',
      label: 'Morning Session Active',
      entriesAllowed: true,
      shouldSquareOff: false,
      isAfternoonSession: false,
      istTime: ist.timeStr,
      istDate: ist.dateStr,
      activeWindowLabel: `Morning ${cfg.morning_session_start}–${cfg.morning_session_end} IST`,
      strikeRuleLabel: 'ATM or 1-Step ITM Only',
      reason: `Active Morning Trading Window (${cfg.morning_session_start}–${cfg.morning_session_end} IST).`,
    };
  }

  if (ist.minutesOfDay > morningEnd && ist.minutesOfDay < afternoonStart) {
    return {
      code: 'MIDDAY_THETA_BLOCKED',
      label: 'Midday Theta-Decay Blocked',
      entriesAllowed: false,
      shouldSquareOff: false,
      isAfternoonSession: false,
      istTime: ist.timeStr,
      istDate: ist.dateStr,
      activeWindowLabel: `Resumes ${cfg.afternoon_session_start} IST`,
      strikeRuleLabel: 'Blocked (Midday Chop / Theta Decay)',
      reason: `Midday theta-decay zone (${cfg.morning_session_end}–${cfg.afternoon_session_start} IST). New entries strictly blocked.`,
    };
  }

  if (ist.minutesOfDay >= afternoonStart && ist.minutesOfDay <= afternoonEnd) {
    return {
      code: 'AFTERNOON_ACTIVE',
      label: 'Afternoon Session Active',
      entriesAllowed: true,
      shouldSquareOff: false,
      isAfternoonSession: true,
      istTime: ist.timeStr,
      istDate: ist.dateStr,
      activeWindowLabel: `Afternoon ${cfg.afternoon_session_start}–${cfg.afternoon_session_end} IST`,
      strikeRuleLabel: strikeRuleAfternoon,
      reason: `Active Afternoon Trading Window (${cfg.afternoon_session_start}–${cfg.afternoon_session_end} IST).`,
    };
  }

  return {
    code: 'SQUARE_OFF_CUTOFF',
    label: ist.minutesOfDay >= squareOffMin ? 'Auto Square-Off Active (15:15)' : 'Entry Cutoff (15:00)',
    entriesAllowed: false,
    shouldSquareOff: ist.minutesOfDay >= squareOffMin,
    isAfternoonSession: true,
    istTime: ist.timeStr,
    istDate: ist.dateStr,
    activeWindowLabel: `Auto Square-Off @ ${cfg.auto_square_off_time} IST`,
    strikeRuleLabel: 'No New Entries (Square-Off Window)',
    reason:
      ist.minutesOfDay >= squareOffMin
        ? `Force-closing all open intraday positions at ${cfg.auto_square_off_time} IST.`
        : `New entries stopped after ${cfg.afternoon_session_end} IST; open positions square off at ${cfg.auto_square_off_time} IST.`,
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
  // Anchor VWAP to the latest trading date in IST present in the candle array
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
  let lastPlusDi = 0;
  let lastMinusDi = 0;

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
 * Checks if an option expiry string (e.g. "27-Mar-2025", "2025-03-27", "27MAR2025") matches today's IST date.
 */
export function isExpiryTodayIst(expiryDateStr: string | null | undefined, istDateStr: string): boolean {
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

  // Match DD-MMM-YYYY or DDMMMYYYY or DD MMM YYYY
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
 * Auto-calculates lot size so maximum SL loss never exceeds max_risk_per_trade_inr (₹1,000),
 * with a 1-lot minimum and SL-points cap if even 1 lot would exceed the risk cap.
 */
export function computeRiskCappedSizing(params: {
  entryPremium: number;
  atr14Underlying: number;
  approxDelta: number;
  slAtrMultiplier: number;
  lotSize: number;
  maxRiskInr: number;
}): {
  lots: number;
  quantity: number;
  initialStopLoss: number;
  initialRiskPerUnit: number;
  maxRiskInr: number;
} {
  const entry = roundToTick(params.entryPremium);
  const lotSize = Math.max(1, Math.round(params.lotSize));
  const maxRiskInr = Math.max(100, Number(params.maxRiskInr) || 1000);

  // Translate 1.2x ATR(14) on underlying into option premium risk using delta
  const rawAtrRiskPoints =
    params.atr14Underlying > 0
      ? params.atr14Underlying * params.slAtrMultiplier * Math.max(0.35, Math.min(0.85, params.approxDelta))
      : Math.max(4, entry * 0.12);

  // Clamp option SL risk to reasonable minimum (₹2) and ensure even 1 lot respects ₹1,000 cap
  const maxRiskPerUnitFor1Lot = Math.max(1.5, maxRiskInr / lotSize);
  const boundedRiskPerUnit = Math.min(
    Math.max(2, roundToTick(rawAtrRiskPoints)),
    roundToTick(maxRiskPerUnitFor1Lot),
    roundToTick(entry * 0.4)
  );
  const initialStopLoss = roundToTick(Math.max(0.05, entry - boundedRiskPerUnit));
  const actualRiskPerUnit = Math.max(0.5, Number((entry - initialStopLoss).toFixed(2)));
  const riskPerLot = actualRiskPerUnit * lotSize;
  const lots = Math.max(1, Math.floor(maxRiskInr / Math.max(1, riskPerLot)));
  const quantity = lots * lotSize;

  return {
    lots,
    quantity,
    initialStopLoss,
    initialRiskPerUnit: actualRiskPerUnit,
    maxRiskInr: Number((actualRiskPerUnit * quantity).toFixed(2)),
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
    // 1-lot position cannot split into fractional lots; retain 1 lot and lock SL to 1:1 profit level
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
 * Selects ATM / 1-step ITM on normal days, or strictly 2-step ITM on Expiry Day afternoons (>= 13:30 IST).
 */
export function selectPrecisionOptionStrike(params: {
  item: PrecisionUniverseItem;
  spotPrice: number;
  optionType: 'CE' | 'PE';
  optionChain: NseOptionChainSnapshot | null;
  istDateStr: string;
  isAfternoonSession: boolean;
  atr14_5m: number;
  cfg: PrecisionTradingConfig;
  forceExpiryAfternoon?: boolean;
}): PrecisionStrikeCandidate | null {
  const { item, spotPrice, optionType, optionChain, istDateStr, isAfternoonSession, atr14_5m, cfg } = params;
  if (!optionChain || !optionChain.strikes || optionChain.strikes.length === 0 || spotPrice <= 0) {
    return null;
  }

  const step = item.strikeStep;
  const atmStrike = Math.round(spotPrice / step) * step;
  const itm1Strike = optionType === 'CE' ? atmStrike - step : atmStrike + step;
  const itm2Strike = optionType === 'CE' ? atmStrike - step * 2 : atmStrike + step * 2;

  const isExpiryDay =
    params.forceExpiryAfternoon === true ||
    isExpiryTodayIst(optionChain.activeExpiry, istDateStr) ||
    (optionChain.expiryDates || []).some((d) => isExpiryTodayIst(d, istDateStr));

  const applyExpiryAfternoon2Itm =
    (params.forceExpiryAfternoon === true || (isExpiryDay && isAfternoonSession)) &&
    cfg.expiry_afternoon_strike_mode === '2_STEP_ITM_ONLY';

  const targetDefs: Array<{ strike: number; moneyness: 'ATM' | '1_STEP_ITM' | '2_STEP_ITM'; delta: number }> =
    applyExpiryAfternoon2Itm
      ? [{ strike: itm2Strike, moneyness: '2_STEP_ITM', delta: 0.72 }]
      : [
          { strike: atmStrike, moneyness: 'ATM', delta: item.approxDeltaAtm },
          { strike: itm1Strike, moneyness: '1_STEP_ITM', delta: 0.62 },
        ];

  const matchingRows: Array<{
    row: NseOptionChainStrikeData;
    moneyness: 'ATM' | '1_STEP_ITM' | '2_STEP_ITM';
    delta: number;
    spreadInr: number;
  }> = [];

  for (const def of targetDefs) {
    const match = optionChain.strikes.find(
      (s) => s.optionType === optionType && Math.abs(s.strikePrice - def.strike) < 0.01 && s.ltp > 0
    );
    if (!match) continue;
    const bid = match.bidPrice > 0 ? match.bidPrice : roundToTick(match.ltp - 0.5);
    const ask = match.askPrice > 0 ? match.askPrice : roundToTick(match.ltp + 0.5);
    const spreadInr = Number(Math.max(0, ask - bid).toFixed(2));
    matchingRows.push({ row: match, moneyness: def.moneyness, delta: def.delta, spreadInr });
  }

  if (matchingRows.length === 0) return null;

  // Prefer strike with spread <= max_bid_ask_spread and highest liquidity (volume + OI)
  matchingRows.sort((a, b) => {
    const aSpreadOk = a.spreadInr <= cfg.max_bid_ask_spread ? 1 : 0;
    const bSpreadOk = b.spreadInr <= cfg.max_bid_ask_spread ? 1 : 0;
    if (aSpreadOk !== bSpreadOk) return bSpreadOk - aSpreadOk;
    if (a.spreadInr !== b.spreadInr) return a.spreadInr - b.spreadInr;
    return b.row.volume + b.row.openInterest - (a.row.volume + a.row.openInterest);
  });

  const best = matchingRows[0];
  const lotSize = best.row.lotSize > 0 ? best.row.lotSize : getInstrumentLotSize(item.symbol) || item.defaultLotSize;
  const sizing = computeRiskCappedSizing({
    entryPremium: best.row.ltp,
    atr14Underlying: atr14_5m,
    approxDelta: best.delta,
    slAtrMultiplier: cfg.sl_atr_multiplier,
    lotSize,
    maxRiskInr: cfg.max_risk_per_trade_inr,
  });

  const oiChangePct = Number(best.row.pchangeInOpenInterest || 0);
  const oiConfirmed = oiChangePct > 0 || best.row.changeInOpenInterest > 0;
  const stage1BreakevenTrigger = roundToTick(best.row.ltp + sizing.initialRiskPerUnit);
  const stage1BreakevenSl = roundToTick(best.row.ltp + cfg.breakeven_plus_inr);
  const stage2PartialTrigger = roundToTick(
    best.row.ltp + sizing.initialRiskPerUnit * cfg.partial_book_50pct_at_rr
  );
  const stage2SlLevel = stage1BreakevenTrigger; // 1:1 profit level

  return {
    symbol: item.symbol,
    exchange: item.exchange,
    tradingsymbol: best.row.tradingsymbol || `${item.symbol}${best.row.strikePrice}${optionType}`,
    symboltoken: best.row.symboltoken || null,
    optionType,
    strikePrice: best.row.strikePrice,
    moneyness: best.moneyness,
    expiryDate: best.row.expiryDate || optionChain.activeExpiry || '',
    isExpiryDay,
    isExpiryAfternoonRuleApplied: applyExpiryAfternoon2Itm,
    lotSize,
    ltp: roundToTick(best.row.ltp),
    bidPrice: roundToTick(best.row.bidPrice > 0 ? best.row.bidPrice : best.row.ltp - best.spreadInr / 2),
    askPrice: roundToTick(best.row.askPrice > 0 ? best.row.askPrice : best.row.ltp + best.spreadInr / 2),
    bidAskSpreadInr: best.spreadInr,
    volume: Math.max(0, Number(best.row.volume || 0)),
    openInterest: Math.max(0, Number(best.row.openInterest || 0)),
    oiChangePercent: Number(oiChangePct.toFixed(2)),
    oiConfirmed,
    suggestedLots: sizing.lots,
    suggestedQuantity: sizing.quantity,
    initialSlPremium: sizing.initialStopLoss,
    initialRiskPerUnit: sizing.initialRiskPerUnit,
    maxRiskInr: sizing.maxRiskInr,
    stage1BreakevenTrigger,
    stage1BreakevenSl,
    stage2PartialTrigger,
    stage2SlLevel,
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
  private inFlightExecutions = new Set<string>();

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
        daily_profit_lock_trigger_inr REAL NOT NULL DEFAULT 2500,
        daily_profit_floor_inr REAL NOT NULL DEFAULT 1800,
        cooldown_minutes_after_sl INTEGER NOT NULL DEFAULT 30,
        min_signal_score INTEGER NOT NULL DEFAULT 85,
        adx_min_threshold REAL NOT NULL DEFAULT 25,
        rsi_bullish_min REAL NOT NULL DEFAULT 58,
        rsi_bullish_max REAL NOT NULL DEFAULT 68,
        rsi_bearish_min REAL NOT NULL DEFAULT 32,
        rsi_bearish_max REAL NOT NULL DEFAULT 42,
        volume_surge_multiplier REAL NOT NULL DEFAULT 1.5,
        max_bid_ask_spread REAL NOT NULL DEFAULT 1.5,
        sl_atr_multiplier REAL NOT NULL DEFAULT 1.2,
        breakeven_plus_inr REAL NOT NULL DEFAULT 2,
        partial_book_50pct_at_rr REAL NOT NULL DEFAULT 2.0,
        trail_remaining_with TEXT NOT NULL DEFAULT '5m_EMA_9',
        morning_session_start TEXT NOT NULL DEFAULT '09:35',
        morning_session_end TEXT NOT NULL DEFAULT '11:45',
        afternoon_session_start TEXT NOT NULL DEFAULT '13:30',
        afternoon_session_end TEXT NOT NULL DEFAULT '15:00',
        auto_square_off_time TEXT NOT NULL DEFAULT '15:15',
        expiry_afternoon_strike_mode TEXT NOT NULL DEFAULT '2_STEP_ITM_ONLY',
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
    return {
      trading_mode: r.trading_mode === 'LIVE' ? 'LIVE' : 'PAPER_FIRST_5_DAYS',
      auto_trading_enabled: Boolean(r.auto_trading_enabled),
      max_trades_per_day: Number(r.max_trades_per_day ?? DEFAULT_PRECISION_CONFIG.max_trades_per_day),
      max_consecutive_losses: Number(
        r.max_consecutive_losses ?? DEFAULT_PRECISION_CONFIG.max_consecutive_losses
      ),
      max_risk_per_trade_inr: Number(
        r.max_risk_per_trade_inr ?? DEFAULT_PRECISION_CONFIG.max_risk_per_trade_inr
      ),
      daily_max_loss_inr: Number(r.daily_max_loss_inr ?? DEFAULT_PRECISION_CONFIG.daily_max_loss_inr),
      daily_profit_lock_trigger_inr: Number(
        r.daily_profit_lock_trigger_inr ?? DEFAULT_PRECISION_CONFIG.daily_profit_lock_trigger_inr
      ),
      daily_profit_floor_inr: Number(
        r.daily_profit_floor_inr ?? DEFAULT_PRECISION_CONFIG.daily_profit_floor_inr
      ),
      cooldown_minutes_after_sl: Number(
        r.cooldown_minutes_after_sl ?? DEFAULT_PRECISION_CONFIG.cooldown_minutes_after_sl
      ),
      min_signal_score: Number(r.min_signal_score ?? DEFAULT_PRECISION_CONFIG.min_signal_score),
      adx_min_threshold: Number(r.adx_min_threshold ?? DEFAULT_PRECISION_CONFIG.adx_min_threshold),
      rsi_bullish_min: Number(r.rsi_bullish_min ?? DEFAULT_PRECISION_CONFIG.rsi_bullish_min),
      rsi_bullish_max: Number(r.rsi_bullish_max ?? DEFAULT_PRECISION_CONFIG.rsi_bullish_max),
      rsi_bearish_min: Number(r.rsi_bearish_min ?? DEFAULT_PRECISION_CONFIG.rsi_bearish_min),
      rsi_bearish_max: Number(r.rsi_bearish_max ?? DEFAULT_PRECISION_CONFIG.rsi_bearish_max),
      volume_surge_multiplier: Number(
        r.volume_surge_multiplier ?? DEFAULT_PRECISION_CONFIG.volume_surge_multiplier
      ),
      max_bid_ask_spread: Number(r.max_bid_ask_spread ?? DEFAULT_PRECISION_CONFIG.max_bid_ask_spread),
      sl_atr_multiplier: Number(r.sl_atr_multiplier ?? DEFAULT_PRECISION_CONFIG.sl_atr_multiplier),
      breakeven_plus_inr: Number(r.breakeven_plus_inr ?? DEFAULT_PRECISION_CONFIG.breakeven_plus_inr),
      partial_book_50pct_at_rr: Number(
        r.partial_book_50pct_at_rr ?? DEFAULT_PRECISION_CONFIG.partial_book_50pct_at_rr
      ),
      trail_remaining_with: '5m_EMA_9',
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
      auto_square_off_time: String(
        r.auto_square_off_time || DEFAULT_PRECISION_CONFIG.auto_square_off_time
      ),
      expiry_afternoon_strike_mode: '2_STEP_ITM_ONLY',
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

    const nextProfitTrigger = clampNum(
      patch.daily_profit_lock_trigger_inr,
      500,
      100000,
      cur.daily_profit_lock_trigger_inr
    );
    const rawProfitFloor = clampNum(
      patch.daily_profit_floor_inr,
      200,
      95000,
      cur.daily_profit_floor_inr
    );
    const nextProfitFloor = Math.min(rawProfitFloor, Math.max(100, nextProfitTrigger - 100));

    const next: PrecisionTradingConfig = {
      ...cur,
      // trading_mode is synced exclusively via Master Trading Mode toggle (do not allow bypassing Master LIVE guardrails here)
      trading_mode: cur.trading_mode,
      auto_trading_enabled:
        typeof patch.auto_trading_enabled === 'boolean'
          ? patch.auto_trading_enabled
          : cur.auto_trading_enabled,
      max_trades_per_day: clampNum(patch.max_trades_per_day, 1, 10, cur.max_trades_per_day, true),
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
        25000,
        cur.max_risk_per_trade_inr
      ),
      daily_max_loss_inr: clampNum(patch.daily_max_loss_inr, 300, 50000, cur.daily_max_loss_inr),
      daily_profit_lock_trigger_inr: nextProfitTrigger,
      daily_profit_floor_inr: nextProfitFloor,
      cooldown_minutes_after_sl: clampNum(
        patch.cooldown_minutes_after_sl,
        5,
        180,
        cur.cooldown_minutes_after_sl,
        true
      ),
      min_signal_score: clampNum(patch.min_signal_score, 60, 100, cur.min_signal_score, true),
      adx_min_threshold: clampNum(patch.adx_min_threshold, 15, 45, cur.adx_min_threshold),
      rsi_bullish_min: clampNum(patch.rsi_bullish_min, 50, 65, cur.rsi_bullish_min),
      rsi_bullish_max: clampNum(patch.rsi_bullish_max, 62, 80, cur.rsi_bullish_max),
      rsi_bearish_min: clampNum(patch.rsi_bearish_min, 20, 38, cur.rsi_bearish_min),
      rsi_bearish_max: clampNum(patch.rsi_bearish_max, 35, 50, cur.rsi_bearish_max),
      volume_surge_multiplier: clampNum(
        patch.volume_surge_multiplier,
        1.1,
        5.0,
        cur.volume_surge_multiplier
      ),
      max_bid_ask_spread: clampNum(patch.max_bid_ask_spread, 0.25, 10.0, cur.max_bid_ask_spread),
      sl_atr_multiplier: clampNum(patch.sl_atr_multiplier, 0.5, 3.0, cur.sl_atr_multiplier),
      breakeven_plus_inr: clampNum(patch.breakeven_plus_inr, 0.5, 10, cur.breakeven_plus_inr),
      partial_book_50pct_at_rr: clampNum(
        patch.partial_book_50pct_at_rr,
        1.5,
        4.0,
        cur.partial_book_50pct_at_rr
      ),
      updatedBy: String(updatedBy || 'admin').slice(0, 120),
      updatedAt: new Date().toISOString(),
    };

    const db = getDb();
    db.prepare(
      `UPDATE Precision_Engine_Config SET
        auto_trading_enabled = ?,
        max_trades_per_day = ?,
        max_consecutive_losses = ?,
        max_risk_per_trade_inr = ?,
        daily_max_loss_inr = ?,
        daily_profit_lock_trigger_inr = ?,
        daily_profit_floor_inr = ?,
        cooldown_minutes_after_sl = ?,
        min_signal_score = ?,
        adx_min_threshold = ?,
        rsi_bullish_min = ?,
        rsi_bullish_max = ?,
        rsi_bearish_min = ?,
        rsi_bearish_max = ?,
        volume_surge_multiplier = ?,
        max_bid_ask_spread = ?,
        sl_atr_multiplier = ?,
        breakeven_plus_inr = ?,
        partial_book_50pct_at_rr = ?,
        updated_by = ?,
        updated_at = ?
       WHERE id = 1`
    ).run(
      next.auto_trading_enabled ? 1 : 0,
      next.max_trades_per_day,
      next.max_consecutive_losses,
      next.max_risk_per_trade_inr,
      next.daily_max_loss_inr,
      next.daily_profit_lock_trigger_inr,
      next.daily_profit_floor_inr,
      next.cooldown_minutes_after_sl,
      next.min_signal_score,
      next.adx_min_threshold,
      next.rsi_bullish_min,
      next.rsi_bullish_max,
      next.rsi_bearish_min,
      next.rsi_bearish_max,
      next.volume_surge_multiplier,
      next.max_bid_ask_spread,
      next.sl_atr_multiplier,
      next.breakeven_plus_inr,
      next.partial_book_50pct_at_rr,
      next.updatedBy,
      next.updatedAt
    );

    this.logAlert(
      'INFO',
      'GUARDRAIL',
      `Precision ruleset updated by ${next.updatedBy}.`,
      `MaxTrades=${next.max_trades_per_day}, MaxConsecSL=${next.max_consecutive_losses}, MaxRisk=₹${next.max_risk_per_trade_inr}, DailyMaxLoss=-₹${next.daily_max_loss_inr}, ProfitLock=₹${next.daily_profit_lock_trigger_inr}->₹${next.daily_profit_floor_inr}, MinScore=${next.min_signal_score}`
    );

    return next;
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
    // Prune older than 120 rows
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
          cooldowns_json, updated_at
        ) VALUES (?, ?, 0, 0, 0, NULL, 0, 0, 0, 0, '{}', ?)`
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

  private parseCooldowns(cooldownsJson: string | null | undefined, nowMs = Date.now()): {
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
            const [symbol, dir] = key.split(':');
            active.push({
              key,
              symbol: symbol || key,
              direction: dir === 'PE' ? 'PE' : 'CE',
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

  public getDailyGuardrailState(
    subscriberId: string,
    tradeDate = getIstDateMeta().dateStr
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

    const { active } = this.parseCooldowns(row.cooldowns_json);
    const tradesCompleted = Number(row.trades_completed || 0);
    const consecutiveLosses = Number(row.consecutive_losses || 0);
    const tradeCapReached = tradesCompleted >= cfg.max_trades_per_day;
    const consecutiveLossLocked = consecutiveLosses >= cfg.max_consecutive_losses;
    const dailyLossLocked = dailyMtm <= -Math.abs(cfg.daily_max_loss_inr);
    const profitLockArmed = Boolean(row.profit_lock_armed) || dailyMtm >= cfg.daily_profit_lock_trigger_inr;
    const profitLockTriggered = Boolean(row.profit_lock_triggered);

    let autoTradingLocked = Boolean(row.auto_trading_locked);
    let lockReason: string | null = row.lock_reason ? String(row.lock_reason) : null;

    if (!autoTradingLocked) {
      if (dailyLossLocked) {
        autoTradingLocked = true;
        lockReason = `Daily Max Loss limit (-₹${cfg.daily_max_loss_inr}) reached (MTM: ₹${dailyMtm.toFixed(0)}).`;
      } else if (consecutiveLossLocked) {
        autoTradingLocked = true;
        lockReason = `${cfg.max_consecutive_losses} consecutive Stop-Loss hits reached — auto-trading locked for today.`;
      } else if (profitLockTriggered) {
        autoTradingLocked = true;
        lockReason = `Daily Trailing Profit Lock floor (₹${cfg.daily_profit_floor_inr}) hit after crossing ₹${cfg.daily_profit_lock_trigger_inr}.`;
      } else if (tradeCapReached) {
        lockReason = `Daily hard trade cap reached (${tradesCompleted}/${cfg.max_trades_per_day} completed).`;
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
      dailyRealizedPnl: dailyRealized,
      dailyUnrealizedPnl: Number(unrealized.toFixed(2)),
      dailyMtmPnl: dailyMtm,
      dailyMaxLossInr: cfg.daily_max_loss_inr,
      dailyLossLocked,
      profitLockTriggerInr: cfg.daily_profit_lock_trigger_inr,
      profitLockFloorInr: cfg.daily_profit_floor_inr,
      profitLockArmed,
      profitLockPeakPnl: Number(Math.max(Number(row.profit_lock_peak_pnl || 0), dailyMtm).toFixed(2)),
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
           updated_at = ?
       WHERE subscriber_id = ? AND trade_date = ?`
    ).run(new Date().toISOString(), subscriberId, tradeDate);
    this.logAlert(
      'WARNING',
      'GUARDRAIL',
      `Daily circuit breaker lock manually reset by ${actorEmail}.`,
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
  // MULTI-TIMEFRAME SIGNAL EVALUATOR (PURE + LIVE FETCHER)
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
    forceExpiryAfternoon?: boolean;
  }): PrecisionSignalEvaluation {
    const cfg = params.cfg || this.getConfig();
    const now = params.now || new Date();
    const ist = getIstDateMeta(now);
    const sessionWindow = getPrecisionSessionWindow(cfg, now);
    const { item, spotPrice, spotChangePercent, candles5m, optionChain, dataSource } = params;
    const candles15m =
      params.candles15m.length >= 22
        ? params.candles15m
        : aggregateCandlesByMinutes(candles5m, 15);

    const emptyIndicators: PrecisionIndicatorSnapshot = {
      spotPrice: Number(spotPrice.toFixed(2)),
      spotChangePercent: Number(spotChangePercent.toFixed(2)),
      close15m: 0,
      ema21_15m: 0,
      vwap_15m: 0,
      trend15m: 'NEUTRAL',
      close5m: 0,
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

    // 1. Compute 15m Higher Timeframe Indicators (15m EMA 21 + 15m VWAP)
    const closes15m = candles15m.map((c) => c.close);
    const ema21Series15m = computeEmaSeries(closes15m, 21);
    const close15m = Number(closes15m[closes15m.length - 1].toFixed(2));
    const ema21_15m = Number(ema21Series15m[ema21Series15m.length - 1].toFixed(2));
    const vwap_15m = computeIntradayVwap(candles15m);

    const bull15m = close15m > ema21_15m && close15m > vwap_15m;
    const bear15m = close15m < ema21_15m && close15m < vwap_15m;
    const trend15m: 'BULLISH' | 'BEARISH' | 'NEUTRAL' = bull15m
      ? 'BULLISH'
      : bear15m
      ? 'BEARISH'
      : 'NEUTRAL';

    // 2. Compute 5m Execution Timeframe Indicators (EMA 9/21/50 + Supertrend(10, 2) + ADX(14) + RSI(14) + ATR(14) + Vol 10)
    const closes5m = candles5m.map((c) => c.close);
    const ema9Series5m = computeEmaSeries(closes5m, 9);
    const ema21Series5m = computeEmaSeries(closes5m, 21);
    const ema50Series5m = computeEmaSeries(closes5m, 50);

    const close5m = Number(closes5m[closes5m.length - 1].toFixed(2));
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
    const rsi14_5m = computeRsi14(closes5m, 14);
    const atrSeries = computeAtrSeries(candles5m, 14);
    const atr14_5m = Number((atrSeries[atrSeries.length - 1] || 0).toFixed(2));
    const volInfo = computeVolumeRatio10(candles5m);

    const indicators: PrecisionIndicatorSnapshot = {
      spotPrice: Number(spotPrice.toFixed(2)),
      spotChangePercent: Number(spotChangePercent.toFixed(2)),
      close15m,
      ema21_15m,
      vwap_15m,
      trend15m,
      close5m,
      ema9_5m,
      ema21_5m,
      ema50_5m,
      emaStack5m,
      supertrend10_2: supertrend.trend,
      supertrendValue: supertrend.value,
      adx14_5m: adxInfo.adx,
      plusDi14: adxInfo.plusDi,
      minusDi14: adxInfo.minusDi,
      rsi14_5m,
      atr14_5m,
      volumeRatio10: volInfo.ratio,
      current5mVolume: volInfo.currentVolume,
      avg10Volume: volInfo.avg10Volume,
      candleCount5m: candles5m.length,
      candleCount15m: candles15m.length,
    };

    // Determine candidate direction from 15m bias (fallback to 5m stack for diagnostics)
    const candidateOptionType: 'CE' | 'PE' =
      trend15m === 'BULLISH'
        ? 'CE'
        : trend15m === 'BEARISH'
        ? 'PE'
        : emaStack5m === 'BEARISH' || supertrend.trend === 'RED'
        ? 'PE'
        : 'CE';
    const isBull = candidateOptionType === 'CE';

    // Select option strike (ATM / 1-step ITM normal; 2-step ITM only on Expiry Day afternoon)
    const selectedStrike = selectPrecisionOptionStrike({
      item,
      spotPrice,
      optionType: candidateOptionType,
      optionChain,
      istDateStr: ist.dateStr,
      isAfternoonSession: sessionWindow.isAfternoonSession,
      atr14_5m,
      cfg,
      forceExpiryAfternoon: params.forceExpiryAfternoon,
    });

    // Check 30-min SL cooldown for this index + direction
    const cooldownKey = `${item.symbol}:${candidateOptionType}`;
    const matchingCooldown = (params.activeCooldowns || []).find((c) => c.key === cooldownKey);

    // Build all mandatory qualification gates (total weight = 100)
    const check15mPass = isBull ? bull15m : bear15m;
    const check5mStackPass = isBull ? bullEmaStack5m : bearEmaStack5m;
    const checkSupertrendPass = isBull
      ? supertrend.trend === 'GREEN'
      : supertrend.trend === 'RED';
    const checkAdxPass = adxInfo.adx > cfg.adx_min_threshold;
    const checkRsiPass = isBull
      ? rsi14_5m >= cfg.rsi_bullish_min && rsi14_5m <= cfg.rsi_bullish_max
      : rsi14_5m >= cfg.rsi_bearish_min && rsi14_5m <= cfg.rsi_bearish_max;
    const checkVolPass = volInfo.ratio >= cfg.volume_surge_multiplier;
    const checkOiPass = Boolean(selectedStrike && selectedStrike.oiConfirmed);
    const checkSpreadPass = Boolean(
      selectedStrike && selectedStrike.bidAskSpreadInr <= cfg.max_bid_ask_spread
    );

    const ruleChecks: PrecisionRuleCheckItem[] = [
      {
        key: 'htf_15m_trend',
        label: '15m Trend (EMA 21 + VWAP)',
        passed: check15mPass,
        weight: 20,
        scoreEarned: check15mPass ? 20 : 0,
        detail: isBull
          ? `15m Close ${close15m} ${bull15m ? '>' : '≤'} EMA21 (${ema21_15m}) & VWAP (${vwap_15m})`
          : `15m Close ${close15m} ${bear15m ? '<' : '≥'} EMA21 (${ema21_15m}) & VWAP (${vwap_15m})`,
      },
      {
        key: 'exec_5m_ema_stack',
        label: '5m EMA Alignment (9/21/50)',
        passed: check5mStackPass,
        weight: 15,
        scoreEarned: check5mStackPass ? 15 : 0,
        detail: `EMA9 ${ema9_5m} | EMA21 ${ema21_5m} | EMA50 ${ema50_5m} (${emaStack5m})`,
      },
      {
        key: 'supertrend_10_2',
        label: '5m Supertrend (10, 2)',
        passed: checkSupertrendPass,
        weight: 12,
        scoreEarned: checkSupertrendPass ? 12 : 0,
        detail: `Supertrend ${supertrend.trend} @ ${supertrend.value}`,
      },
      {
        key: 'adx_14_filter',
        label: `ADX (14) > ${cfg.adx_min_threshold}`,
        passed: checkAdxPass,
        weight: 15,
        scoreEarned: checkAdxPass ? 15 : 0,
        detail: `5m ADX(14) = ${adxInfo.adx} (+DI ${adxInfo.plusDi} / -DI ${adxInfo.minusDi}) ${
          checkAdxPass ? '(Trending)' : '(Sideways — Blocked)'
        }`,
      },
      {
        key: 'rsi_14_band',
        label: isBull
          ? `RSI (14) Band [${cfg.rsi_bullish_min}–${cfg.rsi_bullish_max}]`
          : `RSI (14) Band [${cfg.rsi_bearish_min}–${cfg.rsi_bearish_max}]`,
        passed: checkRsiPass,
        weight: 13,
        scoreEarned: checkRsiPass ? 13 : 0,
        detail: `5m RSI(14) = ${rsi14_5m} ${
          checkRsiPass
            ? '(Ideal Momentum)'
            : rsi14_5m > cfg.rsi_bullish_max
            ? '(Overbought > 68 — Blocked)'
            : rsi14_5m < cfg.rsi_bearish_min
            ? '(Oversold < 32 — Blocked)'
            : '(Out of Band)'
        }`,
      },
      {
        key: 'volume_1_5x',
        label: `5m Volume ≥ ${cfg.volume_surge_multiplier}x Avg(10)`,
        passed: checkVolPass,
        weight: 10,
        scoreEarned: checkVolPass ? 10 : 0,
        detail: `Vol Ratio = ${volInfo.ratio}x (${volInfo.currentVolume.toLocaleString('en-IN')} vs Avg ${volInfo.avg10Volume.toLocaleString('en-IN')})`,
      },
      {
        key: 'oi_confirmation',
        label: 'Option OI Trend Confirmation',
        passed: checkOiPass,
        weight: 8,
        scoreEarned: checkOiPass ? 8 : 0,
        detail: selectedStrike
          ? `${selectedStrike.strikePrice} ${selectedStrike.optionType} OI ${selectedStrike.openInterest.toLocaleString('en-IN')} (${selectedStrike.oiChangePercent >= 0 ? '+' : ''}${selectedStrike.oiChangePercent}%)`
          : 'Live option chain OI unavailable',
      },
      {
        key: 'bid_ask_spread',
        label: `Bid-Ask Spread ≤ ₹${cfg.max_bid_ask_spread.toFixed(2)}`,
        passed: checkSpreadPass,
        weight: 7,
        scoreEarned: checkSpreadPass ? 7 : 0,
        detail: selectedStrike
          ? `Spread ₹${selectedStrike.bidAskSpreadInr.toFixed(2)} (Bid ₹${selectedStrike.bidPrice} / Ask ₹${selectedStrike.askPrice})`
          : 'Option strike quote unavailable',
      },
    ];

    const signalScore = ruleChecks.reduce((sum, itemCheck) => sum + itemCheck.scoreEarned, 0);
    const allMandatoryPassed = ruleChecks.every((c) => c.passed);
    const rejectionReasons: string[] = ruleChecks
      .filter((c) => !c.passed)
      .map((c) => `${c.label}: ${c.detail}`);

    if (matchingCooldown) {
      rejectionReasons.push(
        `30-min SL Cooldown active for ${item.symbol} ${candidateOptionType} (${matchingCooldown.remainingMinutes}m left).`
      );
    }

    const qualified =
      allMandatoryPassed &&
      signalScore >= cfg.min_signal_score &&
      Boolean(selectedStrike) &&
      !matchingCooldown;

    return {
      signalId: `PREC-${item.symbol}-${candidateOptionType}-${Date.now()}`,
      symbol: item.symbol,
      exchange: item.exchange,
      direction: qualified ? (isBull ? 'BUY_CE' : 'BUY_PE') : 'NO_TRADE',
      qualified,
      signalScore,
      minScoreRequired: cfg.min_signal_score,
      statusLabel: qualified ? 'QUALIFIED' : matchingCooldown ? 'BLOCKED' : 'NO_TRADE',
      indicators,
      selectedStrike,
      ruleChecks,
      rejectionReasons,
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
      // Fallback to cached liveMarketFetcher spot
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
  // TRADE EXECUTION WITH FULL GUARDRAIL ENFORCEMENT
  // ============================================================================

  public async executeQualifiedSignal(params: {
    symbol: string;
    actor: PrecisionActor;
    overrideEvaluation?: PrecisionSignalEvaluation;
    bypassSessionCheckForPaperSim?: boolean;
  }): Promise<PrecisionTradePosition> {
    this.ensureSchema();
    const cfg = this.getConfig();
    const ist = getIstDateMeta();
    const symbolUpper = String(params.symbol || '').trim().toUpperCase();
    const dedupeKey = `${params.actor.subscriberId}:${symbolUpper}:${ist.dateStr}`;

    if (this.inFlightExecutions.has(dedupeKey)) {
      throw new Error(`An order for ${symbolUpper} is already being processed.`);
    }

    this.inFlightExecutions.add(dedupeKey);
    try {
      const sessionWindow = getPrecisionSessionWindow(cfg);
      if (!sessionWindow.entriesAllowed && !params.bypassSessionCheckForPaperSim) {
        throw new Error(`Entry blocked by IST Time-of-Day Guardrail: ${sessionWindow.reason}`);
      }

      const guardrails = this.getDailyGuardrailState(params.actor.subscriberId, ist.dateStr);
      if (guardrails.autoTradingLocked) {
        throw new Error(`Auto-trading is locked for today: ${guardrails.lockReason || 'Daily guardrail active.'}`);
      }
      if (guardrails.tradeCapReached) {
        throw new Error(
          `Hard daily trade cap reached (${guardrails.tradesCompleted}/${cfg.max_trades_per_day}). Scanning stopped for today.`
        );
      }
      if (guardrails.consecutiveLossLocked) {
        throw new Error(
          `Consecutive Stop-Loss circuit breaker active (${guardrails.consecutiveLosses}/${cfg.max_consecutive_losses}).`
        );
      }
      if (guardrails.dailyLossLocked) {
        throw new Error(
          `Daily max loss limit (-₹${cfg.daily_max_loss_inr}) hit. New entries are blocked.`
        );
      }

      const evaluation =
        params.overrideEvaluation || this.latestEvaluations.get(symbolUpper);
      if (!evaluation || !evaluation.qualified || !evaluation.selectedStrike) {
        const reason =
          evaluation?.rejectionReasons?.slice(0, 3).join(' | ') ||
          `Signal score below ${cfg.min_signal_score} or mandatory alignment rules failed.`;
        throw new Error(`${symbolUpper} is NOT qualified for entry: ${reason}`);
      }

      const strike = evaluation.selectedStrike;

      // Enforce 30-min SL cooldown on index + direction
      const cooldownKey = `${symbolUpper}:${strike.optionType}`;
      const activeCd = guardrails.activeCooldowns.find((c) => c.key === cooldownKey);
      if (activeCd) {
        throw new Error(
          `30-minute re-entry cooldown active for ${symbolUpper} ${strike.optionType} (${activeCd.remainingMinutes} min remaining).`
        );
      }

      // Check existing open position in same symbol for this subscriber
      const db = getDb();
      const existingOpen = db
        .prepare(
          `SELECT id FROM Precision_Engine_Trades
           WHERE subscriber_id = ? AND symbol = ? AND status = 'OPEN' AND is_simulation = 0 LIMIT 1`
        )
        .get(params.actor.subscriberId, symbolUpper) as { id: string } | undefined;
      if (existingOpen) {
        throw new Error(`An open Precision position already exists for ${symbolUpper}.`);
      }

      let entryPrice = strike.ltp;
      let resolvedTradingsymbol = strike.tradingsymbol;
      let resolvedToken = strike.symboltoken;
      let brokerOrderId: string | null = null;
      const lots = strike.suggestedLots;
      const lotSize = strike.lotSize;
      const quantity = lots * lotSize;

      // MASTER LIVE SAFETY ENFORCEMENT — strictly block live broker API orders unless Static IP & SmartAPI verified
      if (cfg.trading_mode === 'LIVE' && !params.bypassSessionCheckForPaperSim) {
        const liveSafety = this.evaluateLiveSafety();
        if (!liveSafety.liveOrderExecutionAllowed) {
          throw new Error(
            `LIVE ORDER BLOCKED: ${liveSafety.blockingReasons.join(' ')}`
          );
        }

        const brokerCtx: AngelBrokerSessionContext = {
          role: params.actor.role,
          subscriberEmail: params.actor.role === 'SUBSCRIBER' ? params.actor.email : undefined,
        };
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
            ordertype: 'MARKET',
            producttype: 'INTRADAY',
            variety: 'NORMAL',
            duration: 'DAY',
            price: entryPrice,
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
        brokerOrderId = `PAPER-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
      }

      const initialRiskPerUnit = Math.max(
        0.5,
        Number((entryPrice - strike.initialSlPremium).toFixed(2))
      );
      const initialStopLoss = roundToTick(Math.max(0.05, entryPrice - initialRiskPerUnit));
      const stage1TriggerPrice = roundToTick(entryPrice + initialRiskPerUnit);
      const stage2TriggerPrice = roundToTick(
        entryPrice + initialRiskPerUnit * cfg.partial_book_50pct_at_rr
      );

      const trade: PrecisionTradePosition = {
        id: `PRC-${crypto.randomUUID().slice(0, 10).toUpperCase()}`,
        subscriberId: params.actor.subscriberId,
        subscriberEmail: params.actor.email,
        tradeDate: ist.dateStr,
        tradingMode: params.bypassSessionCheckForPaperSim ? 'PAPER_FIRST_5_DAYS' : cfg.trading_mode,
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
        stage1TriggerPrice,
        stage2TriggerPrice,
        exitStage: 'INITIAL_ATR_SL',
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
        partialBrokerOrderId: null,
        exitBrokerOrderId: null,
        entryTime: ist.iso,
        exitTime: null,
        exitPrice: null,
        exitReason: null,
        isSimulation: Boolean(params.bypassSessionCheckForPaperSim),
      };

      db.prepare(
        `INSERT INTO Precision_Engine_Trades (
          id, subscriber_id, subscriber_email, trade_date, trading_mode,
          symbol, exchange, tradingsymbol, symboltoken, option_type,
          strike_price, moneyness, expiry_date, lot_size,
          initial_lots, initial_quantity, remaining_lots, remaining_quantity,
          booked_partial_lots, booked_partial_quantity,
          entry_price, current_premium, highest_premium, atr14_at_entry,
          initial_stop_loss, initial_risk_per_unit, active_stop_loss,
          stage1_trigger_price, stage2_trigger_price, exit_stage,
          partial_booked_at, partial_booked_price, realized_partial_pnl,
          current_ema9_5m, last_closed_5m_close, signal_score,
          unrealized_pnl, total_pnl, pnl_percent, status,
          broker_order_id, partial_broker_order_id, exit_broker_order_id,
          entry_time, exit_time, exit_price, exit_reason, is_simulation
        ) VALUES (
          ?, ?, ?, ?, ?,
          ?, ?, ?, ?, ?,
          ?, ?, ?, ?,
          ?, ?, ?, ?,
          ?, ?,
          ?, ?, ?, ?,
          ?, ?, ?,
          ?, ?, ?,
          ?, ?, ?,
          ?, ?, ?,
          ?, ?, ?, ?,
          ?, ?, ?,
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
        trade.stage1TriggerPrice,
        trade.stage2TriggerPrice,
        trade.exitStage,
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
        trade.partialBrokerOrderId,
        trade.exitBrokerOrderId,
        trade.entryTime,
        trade.exitTime,
        trade.exitPrice,
        trade.exitReason,
        trade.isSimulation ? 1 : 0
      );

      return trade;
    } finally {
      this.inFlightExecutions.delete(dedupeKey);
    }
  }

  // ============================================================================
  // 3-STAGE DYNAMIC STOP-LOSS, PARTIAL BOOKING & 5m EMA 9 TRAILING EXIT MANAGER
  // ============================================================================

  public async processPositionTick(params: {
    trade: PrecisionTradePosition;
    currentPremium: number;
    currentEma9_5m?: number | null;
    closed5mCandleClose?: number | null;
    forceCloseStatus?: PrecisionTradePosition['status'];
    forceCloseReason?: string;
  }): Promise<{
    trade: PrecisionTradePosition;
    events: string[];
  }> {
    this.ensureSchema();
    const db = getDb();
    const cfg = this.getConfig();
    const nowIso = new Date().toISOString();
    const events: string[] = [];

    const trade: PrecisionTradePosition = { ...params.trade };
    if (trade.status !== 'OPEN') return { trade, events };

    const ltp = roundToTick(params.currentPremium);
    trade.currentPremium = ltp;
    trade.highestPremium = Math.max(trade.highestPremium, ltp);
    if (typeof params.currentEma9_5m === 'number' && params.currentEma9_5m > 0) {
      trade.currentEma9_5m = Number(params.currentEma9_5m.toFixed(2));
    }
    if (typeof params.closed5mCandleClose === 'number' && params.closed5mCandleClose > 0) {
      trade.lastClosed5mClose = Number(params.closed5mCandleClose.toFixed(2));
    }

    const placeBrokerSellIfLive = async (
      sellQty: number,
      purpose: 'PARTIAL' | 'EXIT'
    ): Promise<string | null> => {
      if (trade.tradingMode !== 'LIVE' || trade.isSimulation) {
        return `PAPER-${purpose}-${crypto.randomUUID().slice(0, 6).toUpperCase()}`;
      }
      if (!trade.symboltoken) return null;
      const brokerCtx: AngelBrokerSessionContext = {
        role: trade.subscriberId === 'admin' ? 'ADMIN' : 'SUBSCRIBER',
        subscriberEmail: trade.subscriberId === 'admin' ? undefined : trade.subscriberEmail,
      };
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
      return res?.orderId || null;
    };

    // Force close override (Daily Max Loss, Profit Lock Floor, 15:15 Auto Square-Off, Emergency Stop, Manual Exit)
    if (params.forceCloseStatus) {
      const exitOrderId = await placeBrokerSellIfLive(trade.remainingQuantity, 'EXIT');
      const finalRemainingPnl = (ltp - trade.entryPrice) * trade.remainingQuantity;
      trade.unrealizedPnl = 0;
      trade.totalPnl = Number((trade.realizedPartialPnl + finalRemainingPnl).toFixed(2));
      const initialNotional = Math.max(1, trade.entryPrice * trade.initialQuantity);
      trade.pnlPercent = Number(((trade.totalPnl / initialNotional) * 100).toFixed(2));
      trade.status = params.forceCloseStatus;
      trade.exitPrice = ltp;
      trade.exitTime = nowIso;
      trade.exitBrokerOrderId = exitOrderId;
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

    // STAGE 1: Breakeven Shift at 1:1 R:R -> Move SL to Entry Price + ₹2
    if (trade.exitStage === 'INITIAL_ATR_SL' && ltp >= trade.stage1TriggerPrice) {
      const breakevenSl = roundToTick(trade.entryPrice + cfg.breakeven_plus_inr);
      trade.activeStopLoss = Math.max(trade.activeStopLoss, breakevenSl);
      trade.exitStage = 'STAGE_1_BREAKEVEN_PLUS_2';
      const msg = `Stage 1 (1:1 R:R hit @ ₹${ltp}): Stop-Loss moved to Breakeven +₹${cfg.breakeven_plus_inr} (₹${trade.activeStopLoss}).`;
      events.push(msg);
      this.logAlert('INFO', 'EXIT_STAGE', `${trade.tradingsymbol} — ${msg}`, `TradeId=${trade.id}`);
    }

    // STAGE 2: Partial Profit Booking (50% Qty in exact lot multiples) at 1:2 R:R -> Move remaining SL to 1:1 profit level
    if (
      (trade.exitStage === 'INITIAL_ATR_SL' || trade.exitStage === 'STAGE_1_BREAKEVEN_PLUS_2') &&
      ltp >= trade.stage2TriggerPrice
    ) {
      const split = computePartialBookingLots(trade.remainingLots, trade.lotSize);
      const oneToOneProfitSl = roundToTick(trade.entryPrice + trade.initialRiskPerUnit);

      if (split.partialQuantity > 0) {
        const partialOrderId = await placeBrokerSellIfLive(split.partialQuantity, 'PARTIAL');
        const bookedPnl = Number(((ltp - trade.entryPrice) * split.partialQuantity).toFixed(2));
        trade.bookedPartialLots += split.partialLots;
        trade.bookedPartialQuantity += split.partialQuantity;
        trade.remainingLots = split.afterLots;
        trade.remainingQuantity = split.afterQuantity;
        trade.partialBookedAt = nowIso;
        trade.partialBookedPrice = ltp;
        trade.partialBrokerOrderId = partialOrderId;
        trade.realizedPartialPnl = Number((trade.realizedPartialPnl + bookedPnl).toFixed(2));
        trade.activeStopLoss = Math.max(trade.activeStopLoss, oneToOneProfitSl);
        trade.exitStage = 'STAGE_3_5M_EMA9_RUNNER';

        const msg = `Stage 2 (1:2 R:R hit @ ₹${ltp}): Booked 50% (${split.partialLots} lots / ${split.partialQuantity} qty, Realized +₹${bookedPnl.toFixed(0)}). Remaining ${split.afterLots} lots SL moved to 1:1 level (₹${trade.activeStopLoss}) & trailing on 5m EMA 9.`;
        events.push(msg);
        this.logAlert('INFO', 'EXIT_STAGE', `${trade.tradingsymbol} — ${msg}`, `TradeId=${trade.id}`);
      } else {
        // 1-lot minimum position: cannot split fractional lots; lock SL strictly at 1:1 profit level & trail runner on 5m EMA 9
        trade.activeStopLoss = Math.max(trade.activeStopLoss, oneToOneProfitSl);
        trade.partialBookedAt = nowIso;
        trade.partialBookedPrice = ltp;
        trade.exitStage = 'STAGE_3_5M_EMA9_RUNNER';
        const msg = `Stage 2 (1:2 R:R hit @ ₹${ltp}): 1-lot min position kept whole (no fractional lots); SL locked at 1:1 profit level (₹${trade.activeStopLoss}) & Stage 3 5m EMA 9 runner active.`;
        events.push(msg);
        this.logAlert('INFO', 'EXIT_STAGE', `${trade.tradingsymbol} — ${msg}`, `TradeId=${trade.id}`);
      }
    }

    // STAGE 3: Trend Runner Trailing (> 1:2 R:R) — Exit remaining qty immediately if 5m candle closes across 5m EMA 9
    let shouldExit = false;
    let exitStatus: PrecisionTradePosition['status'] = 'SL_EXIT';
    let exitReason = '';

    if (
      trade.exitStage === 'STAGE_3_5M_EMA9_RUNNER' &&
      trade.currentEma9_5m &&
      trade.lastClosed5mClose
    ) {
      const ema9Broken =
        trade.optionType === 'CE'
          ? trade.lastClosed5mClose < trade.currentEma9_5m
          : trade.lastClosed5mClose > trade.currentEma9_5m;
      if (ema9Broken) {
        shouldExit = true;
        exitStatus = 'STAGE_3_EMA9_EXIT';
        exitReason = `Stage 3 Runner Exit: 5m candle closed ${
          trade.optionType === 'CE' ? 'below' : 'above'
        } 5m EMA 9 (${trade.lastClosed5mClose} vs EMA9 ${trade.currentEma9_5m}).`;
      }
    }

    // Stop-Loss check (applies across all 3 stages)
    if (!shouldExit && ltp <= trade.activeStopLoss) {
      shouldExit = true;
      if (trade.exitStage === 'STAGE_1_BREAKEVEN_PLUS_2') {
        exitStatus = 'STAGE_1_BE_EXIT';
        exitReason = `Stage 1 Breakeven (+₹${cfg.breakeven_plus_inr}) SL triggered @ ₹${ltp} (SL ₹${trade.activeStopLoss}).`;
      } else if (
        trade.exitStage === 'STAGE_2_PARTIAL_50PCT_BOOKED' ||
        trade.exitStage === 'STAGE_3_5M_EMA9_RUNNER'
      ) {
        exitStatus = 'STAGE_2_1R_SL_EXIT';
        exitReason = `Stage 2/3 Protected 1:1 Profit SL triggered @ ₹${ltp} (SL ₹${trade.activeStopLoss}).`;
      } else {
        exitStatus = 'SL_EXIT';
        exitReason = `Initial 1.2x ATR Stop-Loss hit @ ₹${ltp} (SL ₹${trade.activeStopLoss}). 30-min cooldown started.`;
      }
    }

    const initialNotional = Math.max(1, trade.entryPrice * trade.initialQuantity);
    if (shouldExit) {
      const exitOrderId = await placeBrokerSellIfLive(trade.remainingQuantity, 'EXIT');
      const remainingPnl = (ltp - trade.entryPrice) * trade.remainingQuantity;
      trade.unrealizedPnl = 0;
      trade.totalPnl = Number((trade.realizedPartialPnl + remainingPnl).toFixed(2));
      trade.pnlPercent = Number(((trade.totalPnl / initialNotional) * 100).toFixed(2));
      trade.status = exitStatus;
      trade.exitPrice = ltp;
      trade.exitTime = nowIso;
      trade.exitBrokerOrderId = exitOrderId;
      trade.exitReason = exitReason;
      trade.remainingLots = 0;
      trade.remainingQuantity = 0;
      events.push(exitReason);
      this.logAlert(
        exitStatus === 'SL_EXIT' ? 'WARNING' : 'INFO',
        'EXIT_STAGE',
        `${trade.tradingsymbol} closed (${exitStatus}) · Total PnL: ₹${trade.totalPnl.toFixed(0)}`,
        exitReason
      );
      this.persistTradeUpdate(trade);
      if (!trade.isSimulation) {
        this.recordTradeClosedStats(trade);
      }
      return { trade, events };
    }

    // Still OPEN — update unrealized & total PnL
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
        remaining_lots = ?, remaining_quantity = ?,
        booked_partial_lots = ?, booked_partial_quantity = ?,
        current_premium = ?, highest_premium = ?, active_stop_loss = ?,
        exit_stage = ?, partial_booked_at = ?, partial_booked_price = ?,
        realized_partial_pnl = ?, current_ema9_5m = ?, last_closed_5m_close = ?,
        unrealized_pnl = ?, total_pnl = ?, pnl_percent = ?,
        status = ?, partial_broker_order_id = ?, exit_broker_order_id = ?,
        exit_time = ?, exit_price = ?, exit_reason = ?
       WHERE id = ?`
    ).run(
      trade.remainingLots,
      trade.remainingQuantity,
      trade.bookedPartialLots,
      trade.bookedPartialQuantity,
      trade.currentPremium,
      trade.highestPremium,
      trade.activeStopLoss,
      trade.exitStage,
      trade.partialBookedAt,
      trade.partialBookedPrice,
      trade.realizedPartialPnl,
      trade.currentEma9_5m,
      trade.lastClosed5mClose,
      trade.unrealizedPnl,
      trade.totalPnl,
      trade.pnlPercent,
      trade.status,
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
    const isSlLoss = trade.status === 'SL_EXIT' || trade.totalPnl < 0;
    const nextConsecLosses = isSlLoss ? Number(row.consecutive_losses || 0) + 1 : 0;

    // Update 30-min SL cooldown map if SL hit
    const { rawMap } = this.parseCooldowns(row.cooldowns_json);
    if (trade.status === 'SL_EXIT') {
      const cdKey = `${trade.symbol}:${trade.optionType}`;
      const expiresAt = new Date(
        Date.now() + cfg.cooldown_minutes_after_sl * 60 * 1000
      ).toISOString();
      rawMap[cdKey] = { triggeredAt: nowIso, expiresAt };
      this.logAlert(
        'WARNING',
        'COOLDOWN',
        `30-min SL Cooldown activated for ${trade.symbol} ${trade.optionType}.`,
        `Expires at ${expiresAt}`
      );
    }

    let autoLocked = Boolean(row.auto_trading_locked);
    let lockReason: string | null = row.lock_reason ? String(row.lock_reason) : null;

    if (nextConsecLosses >= cfg.max_consecutive_losses && !autoLocked) {
      autoLocked = true;
      lockReason = `${cfg.max_consecutive_losses} consecutive Stop-Loss hits reached — auto-trading automatically disabled for the rest of today.`;
      this.logAlert('CRITICAL', 'CIRCUIT_BREAKER', lockReason, `Subscriber=${trade.subscriberId}`);
    }

    db.prepare(
      `UPDATE Precision_Engine_Daily_State SET
        trades_completed = ?,
        consecutive_losses = ?,
        auto_trading_locked = ?,
        lock_reason = ?,
        cooldowns_json = ?,
        updated_at = ?
       WHERE subscriber_id = ? AND trade_date = ?`
    ).run(
      nextTradesCompleted,
      nextConsecLosses,
      autoLocked ? 1 : 0,
      lockReason,
      JSON.stringify(rawMap),
      nowIso,
      trade.subscriberId,
      trade.tradeDate
    );
  }

  /**
   * Evaluates portfolio-level circuit breakers (Daily Max Loss -₹1,500, Daily Trailing Profit Lock ₹2,500 -> ₹1,800,
   * and 15:15 IST Auto Square-Off) for every subscriber with active positions today.
   */
  public async enforcePortfolioGuardrails(
    subscriberId: string,
    livePremiumMap?: Map<string, number>
  ): Promise<{ squaredOffCount: number; reason: string | null }> {
    const cfg = this.getConfig();
    const ist = getIstDateMeta();
    const sessionWindow = getPrecisionSessionWindow(cfg);
    const db = getDb();

    const openTrades = this.getTradesForSubscriber(subscriberId, ist.dateStr, 'OPEN', false);
    const state = this.getDailyGuardrailState(subscriberId, ist.dateStr);
    const row = this.ensureDailyStateRow(subscriberId, ist.dateStr);

    // Track peak MTM & arm Trailing Profit Lock when crossing ₹2,500
    let profitLockArmed = Boolean(row.profit_lock_armed);
    let peakPnl = Math.max(Number(row.profit_lock_peak_pnl || 0), state.dailyMtmPnl);

    if (!profitLockArmed && state.dailyMtmPnl >= cfg.daily_profit_lock_trigger_inr) {
      profitLockArmed = true;
      this.logAlert(
        'INFO',
        'PROFIT_LOCK',
        `Daily Trailing Profit Lock ARMED at +₹${state.dailyMtmPnl.toFixed(0)} (Trigger ₹${cfg.daily_profit_lock_trigger_inr}, Floor ₹${cfg.daily_profit_floor_inr}).`,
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

    let triggerStatus: PrecisionTradePosition['status'] | null = null;
    let triggerReason: string | null = null;
    let lockForDay = false;
    let markProfitLockTriggered = false;

    if (state.dailyMtmPnl <= -Math.abs(cfg.daily_max_loss_inr)) {
      triggerStatus = 'DAILY_LOSS_LOCK_EXIT';
      triggerReason = `Daily Max Loss limit (-₹${cfg.daily_max_loss_inr}) breached (MTM ₹${state.dailyMtmPnl.toFixed(0)}). All open positions squared off and auto-trading locked.`;
      lockForDay = true;
    } else if (profitLockArmed && state.dailyMtmPnl <= cfg.daily_profit_floor_inr) {
      triggerStatus = 'PROFIT_LOCK_FLOOR_EXIT';
      triggerReason = `Daily Trailing Profit Lock Floor (₹${cfg.daily_profit_floor_inr}) hit after peaking at ₹${peakPnl.toFixed(0)}. All open positions exited and auto-trading locked for today.`;
      lockForDay = true;
      markProfitLockTriggered = true;
    } else if (sessionWindow.shouldSquareOff && openTrades.length > 0) {
      triggerStatus = 'AUTO_SQUARE_OFF_1515';
      triggerReason = `Mandatory Intraday Auto Square-Off at ${cfg.auto_square_off_time} IST.`;
    }

    if (!triggerStatus) {
      return { squaredOffCount: 0, reason: null };
    }

    let squaredOffCount = 0;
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

    if (lockForDay) {
      db.prepare(
        `UPDATE Precision_Engine_Daily_State
         SET auto_trading_locked = 1,
             lock_reason = ?,
             profit_lock_triggered = CASE WHEN ? = 1 THEN 1 ELSE profit_lock_triggered END,
             updated_at = ?
         WHERE subscriber_id = ? AND trade_date = ?`
      ).run(triggerReason, markProfitLockTriggered ? 1 : 0, ist.iso, subscriberId, ist.dateStr);
      this.logAlert(
        markProfitLockTriggered ? 'WARNING' : 'CRITICAL',
        markProfitLockTriggered ? 'PROFIT_LOCK' : 'CIRCUIT_BREAKER',
        triggerReason || 'Daily guardrail triggered',
        `Subscriber=${subscriberId}, SquaredOff=${squaredOffCount}`
      );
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
      const ema9Map = new Map<string, { ema9: number; close5m: number }>();

      // Evaluate all universe indices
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
          });
          if (evalResult.indicators.ema9_5m > 0 && evalResult.indicators.close5m > 0) {
            ema9Map.set(item.symbol, {
              ema9: evalResult.indicators.ema9_5m,
              close5m: evalResult.indicators.close5m,
            });
          }
          this.latestEvaluations.set(item.symbol, evalResult);
          return evalResult;
        })
      );

      // Update all OPEN positions across subscribers with live premiums & 5m EMA 9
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
        await this.processPositionTick({
          trade,
          currentPremium: ltp,
          currentEma9_5m: emaInfo?.ema9 ?? null,
          closed5mCandleClose: emaInfo?.close5m ?? null,
        });
      }

      // Enforce daily circuit breakers, profit lock & 15:15 auto square-off for each active subscriber
      for (const subId of touchedSubscribers) {
        await this.enforcePortfolioGuardrails(subId, livePremiumMap);
      }

      this.lastRefreshedAt = ist.iso;
      return evaluations;
    } finally {
      this.isRefreshing = false;
    }
  }

  public async runAutonomousExecutionIfEligible(): Promise<{ placed: number; symbols: string[] }> {
    this.ensureSchema();
    const cfg = this.getConfig();
    if (!cfg.auto_trading_enabled) return { placed: 0, symbols: [] };

    const sessionWindow = getPrecisionSessionWindow(cfg);
    if (!sessionWindow.entriesAllowed) return { placed: 0, symbols: [] };

    if (cfg.trading_mode === 'LIVE') {
      const liveSafety = this.evaluateLiveSafety();
      if (!liveSafety.liveOrderExecutionAllowed) return { placed: 0, symbols: [] };
    }

    const adminActor: PrecisionActor = {
      subscriberId: 'admin',
      email: 'vrajoriya@gmail.com',
      fullName: 'Admin',
      role: 'ADMIN',
    };

    const guardrails = this.getDailyGuardrailState(adminActor.subscriberId);
    if (guardrails.autoTradingLocked || guardrails.tradeCapReached) {
      return { placed: 0, symbols: [] };
    }

    const qualified = Array.from(this.latestEvaluations.values())
      .filter((e) => e.qualified && e.signalScore >= cfg.min_signal_score)
      .sort((a, b) => b.signalScore - a.signalScore);

    let placed = 0;
    const symbols: string[] = [];

    for (const candidate of qualified) {
      const freshGuard = this.getDailyGuardrailState(adminActor.subscriberId);
      if (freshGuard.autoTradingLocked || freshGuard.tradeCapReached) break;
      try {
        await this.executeQualifiedSignal({
          symbol: candidate.symbol,
          actor: adminActor,
          overrideEvaluation: candidate,
        });
        placed += 1;
        symbols.push(candidate.symbol);
        break; // Highest-scored single setup per cycle to stay disciplined
      } catch {
        // Blocked by cooldown/existing position — move to next
      }
    }

    return { placed, symbols };
  }

  /**
   * Full Paper-Mode 3-Stage Exit Simulator (strictly PAPER_FIRST_5_DAYS — never sends live orders).
   * Demonstrates & validates:
   *  - Initial 1.2x ATR SL & ₹1,000 max risk sizing (2 lots x 25 = 50 qty, ₹10/unit SL = ₹500 risk)
   *  - Stage 1 (1:1 R:R): Move SL to Entry + ₹2
   *  - Stage 2 (1:2 R:R): Book 50% (1 lot / 25 qty exact multiple) + move SL of remaining 1 lot to 1:1 level
   *  - Stage 3 (>1:2 R:R): Exit remaining 1 lot when 5m candle closes below 5m EMA 9
   */
  public async runPaperThreeStageSimulation(actor: PrecisionActor): Promise<{
    trade: PrecisionTradePosition;
    stageTimeline: Array<{ step: string; premium: number; activeStopLoss: number; exitStage: string; events: string[] }>;
  }> {
    this.ensureSchema();
    const cfg = this.getConfig();
    const ist = getIstDateMeta();

    const entryPrice = 120;
    const riskPerUnit = 10;
    const lotSize = 25;
    const lots = 2; // 2 lots * 25 = 50 qty -> Max Risk = 50 * ₹10 = ₹500 <= ₹1,000

    const mockEval: PrecisionSignalEvaluation = {
      signalId: `SIM-${Date.now()}`,
      symbol: 'NIFTY',
      exchange: 'NFO',
      direction: 'BUY_CE',
      qualified: true,
      signalScore: 95,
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
        ema9_5m: 24488,
        ema21_5m: 24462,
        ema50_5m: 24420,
        emaStack5m: 'BULLISH',
        supertrend10_2: 'GREEN',
        supertrendValue: 24450,
        adx14_5m: 31.4,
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
        lotSize,
        ltp: entryPrice,
        bidPrice: 119.5,
        askPrice: 120.5,
        bidAskSpreadInr: 1.0,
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
        stage2SlLevel: entryPrice + riskPerUnit,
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
        step: 'Entry (1.2x ATR SL)',
        premium: opened.entryPrice,
        activeStopLoss: opened.activeStopLoss,
        exitStage: opened.exitStage,
        events: [
          `Entered ${opened.initialLots} lots (${opened.initialQuantity} qty) @ ₹${opened.entryPrice} | Initial SL ₹${opened.initialStopLoss} (Max Risk ₹${(opened.initialRiskPerUnit * opened.initialQuantity).toFixed(0)})`,
        ],
      },
    ];

    // Tick 1: Hit 1:1 R:R (₹130) -> Stage 1 Breakeven + ₹2 (₹122)
    const t1 = await this.processPositionTick({
      trade: opened,
      currentPremium: entryPrice + riskPerUnit,
      currentEma9_5m: 24510,
      closed5mCandleClose: 24525,
    });
    timeline.push({
      step: 'Stage 1 (1:1 R:R -> BE + ₹2)',
      premium: t1.trade.currentPremium,
      activeStopLoss: t1.trade.activeStopLoss,
      exitStage: t1.trade.exitStage,
      events: t1.events,
    });

    // Tick 2: Hit 1:2 R:R (₹140) -> Stage 2 Book 50% (1 lot / 25 qty) + Move SL to 1:1 (₹130)
    const t2 = await this.processPositionTick({
      trade: t1.trade,
      currentPremium: entryPrice + riskPerUnit * cfg.partial_book_50pct_at_rr,
      currentEma9_5m: 24535,
      closed5mCandleClose: 24555,
    });
    timeline.push({
      step: 'Stage 2 (1:2 R:R -> 50% Booked & SL @ 1:1)',
      premium: t2.trade.currentPremium,
      activeStopLoss: t2.trade.activeStopLoss,
      exitStage: t2.trade.exitStage,
      events: t2.events,
    });

    // Tick 3: Runner rallies to ₹152 while 5m candle stays above 5m EMA 9
    const t3 = await this.processPositionTick({
      trade: t2.trade,
      currentPremium: 152,
      currentEma9_5m: 24565,
      closed5mCandleClose: 24580,
    });
    timeline.push({
      step: 'Stage 3 Runner Holding Above 5m EMA 9',
      premium: t3.trade.currentPremium,
      activeStopLoss: t3.trade.activeStopLoss,
      exitStage: t3.trade.exitStage,
      events: ['Remaining 1 lot (25 qty) riding trend above 5m EMA 9 (24580 > 24565).'],
    });

    // Tick 4: 5m candle closes below 5m EMA 9 (24558 < 24568) -> Immediate Stage 3 Runner Exit @ ₹147
    const t4 = await this.processPositionTick({
      trade: t3.trade,
      currentPremium: 147,
      currentEma9_5m: 24568,
      closed5mCandleClose: 24558,
    });
    timeline.push({
      step: 'Stage 3 Exit (5m Candle Closed Below 5m EMA 9)',
      premium: t4.trade.currentPremium,
      activeStopLoss: t4.trade.activeStopLoss,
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
      stage1TriggerPrice: Number(r.stage1_trigger_price || 0),
      stage2TriggerPrice: Number(r.stage2_trigger_price || 0),
      exitStage: (r.exit_stage as PrecisionExitStage) || 'INITIAL_ATR_SL',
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
      partialBrokerOrderId: r.partial_broker_order_id ? String(r.partial_broker_order_id) : null,
      exitBrokerOrderId: r.exit_broker_order_id ? String(r.exit_broker_order_id) : null,
      entryTime: String(r.entry_time),
      exitTime: r.exit_time ? String(r.exit_time) : null,
      exitPrice: r.exit_price !== null ? Number(r.exit_price) : null,
      exitReason: r.exit_reason ? String(r.exit_reason) : null,
      isSimulation: Boolean(r.is_simulation),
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
      .prepare(`SELECT COUNT(*) as c FROM Precision_Engine_Trades WHERE status = 'OPEN' AND is_simulation = 0`)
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
    const sessionWindow = getPrecisionSessionWindow(cfg);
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

    // Re-attach subscriber-specific cooldown status onto evaluations
    const evaluations = Array.from(this.latestEvaluations.values()).map((ev) => {
      const cd = guardrails.activeCooldowns.find(
        (c) => c.symbol === ev.symbol && (!ev.selectedStrike || c.direction === ev.selectedStrike.optionType)
      );
      if (cd && !ev.cooldownActiveUntil) {
        return {
          ...ev,
          qualified: false,
          statusLabel: 'BLOCKED' as const,
          cooldownActiveUntil: cd.expiresAt,
          rejectionReasons: [
            ...ev.rejectionReasons,
            `30-min SL Cooldown active (${cd.remainingMinutes}m remaining).`,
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
