import crypto from 'crypto';
import { getDb } from './db';
import {
  angelBrokerService,
  AngelBrokerSessionContext,
  classifySmartApiRejectionTag,
  computeSensexProtectiveLimitPrice,
  simulateSensexBfoDryRunOrder,
  type SensexBfoDryRunResult,
} from './angelBrokerService';
import { drawdownTradeSettingsService } from './drawdownTradeSettingsService';
import { adminTradingStrategyStore } from './adminTradingStrategyStore';
import {
  assertStrategyModuleEnabled,
  isStrategyModuleEnabled,
  isTradingViewJayGaneshRuleEnabled,
} from './strategyModuleGate';
import {
  computeInitialStrikeTrailingSl,
  evaluateStrikeTrailingSl,
} from '../src/utils/trailingSlRules';
import {
  DEFAULT_DAILY_TARGET_AMOUNT_INR,
  DEFAULT_PROFIT_LOCK_RULE_CONFIG,
  evaluateProfitLockTsl,
  sanitizeProfitLockConfig,
  type ProfitLockRuleConfig,
} from './profitLockTslRule';
// PART A, PART B & PART D: Global Risk Protection, Breakeven Auto-Lock & Performance Sync
import {
  evaluateUniversalMonotonicTslAndBreakeven,
  getGlobalRiskProtectionConfig,
  isPostHardSquareOffBlockedIst,
} from './globalRiskProtectionService';
import { notifyEngineTradeClosed } from './enginePerformanceService';
import {
  acquireExitLockAndCancelBrokerSl,
  placeInitialBrokerSlWithFailClosed,
  releaseExitLockAndFinalizeTrade,
  trailBrokerSlUpwardOnly,
} from './brokerStopLossGuard';
import type {
  SensexAdminConfig,
  SensexAuditLogEntry,
  SensexBacktestResult,
  SensexBacktestTradeItem,
  SensexDashboardData,
  SensexExecutionMode,
  SensexExpiryInfo,
  SensexExpiryKind,
  SensexOptionChainRow,
  SensexOptionContract,
  SensexOptionDirectionMode,
  SensexOptionQuote,
  SensexOrderType,
  SensexReasonTag,
  SensexScalpingIndicators,
  SensexScannerSignal,
  SensexSlMode,
  SensexStrikePreference,
  SensexTradeRecord,
} from '../src/types/scanner';

const SENSEX_SPOT_TOKEN = '99919000';
const SENSEX_STRIKE_STEP = 100;
const DEFAULT_BSE_SENSEX_LOT_SIZE = 20;
const AUTO_REFRESH_INTERVAL_MS = 60_000; // 1 minute per spec & API rate limits
const MIN_MANUAL_REFRESH_GAP_MS = 5_000;
const DUPLICATE_ORDER_COOLDOWN_MS = 45_000;

export interface SensexActorContext {
  subscriberId: string;
  email: string;
  fullName: string;
  role: 'ADMIN' | 'SUBSCRIBER';
}

interface RawCandle {
  timestamp: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

interface QuoteHistoryPoint {
  ltp: number;
  oi: number;
  volume: number;
  ts: number;
}

function roundToTick(price: number, tick = 0.05): number {
  const safeTick = tick > 0 ? tick : 0.05;
  const rounded = Math.round(price / safeTick) * safeTick;
  return Number(Math.max(safeTick, rounded).toFixed(2));
}

function getISTParts(now = new Date()): {
  dateStr: string;
  timeStr: string;
  minutesOfDay: number;
  dayOfWeek: number;
  iso: string;
} {
  const istMs = now.getTime() + 330 * 60 * 1000;
  const ist = new Date(istMs);
  const yyyy = ist.getUTCFullYear();
  const mm = String(ist.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(ist.getUTCDate()).padStart(2, '0');
  const hh = String(ist.getUTCHours()).padStart(2, '0');
  const min = String(ist.getUTCMinutes()).padStart(2, '0');
  const sec = String(ist.getUTCSeconds()).padStart(2, '0');
  return {
    dateStr: `${yyyy}-${mm}-${dd}`,
    timeStr: `${hh}:${min}:${sec}`,
    minutesOfDay: ist.getUTCHours() * 60 + ist.getUTCMinutes(),
    dayOfWeek: ist.getUTCDay(),
    iso: now.toISOString(),
  };
}

function parseTimeToMinutes(hhmm: string, fallbackMinutes: number): number {
  const match = String(hhmm || '').trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!match) return fallbackMinutes;
  const h = Number(match[1]);
  const m = Number(match[2]);
  if (!Number.isFinite(h) || !Number.isFinite(m) || h < 0 || h > 23 || m < 0 || m > 59) {
    return fallbackMinutes;
  }
  return h * 60 + m;
}

function formatExpiryIsoFromMs(ms: number): string {
  const ist = new Date(ms + 330 * 60 * 1000);
  const y = ist.getUTCFullYear();
  const m = String(ist.getUTCMonth() + 1).padStart(2, '0');
  const d = String(ist.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function formatExpiryLabel(expiryIso: string, kind: SensexExpiryKind): string {
  const parts = expiryIso.split('-');
  if (parts.length !== 3) return `${expiryIso} (${kind === 'MONTHLY' ? 'Monthly' : 'Weekly'})`;
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const mIdx = Math.max(0, Math.min(11, Number(parts[1]) - 1));
  return `${parts[2]} ${months[mIdx]} (${kind === 'MONTHLY' ? 'Monthly' : 'Weekly'})`;
}

function estimateChargesInr(entryPremium: number, exitPremium: number, quantity: number): number {
  const buyTurnover = Math.max(0, entryPremium * quantity);
  const sellTurnover = Math.max(0, exitPremium * quantity);
  const totalTurnover = buyTurnover + sellTurnover;
  const brokerage = 40; // ₹20 buy + ₹20 sell flat
  const stt = sellTurnover * 0.001; // 0.1% on sell option premium
  const exchTxn = totalTurnover * 0.00035;
  const sebi = totalTurnover * 0.000001;
  const stamp = buyTurnover * 0.00003;
  const gst = (brokerage + exchTxn + sebi) * 0.18;
  return Number((brokerage + stt + exchTxn + sebi + stamp + gst).toFixed(2));
}

function buildFallbackExpiries(now = new Date()): SensexExpiryInfo[] {
  // BSE SENSEX weekly options expire every Tuesday (or Thursday in legacy schedules); compute upcoming 4 expiries
  const ist = new Date(now.getTime() + 330 * 60 * 1000);
  const results: SensexExpiryInfo[] = [];
  const cursor = new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate()));

  while (results.length < 4) {
    // Tuesday = 2
    if (cursor.getUTCDay() === 2) {
      const y = cursor.getUTCFullYear();
      const m = cursor.getUTCMonth();
      const d = cursor.getUTCDate();
      const nextWeek = new Date(Date.UTC(y, m, d + 7));
      const kind: SensexExpiryKind = nextWeek.getUTCMonth() !== m ? 'MONTHLY' : 'WEEKLY';
      const monthsUpper = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
      const dd = String(d).padStart(2, '0');
      const expiryRaw = `${dd}${monthsUpper[m]}${y}`;
      const expiryIso = `${y}-${String(m + 1).padStart(2, '0')}-${dd}`;
      const daysToExpiry = Math.max(
        0,
        Math.ceil((Date.UTC(y, m, d, 10, 0, 0) - now.getTime()) / (24 * 60 * 60 * 1000))
      );
      results.push({
        expiryRaw,
        expiryIso,
        expiryLabel: formatExpiryLabel(expiryIso, kind),
        kind,
        daysToExpiry,
        contractCount: 22,
      });
    }
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return results;
}

// ============================================================================
// Pure Deterministic Sensex Scalping Indicators, Session Gate & Monotonic TSL
// ============================================================================

export function computeEma(values: number[], period: number): number {
  if (!values || values.length === 0) return 0;
  const p = Math.max(1, Math.floor(period));
  const k = 2 / (p + 1);
  let ema = values[0];
  for (let i = 1; i < values.length; i++) {
    ema = values[i] * k + ema * (1 - k);
  }
  return Number(ema.toFixed(2));
}

export function computeIntradayVwap(candles: RawCandle[]): number {
  if (!candles || candles.length === 0) return 0;
  let pvSum = 0;
  let volSum = 0;
  let equalSum = 0;
  for (const c of candles) {
    const typical = (c.high + c.low + c.close) / 3;
    equalSum += typical;
    const v = Number(c.volume || 0);
    if (v > 0) {
      pvSum += typical * v;
      volSum += v;
    }
  }
  if (volSum > 0) return Number((pvSum / volSum).toFixed(2));
  return Number((equalSum / candles.length).toFixed(2));
}

export function computeRsi(closes: number[], period = 14): number {
  if (!closes || closes.length < 2) return 50;
  const p = Math.max(2, Math.min(period, closes.length - 1));
  let gains = 0;
  let losses = 0;
  for (let i = 1; i <= p; i++) {
    const delta = closes[i] - closes[i - 1];
    if (delta >= 0) gains += delta;
    else losses += Math.abs(delta);
  }
  let avgGain = gains / p;
  let avgLoss = losses / p;
  for (let i = p + 1; i < closes.length; i++) {
    const delta = closes[i] - closes[i - 1];
    const g = delta > 0 ? delta : 0;
    const l = delta < 0 ? Math.abs(delta) : 0;
    avgGain = (avgGain * (p - 1) + g) / p;
    avgLoss = (avgLoss * (p - 1) + l) / p;
  }
  if (avgLoss === 0) return avgGain === 0 ? 50 : 100;
  const rs = avgGain / avgLoss;
  return Number((100 - 100 / (1 + rs)).toFixed(2));
}

export function computeAtr(candles: RawCandle[], period = 14): number {
  if (!candles || candles.length < 2) return 0;
  const trs: number[] = [];
  for (let i = 1; i < candles.length; i++) {
    const cur = candles[i];
    const prevClose = candles[i - 1].close;
    const tr = Math.max(
      cur.high - cur.low,
      Math.abs(cur.high - prevClose),
      Math.abs(cur.low - prevClose)
    );
    trs.push(tr);
  }
  const p = Math.max(2, Math.min(period, trs.length));
  let atr = trs.slice(0, p).reduce((a, b) => a + b, 0) / p;
  for (let i = p; i < trs.length; i++) {
    atr = (atr * (p - 1) + trs[i]) / p;
  }
  return Number(atr.toFixed(2));
}

export function computeAdx(candles: RawCandle[], period = 14): number {
  if (!candles || candles.length < 5) return 0;
  const trs: number[] = [];
  const plusDms: number[] = [];
  const minusDms: number[] = [];
  for (let i = 1; i < candles.length; i++) {
    const cur = candles[i];
    const prev = candles[i - 1];
    const upMove = cur.high - prev.high;
    const downMove = prev.low - cur.low;
    plusDms.push(upMove > downMove && upMove > 0 ? upMove : 0);
    minusDms.push(downMove > upMove && downMove > 0 ? downMove : 0);
    trs.push(
      Math.max(
        cur.high - cur.low,
        Math.abs(cur.high - prev.close),
        Math.abs(cur.low - prev.close)
      )
    );
  }
  const p = Math.max(2, Math.min(period, Math.floor(trs.length / 2) || 2));
  let smoothTr = trs.slice(0, p).reduce((a, b) => a + b, 0);
  let smoothPlus = plusDms.slice(0, p).reduce((a, b) => a + b, 0);
  let smoothMinus = minusDms.slice(0, p).reduce((a, b) => a + b, 0);
  const dxList: number[] = [];

  const pushDx = () => {
    if (smoothTr <= 0) {
      dxList.push(0);
      return;
    }
    const plusDi = (smoothPlus / smoothTr) * 100;
    const minusDi = (smoothMinus / smoothTr) * 100;
    const denom = plusDi + minusDi;
    dxList.push(denom > 0 ? (Math.abs(plusDi - minusDi) / denom) * 100 : 0);
  };

  pushDx();
  for (let i = p; i < trs.length; i++) {
    smoothTr = smoothTr - smoothTr / p + trs[i];
    smoothPlus = smoothPlus - smoothPlus / p + plusDms[i];
    smoothMinus = smoothMinus - smoothMinus / p + minusDms[i];
    pushDx();
  }
  if (dxList.length === 0) return 0;
  const adxPeriod = Math.min(p, dxList.length);
  let adx = dxList.slice(0, adxPeriod).reduce((a, b) => a + b, 0) / adxPeriod;
  for (let i = adxPeriod; i < dxList.length; i++) {
    adx = (adx * (adxPeriod - 1) + dxList[i]) / adxPeriod;
  }
  return Number(adx.toFixed(2));
}

export function computeVolumeRatio20(candles: RawCandle[]): number {
  if (!candles || candles.length === 0) return 0;
  const lastVol = Number(candles[candles.length - 1].volume || 0);
  if (lastVol <= 0) return 0;
  const lookback = candles.slice(Math.max(0, candles.length - 21), candles.length - 1);
  const vols = lookback.map((c) => Number(c.volume || 0)).filter((v) => v > 0);
  if (vols.length === 0) return 1;
  const avg = vols.reduce((a, b) => a + b, 0) / vols.length;
  return avg > 0 ? Number((lastVol / avg).toFixed(2)) : 1;
}

export function aggregateCandlesTo3m(candles1m: RawCandle[]): RawCandle[] {
  if (!candles1m || candles1m.length < 3) return candles1m || [];
  const out: RawCandle[] = [];
  for (let i = 0; i + 2 < candles1m.length; i += 3) {
    const slice = candles1m.slice(i, i + 3);
    out.push({
      timestamp: slice[slice.length - 1].timestamp,
      open: slice[0].open,
      high: Math.max(...slice.map((c) => c.high)),
      low: Math.min(...slice.map((c) => c.low)),
      close: slice[slice.length - 1].close,
      volume: slice.reduce((a, c) => a + Number(c.volume || 0), 0),
    });
  }
  return out;
}

/**
 * Dual IST Sensex Scalping Windows:
 *  - Morning Window:   09:20 – 11:45 IST
 *  - Afternoon Window: 13:15 – 15:10 IST
 *  - Hard Auto Square-Off: 15:15 IST
 */
export function evaluateSensexSessionWindow(
  istMinutesOfDay: number,
  dayOfWeek: number,
  mandatorySquareOffMin = 15 * 60 + 15
): {
  allowed: boolean;
  window: 'MORNING_0920_1145' | 'AFTERNOON_1315_1510' | 'OUTSIDE_WINDOW';
  pastSquareOff: boolean;
} {
  const isWeekday = dayOfWeek >= 1 && dayOfWeek <= 5;
  if (!isWeekday) {
    return { allowed: false, window: 'OUTSIDE_WINDOW', pastSquareOff: false };
  }
  const pastSquareOff = istMinutesOfDay >= mandatorySquareOffMin;
  if (pastSquareOff) {
    return { allowed: false, window: 'OUTSIDE_WINDOW', pastSquareOff: true };
  }
  const inMorning = istMinutesOfDay >= 9 * 60 + 20 && istMinutesOfDay <= 11 * 60 + 45;
  if (inMorning) {
    return { allowed: true, window: 'MORNING_0920_1145', pastSquareOff: false };
  }
  const inAfternoon = istMinutesOfDay >= 13 * 60 + 15 && istMinutesOfDay <= 15 * 60 + 10;
  if (inAfternoon) {
    return { allowed: true, window: 'AFTERNOON_1315_1510', pastSquareOff: false };
  }
  return { allowed: false, window: 'OUTSIDE_WINDOW', pastSquareOff: false };
}

export function computeSensexScalpingIndicators(params: {
  candles1m: RawCandle[];
  candles5m: RawCandle[];
  timeframeExec: '1m' | '3m';
  istMinutesOfDay: number;
  dayOfWeek: number;
  mandatorySquareOffMin?: number;
}): SensexScalpingIndicators {
  const { candles1m, candles5m, timeframeExec } = params;
  const execCandles =
    timeframeExec === '3m' && candles1m.length >= 9 ? aggregateCandlesTo3m(candles1m) : candles1m;
  const c5 = candles5m.length >= 3 ? candles5m : execCandles;
  const closes5 = c5.map((c) => c.close);
  const closesExec = execCandles.map((c) => c.close);

  const ema9_5m = computeEma(closes5, 9);
  const ema21_5m = computeEma(closes5, 21);
  const vwap_5m = computeIntradayVwap(c5);
  const lastClose5 = closes5.length > 0 ? closes5[closes5.length - 1] : 0;
  const spotAboveVwap = vwap_5m > 0 ? lastClose5 > vwap_5m : false;

  const trend5mDirection: 'BULLISH' | 'BEARISH' | 'SIDEWAYS' =
    ema9_5m > ema21_5m && spotAboveVwap
      ? 'BULLISH'
      : ema9_5m < ema21_5m && vwap_5m > 0 && lastClose5 < vwap_5m
      ? 'BEARISH'
      : 'SIDEWAYS';

  const adx14 = computeAdx(execCandles.length >= 6 ? execCandles : c5, 14);
  const rsi14 = computeRsi(closesExec.length >= 5 ? closesExec : closes5, 14);
  const atr14 = computeAtr(execCandles.length >= 5 ? execCandles : c5, 14);
  const volumeRatio20 = computeVolumeRatio20(execCandles.length >= 5 ? execCandles : c5);
  const ema9_exec = computeEma(closesExec.length >= 3 ? closesExec : closes5, 9);

  const recent1m = candles1m.slice(-3);
  const prev1mSwingLow =
    recent1m.length > 0 ? Number(Math.min(...recent1m.map((c) => c.low)).toFixed(2)) : 0;
  const prev1mSwingHigh =
    recent1m.length > 0 ? Number(Math.max(...recent1m.map((c) => c.high)).toFixed(2)) : 0;

  const session = evaluateSensexSessionWindow(
    params.istMinutesOfDay,
    params.dayOfWeek,
    params.mandatorySquareOffMin ?? 15 * 60 + 15
  );

  return {
    timeframeExec,
    ema9_5m,
    ema21_5m,
    vwap_5m,
    spotAboveVwap,
    trend5mDirection,
    adx14,
    rsi14,
    atr14,
    volumeRatio20,
    ema9_exec,
    prev1mSwingLow,
    prev1mSwingHigh,
    activeSessionWindow: session.window,
  };
}

/**
 * Monotonic Trailing Stop-Loss for Sensex Options (NEVER moves backward):
 *  - Below +1R: keep current SL (never widen)
 *  - At +1R: move SL to breakeven + charges buffer
 *  - Above +1.5R: trail continuously below previous 1m swing low (or 1m/5m EMA 9 proxy)
 */
export function evaluateSensexMonotonicTrailingSl(params: {
  entryPrice: number;
  initialStopLossPrice: number;
  currentStopLossPrice: number;
  currentPremium: number;
  highestPremiumSeen: number;
  quantity: number;
  prev1mOptionSwingLow?: number | null;
  optionEma9?: number | null;
  targetPrice?: number;
  tick?: number;
}): {
  nextStopLoss: number;
  nextHighestPremium: number;
  rMultiple: number;
  stage: 'INITIAL' | 'BREAKEVEN_1R' | 'SWING_TRAIL_1_5R' | 'TARGET_LOCKED';
  slRaised: boolean;
} {
  const tick = params.tick && params.tick >= 0.05 ? params.tick : 0.05;
  const riskPoints = Math.max(1, params.entryPrice - params.initialStopLossPrice);
  const nextHighestPremium = Math.max(params.highestPremiumSeen || params.entryPrice, params.currentPremium);
  const rMultiple = Number(((nextHighestPremium - params.entryPrice) / riskPoints).toFixed(2));

  // Per-unit round-trip charges buffer so breakeven protects net P&L >= 0
  const estChargesTotal = estimateChargesInr(
    params.entryPrice,
    Math.max(params.entryPrice, params.currentPremium),
    Math.max(1, params.quantity)
  );
  const chargesBufferPerUnit = roundToTick(
    Math.max(0.5, estChargesTotal / Math.max(1, params.quantity)),
    tick
  );

  let candidateSl = params.currentStopLossPrice;
  let stage: 'INITIAL' | 'BREAKEVEN_1R' | 'SWING_TRAIL_1_5R' | 'TARGET_LOCKED' = 'INITIAL';

  // At +1R -> move SL to Breakeven (+ charges buffer)
  if (rMultiple >= 1.0) {
    const beSl = roundToTick(params.entryPrice + chargesBufferPerUnit, tick);
    if (beSl > candidateSl) {
      candidateSl = beSl;
    }
    stage = 'BREAKEVEN_1R';
  }

  // Above +1.5R -> trail continuously below prev 1m option swing low or EMA 9
  if (rMultiple >= 1.5) {
    const swingCandidate =
      typeof params.prev1mOptionSwingLow === 'number' &&
      Number.isFinite(params.prev1mOptionSwingLow) &&
      params.prev1mOptionSwingLow > 0
        ? roundToTick(params.prev1mOptionSwingLow - tick, tick)
        : 0;
    const emaCandidate =
      typeof params.optionEma9 === 'number' &&
      Number.isFinite(params.optionEma9) &&
      params.optionEma9 > 0
        ? roundToTick(params.optionEma9 - tick, tick)
        : 0;
    const fallbackTrail = roundToTick(
      nextHighestPremium - Math.max(2, riskPoints * 0.4),
      tick
    );
    const dynamicTrail = Math.max(swingCandidate, emaCandidate, fallbackTrail);
    // Keep trailing SL strictly below live premium (at least 1 tick gap) while advancing upward
    const cappedTrail = Math.min(roundToTick(params.currentPremium - tick, tick), dynamicTrail);
    if (cappedTrail > candidateSl) {
      candidateSl = cappedTrail;
    }
    stage = 'SWING_TRAIL_1_5R';
  }

  // Target achievement floor protection
  if (
    typeof params.targetPrice === 'number' &&
    params.targetPrice > 0 &&
    params.currentPremium >= params.targetPrice
  ) {
    const trailStep = Number(Math.min(10, Math.max(1, nextHighestPremium * 0.035)).toFixed(2));
    const targetFloor = roundToTick(Math.max(params.targetPrice, nextHighestPremium - trailStep), tick);
    if (targetFloor > candidateSl) {
      candidateSl = targetFloor;
    }
    stage = 'TARGET_LOCKED';
  }

  // Strictly monotonic: NEVER move SL downward
  const nextStopLoss = roundToTick(Math.max(params.currentStopLossPrice, candidateSl), tick);
  return {
    nextStopLoss,
    nextHighestPremium,
    rMultiple,
    stage,
    slRaised: nextStopLoss > params.currentStopLossPrice,
  };
}

class SensexOptionsEngine {
  private tablesInitialized = false;
  private config: SensexAdminConfig;
  private dailyProfitTargetInr = DEFAULT_DAILY_TARGET_AMOUNT_INR;
  private profitLockConfig: ProfitLockRuleConfig = { ...DEFAULT_PROFIT_LOCK_RULE_CONFIG };
  private profitProtectionArmedDates = new Map<string, { floorInr: number; peakInr: number }>();
  private profitFloorExitInFlight = new Set<string>();

  public setDailyProfitTargetInr(targetInr: number): void {
    if (Number.isFinite(targetInr) && targetInr >= 100) {
      this.dailyProfitTargetInr = Math.round(targetInr);
      this.profitLockConfig = sanitizeProfitLockConfig({
        ...this.profitLockConfig,
        dailyTargetAmount: this.dailyProfitTargetInr,
      });
    }
  }

  public setProfitLockConfig(cfg: Partial<ProfitLockRuleConfig>): void {
    this.profitLockConfig = sanitizeProfitLockConfig({
      ...this.profitLockConfig,
      ...cfg,
    });
    this.dailyProfitTargetInr = this.profitLockConfig.dailyTargetAmount;
  }

  public getProfitProtectionState(tradingDate: string): { active: boolean; floorInr: number | null; peakInr: number } {
    const entry = this.profitProtectionArmedDates.get(tradingDate);
    return {
      active: Boolean(entry),
      floorInr: entry ? entry.floorInr : null,
      peakInr: entry ? entry.peakInr : 0,
    };
  }

  // Live market state
  private lastRefreshedAtMs = 0;
  private refreshingPromise: Promise<void> | null = null;
  private backgroundTimer: ReturnType<typeof setInterval> | null = null;

  private spotQuote: SensexDashboardData['indexQuote'] = {
    symbol: 'SENSEX',
    symboltoken: SENSEX_SPOT_TOKEN,
    ltp: 80200,
    open: 80050,
    high: 80340,
    low: 79920,
    prevClose: 79980,
    change: 220,
    changePercent: 0.28,
    atmStrike: 80200,
    strikeStep: SENSEX_STRIKE_STEP,
    trend1m: 'SIDEWAYS',
    trend5m: 'SIDEWAYS',
    momentum1mPct: 0,
    momentum5mPct: 0,
    dataSource: 'FALLBACK_REF',
    updatedAt: new Date().toISOString(),
  };

  private candles1m: RawCandle[] = [];
  private candles5m: RawCandle[] = [];

  private contractMasterState: SensexDashboardData['contractMaster'] = {
    loaded: false,
    verifiedBfoContracts: 0,
    activeLotSize: DEFAULT_BSE_SENSEX_LOT_SIZE,
    strikeStep: SENSEX_STRIKE_STEP,
    selectedExpiry: null,
    availableExpiries: [],
    lastLoadedAt: null,
    error: null,
  };

  private selectedExpiryRaw: string | null = null;
  private optionChain: SensexOptionChainRow[] = [];
  private quoteBySymbol: Map<string, SensexOptionQuote> = new Map();
  private quoteHistory: Map<string, QuoteHistoryPoint[]> = new Map();
  private scannerState: SensexDashboardData['scanner'] = {
    buyCeSignals: [],
    buyPeSignals: [],
    noTradeSignals: [],
    totalScanned: 0,
  };

  private lastBacktest: SensexBacktestResult | null = null;
  // Duplicate order guard: `${subscriberId}|${tradingsymbol}` -> last order timestamp ms
  private recentOrderGuard: Map<string, number> = new Map();
  private autoOrderSubscribers: Map<string, SensexActorContext> = new Map();
  // Post-SL cooldown tracker: subscriberId -> timestamp ms of last SL_HIT
  private lastSlHitBySubscriber: Map<string, number> = new Map();
  // Pre-session Scrip Master refresh tracker (IST YYYY-MM-DD) & throttled token alert tracker
  private lastScripRefreshIstDate = '';
  private lastMissingTokenAlertMs = 0;

  constructor() {
    this.config = this.getDefaultConfig();
    this.ensureTables();
    this.loadConfigFromDb();
  }

  private getDefaultConfig(): SensexAdminConfig {
    return {
      enabled: true,
      directionMode: 'BOTH',
      strikePreference: 'ATM',
      lotQuantity: 1,
      useRiskBasedLots: true,
      riskPerTradeInr: 1000,
      riskRewardRatio: 2,
      stopLossPct: 15,
      targetPct: 30,
      slMode: 'FIXED_POINTS',
      fixedSlPoints: 20, // 15–25 pts Sensex option premium SL (configurable from Admin Console)
      partialExitEnabled: true,
      partialExitRr: 1.5, // Optional 50% booking at 1:1.5 R:R
      postSlCooldownMinutes: 7, // 5–10 minutes post-SL cooldown
      maxSpreadPoints: 2.5, // Max bid-ask spread in points
      limitBufferPoints: 1.5, // Protective LIMIT order buffer (rounded to 0.05 tick)
      adxMinThreshold: 18,
      volumeMultiplierMin: 1.2,
      scalpingTimeframe: '1m',
      trailingStopLossEnabled: true,
      trailingTriggerPct: 12,
      trailingStepPct: 8,
      maxDailyLossInr: 3000,
      maxDailyTrades: 3,
      maxOpenPositions: 2,
      tradingStartTime: '09:20',
      tradingEndTime: '15:10',
      mandatorySquareOffTime: '15:15',
      orderType: 'LIMIT', // Strict BFO compliance: protective LIMIT orders (never raw MARKET)
      autoTradingEnabled: false,
      executionMode: 'PAPER_TRADING',
      paperValidationPassed: true,
      paperValidatedAt: null,
      liveModeAuthorized: false,
      liveModeAuthorizedBy: null,
      liveModeAuthorizedAt: null,
      minVolume: 2500,
      minOpenInterest: 1500,
      maxSpreadPct: 2.5,
      preferredExpiryKind: 'NEAREST',
      updatedBy: 'system',
      updatedAt: new Date().toISOString(),
    };
  }

  private ensureTables(): void {
    if (this.tablesInitialized) return;
    const db = getDb();
    db.exec(`
      CREATE TABLE IF NOT EXISTS Sensex_Options_Config (
        id TEXT PRIMARY KEY,
        config_json TEXT NOT NULL,
        updated_by TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS Sensex_Options_Trades (
        id TEXT PRIMARY KEY,
        subscriber_id TEXT NOT NULL,
        subscriber_email TEXT NOT NULL,
        subscriber_name TEXT NOT NULL,
        trade_date TEXT NOT NULL,
        execution_mode TEXT NOT NULL,
        exchange TEXT NOT NULL,
        tradingsymbol TEXT NOT NULL,
        symboltoken TEXT NOT NULL,
        option_type TEXT NOT NULL,
        strike REAL NOT NULL,
        moneyness TEXT NOT NULL,
        expiry_raw TEXT NOT NULL,
        expiry_kind TEXT NOT NULL,
        side TEXT NOT NULL,
        order_type TEXT NOT NULL,
        lots INTEGER NOT NULL,
        lot_size INTEGER NOT NULL,
        quantity INTEGER NOT NULL,
        entry_price REAL NOT NULL,
        current_premium REAL NOT NULL,
        exit_price REAL,
        stop_loss_price REAL NOT NULL,
        initial_stop_loss_price REAL NOT NULL,
        target_price REAL NOT NULL,
        highest_premium_seen REAL NOT NULL,
        trailing_sl_active INTEGER NOT NULL DEFAULT 0,
        risk_per_trade_inr REAL NOT NULL,
        risk_reward_ratio REAL NOT NULL,
        gross_pnl REAL NOT NULL DEFAULT 0,
        charges_inr REAL NOT NULL DEFAULT 0,
        net_pnl REAL NOT NULL DEFAULT 0,
        pnl_percent REAL NOT NULL DEFAULT 0,
        status TEXT NOT NULL,
        order_status TEXT NOT NULL,
        broker_order_id TEXT,
        exit_broker_order_id TEXT,
        signal_id TEXT,
        entry_time TEXT NOT NULL,
        exit_time TEXT,
        exit_reason TEXT,
        notes TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_sensex_trades_sub_date
        ON Sensex_Options_Trades(subscriber_id, trade_date, status);

      CREATE INDEX IF NOT EXISTS idx_sensex_trades_status
        ON Sensex_Options_Trades(status, trade_date);

      CREATE TABLE IF NOT EXISTS Sensex_Options_Audit_Logs (
        id TEXT PRIMARY KEY,
        created_at TEXT NOT NULL,
        actor_email TEXT NOT NULL,
        subscriber_id TEXT,
        event_type TEXT NOT NULL,
        execution_mode TEXT NOT NULL,
        tradingsymbol TEXT,
        order_id TEXT,
        status TEXT NOT NULL,
        reason_tag TEXT,
        error_code TEXT,
        request_payload_json TEXT,
        detail TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_sensex_audit_created
        ON Sensex_Options_Audit_Logs(created_at DESC);
    `);

    // Safe additive migrations for pre-existing SQLite tables
    const migrations = [
      `ALTER TABLE Sensex_Options_Trades ADD COLUMN partial_exit_booked INTEGER NOT NULL DEFAULT 0`,
      `ALTER TABLE Sensex_Options_Trades ADD COLUMN partial_exit_qty INTEGER NOT NULL DEFAULT 0`,
      `ALTER TABLE Sensex_Options_Trades ADD COLUMN partial_exit_realized_pnl REAL NOT NULL DEFAULT 0`,
      `ALTER TABLE Sensex_Options_Audit_Logs ADD COLUMN reason_tag TEXT`,
      `ALTER TABLE Sensex_Options_Audit_Logs ADD COLUMN error_code TEXT`,
      `ALTER TABLE Sensex_Options_Audit_Logs ADD COLUMN request_payload_json TEXT`,
    ];
    for (const sql of migrations) {
      try {
        db.exec(sql);
      } catch {
        // Column already exists
      }
    }

    this.tablesInitialized = true;
  }

  private loadConfigFromDb(): void {
    try {
      this.ensureTables();
      const db = getDb();
      const row = db
        .prepare('SELECT config_json FROM Sensex_Options_Config WHERE id = ?')
        .get('global') as { config_json?: string } | undefined;
      if (row?.config_json) {
        const parsed = JSON.parse(row.config_json) as Partial<SensexAdminConfig>;
        this.config = {
          ...this.getDefaultConfig(),
          ...parsed,
          // Always enforce protective LIMIT orders for BFO Sensex compliance
          orderType: 'LIMIT',
        };
      }
    } catch {
      this.config = this.getDefaultConfig();
    }
  }

  private persistConfigToDb(): void {
    this.ensureTables();
    const db = getDb();
    db.prepare(
      `INSERT INTO Sensex_Options_Config (id, config_json, updated_by, updated_at)
       VALUES ('global', ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         config_json = excluded.config_json,
         updated_by = excluded.updated_by,
         updated_at = excluded.updated_at`
    ).run(JSON.stringify(this.config), this.config.updatedBy, this.config.updatedAt);
  }

  public logAudit(entry: {
    actorEmail: string;
    subscriberId?: string | null;
    eventType: string;
    executionMode?: SensexExecutionMode;
    tradingsymbol?: string | null;
    orderId?: string | null;
    status: 'OK' | 'BLOCKED' | 'ERROR';
    reasonTag?: SensexReasonTag | null;
    errorCode?: string | null;
    requestPayloadJson?: string | null;
    detail: string;
  }): void {
    try {
      this.ensureTables();
      const db = getDb();
      const id = `sx_aud_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
      db.prepare(
        `INSERT INTO Sensex_Options_Audit_Logs
         (id, created_at, actor_email, subscriber_id, event_type, execution_mode, tradingsymbol, order_id, status, reason_tag, error_code, request_payload_json, detail)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        id,
        new Date().toISOString(),
        entry.actorEmail || 'system',
        entry.subscriberId || null,
        entry.eventType,
        entry.executionMode || this.config.executionMode,
        entry.tradingsymbol || null,
        entry.orderId || null,
        entry.status,
        entry.reasonTag || null,
        entry.errorCode || null,
        entry.requestPayloadJson || null,
        entry.detail
      );

      // Mirror blocked/error events to Cloud Run logs with explicit reason tag & payload
      if (entry.status === 'ERROR' || entry.status === 'BLOCKED') {
        const logFn = entry.status === 'ERROR' ? console.error : console.warn;
        logFn(
          `[SENSEX_BFO][${entry.reasonTag || entry.eventType}] ${entry.tradingsymbol || 'SENSEX'} (${entry.executionMode || this.config.executionMode}) | err=${entry.errorCode || 'NONE'} | ${entry.detail}${
            entry.requestPayloadJson ? ` | payload=${entry.requestPayloadJson}` : ''
          }`
        );
      }
    } catch {
      // Never throw on audit log write failure
    }
  }

  public getAuditLogs(limit = 50): SensexAuditLogEntry[] {
    this.ensureTables();
    const safeLimit = Math.max(5, Math.min(200, Math.floor(limit || 50)));
    const db = getDb();
    const rows = db
      .prepare(
        `SELECT id, created_at, actor_email, subscriber_id, event_type, execution_mode, tradingsymbol, order_id, status, reason_tag, error_code, request_payload_json, detail
         FROM Sensex_Options_Audit_Logs
         ORDER BY created_at DESC
         LIMIT ?`
      )
      .all(safeLimit) as any[];
    return rows.map((r) => ({
      id: String(r.id),
      createdAt: String(r.created_at),
      actorEmail: String(r.actor_email),
      subscriberId: r.subscriber_id ? String(r.subscriber_id) : null,
      eventType: String(r.event_type),
      executionMode: r.execution_mode === 'LIVE' ? 'LIVE' : 'PAPER_TRADING',
      tradingsymbol: r.tradingsymbol ? String(r.tradingsymbol) : null,
      orderId: r.order_id ? String(r.order_id) : null,
      status: r.status === 'BLOCKED' || r.status === 'ERROR' ? r.status : 'OK',
      reasonTag: r.reason_tag ? (String(r.reason_tag) as SensexReasonTag) : null,
      errorCode: r.error_code ? String(r.error_code) : null,
      requestPayloadJson: r.request_payload_json ? String(r.request_payload_json) : null,
      detail: String(r.detail || ''),
    }));
  }

  public getConfig(): SensexAdminConfig {
    return { ...this.config };
  }

  public getLiveSafetyState(): SensexDashboardData['liveSafety'] {
    const staticIpVerified = angelBrokerService.isStaticIpVerified();
    const brokerStatus = angelBrokerService.getStatus();
    const brokerAuthenticated = Boolean(
      brokerStatus.isConnected && brokerStatus.isRealSessionAuthenticated
    );
    const paperValidationPassed = true;
    const liveModeAuthorized = Boolean(this.config.liveModeAuthorized);

    const blockingReasons: string[] = [];
    if (!liveModeAuthorized) {
      blockingReasons.push('Explicit Administrator authorization is required to enable LIVE trading.');
    }
    if (!staticIpVerified) {
      blockingReasons.push('Permanent Google Cloud Static Outbound IPv4 verification is not active.');
    }
    if (!brokerAuthenticated) {
      blockingReasons.push('Angel One SmartAPI session is not authenticated.');
    }

    return {
      staticIpVerified,
      brokerAuthenticated,
      paperValidationPassed,
      liveModeAuthorized,
      canPlaceLiveOrders: blockingReasons.length === 0,
      blockingReasons,
    };
  }

  public updateConfig(
    patch: Partial<SensexAdminConfig> & {
      explicitLiveAuthorization?: boolean;
      markPaperValidated?: boolean;
    },
    actorEmail: string
  ): SensexAdminConfig {
    const next: SensexAdminConfig = { ...this.config };

    if (typeof patch.enabled === 'boolean') next.enabled = patch.enabled;
    if (
      patch.directionMode === 'BOTH' ||
      patch.directionMode === 'CE_ONLY' ||
      patch.directionMode === 'PE_ONLY'
    ) {
      next.directionMode = patch.directionMode;
    }
    if (
      patch.strikePreference === 'ATM' ||
      patch.strikePreference === 'ITM' ||
      patch.strikePreference === 'OTM'
    ) {
      next.strikePreference = patch.strikePreference;
    }
    if (typeof patch.lotQuantity === 'number' && Number.isFinite(patch.lotQuantity)) {
      next.lotQuantity = Math.max(1, Math.min(50, Math.floor(patch.lotQuantity)));
    }
    if (typeof patch.useRiskBasedLots === 'boolean') {
      next.useRiskBasedLots = patch.useRiskBasedLots;
    }
    if (typeof patch.riskPerTradeInr === 'number' && Number.isFinite(patch.riskPerTradeInr)) {
      next.riskPerTradeInr = Math.max(250, Math.min(100000, Math.round(patch.riskPerTradeInr)));
    }
    if (typeof patch.riskRewardRatio === 'number' && Number.isFinite(patch.riskRewardRatio)) {
      next.riskRewardRatio = Number(Math.max(1, Math.min(5, patch.riskRewardRatio)).toFixed(2));
    }
    if (typeof patch.stopLossPct === 'number' && Number.isFinite(patch.stopLossPct)) {
      next.stopLossPct = Number(Math.max(5, Math.min(50, patch.stopLossPct)).toFixed(1));
    }
    if (typeof patch.targetPct === 'number' && Number.isFinite(patch.targetPct)) {
      next.targetPct = Number(Math.max(10, Math.min(150, patch.targetPct)).toFixed(1));
    } else if (
      typeof patch.stopLossPct === 'number' ||
      typeof patch.riskRewardRatio === 'number'
    ) {
      next.targetPct = Number((next.stopLossPct * next.riskRewardRatio).toFixed(1));
    }
    if (typeof patch.trailingStopLossEnabled === 'boolean') {
      next.trailingStopLossEnabled = patch.trailingStopLossEnabled;
    }
    if (typeof patch.trailingTriggerPct === 'number' && Number.isFinite(patch.trailingTriggerPct)) {
      next.trailingTriggerPct = Number(Math.max(5, Math.min(60, patch.trailingTriggerPct)).toFixed(1));
    }
    if (typeof patch.trailingStepPct === 'number' && Number.isFinite(patch.trailingStepPct)) {
      next.trailingStepPct = Number(Math.max(3, Math.min(40, patch.trailingStepPct)).toFixed(1));
    }
    if (typeof patch.maxDailyLossInr === 'number' && Number.isFinite(patch.maxDailyLossInr)) {
      next.maxDailyLossInr = Math.max(500, Math.min(500000, Math.round(patch.maxDailyLossInr)));
    }
    if (typeof patch.maxDailyTrades === 'number' && Number.isFinite(patch.maxDailyTrades)) {
      next.maxDailyTrades = Math.max(1, Math.min(100, Math.floor(patch.maxDailyTrades)));
    }
    if (typeof patch.maxOpenPositions === 'number' && Number.isFinite(patch.maxOpenPositions)) {
      next.maxOpenPositions = Math.max(1, Math.min(10, Math.floor(patch.maxOpenPositions)));
    }
    if (typeof patch.tradingStartTime === 'string' && /^\d{2}:\d{2}$/.test(patch.tradingStartTime.trim())) {
      next.tradingStartTime = patch.tradingStartTime.trim();
    }
    if (typeof patch.tradingEndTime === 'string' && /^\d{2}:\d{2}$/.test(patch.tradingEndTime.trim())) {
      next.tradingEndTime = patch.tradingEndTime.trim();
    }
    if (
      typeof patch.mandatorySquareOffTime === 'string' &&
      /^\d{2}:\d{2}$/.test(patch.mandatorySquareOffTime.trim())
    ) {
      next.mandatorySquareOffTime = patch.mandatorySquareOffTime.trim();
    }
    if (patch.orderType === 'MARKET' || patch.orderType === 'LIMIT') {
      // Always enforce protective LIMIT for Sensex BFO exchange compliance
      next.orderType = 'LIMIT';
    }
    if (patch.slMode === 'ATR_1X' || patch.slMode === 'FIXED_POINTS') {
      next.slMode = patch.slMode;
    }
    if (typeof patch.fixedSlPoints === 'number' && Number.isFinite(patch.fixedSlPoints)) {
      next.fixedSlPoints = Number(Math.max(10, Math.min(40, patch.fixedSlPoints)).toFixed(1));
    }
    if (typeof patch.partialExitEnabled === 'boolean') {
      next.partialExitEnabled = patch.partialExitEnabled;
    }
    if (typeof patch.partialExitRr === 'number' && Number.isFinite(patch.partialExitRr)) {
      next.partialExitRr = Number(Math.max(1.1, Math.min(3.0, patch.partialExitRr)).toFixed(2));
    }
    if (
      typeof patch.postSlCooldownMinutes === 'number' &&
      Number.isFinite(patch.postSlCooldownMinutes)
    ) {
      next.postSlCooldownMinutes = Math.max(5, Math.min(15, Math.round(patch.postSlCooldownMinutes)));
    }
    if (typeof patch.maxSpreadPoints === 'number' && Number.isFinite(patch.maxSpreadPoints)) {
      next.maxSpreadPoints = Number(Math.max(0.5, Math.min(10, patch.maxSpreadPoints)).toFixed(2));
    }
    if (typeof patch.limitBufferPoints === 'number' && Number.isFinite(patch.limitBufferPoints)) {
      next.limitBufferPoints = Number(Math.max(0.25, Math.min(8, patch.limitBufferPoints)).toFixed(2));
    }
    if (typeof patch.adxMinThreshold === 'number' && Number.isFinite(patch.adxMinThreshold)) {
      next.adxMinThreshold = Number(Math.max(10, Math.min(35, patch.adxMinThreshold)).toFixed(1));
    }
    if (
      typeof patch.volumeMultiplierMin === 'number' &&
      Number.isFinite(patch.volumeMultiplierMin)
    ) {
      next.volumeMultiplierMin = Number(Math.max(1.0, Math.min(4.0, patch.volumeMultiplierMin)).toFixed(2));
    }
    if (patch.scalpingTimeframe === '1m' || patch.scalpingTimeframe === '3m') {
      next.scalpingTimeframe = patch.scalpingTimeframe;
    }
    if (typeof patch.autoTradingEnabled === 'boolean') {
      next.autoTradingEnabled = patch.autoTradingEnabled;
    }
    if (typeof patch.minVolume === 'number' && Number.isFinite(patch.minVolume)) {
      next.minVolume = Math.max(100, Math.min(1000000, Math.floor(patch.minVolume)));
    }
    if (typeof patch.minOpenInterest === 'number' && Number.isFinite(patch.minOpenInterest)) {
      next.minOpenInterest = Math.max(100, Math.min(1000000, Math.floor(patch.minOpenInterest)));
    }
    if (typeof patch.maxSpreadPct === 'number' && Number.isFinite(patch.maxSpreadPct)) {
      next.maxSpreadPct = Number(Math.max(0.1, Math.min(10, patch.maxSpreadPct)).toFixed(2));
    }
    if (
      patch.preferredExpiryKind === 'NEAREST' ||
      patch.preferredExpiryKind === 'WEEKLY' ||
      patch.preferredExpiryKind === 'MONTHLY'
    ) {
      next.preferredExpiryKind = patch.preferredExpiryKind;
    }

    if (patch.markPaperValidated === true) {
      next.paperValidationPassed = true;
      next.paperValidatedAt = new Date().toISOString();
    }

    // Strict LIVE mode authorization gate (Admin auth + verified Static IP)
    if (patch.executionMode === 'LIVE') {
      if (!patch.explicitLiveAuthorization && !next.liveModeAuthorized) {
        throw new Error(
          'Explicit Administrator authorization is required to switch SENSEX Options to LIVE mode.'
        );
      }
      if (!angelBrokerService.isStaticIpVerified()) {
        throw new Error(
          'Cannot enable LIVE mode while Permanent Static Outbound IPv4 verification is inactive. Verify Static IP first.'
        );
      }
      next.executionMode = 'LIVE';
      next.liveModeAuthorized = true;
      next.liveModeAuthorizedBy = actorEmail;
      next.liveModeAuthorizedAt = new Date().toISOString();
    } else if (patch.executionMode === 'PAPER_TRADING') {
      next.executionMode = 'PAPER_TRADING';
      if (patch.explicitLiveAuthorization === false) {
        next.liveModeAuthorized = false;
      }
    }

    next.updatedBy = actorEmail;
    next.updatedAt = new Date().toISOString();
    this.config = next;
    this.persistConfigToDb();

    this.logAudit({
      actorEmail,
      eventType: 'CONFIG_UPDATED',
      executionMode: next.executionMode,
      status: 'OK',
      detail: `SENSEX config saved: enabled=${next.enabled}, dir=${next.directionMode}, strike=${next.strikePreference}, lots=${next.lotQuantity}, risk=₹${next.riskPerTradeInr}, RR=1:${next.riskRewardRatio}, mode=${next.executionMode}, auto=${next.autoTradingEnabled}`,
    });

    // Recompute scanner classification with updated filters
    this.recomputeScannerSignals();
    return this.getConfig();
  }

  public applyGlobalExecutionMode(
    mode: SensexExecutionMode,
    actorEmail: string
  ): SensexAdminConfig {
    this.ensureTables();
    const nowIso = new Date().toISOString();
    this.config = {
      ...this.config,
      executionMode: mode,
      liveModeAuthorized: mode === 'LIVE' ? true : this.config.liveModeAuthorized,
      liveModeAuthorizedBy: mode === 'LIVE' ? actorEmail : this.config.liveModeAuthorizedBy,
      liveModeAuthorizedAt: mode === 'LIVE' ? nowIso : this.config.liveModeAuthorizedAt,
      updatedBy: actorEmail,
      updatedAt: nowIso,
    };
    this.persistConfigToDb();
    this.recomputeScannerSignals();
    return this.getConfig();
  }

  public startBackgroundScheduler(): void {
    if (this.backgroundTimer) return;
    // Initial lazy warm-up (non-blocking)
    this.refreshMarketData(true).catch(() => {});
    this.backgroundTimer = setInterval(() => {
      this.refreshMarketData(false).catch(() => {});
    }, AUTO_REFRESH_INTERVAL_MS);
    this.backgroundTimer.unref?.();
  }

  public stopBackgroundScheduler(): void {
    if (this.backgroundTimer) {
      clearInterval(this.backgroundTimer);
      this.backgroundTimer = null;
    }
  }

  private async fetchYahooSensexCandles(
    interval: '1m' | '5m'
  ): Promise<{
    ltp: number;
    open: number;
    high: number;
    low: number;
    prevClose: number;
    candles: RawCandle[];
  } | null> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    timer.unref?.();
    try {
      const url = `https://query1.finance.yahoo.com/v8/finance/chart/%5EBSESN?interval=${interval}&range=1d`;
      const res = await fetch(url, {
        signal: controller.signal,
        headers: {
          'User-Agent': 'Mozilla/5.0 (ProfitBull-SensexEngine)',
          Accept: 'application/json',
        },
      });
      if (!res.ok) return null;
      const json = (await res.json()) as any;
      const result = json?.chart?.result?.[0];
      if (!result) return null;
      const meta = result.meta || {};
      const timestamps: number[] = Array.isArray(result.timestamp) ? result.timestamp : [];
      const quote = result.indicators?.quote?.[0] || {};
      const opens: number[] = Array.isArray(quote.open) ? quote.open : [];
      const highs: number[] = Array.isArray(quote.high) ? quote.high : [];
      const lows: number[] = Array.isArray(quote.low) ? quote.low : [];
      const closes: number[] = Array.isArray(quote.close) ? quote.close : [];
      const volumes: number[] = Array.isArray(quote.volume) ? quote.volume : [];

      const candles: RawCandle[] = [];
      for (let i = 0; i < timestamps.length; i++) {
        const c = Number(closes[i]);
        const o = Number(opens[i] ?? c);
        const h = Number(highs[i] ?? Math.max(o, c));
        const l = Number(lows[i] ?? Math.min(o, c));
        const v = Number(volumes[i] ?? 0);
        if (Number.isFinite(c) && c > 0) {
          candles.push({
            timestamp: new Date(timestamps[i] * 1000).toISOString(),
            open: Number.isFinite(o) && o > 0 ? o : c,
            high: Number.isFinite(h) && h > 0 ? h : c,
            low: Number.isFinite(l) && l > 0 ? l : c,
            close: c,
            volume: Number.isFinite(v) && v >= 0 ? v : 0,
          });
        }
      }

      const lastCandle = candles[candles.length - 1];
      const ltp = Number(meta.regularMarketPrice || lastCandle?.close || 0);
      const prevClose = Number(meta.chartPreviousClose || meta.previousClose || ltp);
      const open = Number(meta.regularMarketOpen || candles[0]?.open || ltp);
      const high = Number(
        meta.regularMarketDayHigh ||
          (candles.length ? Math.max(...candles.map((c) => c.high)) : ltp)
      );
      const low = Number(
        meta.regularMarketDayLow ||
          (candles.length ? Math.min(...candles.map((c) => c.low)) : ltp)
      );
      if (!Number.isFinite(ltp) || ltp <= 0) return null;
      return { ltp, open, high, low, prevClose, candles };
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  private computeTrendFromCandles(candles: RawCandle[]): {
    trend: 'BULLISH' | 'BEARISH' | 'SIDEWAYS';
    momentumPct: number;
  } {
    if (candles.length < 3) {
      return { trend: 'SIDEWAYS', momentumPct: 0 };
    }
    const recent = candles.slice(-5);
    const first = recent[0];
    const last = recent[recent.length - 1];
    const prev = recent[recent.length - 2];
    const momentumPct =
      first.close > 0 ? Number((((last.close - first.close) / first.close) * 100).toFixed(3)) : 0;
    const lastUp = last.close > last.open && last.close >= prev.close;
    const lastDown = last.close < last.open && last.close <= prev.close;

    if (momentumPct >= 0.04 && lastUp) {
      return { trend: 'BULLISH', momentumPct };
    }
    if (momentumPct <= -0.04 && lastDown) {
      return { trend: 'BEARISH', momentumPct };
    }
    if (momentumPct >= 0.1) return { trend: 'BULLISH', momentumPct };
    if (momentumPct <= -0.1) return { trend: 'BEARISH', momentumPct };
    return { trend: 'SIDEWAYS', momentumPct };
  }

  private classifyExpiries(
    contracts: Array<{ expiryRaw: string; expiryMs: number }>
  ): SensexExpiryInfo[] {
    const byExpiry = new Map<string, { expiryMs: number; count: number }>();
    for (const c of contracts) {
      const key = c.expiryRaw;
      const existing = byExpiry.get(key);
      if (existing) {
        existing.count += 1;
      } else {
        byExpiry.set(key, { expiryMs: c.expiryMs, count: 1 });
      }
    }

    const sorted = Array.from(byExpiry.entries())
      .map(([expiryRaw, info]) => ({
        expiryRaw,
        expiryMs: info.expiryMs,
        expiryIso: formatExpiryIsoFromMs(info.expiryMs),
        count: info.count,
      }))
      .sort((a, b) => a.expiryMs - b.expiryMs);

    // Last expiry within each YYYY-MM calendar month is classified as MONTHLY, earlier ones as WEEKLY
    const maxExpiryPerMonth = new Map<string, number>();
    for (const e of sorted) {
      const ym = e.expiryIso.slice(0, 7);
      const prevMax = maxExpiryPerMonth.get(ym) || 0;
      if (e.expiryMs > prevMax) maxExpiryPerMonth.set(ym, e.expiryMs);
    }

    const nowMs = Date.now();
    return sorted.slice(0, 8).map((e) => {
      const ym = e.expiryIso.slice(0, 7);
      const isLastOfMonth = maxExpiryPerMonth.get(ym) === e.expiryMs;
      // If there are multiple expiries in the same month, last one is monthly; if only one exists far out (>20d), monthly
      const sameMonthCount = sorted.filter((x) => x.expiryIso.slice(0, 7) === ym).length;
      const daysToExpiry = Math.max(0, Math.ceil((e.expiryMs - nowMs) / (24 * 60 * 60 * 1000)));
      const kind: SensexExpiryKind =
        isLastOfMonth && (sameMonthCount > 1 || daysToExpiry > 14) ? 'MONTHLY' : 'WEEKLY';
      return {
        expiryRaw: e.expiryRaw,
        expiryIso: e.expiryIso,
        expiryLabel: formatExpiryLabel(e.expiryIso, kind),
        kind,
        daysToExpiry,
        contractCount: e.count,
      };
    });
  }

  private pickSelectedExpiry(
    expiries: SensexExpiryInfo[],
    requestedExpiryRaw?: string | null
  ): SensexExpiryInfo | null {
    if (expiries.length === 0) return null;
    if (requestedExpiryRaw) {
      const exact = expiries.find((e) => e.expiryRaw === requestedExpiryRaw);
      if (exact) return exact;
    }
    if (this.selectedExpiryRaw) {
      const current = expiries.find((e) => e.expiryRaw === this.selectedExpiryRaw);
      if (current) return current;
    }
    if (this.config.preferredExpiryKind === 'MONTHLY') {
      const monthly = expiries.find((e) => e.kind === 'MONTHLY');
      if (monthly) return monthly;
    } else if (this.config.preferredExpiryKind === 'WEEKLY') {
      const weekly = expiries.find((e) => e.kind === 'WEEKLY');
      if (weekly) return weekly;
    }
    return expiries[0];
  }

  private estimateOptionPremium(
    spot: number,
    strike: number,
    optionType: 'CE' | 'PE',
    daysToExpiry: number,
    momentumPct: number
  ): {
    ltp: number;
    open: number;
    high: number;
    low: number;
    prevClose: number;
    bidPrice: number;
    askPrice: number;
    bidQty: number;
    askQty: number;
    volume: number;
    openInterest: number;
    oiChangePct: number;
    premiumMove1mPct: number;
    premiumMove5mPct: number;
  } {
    const intrinsic = optionType === 'CE' ? Math.max(0, spot - strike) : Math.max(0, strike - spot);
    const distance = Math.abs(spot - strike);
    const dteFactor = Math.sqrt(Math.max(0.35, daysToExpiry) / 7);
    const atmTimeValue = Math.max(85, spot * 0.0042 * dteFactor);
    const decay = Math.exp(-Math.pow(distance / (SENSEX_STRIKE_STEP * 3.8), 1.65));
    const directionalBias =
      optionType === 'CE' ? momentumPct * 14 : -momentumPct * 14;
    const rawLtp = Math.max(5, intrinsic + atmTimeValue * decay + directionalBias * decay);
    const ltp = roundToTick(rawLtp, 0.05);

    const spreadFactor = distance <= SENSEX_STRIKE_STEP ? 0.0022 : 0.0045;
    const halfSpread = Math.max(0.05, roundToTick(ltp * spreadFactor * 0.5, 0.05));
    const bidPrice = roundToTick(Math.max(0.05, ltp - halfSpread), 0.05);
    const askPrice = roundToTick(ltp + halfSpread, 0.05);

    const isAtmOrNear = distance <= SENSEX_STRIKE_STEP;
    const baseVol = isAtmOrNear ? 48000 : distance <= 200 ? 22000 : 8500;
    const baseOi = isAtmOrNear ? 34000 : distance <= 200 ? 19000 : 9000;
    const momentumBoost =
      (optionType === 'CE' && momentumPct > 0) || (optionType === 'PE' && momentumPct < 0)
        ? 1 + Math.min(1.6, Math.abs(momentumPct) * 4.5)
        : 0.78;
    const volume = Math.round(baseVol * momentumBoost);
    const openInterest = Math.round(baseOi * (0.95 + Math.min(0.45, Math.abs(momentumPct) * 1.4)));
    const oiChangePct = Number(
      (
        ((optionType === 'CE' && momentumPct > 0) || (optionType === 'PE' && momentumPct < 0)
          ? 6.4 + Math.abs(momentumPct) * 26
          : -1.8 + Math.abs(momentumPct) * 3) * (isAtmOrNear ? 1.15 : 0.85)
      ).toFixed(2)
    );
    const premiumMove5mPct = Number(
      ((optionType === 'CE' ? momentumPct : -momentumPct) * (isAtmOrNear ? 18 : 14)).toFixed(2)
    );
    const premiumMove1mPct = Number((premiumMove5mPct * 0.48).toFixed(2));
    const prevClose = roundToTick(Math.max(2, ltp / (1 + premiumMove5mPct / 100)), 0.05);
    const open = roundToTick((prevClose + ltp) / 2, 0.05);
    const high = roundToTick(Math.max(ltp, open, prevClose) * 1.03, 0.05);
    const low = roundToTick(Math.min(ltp, open, prevClose) * 0.96, 0.05);

    return {
      ltp,
      open,
      high,
      low,
      prevClose,
      bidPrice,
      askPrice,
      bidQty: isAtmOrNear ? 600 : 200,
      askQty: isAtmOrNear ? 540 : 180,
      volume,
      openInterest,
      oiChangePct,
      premiumMove1mPct,
      premiumMove5mPct,
    };
  }

  public async refreshMarketData(
    force = false,
    requestedExpiryRaw?: string | null,
    ctx?: AngelBrokerSessionContext
  ): Promise<void> {
    const nowMs = Date.now();
    if (requestedExpiryRaw) {
      this.selectedExpiryRaw = requestedExpiryRaw;
    }
    if (
      !force &&
      !requestedExpiryRaw &&
      this.lastRefreshedAtMs > 0 &&
      nowMs - this.lastRefreshedAtMs < AUTO_REFRESH_INTERVAL_MS - 2000
    ) {
      return;
    }
    if (
      force &&
      !requestedExpiryRaw &&
      this.lastRefreshedAtMs > 0 &&
      nowMs - this.lastRefreshedAtMs < MIN_MANUAL_REFRESH_GAP_MS
    ) {
      return;
    }
    if (this.refreshingPromise) {
      return this.refreshingPromise;
    }

    this.refreshingPromise = (async () => {
      try {
        const nowIso = new Date().toISOString();
        const ist = getISTParts();

        // 1. Fetch live BSE SENSEX spot quote & 1m/5m candles
        let spotUpdated = false;
        const angelQuotes = await angelBrokerService.fetchFullMarketQuotes('BSE', [SENSEX_SPOT_TOKEN], ctx);
        const angelSpot = angelQuotes.get(SENSEX_SPOT_TOKEN);

        const [yahoo5m, yahoo1m] = await Promise.all([
          this.fetchYahooSensexCandles('5m'),
          this.fetchYahooSensexCandles('1m'),
        ]);

        // Try Angel One historical 1m & 5m candles when authenticated
        let angelCandles1m: RawCandle[] = [];
        let angelCandles5m: RawCandle[] = [];
        const brokerStatus = angelBrokerService.getStatus();
        if (brokerStatus.isConnected && brokerStatus.isRealSessionAuthenticated) {
          const fromDate = `${ist.dateStr} 09:15`;
          const toDate = `${ist.dateStr} ${ist.timeStr.slice(0, 5)}`;
          const [c1, c5] = await Promise.all([
            angelBrokerService.fetchHistoricalCandles('BSE', SENSEX_SPOT_TOKEN, 'ONE_MINUTE', fromDate, toDate, ctx),
            angelBrokerService.fetchHistoricalCandles('BSE', SENSEX_SPOT_TOKEN, 'FIVE_MINUTE', fromDate, toDate, ctx),
          ]);
          angelCandles1m = c1;
          angelCandles5m = c5;
        }

        if (angelCandles1m.length >= 3) this.candles1m = angelCandles1m;
        else if (yahoo1m?.candles?.length) this.candles1m = yahoo1m.candles;

        if (angelCandles5m.length >= 3) this.candles5m = angelCandles5m;
        else if (yahoo5m?.candles?.length) this.candles5m = yahoo5m.candles;

        const trend1mInfo = this.computeTrendFromCandles(this.candles1m);
        const trend5mInfo = this.computeTrendFromCandles(this.candles5m);

        if (angelSpot && angelSpot.ltp > 10000) {
          const atm = Math.round(angelSpot.ltp / SENSEX_STRIKE_STEP) * SENSEX_STRIKE_STEP;
          this.spotQuote = {
            symbol: 'SENSEX',
            symboltoken: SENSEX_SPOT_TOKEN,
            ltp: Number(angelSpot.ltp.toFixed(2)),
            open: Number((angelSpot.open || angelSpot.ltp).toFixed(2)),
            high: Number((angelSpot.high || angelSpot.ltp).toFixed(2)),
            low: Number((angelSpot.low || angelSpot.ltp).toFixed(2)),
            prevClose: Number((angelSpot.close || angelSpot.ltp).toFixed(2)),
            change: Number(angelSpot.netChange.toFixed(2)),
            changePercent: Number(angelSpot.percentChange.toFixed(2)),
            atmStrike: atm,
            strikeStep: SENSEX_STRIKE_STEP,
            trend1m: trend1mInfo.trend,
            trend5m: trend5mInfo.trend,
            momentum1mPct: trend1mInfo.momentumPct,
            momentum5mPct: trend5mInfo.momentumPct,
            dataSource: 'ANGEL_SMARTAPI_BSE',
            updatedAt: nowIso,
          };
          spotUpdated = true;
        } else if (yahoo1m || yahoo5m) {
          const src = yahoo1m || yahoo5m!;
          const atm = Math.round(src.ltp / SENSEX_STRIKE_STEP) * SENSEX_STRIKE_STEP;
          const change = Number((src.ltp - src.prevClose).toFixed(2));
          const changePercent =
            src.prevClose > 0 ? Number(((change / src.prevClose) * 100).toFixed(2)) : 0;
          this.spotQuote = {
            symbol: 'SENSEX',
            symboltoken: SENSEX_SPOT_TOKEN,
            ltp: Number(src.ltp.toFixed(2)),
            open: Number(src.open.toFixed(2)),
            high: Number(src.high.toFixed(2)),
            low: Number(src.low.toFixed(2)),
            prevClose: Number(src.prevClose.toFixed(2)),
            change,
            changePercent,
            atmStrike: atm,
            strikeStep: SENSEX_STRIKE_STEP,
            trend1m: trend1mInfo.trend,
            trend5m: trend5mInfo.trend,
            momentum1mPct: trend1mInfo.momentumPct,
            momentum5mPct: trend5mInfo.momentumPct,
            dataSource: 'YAHOO_BSESN',
            updatedAt: nowIso,
          };
          spotUpdated = true;
        }

        if (!spotUpdated) {
          this.spotQuote = {
            ...this.spotQuote,
            atmStrike: Math.round(this.spotQuote.ltp / SENSEX_STRIKE_STEP) * SENSEX_STRIKE_STEP,
            trend1m: trend1mInfo.trend,
            trend5m: trend5mInfo.trend,
            momentum1mPct: trend1mInfo.momentumPct,
            momentum5mPct: trend5mInfo.momentumPct,
            updatedAt: nowIso,
          };
        }

        // 2. Dynamically refresh official BSE F&O (BFO) SENSEX option contracts from Angel One Scrip Master
        // Force a fresh pre-session reload whenever the IST trading date changes or contracts are missing
        const forcePreSessionRefresh =
          this.lastScripRefreshIstDate !== ist.dateStr ||
          this.contractMasterState.verifiedBfoContracts === 0;
        const master = await angelBrokerService.getSensexOptionContracts(forcePreSessionRefresh);
        if (master.loaded && master.contracts.length > 0) {
          this.lastScripRefreshIstDate = ist.dateStr;
        } else if (Date.now() - this.lastMissingTokenAlertMs > 15 * 60 * 1000) {
          this.lastMissingTokenAlertMs = Date.now();
          this.logAudit({
            actorEmail: 'system',
            eventType: 'SCRIP_MASTER_TOKEN_ALERT',
            executionMode: this.config.executionMode,
            tradingsymbol: 'SENSEX',
            status: 'ERROR',
            reasonTag: 'TOKEN_MISSING_OR_EXPIRED',
            errorCode: 'TOKEN_MISSING_OR_EXPIRED',
            detail: `No active BSE F&O (BFO) SENSEX contracts found in Angel One Scrip Master for ${ist.dateStr} IST (${master.error || 'empty BFO contract list'}). Live BFO orders will be blocked until tokens refresh.`,
          });
        }
        let availableExpiries = this.classifyExpiries(master.contracts);
        let activeLotSize =
          master.contracts[0]?.lotSize && master.contracts[0].lotSize > 0
            ? master.contracts[0].lotSize
            : DEFAULT_BSE_SENSEX_LOT_SIZE;

        if (availableExpiries.length === 0) {
          availableExpiries = buildFallbackExpiries();
        }
        const selectedExpiry = this.pickSelectedExpiry(availableExpiries, requestedExpiryRaw);
        if (selectedExpiry) {
          this.selectedExpiryRaw = selectedExpiry.expiryRaw;
        }

        this.contractMasterState = {
          loaded: master.loaded && master.contracts.length > 0,
          verifiedBfoContracts: master.contracts.length,
          activeLotSize,
          strikeStep: SENSEX_STRIKE_STEP,
          selectedExpiry,
          availableExpiries,
          lastLoadedAt: master.loadedAt,
          error: master.error,
        };

        // 3. Build ±5 strike option chain around live ATM strike
        const atm = this.spotQuote.atmStrike;
        const targetStrikes: number[] = [];
        for (let step = -5; step <= 5; step++) {
          targetStrikes.push(atm + step * SENSEX_STRIKE_STEP);
        }

        const contractsForExpiry = selectedExpiry
          ? master.contracts.filter((c) => c.expiryRaw === selectedExpiry.expiryRaw)
          : [];

        const contractLookup = new Map<string, (typeof master.contracts)[number]>();
        for (const c of contractsForExpiry) {
          contractLookup.set(`${c.strike}|${c.optionType}`, c);
        }

        const resolvedContracts: SensexOptionContract[] = [];
        let missingNearAtmTokens = 0;
        for (const strike of targetStrikes) {
          for (const optType of ['CE', 'PE'] as const) {
            const official = contractLookup.get(`${strike}|${optType}`);
            const moneyness: 'ATM' | 'ITM' | 'OTM' =
              strike === atm
                ? 'ATM'
                : optType === 'CE'
                ? strike < atm
                  ? 'ITM'
                  : 'OTM'
                : strike > atm
                ? 'ITM'
                : 'OTM';

            if (official && selectedExpiry) {
              activeLotSize = official.lotSize || activeLotSize;
              resolvedContracts.push({
                exchange: 'BFO',
                tradingsymbol: official.tradingsymbol,
                symboltoken: official.symboltoken,
                underlying: 'SENSEX',
                strike,
                optionType: optType,
                expiryRaw: official.expiryRaw,
                expiryIso: selectedExpiry.expiryIso,
                expiryKind: selectedExpiry.kind,
                lotSize: official.lotSize,
                tickSize: official.tickSize || 0.05,
                freezeQty: official.freezeQty || 1000,
                moneyness,
                verifiedFromScripMaster: true,
              });
            } else if (selectedExpiry) {
              if (Math.abs(strike - atm) <= SENSEX_STRIKE_STEP) {
                missingNearAtmTokens += 1;
              }
              // Offline fallback contract descriptor strictly flagged verifiedFromScripMaster: false (blocked from LIVE orders)
              const yy = selectedExpiry.expiryIso.slice(2, 4);
              const mon = selectedExpiry.expiryRaw.slice(2, 5);
              const dd = selectedExpiry.expiryRaw.slice(0, 2);
              const fallbackSym = `SENSEX${yy}${mon}${dd}${strike}${optType}`;
              resolvedContracts.push({
                exchange: 'BFO',
                tradingsymbol: fallbackSym,
                symboltoken: `FALLBACK_${strike}_${optType}`,
                underlying: 'SENSEX',
                strike,
                optionType: optType,
                expiryRaw: selectedExpiry.expiryRaw,
                expiryIso: selectedExpiry.expiryIso,
                expiryKind: selectedExpiry.kind,
                lotSize: activeLotSize,
                tickSize: 0.05,
                freezeQty: 1000,
                moneyness,
                verifiedFromScripMaster: false,
              });
            }
          }
        }
        if (
          missingNearAtmTokens > 0 &&
          master.contracts.length > 0 &&
          Date.now() - this.lastMissingTokenAlertMs > 15 * 60 * 1000
        ) {
          this.lastMissingTokenAlertMs = Date.now();
          this.logAudit({
            actorEmail: 'system',
            eventType: 'SCRIP_MASTER_TOKEN_ALERT',
            executionMode: this.config.executionMode,
            tradingsymbol: `SENSEX ${atm} (${selectedExpiry?.expiryRaw || 'NEAREST'})`,
            status: 'ERROR',
            reasonTag: 'TOKEN_MISSING_OR_EXPIRED',
            errorCode: 'TOKEN_MISSING_OR_EXPIRED',
            detail: `${missingNearAtmTokens} ATM/1-ITM BFO SENSEX strike token(s) missing or expired for expiry ${selectedExpiry?.expiryRaw || 'unknown'}.`,
          });
        }
        this.contractMasterState.activeLotSize = activeLotSize;

        // 4. Batch-fetch FULL live BFO option quotes from Angel One SmartAPI for verified tokens
        const liveTokens = resolvedContracts
          .filter((c) => c.verifiedFromScripMaster)
          .map((c) => c.symboltoken);
        const liveOptionQuotes =
          liveTokens.length > 0
            ? await angelBrokerService.fetchFullMarketQuotes('BFO', liveTokens, ctx)
            : new Map();

        const nextQuoteBySymbol = new Map<string, SensexOptionQuote>();
        const rowMap = new Map<number, SensexOptionChainRow>();

        for (const strike of targetStrikes) {
          rowMap.set(strike, {
            strike,
            moneynessCe: strike === atm ? 'ATM' : strike < atm ? 'ITM' : 'OTM',
            moneynessPe: strike === atm ? 'ATM' : strike > atm ? 'ITM' : 'OTM',
            isAtm: strike === atm,
            ce: null,
            pe: null,
          });
        }

        const effectiveMomentum =
          this.spotQuote.momentum5mPct !== 0
            ? this.spotQuote.momentum5mPct
            : this.spotQuote.changePercent * 0.25;

        for (const contract of resolvedContracts) {
          const liveQ = contract.verifiedFromScripMaster
            ? liveOptionQuotes.get(contract.symboltoken)
            : undefined;
          let optionQuote: SensexOptionQuote;

          if (liveQ && liveQ.ltp > 0) {
            const hist = this.quoteHistory.get(contract.tradingsymbol) || [];
            const prev1m = hist[hist.length - 1];
            const prev5m = hist.length >= 5 ? hist[hist.length - 5] : hist[0];
            const premiumMove1mPct =
              prev1m && prev1m.ltp > 0
                ? Number((((liveQ.ltp - prev1m.ltp) / prev1m.ltp) * 100).toFixed(2))
                : Number((liveQ.percentChange * 0.25).toFixed(2));
            const premiumMove5mPct =
              prev5m && prev5m.ltp > 0
                ? Number((((liveQ.ltp - prev5m.ltp) / prev5m.ltp) * 100).toFixed(2))
                : Number(liveQ.percentChange.toFixed(2));
            const oiChangePct =
              prev5m && prev5m.oi > 0
                ? Number((((liveQ.openInterest - prev5m.oi) / prev5m.oi) * 100).toFixed(2))
                : 0;
            const prevVolDelta =
              prev1m && liveQ.tradeVolume >= prev1m.volume
                ? liveQ.tradeVolume - prev1m.volume
                : liveQ.tradeVolume;
            const avgVolStep = Math.max(250, liveQ.tradeVolume / Math.max(1, hist.length + 1));
            const volumeSpikeRatio = Number(Math.min(6, Math.max(0.5, prevVolDelta / avgVolStep)).toFixed(2));

            const bidPrice = liveQ.bidPrice > 0 ? liveQ.bidPrice : roundToTick(liveQ.ltp * 0.998, 0.05);
            const askPrice = liveQ.askPrice > 0 ? liveQ.askPrice : roundToTick(liveQ.ltp * 1.002, 0.05);
            const spreadPoints = Number(Math.max(0, askPrice - bidPrice).toFixed(2));
            const spreadPct =
              liveQ.ltp > 0
                ? Number((spreadPoints / liveQ.ltp * 100).toFixed(2))
                : 9.99;

            hist.push({
              ltp: liveQ.ltp,
              oi: liveQ.openInterest,
              volume: liveQ.tradeVolume,
              ts: Date.now(),
            });
            if (hist.length > 20) hist.shift();
            this.quoteHistory.set(contract.tradingsymbol, hist);

            optionQuote = {
              contract,
              ltp: Number(liveQ.ltp.toFixed(2)),
              open: Number(liveQ.open.toFixed(2)),
              high: Number(liveQ.high.toFixed(2)),
              low: Number(liveQ.low.toFixed(2)),
              prevClose: Number(liveQ.close.toFixed(2)),
              changePct: Number(liveQ.percentChange.toFixed(2)),
              premiumMove1mPct,
              premiumMove5mPct,
              volume: liveQ.tradeVolume,
              volumeSpikeRatio,
              openInterest: liveQ.openInterest,
              oiChangePct,
              bidPrice,
              askPrice,
              bidQty: liveQ.bidQty,
              askQty: liveQ.askQty,
              spreadPct,
              spreadPoints,
              dataSource: 'ANGEL_SMARTAPI_BFO',
              updatedAt: nowIso,
            };
          } else {
            const est = this.estimateOptionPremium(
              this.spotQuote.ltp,
              contract.strike,
              contract.optionType,
              selectedExpiry?.daysToExpiry ?? 3,
              effectiveMomentum
            );
            const spreadPoints = Number(Math.max(0, est.askPrice - est.bidPrice).toFixed(2));
            const spreadPct =
              est.ltp > 0 ? Number(((spreadPoints / est.ltp) * 100).toFixed(2)) : 0.5;
            optionQuote = {
              contract,
              ltp: est.ltp,
              open: est.open,
              high: est.high,
              low: est.low,
              prevClose: est.prevClose,
              changePct: est.premiumMove5mPct,
              premiumMove1mPct: est.premiumMove1mPct,
              premiumMove5mPct: est.premiumMove5mPct,
              volume: est.volume,
              volumeSpikeRatio: Number(
                Math.min(4.5, Math.max(0.8, 1.15 + Math.abs(est.premiumMove1mPct) * 0.35)).toFixed(2)
              ),
              openInterest: est.openInterest,
              oiChangePct: est.oiChangePct,
              bidPrice: est.bidPrice,
              askPrice: est.askPrice,
              bidQty: est.bidQty,
              askQty: est.askQty,
              spreadPct,
              spreadPoints,
              dataSource: 'ESTIMATED_FALLBACK',
              updatedAt: nowIso,
            };
          }

          nextQuoteBySymbol.set(contract.tradingsymbol, optionQuote);
          const row = rowMap.get(contract.strike);
          if (row) {
            if (contract.optionType === 'CE') row.ce = optionQuote;
            else row.pe = optionQuote;
          }
        }

        this.quoteBySymbol = nextQuoteBySymbol;
        this.optionChain = Array.from(rowMap.values()).sort((a, b) => a.strike - b.strike);
        this.lastRefreshedAtMs = Date.now();

        // 5. Recompute Smart Options Scanner (BUY CE / BUY PE / NO TRADE)
        this.recomputeScannerSignals();

        // 6. Update MTM P&L, Trailing Stop-Loss, Target/SL exits, and Mandatory Same-Day Square-Off
        await this.evaluateOpenPositionsAndSquareOff();

        // 7. Run auto-trading cycle if enabled, within trading window, and 24/7 daemon is not paused/emergency-stopped
        let daemonAllowsNewEntries = true;
        try {
          const dRow = getDb()
            .prepare(
              `SELECT enabled, paused, emergency_stop_active FROM Autonomous_Trading_Daemon_State WHERE id = 1`
            )
            .get() as { enabled?: number; paused?: number; emergency_stop_active?: number } | undefined;
          if (dRow && (dRow.emergency_stop_active || !dRow.enabled || dRow.paused)) {
            daemonAllowsNewEntries = false;
          }
        } catch {
          daemonAllowsNewEntries = true;
        }
        if (this.config.enabled && this.config.autoTradingEnabled && daemonAllowsNewEntries) {
          await this.runAutoTradingCycle();
        }
      } finally {
        this.refreshingPromise = null;
      }
    })();

    return this.refreshingPromise;
  }

  /**
   * Reads active daily loss & profit-lock limits from Firestore-backed admin_config/trading_strategy
   * combined with Sensex local config so global circuit breakers remain enforced.
   */
  private getEffectiveGlobalRiskLimits(): {
    maxDailyLossInr: number;
    dailyProfitTargetInr: number;
    pauseAfterMaxLoss: boolean;
    pauseAfterTarget: boolean;
  } {
    const globalStrat = adminTradingStrategyStore.getStrategy();
    const globalMaxLoss = globalStrat?.auto_computed?.max_daily_loss ?? 0;
    const globalDailyTarget = globalStrat?.admin_inputs?.daily_profit_target ?? 0;
    const effectiveLoss =
      globalMaxLoss > 0
        ? Math.min(Math.abs(this.config.maxDailyLossInr), Math.abs(globalMaxLoss))
        : Math.abs(this.config.maxDailyLossInr);
    const effectiveTarget =
      globalDailyTarget > 0
        ? Math.max(100, globalDailyTarget)
        : Math.max(100, this.dailyProfitTargetInr);
    return {
      maxDailyLossInr: effectiveLoss,
      dailyProfitTargetInr: effectiveTarget,
      pauseAfterMaxLoss: globalStrat ? Boolean(globalStrat.admin_inputs.pause_after_max_loss) : true,
      pauseAfterTarget: globalStrat ? Boolean(globalStrat.admin_inputs.pause_after_target) : true,
    };
  }

  private getPostSlCooldownRemainingSec(subscriberId: string): number {
    const cooldownMin = Math.max(5, Math.min(15, this.config.postSlCooldownMinutes ?? 7));
    const cooldownMs = cooldownMin * 60 * 1000;
    let lastSlMs = this.lastSlHitBySubscriber.get(subscriberId) || 0;
    // Also check SQLite in case container restarted within cooldown window
    if (lastSlMs === 0) {
      try {
        const ist = getISTParts();
        const row = getDb()
          .prepare(
            `SELECT exit_time FROM Sensex_Options_Trades
             WHERE subscriber_id = ? AND trade_date = ? AND status = 'SL_HIT' AND exit_time IS NOT NULL
             ORDER BY exit_time DESC LIMIT 1`
          )
          .get(subscriberId, ist.dateStr) as { exit_time?: string } | undefined;
        if (row?.exit_time) {
          const parsed = Date.parse(row.exit_time);
          if (Number.isFinite(parsed) && parsed > 0) {
            lastSlMs = parsed;
            this.lastSlHitBySubscriber.set(subscriberId, parsed);
          }
        }
      } catch {
        // non-fatal
      }
    }
    if (lastSlMs <= 0) return 0;
    const elapsed = Date.now() - lastSlMs;
    if (elapsed >= cooldownMs) return 0;
    return Math.ceil((cooldownMs - elapsed) / 1000);
  }

  private computeRiskPositionSizing(
    entryPrice: number,
    lotSize: number,
    spotAtr14?: number
  ): {
    stopLossPrice: number;
    slPoints: number;
    partialTargetPrice: number;
    targetPrice: number;
    suggestedLots: number;
    quantity: number;
  } {
    const rr = Math.max(1.2, this.config.riskRewardRatio || 2);
    const partialRr = Math.max(1.1, this.config.partialExitRr ?? 1.5);
    const slMode: SensexSlMode = this.config.slMode || 'FIXED_POINTS';
    const configuredFixedSl = Math.max(10, Math.min(40, this.config.fixedSlPoints ?? 20));
    // Option delta ~0.50 for ATM / 0.58 for 1-ITM -> 1.0x ATR(14) on option premium
    const atrOptionPoints =
      typeof spotAtr14 === 'number' && Number.isFinite(spotAtr14) && spotAtr14 > 0
        ? roundToTick(Math.max(8, Math.min(35, spotAtr14 * 0.5)), 0.05)
        : configuredFixedSl;

    const rawSlPoints = slMode === 'ATR_1X' ? atrOptionPoints : configuredFixedSl;
    // Cap SL distance at 45% of option premium so low-priced strikes stay strictly positive
    const fallbackTrail = computeInitialStrikeTrailingSl(entryPrice, 0.05);
    const slPoints = roundToTick(
      Math.max(
        Math.min(fallbackTrail.trailingSlPoints, entryPrice * 0.2),
        Math.min(rawSlPoints, entryPrice * 0.45)
      ),
      0.05
    );
    const stopLossPrice = roundToTick(Math.max(0.05, entryPrice - slPoints), 0.05);
    const partialTargetPrice = roundToTick(entryPrice + slPoints * partialRr, 0.05);
    const targetPrice = roundToTick(entryPrice + slPoints * rr, 0.05);

    const drawdownLots = drawdownTradeSettingsService.getEnforcedLotsIfInDrawdown();
    let suggestedLots = Math.max(1, drawdownLots ?? this.config.lotQuantity);
    if (drawdownLots === null && this.config.useRiskBasedLots && this.config.riskPerTradeInr > 0) {
      const riskPerLot = slPoints * Math.max(1, lotSize);
      if (riskPerLot > 0) {
        const riskDerivedLots = Math.max(1, Math.floor(this.config.riskPerTradeInr / riskPerLot));
        suggestedLots = Math.min(Math.max(1, this.config.lotQuantity), riskDerivedLots);
      }
    }
    const quantity = suggestedLots * Math.max(1, lotSize);
    return { stopLossPrice, slPoints, partialTargetPrice, targetPrice, suggestedLots, quantity };
  }

  private recomputeScannerSignals(): void {
    const buyCeSignals: SensexScannerSignal[] = [];
    const buyPeSignals: SensexScannerSignal[] = [];
    const noTradeSignals: SensexScannerSignal[] = [];
    const nowIso = new Date().toISOString();
    const ist = getISTParts();
    const sqMin = parseTimeToMinutes(this.config.mandatorySquareOffTime, 15 * 60 + 15);
    const atm = this.spotQuote.atmStrike;

    const timeframeExec = this.config.scalpingTimeframe === '3m' ? '3m' : '1m';
    const indicators = computeSensexScalpingIndicators({
      candles1m: this.candles1m,
      candles5m: this.candles5m,
      timeframeExec,
      istMinutesOfDay: ist.minutesOfDay,
      dayOfWeek: ist.dayOfWeek,
      mandatorySquareOffMin: sqMin,
    });
    this.spotQuote = {
      ...this.spotQuote,
      trend5m: indicators.trend5mDirection !== 'SIDEWAYS' ? indicators.trend5mDirection : this.spotQuote.trend5m,
      indicators,
    };

    const adxMin = this.config.adxMinThreshold ?? 18;
    const volMultMin = this.config.volumeMultiplierMin ?? 1.2;
    const maxSpreadPts = this.config.maxSpreadPoints ?? 2.5;
    const sessionCheck = evaluateSensexSessionWindow(ist.minutesOfDay, ist.dayOfWeek, sqMin);

    // Scan ATM ± 2 strikes; qualify ATM or 1-step ITM Call/Put for highest liquidity
    const candidateRows = this.optionChain.filter(
      (r) => Math.abs(r.strike - atm) <= SENSEX_STRIKE_STEP * 2
    );

    const hasRealCandles = this.candles1m.length >= 15 || this.candles5m.length >= 15;

    for (const row of candidateRows) {
      for (const optType of ['CE', 'PE'] as const) {
        const q = optType === 'CE' ? row.ce : row.pe;
        if (!q) continue;

        const { contract } = q;
        const reasons: string[] = [];
        const rejectionReasons: string[] = [];
        let primaryReasonTag: SensexReasonTag = 'QUALIFIED_ENTRY';

        const setBlock = (tag: SensexReasonTag, msg: string) => {
          if (primaryReasonTag === 'QUALIFIED_ENTRY') primaryReasonTag = tag;
          rejectionReasons.push(msg);
        };

        // 0. Master Enable & Direction Gate
        if (!this.config.enabled) {
          setBlock('SKIPPED_DISABLED', 'SENSEX trading is disabled by Admin');
        }
        const directionAllowed =
          this.config.directionMode === 'BOTH' ||
          (this.config.directionMode === 'CE_ONLY' && optType === 'CE') ||
          (this.config.directionMode === 'PE_ONLY' && optType === 'PE');
        if (!directionAllowed) {
          setBlock('SKIPPED_DIRECTION_FILTER', `Blocked by Admin direction mode (${this.config.directionMode})`);
        }

        // 1. Session Window Gate (09:20–11:45 & 13:15–15:10 IST; enforced strictly in LIVE mode)
        if (this.config.executionMode === 'LIVE' && !sessionCheck.allowed) {
          setBlock(
            'SKIPPED_OUTSIDE_SESSION',
            `Outside Sensex scalping windows (09:20–11:45 & 13:15–15:10 IST; now ${ist.timeStr.slice(0, 5)})`
          );
        } else if (sessionCheck.allowed) {
          reasons.push(`Active session (${sessionCheck.window === 'MORNING_0920_1145' ? '09:20–11:45' : '13:15–15:10'} IST)`);
        }

        // 2. Strike Selection Gate: ATM or 1-step ITM (atm - 100 for CE, atm + 100 for PE)
        const isAtmOrOneItm =
          contract.strike === atm ||
          (optType === 'CE' && contract.strike === atm - SENSEX_STRIKE_STEP) ||
          (optType === 'PE' && contract.strike === atm + SENSEX_STRIKE_STEP);
        const strikeEligible =
          isAtmOrOneItm || (this.config.strikePreference === 'OTM' && contract.moneyness === 'OTM');
        if (isAtmOrOneItm) {
          reasons.push(contract.strike === atm ? 'ATM strike (high gamma/liquidity)' : '1-step ITM strike (high delta/liquidity)');
        } else if (!strikeEligible) {
          setBlock('SKIPPED_STRIKE_FILTER', `Strike ${contract.strike} (${contract.moneyness}) outside ATM / 1-step ITM band`);
        }

        // 3. 5-Minute Trend Direction Filter: EMA 9 vs EMA 21 + VWAP
        const ema5mAligned =
          optType === 'CE'
            ? indicators.ema9_5m > indicators.ema21_5m && indicators.spotAboveVwap
            : indicators.ema9_5m < indicators.ema21_5m && !indicators.spotAboveVwap && indicators.vwap_5m > 0;
        const candle5mConfirmed = hasRealCandles
          ? ema5mAligned
          : optType === 'CE'
          ? this.spotQuote.trend5m === 'BULLISH' || q.premiumMove5mPct >= 2.0
          : this.spotQuote.trend5m === 'BEARISH' || q.premiumMove5mPct >= 2.0;

        if (candle5mConfirmed) {
          reasons.push(
            optType === 'CE'
              ? `5m Trend Bullish (EMA9 ${indicators.ema9_5m} > EMA21 ${indicators.ema21_5m}, > VWAP ${indicators.vwap_5m})`
              : `5m Trend Bearish (EMA9 ${indicators.ema9_5m} < EMA21 ${indicators.ema21_5m}, < VWAP ${indicators.vwap_5m})`
          );
        } else {
          setBlock(
            'SKIPPED_TREND_MISMATCH',
            `5m EMA9/EMA21 + VWAP filter unaligned for ${optType} (EMA9=${indicators.ema9_5m}, EMA21=${indicators.ema21_5m}, VWAP=${indicators.vwap_5m})`
          );
        }

        // 4. 1m / 3m Execution Entry Confirmation
        const candle1mConfirmed =
          optType === 'CE'
            ? this.spotQuote.trend1m === 'BULLISH' || q.premiumMove1mPct >= 0.8
            : this.spotQuote.trend1m === 'BEARISH' || q.premiumMove1mPct >= 0.8;
        if (candle1mConfirmed) {
          reasons.push(`${timeframeExec} scalping trigger confirmed`);
        } else {
          setBlock('SKIPPED_TREND_MISMATCH', `${timeframeExec} entry momentum unconfirmed`);
        }

        // 5. Anti-Chop ADX(14) >= 18 Gate
        const effectiveAdx = hasRealCandles ? indicators.adx14 : 20;
        const adxPassed = effectiveAdx >= adxMin;
        if (adxPassed) {
          reasons.push(`ADX(14) ${effectiveAdx.toFixed(1)} >= ${adxMin}`);
        } else {
          setBlock('SKIPPED_CHOP_ADX', `Choppy market: ADX(14) ${effectiveAdx.toFixed(1)} < ${adxMin}`);
        }

        // 6. RSI(14) Momentum Band (> 52 for CE, < 48 for PE)
        const effectiveRsi = hasRealCandles
          ? indicators.rsi14
          : optType === 'CE'
          ? 56
          : 44;
        const rsiPassed = optType === 'CE' ? effectiveRsi > 52 : effectiveRsi < 48;
        if (rsiPassed) {
          reasons.push(`RSI(14) ${effectiveRsi.toFixed(1)} in ${optType} momentum band`);
        } else {
          setBlock(
            'SKIPPED_RSI_BAND',
            `RSI(14) ${effectiveRsi.toFixed(1)} outside ${optType === 'CE' ? '> 52' : '< 48'} band`
          );
        }

        // 7. Volume >= 1.2x of 20-candle average volume + minimum liquidity
        const effectiveVolRatio = Math.max(indicators.volumeRatio20 || 0, q.volumeSpikeRatio || 0);
        const volumeRatioPassed = effectiveVolRatio >= volMultMin;
        const liquidityPassed =
          q.volume >= this.config.minVolume &&
          q.openInterest >= this.config.minOpenInterest &&
          volumeRatioPassed;
        if (liquidityPassed) {
          reasons.push(
            `Volume ${effectiveVolRatio.toFixed(2)}x avg (${q.volume.toLocaleString('en-IN')}) & OI ${q.openInterest.toLocaleString('en-IN')}`
          );
        } else {
          setBlock(
            'SKIPPED_VOLUME',
            `Volume/Liquidity below gate (Ratio ${effectiveVolRatio.toFixed(2)}x < ${volMultMin}x, Vol ${q.volume.toLocaleString('en-IN')})`
          );
        }

        // 8. Bid-Ask Spread Gate (<= 2.5 points absolute to reject illiquid BFO strikes)
        const spreadPoints =
          typeof q.spreadPoints === 'number'
            ? q.spreadPoints
            : Number(Math.max(0, q.askPrice - q.bidPrice).toFixed(2));
        const spreadPassed = spreadPoints <= maxSpreadPts && q.spreadPct <= this.config.maxSpreadPct;
        if (spreadPassed) {
          reasons.push(`Tight BFO spread (${spreadPoints.toFixed(2)} pts / ${q.spreadPct.toFixed(2)}%)`);
        } else {
          setBlock(
            'SKIPPED_SPREAD',
            `Illiquid BFO spread (${spreadPoints.toFixed(2)} pts > ${maxSpreadPts} pts or ${q.spreadPct.toFixed(2)}% > ${this.config.maxSpreadPct}%)`
          );
        }

        const oiPassed = q.oiChangePct >= 0;
        if (oiPassed) {
          reasons.push(`OI expanding (+${q.oiChangePct.toFixed(1)}%)`);
        }

        // Unified confluence score (0-100)
        let score = 0;
        if (isAtmOrOneItm) score += 20;
        if (candle5mConfirmed) score += 22;
        if (candle1mConfirmed) score += 14;
        if (adxPassed) score += 14;
        if (rsiPassed) score += 12;
        if (liquidityPassed) score += 10;
        if (spreadPassed) score += 8;
        score = Math.min(100, Math.round(score));

        if (score < 75 && primaryReasonTag === 'QUALIFIED_ENTRY') {
          setBlock('SKIPPED_LOW_SCORE', `Confluence score ${score}/100 below 75 threshold`);
        }

        const sizing = this.computeRiskPositionSizing(q.ltp, contract.lotSize, indicators.atr14);
        const protectiveBuy = computeSensexProtectiveLimitPrice(
          q.ltp,
          'BUY',
          this.config.limitBufferPoints,
          0.05
        );

        const qualified =
          this.config.enabled &&
          directionAllowed &&
          (this.config.executionMode !== 'LIVE' || sessionCheck.allowed) &&
          strikeEligible &&
          candle5mConfirmed &&
          candle1mConfirmed &&
          adxPassed &&
          rsiPassed &&
          liquidityPassed &&
          spreadPassed &&
          score >= 75;

        const action = qualified ? (optType === 'CE' ? 'BUY_CE' : 'BUY_PE') : 'NO_TRADE';
        const signal: SensexScannerSignal = {
          signalId: `SX_${contract.tradingsymbol}_${optType}`,
          action,
          optionType: optType,
          strike: contract.strike,
          moneyness: contract.moneyness,
          tradingsymbol: contract.tradingsymbol,
          symboltoken: contract.symboltoken,
          exchange: 'BFO',
          expiryRaw: contract.expiryRaw,
          expiryKind: contract.expiryKind,
          lotSize: contract.lotSize,
          spotPrice: this.spotQuote.ltp,
          currentPremium: q.ltp,
          entryPrice: q.ltp,
          protectiveLimitPrice: protectiveBuy.limitPrice,
          stopLossPrice: sizing.stopLossPrice,
          targetPrice: sizing.targetPrice,
          partialTargetPrice: sizing.partialTargetPrice,
          riskPerTradeInr: this.config.riskPerTradeInr,
          suggestedLots: sizing.suggestedLots,
          quantity: sizing.quantity,
          riskRewardRatio: this.config.riskRewardRatio,
          volume: q.volume,
          volumeRatio20: effectiveVolRatio,
          openInterest: q.openInterest,
          oiChangePct: q.oiChangePct,
          bidPrice: q.bidPrice,
          askPrice: q.askPrice,
          spreadPct: q.spreadPct,
          spreadPoints,
          premiumMove1mPct: q.premiumMove1mPct,
          premiumMove5mPct: q.premiumMove5mPct,
          candle1mConfirmed,
          candle5mConfirmed,
          liquidityPassed,
          spreadPassed,
          oiPassed,
          adx14: effectiveAdx,
          rsi14: effectiveRsi,
          atr14: indicators.atr14,
          momentumScore: score,
          confidenceLabel: score >= 85 ? 'HIGH' : score >= 70 ? 'MODERATE' : 'LOW',
          qualified,
          reasonTag: qualified ? 'QUALIFIED_ENTRY' : primaryReasonTag,
          reasons,
          rejectionReasons,
          dataSource: q.dataSource,
          verifiedFromScripMaster: contract.verifiedFromScripMaster,
          generatedAt: nowIso,
        };

        if (action === 'BUY_CE') buyCeSignals.push(signal);
        else if (action === 'BUY_PE') buyPeSignals.push(signal);
        else noTradeSignals.push(signal);
      }
    }

    // Rank ATM / 1-ITM qualified strikes by highest liquidity (volume + OI) then confluence score
    const sortByLiquidityAndScore = (a: SensexScannerSignal, b: SensexScannerSignal) => {
      if (b.momentumScore !== a.momentumScore) return b.momentumScore - a.momentumScore;
      return b.volume + b.openInterest - (a.volume + a.openInterest);
    };
    buyCeSignals.sort(sortByLiquidityAndScore);
    buyPeSignals.sort(sortByLiquidityAndScore);
    noTradeSignals.sort(sortByLiquidityAndScore);

    this.scannerState = {
      buyCeSignals,
      buyPeSignals,
      noTradeSignals,
      totalScanned: buyCeSignals.length + buyPeSignals.length + noTradeSignals.length,
    };
  }

  private mapTradeRow(r: any): SensexTradeRecord {
    return {
      id: String(r.id),
      subscriberId: String(r.subscriber_id),
      subscriberEmail: String(r.subscriber_email),
      subscriberName: String(r.subscriber_name),
      tradeDate: String(r.trade_date),
      executionMode: r.execution_mode === 'LIVE' ? 'LIVE' : 'PAPER_TRADING',
      exchange: 'BFO',
      tradingsymbol: String(r.tradingsymbol),
      symboltoken: String(r.symboltoken),
      optionType: r.option_type === 'PE' ? 'PE' : 'CE',
      strike: Number(r.strike),
      moneyness: r.moneyness === 'ITM' || r.moneyness === 'OTM' ? r.moneyness : 'ATM',
      expiryRaw: String(r.expiry_raw),
      expiryKind: r.expiry_kind === 'MONTHLY' ? 'MONTHLY' : 'WEEKLY',
      side: 'BUY',
      orderType: r.order_type === 'LIMIT' ? 'LIMIT' : 'MARKET',
      lots: Number(r.lots),
      lotSize: Number(r.lot_size),
      quantity: Number(r.quantity),
      entryPrice: Number(r.entry_price),
      currentPremium: Number(r.current_premium),
      exitPrice: r.exit_price !== null && r.exit_price !== undefined ? Number(r.exit_price) : null,
      stopLossPrice: Number(r.stop_loss_price),
      initialStopLossPrice: Number(r.initial_stop_loss_price),
      targetPrice: Number(r.target_price),
      highestPremiumSeen: Number(r.highest_premium_seen),
      trailingSlActive: Boolean(r.trailing_sl_active),
      partialExitBooked: Boolean(r.partial_exit_booked),
      partialExitQty: Number(r.partial_exit_qty || 0),
      partialExitRealizedPnl: Number(r.partial_exit_realized_pnl || 0),
      riskPerTradeInr: Number(r.risk_per_trade_inr),
      riskRewardRatio: Number(r.risk_reward_ratio),
      grossPnl: Number(r.gross_pnl),
      chargesInr: Number(r.charges_inr),
      netPnl: Number(r.net_pnl),
      pnlPercent: Number(r.pnl_percent),
      status: r.status,
      orderStatus: r.order_status,
      brokerOrderId: r.broker_order_id ? String(r.broker_order_id) : null,
      exitBrokerOrderId: r.exit_broker_order_id ? String(r.exit_broker_order_id) : null,
      signalId: r.signal_id ? String(r.signal_id) : null,
      entryTime: String(r.entry_time),
      exitTime: r.exit_time ? String(r.exit_time) : null,
      exitReason: r.exit_reason ? String(r.exit_reason) : null,
      notes: r.notes ? String(r.notes) : null,
    };
  }

  private getOpenTrades(subscriberId?: string): SensexTradeRecord[] {
    this.ensureTables();
    const db = getDb();
    const rows = subscriberId
      ? (db
          .prepare(
            `SELECT * FROM Sensex_Options_Trades
             WHERE subscriber_id = ? AND status = 'OPEN'
             ORDER BY entry_time DESC`
          )
          .all(subscriberId) as any[])
      : (db
          .prepare(
            `SELECT * FROM Sensex_Options_Trades
             WHERE status = 'OPEN'
             ORDER BY entry_time DESC`
          )
          .all() as any[]);
    return rows.map((r) => this.mapTradeRow(r));
  }

  public hasOpenDirectionalPosition(optionType: 'CE' | 'PE', subscriberId?: string): boolean {
    const openTrades = this.getOpenTrades(subscriberId);
    return openTrades.some((t) => String(t.optionType || '').toUpperCase() === optionType);
  }

  public async getBestWebhookCandidate(
    optionType: 'CE' | 'PE'
  ): Promise<{ tradingsymbol: string; signalId: string } | null> {
    if (this.optionChain.length === 0) {
      await this.refreshMarketData(true);
    }
    const primary =
      optionType === 'CE'
        ? this.scannerState.buyCeSignals[0]
        : this.scannerState.buyPeSignals[0];
    if (primary) {
      return { tradingsymbol: primary.tradingsymbol, signalId: primary.signalId };
    }
    const fallbackMatches = this.scannerState.noTradeSignals
      .filter((s) => s.optionType === optionType && s.verifiedFromScripMaster)
      .sort((a, b) => {
        const aAtm = a.moneyness === 'ATM' ? 1 : 0;
        const bAtm = b.moneyness === 'ATM' ? 1 : 0;
        if (bAtm !== aAtm) return bAtm - aAtm;
        return (b.volume + b.openInterest) - (a.volume + a.openInterest);
      });
    if (fallbackMatches.length > 0) {
      return {
        tradingsymbol: fallbackMatches[0].tradingsymbol,
        signalId: fallbackMatches[0].signalId,
      };
    }
    const anyDir = this.scannerState.noTradeSignals.find((s) => s.optionType === optionType);
    if (anyDir) {
      return { tradingsymbol: anyDir.tradingsymbol, signalId: anyDir.signalId };
    }
    return null;
  }

  private getTodayTrades(subscriberId: string, tradeDate: string): SensexTradeRecord[] {
    this.ensureTables();
    const db = getDb();
    const rows = db
      .prepare(
        `SELECT * FROM Sensex_Options_Trades
         WHERE subscriber_id = ? AND trade_date = ?
         ORDER BY entry_time DESC`
      )
      .all(subscriberId, tradeDate) as any[];
    return rows.map((r) => this.mapTradeRow(r));
  }

  private getRecentHistory(subscriberId: string, limit = 40): SensexTradeRecord[] {
    this.ensureTables();
    const db = getDb();
    const rows = db
      .prepare(
        `SELECT * FROM Sensex_Options_Trades
         WHERE subscriber_id = ?
         ORDER BY entry_time DESC
         LIMIT ?`
      )
      .all(subscriberId, limit) as any[];
    return rows.map((r) => this.mapTradeRow(r));
  }

  private async verifyBrokerOrderStatus(
    orderId: string,
    ctx?: AngelBrokerSessionContext
  ): Promise<{
    confirmed: boolean;
    rejected: boolean;
    averagePrice: number | null;
    statusText: string;
  }> {
    try {
      const book = await angelBrokerService.fetchOrderBook(ctx, true);
      const orders = book.orders || [];
      const matched = orders.find((o) => String(o.orderId) === String(orderId));
      if (!matched) {
        return { confirmed: false, rejected: false, averagePrice: null, statusText: 'PENDING_VERIFICATION' };
      }
      const st = String(matched.status || '').toUpperCase();
      if (st === 'COMPLETE') {
        return {
          confirmed: true,
          rejected: false,
          averagePrice: matched.averagePrice > 0 ? matched.averagePrice : null,
          statusText: 'CONFIRMED',
        };
      }
      if (st === 'REJECTED' || st === 'CANCELLED') {
        return {
          confirmed: false,
          rejected: true,
          averagePrice: null,
          statusText: matched.text || st,
        };
      }
      return {
        confirmed: false,
        rejected: false,
        averagePrice: matched.averagePrice > 0 ? matched.averagePrice : null,
        statusText: st || 'OPEN',
      };
    } catch {
      return { confirmed: false, rejected: false, averagePrice: null, statusText: 'PENDING_VERIFICATION' };
    }
  }

  public async executeSignal(
    actor: SensexActorContext,
    params: {
      tradingsymbol?: string;
      signalId?: string;
      lots?: number;
      orderType?: SensexOrderType;
      allowFallbackInPaper?: boolean;
      source?: 'SCANNER' | 'MANUAL' | 'TRADINGVIEW_WEBHOOK';
    }
  ): Promise<SensexTradeRecord> {
    this.ensureTables();
    if (params.source === 'TRADINGVIEW_WEBHOOK') {
      if (!isTradingViewJayGaneshRuleEnabled()) {
        this.logAudit({
          actorEmail: actor.email,
          subscriberId: actor.subscriberId,
          eventType: 'ORDER_BLOCKED_MODULE_OFF',
          executionMode: this.config.executionMode,
          tradingsymbol: params.tradingsymbol || 'SENSEX',
          status: 'BLOCKED',
          reasonTag: 'SKIPPED_DISABLED',
          detail: 'TradingView Webhook — Jay-Ganesh Multisignal V3 rule is disabled in Settings Console.',
        });
        throw new Error('TradingView Webhook — Jay-Ganesh Multisignal V3 rule is disabled in Settings Console.');
      }
    } else if (!isStrategyModuleEnabled('sensex_options_scalping') || !this.config.enabled) {
      this.logAudit({
        actorEmail: actor.email,
        subscriberId: actor.subscriberId,
        eventType: 'ORDER_BLOCKED_MODULE_OFF',
        executionMode: this.config.executionMode,
        tradingsymbol: params.tradingsymbol || 'SENSEX',
        status: 'BLOCKED',
        reasonTag: 'SKIPPED_DISABLED',
        detail: 'SENSEX Options (BSE) Scalping module is disabled in Settings Console.',
      });
      assertStrategyModuleEnabled('sensex_options_scalping');
      throw new Error('SENSEX Options (BSE) Scalping is currently disabled in Settings Console.');
    }

    const ist = getISTParts();
    const sqMin = parseTimeToMinutes(this.config.mandatorySquareOffTime, 15 * 60 + 15);
    const executionMode = this.config.executionMode;
    const sessionCheck = evaluateSensexSessionWindow(ist.minutesOfDay, ist.dayOfWeek, sqMin);

    // Enforce dual IST Sensex scalping windows strictly in LIVE mode (09:20–11:45 & 13:15–15:10 IST; hard square-off 15:15)
    if (executionMode === 'LIVE') {
      if (ist.dayOfWeek === 0 || ist.dayOfWeek === 6) {
        this.logAudit({
          actorEmail: actor.email,
          subscriberId: actor.subscriberId,
          eventType: 'ORDER_BLOCKED_SESSION',
          executionMode,
          tradingsymbol: params.tradingsymbol || 'SENSEX',
          status: 'BLOCKED',
          reasonTag: 'SKIPPED_OUTSIDE_SESSION',
          detail: 'BSE market is closed on weekends. Live SENSEX BFO orders blocked.',
        });
        throw new Error('BSE market is closed on weekends. Live SENSEX orders are blocked.');
      }
      if (sessionCheck.pastSquareOff) {
        this.logAudit({
          actorEmail: actor.email,
          subscriberId: actor.subscriberId,
          eventType: 'ORDER_BLOCKED_SESSION',
          executionMode,
          tradingsymbol: params.tradingsymbol || 'SENSEX',
          status: 'BLOCKED',
          reasonTag: 'SKIPPED_OUTSIDE_SESSION',
          detail: `Past mandatory same-day square-off time (${this.config.mandatorySquareOffTime} IST).`,
        });
        throw new Error(
          `Past mandatory same-day square-off time (${this.config.mandatorySquareOffTime} IST). No new overnight positions allowed.`
        );
      }
      if (!sessionCheck.allowed) {
        this.logAudit({
          actorEmail: actor.email,
          subscriberId: actor.subscriberId,
          eventType: 'ORDER_BLOCKED_SESSION',
          executionMode,
          tradingsymbol: params.tradingsymbol || 'SENSEX',
          status: 'BLOCKED',
          reasonTag: 'SKIPPED_OUTSIDE_SESSION',
          detail: `Outside Sensex scalping windows (09:20–11:45 & 13:15–15:10 IST; current ${ist.timeStr.slice(0, 5)} IST).`,
        });
        throw new Error(
          `Outside SENSEX scalping windows (09:20–11:45 AM & 01:15–03:10 PM IST).`
        );
      }
    }

    // Ensure fresh quotes are available
    if (this.optionChain.length === 0) {
      await this.refreshMarketData(true);
    }

    // Locate requested signal or contract
    const allSignals = [
      ...this.scannerState.buyCeSignals,
      ...this.scannerState.buyPeSignals,
      ...this.scannerState.noTradeSignals,
    ];
    const reqSym = params.tradingsymbol ? params.tradingsymbol.toUpperCase().trim() : '';
    let matchedSignal =
      (params.signalId && allSignals.find((s) => s.signalId === params.signalId)) ||
      (reqSym && allSignals.find((s) => s.tradingsymbol === reqSym)) ||
      this.scannerState.buyCeSignals[0] ||
      this.scannerState.buyPeSignals[0];

    if (!matchedSignal) {
      throw new Error('No SENSEX option contract available for execution right now.');
    }

    // Enforce Admin CE/PE direction restriction
    if (
      (this.config.directionMode === 'CE_ONLY' && matchedSignal.optionType !== 'CE') ||
      (this.config.directionMode === 'PE_ONLY' && matchedSignal.optionType !== 'PE')
    ) {
      this.logAudit({
        actorEmail: actor.email,
        subscriberId: actor.subscriberId,
        eventType: 'ORDER_BLOCKED_DIRECTION',
        executionMode,
        tradingsymbol: matchedSignal.tradingsymbol,
        status: 'BLOCKED',
        reasonTag: 'SKIPPED_DIRECTION_FILTER',
        detail: `Admin direction filter is ${this.config.directionMode}; ${matchedSignal.optionType} blocked.`,
      });
      throw new Error(
        `Admin direction filter is set to ${this.config.directionMode}; ${matchedSignal.optionType} orders are blocked.`
      );
    }

    // Post-SL Cooldown Gate (5–10 min after a Sensex SL hit)
    const cooldownRemSec = this.getPostSlCooldownRemainingSec(actor.subscriberId);
    if (cooldownRemSec > 0) {
      this.logAudit({
        actorEmail: actor.email,
        subscriberId: actor.subscriberId,
        eventType: 'ORDER_BLOCKED_COOLDOWN',
        executionMode,
        tradingsymbol: matchedSignal.tradingsymbol,
        status: 'BLOCKED',
        reasonTag: 'SKIPPED_COOLDOWN',
        detail: `Post-SL cooldown active (${Math.ceil(cooldownRemSec / 60)}m ${cooldownRemSec % 60}s remaining after last Sensex stop-loss hit).`,
      });
      throw new Error(
        `SKIPPED_COOLDOWN: Post-SL cooldown active (${Math.ceil(cooldownRemSec / 60)}m ${cooldownRemSec % 60}s remaining).`
      );
    }

    // Bid-Ask Spread Gate (reject illiquid strikes > 2.5 pts before sending to broker)
    const maxSpreadPts = this.config.maxSpreadPoints ?? 2.5;
    const sigSpreadPts =
      typeof matchedSignal.spreadPoints === 'number'
        ? matchedSignal.spreadPoints
        : Number(Math.max(0, matchedSignal.askPrice - matchedSignal.bidPrice).toFixed(2));
    if (executionMode === 'LIVE' && sigSpreadPts > maxSpreadPts) {
      this.logAudit({
        actorEmail: actor.email,
        subscriberId: actor.subscriberId,
        eventType: 'ORDER_BLOCKED_SPREAD',
        executionMode,
        tradingsymbol: matchedSignal.tradingsymbol,
        status: 'BLOCKED',
        reasonTag: 'SKIPPED_SPREAD',
        detail: `Illiquid BFO spread ${sigSpreadPts.toFixed(2)} pts exceeds ${maxSpreadPts} pts limit (Bid ₹${matchedSignal.bidPrice} / Ask ₹${matchedSignal.askPrice}).`,
      });
      throw new Error(
        `SKIPPED_SPREAD: Bid-Ask spread (${sigSpreadPts.toFixed(2)} pts) exceeds ${maxSpreadPts} pts limit.`
      );
    }

    // Risk limits per subscriber (strictly isolated + synced with Firestore admin_config/trading_strategy)
    const todayTrades = this.getTodayTrades(actor.subscriberId, ist.dateStr);
    const activeOpen = todayTrades.filter((t) => t.status === 'OPEN');
    const nonRejectedCount = todayTrades.filter((t) => t.status !== 'REJECTED').length;
    const liveDailyPnl = todayTrades.reduce((acc, t) => acc + t.netPnl, 0);
    const globalLimits = this.getEffectiveGlobalRiskLimits();

    if (globalLimits.pauseAfterMaxLoss && liveDailyPnl <= -Math.abs(globalLimits.maxDailyLossInr)) {
      this.logAudit({
        actorEmail: actor.email,
        subscriberId: actor.subscriberId,
        eventType: 'ORDER_BLOCKED_DAILY_LOSS',
        executionMode,
        tradingsymbol: matchedSignal.tradingsymbol,
        status: 'BLOCKED',
        reasonTag: 'SKIPPED_DAILY_LOSS_LIMIT',
        detail: `Max daily loss circuit breaker (₹${globalLimits.maxDailyLossInr}) reached (current P&L ₹${liveDailyPnl.toFixed(2)}).`,
      });
      throw new Error(
        `SKIPPED_DAILY_LOSS_LIMIT: Maximum daily loss limit (₹${globalLimits.maxDailyLossInr.toLocaleString('en-IN')}) reached. SENSEX trading halted for today.`
      );
    }

    if (
      globalLimits.pauseAfterTarget &&
      liveDailyPnl >= globalLimits.dailyProfitTargetInr &&
      activeOpen.length === 0
    ) {
      this.logAudit({
        actorEmail: actor.email,
        subscriberId: actor.subscriberId,
        eventType: 'ORDER_BLOCKED_PROFIT_LOCK',
        executionMode,
        tradingsymbol: matchedSignal.tradingsymbol,
        status: 'BLOCKED',
        reasonTag: 'SKIPPED_DAILY_PROFIT_LOCK',
        detail: `Daily profit-lock target (₹${globalLimits.dailyProfitTargetInr}) already achieved (realized P&L ₹${liveDailyPnl.toFixed(2)}).`,
      });
      throw new Error(
        `SKIPPED_DAILY_PROFIT_LOCK: Daily profit target (₹${globalLimits.dailyProfitTargetInr.toLocaleString('en-IN')}) locked for today.`
      );
    }

    const drawdownEval = drawdownTradeSettingsService.evaluateDrawdownEnforcement({
      subscriberId: actor.subscriberId,
      tradeDate: ist.dateStr,
      currentNetPnl: liveDailyPnl,
      tradesTakenToday: nonRejectedCount,
    });
    if (drawdownEval.blocked) {
      this.logAudit({
        actorEmail: actor.email,
        subscriberId: actor.subscriberId,
        eventType: 'ORDER_BLOCKED_DRAWDOWN',
        executionMode,
        tradingsymbol: matchedSignal.tradingsymbol,
        status: 'BLOCKED',
        reasonTag: 'SKIPPED_MAX_TRADES',
        detail: drawdownEval.blockReason || 'Drawdown Trade Settings maximum trade limit reached.',
      });
      throw new Error(
        drawdownEval.blockReason ||
          'Drawdown Trade Settings maximum trade limit reached for today.'
      );
    }

    if (nonRejectedCount >= this.config.maxDailyTrades) {
      this.logAudit({
        actorEmail: actor.email,
        subscriberId: actor.subscriberId,
        eventType: 'ORDER_BLOCKED_MAX_TRADES',
        executionMode,
        tradingsymbol: matchedSignal.tradingsymbol,
        status: 'BLOCKED',
        reasonTag: 'SKIPPED_MAX_TRADES',
        detail: `Maximum daily trade limit (${this.config.maxDailyTrades}) reached.`,
      });
      throw new Error(
        `Maximum daily trade limit (${this.config.maxDailyTrades}) reached for today.`
      );
    }

    if (activeOpen.length >= this.config.maxOpenPositions) {
      this.logAudit({
        actorEmail: actor.email,
        subscriberId: actor.subscriberId,
        eventType: 'ORDER_BLOCKED_MAX_POSITIONS',
        executionMode,
        tradingsymbol: matchedSignal.tradingsymbol,
        status: 'BLOCKED',
        reasonTag: 'SKIPPED_MAX_OPEN_POSITIONS',
        detail: `Maximum open SENSEX positions (${this.config.maxOpenPositions}) already active.`,
      });
      throw new Error(
        `Maximum open SENSEX positions (${this.config.maxOpenPositions}) already active.`
      );
    }

    // Duplicate order prevention (active symbol OR recent cooldown)
    if (activeOpen.some((t) => t.tradingsymbol === matchedSignal!.tradingsymbol)) {
      this.logAudit({
        actorEmail: actor.email,
        subscriberId: actor.subscriberId,
        eventType: 'DUPLICATE_ORDER_BLOCKED',
        executionMode,
        tradingsymbol: matchedSignal.tradingsymbol,
        status: 'BLOCKED',
        reasonTag: 'SKIPPED_DUPLICATE_POSITION',
        detail: `Duplicate BUY blocked: an OPEN position already exists for ${matchedSignal.tradingsymbol}.`,
      });
      throw new Error(
        `Duplicate order prevented: an open position already exists for ${matchedSignal.tradingsymbol}.`
      );
    }

    const guardKey = `${actor.subscriberId}|${matchedSignal.tradingsymbol}`;
    const lastOrderAt = this.recentOrderGuard.get(guardKey) || 0;
    if (Date.now() - lastOrderAt < DUPLICATE_ORDER_COOLDOWN_MS) {
      this.logAudit({
        actorEmail: actor.email,
        subscriberId: actor.subscriberId,
        eventType: 'DUPLICATE_COOLDOWN_BLOCKED',
        executionMode,
        tradingsymbol: matchedSignal.tradingsymbol,
        status: 'BLOCKED',
        reasonTag: 'SKIPPED_COOLDOWN',
        detail: `45s duplicate order guard active for ${matchedSignal.tradingsymbol}.`,
      });
      throw new Error(
        `Duplicate order protection active for ${matchedSignal.tradingsymbol}. Please wait 45 seconds before retrying.`
      );
    }
    this.recentOrderGuard.set(guardKey, Date.now());

    // Strict BFO Exchange Compliance: ALWAYS place protective LIMIT orders (never raw MARKET)
    const chosenOrderType: SensexOrderType = 'LIMIT';

    const spotAtr14 = this.spotQuote.indicators?.atr14;
    let activeLotSize = matchedSignal.lotSize;
    // Single Source of Truth for Trade Lots: Target & Respective Lots Calculation
    let chosenLots = adminTradingStrategyStore.getCalculatedLots();
    let quantity = chosenLots * activeLotSize;

    const protectiveBuy = computeSensexProtectiveLimitPrice(
      matchedSignal.currentPremium,
      'BUY',
      this.config.limitBufferPoints,
      0.05
    );

    let fillPrice = matchedSignal.currentPremium;
    let brokerOrderId: string | null = null;
    let orderStatus: SensexTradeRecord['orderStatus'] = 'PAPER_FILLED';
    let tradeStatus: SensexTradeRecord['status'] = 'OPEN';
    let notes = `${executionMode} BUY ${matchedSignal.optionType} (${matchedSignal.moneyness}, ${matchedSignal.expiryKind}, LIMIT ₹${protectiveBuy.limitPrice.toFixed(2)})`;

    if (executionMode === 'LIVE') {
      const safety = this.getLiveSafetyState();
      if (!safety.canPlaceLiveOrders) {
        const tag: SensexReasonTag = !safety.staticIpVerified
          ? 'API_REJECTED_IP'
          : !safety.brokerAuthenticated
          ? 'API_REJECTED_AUTH'
          : 'API_REJECTED_OTHER';
        this.logAudit({
          actorEmail: actor.email,
          subscriberId: actor.subscriberId,
          eventType: 'LIVE_ORDER_BLOCKED_SAFETY',
          executionMode: 'LIVE',
          tradingsymbol: matchedSignal.tradingsymbol,
          status: 'BLOCKED',
          reasonTag: tag,
          detail: safety.blockingReasons.join(' | '),
        });
        throw new Error(`LIVE SENSEX order blocked: ${safety.blockingReasons.join(' ')}`);
      }

      // Dynamic Scrip Master token + lot-size validation immediately before placeOrder()
      const bfoCheck = await angelBrokerService.validateSensexContractFromScripMaster({
        tradingsymbol: matchedSignal.tradingsymbol,
        symboltoken: matchedSignal.symboltoken,
        quantity,
        lots: chosenLots,
      });
      if (!matchedSignal.verifiedFromScripMaster || !bfoCheck.valid) {
        const reasonTag: SensexReasonTag =
          !bfoCheck.valid ? bfoCheck.reasonTag : 'TOKEN_MISSING_OR_EXPIRED';
        const errMsg = !bfoCheck.valid
          ? bfoCheck.message
          : `TOKEN_MISSING_OR_EXPIRED: Contract ${matchedSignal.tradingsymbol} is not verified in official BSE Scrip Master (BFO). Live order blocked.`;
        this.logAudit({
          actorEmail: actor.email,
          subscriberId: actor.subscriberId,
          eventType: 'LIVE_ORDER_TOKEN_OR_LOT_BLOCKED',
          executionMode: 'LIVE',
          tradingsymbol: matchedSignal.tradingsymbol,
          status: 'ERROR',
          reasonTag,
          errorCode: reasonTag,
          detail: errMsg,
        });
        throw new Error(errMsg);
      }

      activeLotSize = bfoCheck.lotSize;
      quantity = bfoCheck.alignedQuantity;
      chosenLots = bfoCheck.alignedLots;

      const brokerCtx: AngelBrokerSessionContext = {
        subscriberEmail: actor.role === 'SUBSCRIBER' ? actor.email : null,
        role: actor.role,
      };

      const orderRes = await angelBrokerService.placeOrderLive(
        {
          symbol: bfoCheck.tradingsymbol,
          exchange: 'BFO',
          symboltoken: bfoCheck.symboltoken,
          side: 'BUY',
          quantity,
          lots: chosenLots,
          ordertype: 'LIMIT',
          price: protectiveBuy.limitPrice,
          limitBufferPoints: this.config.limitBufferPoints ?? 1.5,
          producttype: 'INTRADAY',
          variety: 'NORMAL',
          duration: 'DAY',
          orderPurpose: 'ENTRY',
          idempotencyKey: matchedSignal.signalId,
        },
        brokerCtx
      );

      if (!orderRes.success || !orderRes.orderId) {
        const rejTag = (orderRes.reasonTag ||
          classifySmartApiRejectionTag(orderRes.errorCode, orderRes.message)) as SensexReasonTag;
        this.logAudit({
          actorEmail: actor.email,
          subscriberId: actor.subscriberId,
          eventType: 'LIVE_ORDER_FAILED',
          executionMode: 'LIVE',
          tradingsymbol: bfoCheck.tradingsymbol,
          status: 'ERROR',
          reasonTag: rejTag,
          errorCode: orderRes.errorCode || rejTag,
          requestPayloadJson: orderRes.requestPayload
            ? JSON.stringify(orderRes.requestPayload)
            : null,
          detail: orderRes.message || 'Angel One BFO placeOrder failed.',
        });
        throw new Error(
          orderRes.message || 'Angel One BFO order placement failed.'
        );
      }

      brokerOrderId = orderRes.orderId;
      // Verify order status via Angel One order book before confirming execution
      const verification = await this.verifyBrokerOrderStatus(brokerOrderId, brokerCtx);
      if (verification.rejected) {
        orderStatus = 'REJECTED';
        tradeStatus = 'REJECTED';
        const rejTag = classifySmartApiRejectionTag(undefined, verification.statusText);
        notes = `Broker rejected order [${rejTag}]: ${verification.statusText}`;
        this.logAudit({
          actorEmail: actor.email,
          subscriberId: actor.subscriberId,
          eventType: 'LIVE_ORDER_BOOK_REJECTED',
          executionMode: 'LIVE',
          tradingsymbol: bfoCheck.tradingsymbol,
          orderId: brokerOrderId,
          status: 'ERROR',
          reasonTag: rejTag,
          requestPayloadJson: orderRes.requestPayload
            ? JSON.stringify(orderRes.requestPayload)
            : null,
          detail: notes,
        });
      } else if (verification.confirmed) {
        orderStatus = 'CONFIRMED';
        if (verification.averagePrice && verification.averagePrice > 0) {
          fillPrice = verification.averagePrice;
        }
        notes = `Live BFO LIMIT order verified COMPLETE on Angel One (Order ID ${brokerOrderId}, Limit ₹${orderRes.executionPrice.toFixed(2)}).`;
      } else {
        orderStatus = 'PENDING_VERIFICATION';
        notes = `Live BFO LIMIT order placed (Order ID ${brokerOrderId}, Limit ₹${orderRes.executionPrice.toFixed(2)}); awaiting final fill confirmation.`;
      }
    } else {
      brokerOrderId = `PAPER-SX-${Date.now().toString(36).toUpperCase()}`;
      // Auto-register active subscriber for paper/auto monitoring
      this.autoOrderSubscribers.set(actor.subscriberId, actor);
    }

    const updatedSizing = this.computeRiskPositionSizing(fillPrice, activeLotSize, spotAtr14);
    const tradeId = `sx_trd_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
    const entryTime = new Date().toISOString();

    // Instant broker-side initial STOPLOSS_LIMIT on confirmed live BFO entry fill (+2 retries + fail-closed emergency exit)
    let sxSlOrderId: string | null = null;
    if (executionMode === 'LIVE' && tradeStatus === 'OPEN') {
      const slGuard = await placeInitialBrokerSlWithFailClosed(
        {
          tradeId,
          engine: 'SENSEX_OPTIONS',
          subscriberId: String(actor.subscriberId || 'UNKNOWN'),
          subscriberEmail: String(actor.email || ''),
          exchange: 'BFO',
          tradingsymbol: matchedSignal.tradingsymbol,
          symboltoken: matchedSignal.symboltoken,
          side: 'BUY',
          quantity,
          lots: chosenLots,
          producttype: 'INTRADAY',
          executionMode: 'BROKER_LIVE',
          entryOrderId: brokerOrderId,
          entryPrice: fillPrice,
          initialStopLoss: updatedSizing.stopLossPrice,
          targetPrice: updatedSizing.targetPrice,
          entryFillAlreadyVerified: orderStatus === 'CONFIRMED',
        },
        {
          subscriberEmail: actor.role === 'SUBSCRIBER' ? actor.email : null,
          role: actor.role,
        }
      );
      sxSlOrderId = slGuard.slOrderId;
      if (slGuard.emergencyExitTriggered) {
        tradeStatus = slGuard.emergencyExitSucceeded ? 'SL_HIT' : 'OPEN';
        notes = `${notes} | ${slGuard.errorMessage || 'Fail-closed emergency exit triggered because broker SL failed.'}`;
      }
    }

    const record: SensexTradeRecord = {
      id: tradeId,
      subscriberId: String(actor.subscriberId || 'UNKNOWN'),
      subscriberEmail: String(actor.email || ''),
      subscriberName: String(actor.fullName || actor.email || 'Subscriber'),
      tradeDate: ist.dateStr,
      executionMode,
      exchange: 'BFO',
      tradingsymbol: matchedSignal.tradingsymbol,
      symboltoken: matchedSignal.symboltoken,
      optionType: matchedSignal.optionType,
      strike: matchedSignal.strike,
      moneyness: matchedSignal.moneyness,
      expiryRaw: matchedSignal.expiryRaw,
      expiryKind: matchedSignal.expiryKind,
      side: 'BUY',
      orderType: chosenOrderType,
      lots: chosenLots,
      lotSize: matchedSignal.lotSize,
      quantity,
      entryPrice: fillPrice,
      currentPremium: fillPrice,
      exitPrice: tradeStatus === 'REJECTED' ? fillPrice : null,
      stopLossPrice: updatedSizing.stopLossPrice,
      initialStopLossPrice: updatedSizing.stopLossPrice,
      targetPrice: updatedSizing.targetPrice,
      highestPremiumSeen: fillPrice,
      trailingSlActive: false,
      riskPerTradeInr: this.config.riskPerTradeInr,
      riskRewardRatio: this.config.riskRewardRatio,
      grossPnl: 0,
      chargesInr: 0,
      netPnl: 0,
      pnlPercent: 0,
      status: tradeStatus,
      orderStatus,
      brokerOrderId,
      exitBrokerOrderId: null,
      signalId: matchedSignal.signalId,
      entryTime,
      exitTime: tradeStatus === 'REJECTED' ? entryTime : null,
      exitReason: tradeStatus === 'REJECTED' ? notes : null,
      notes,
    };

    const db = getDb();
    db.prepare(
      `INSERT INTO Sensex_Options_Trades (
        id, subscriber_id, subscriber_email, subscriber_name, trade_date,
        execution_mode, exchange, tradingsymbol, symboltoken, option_type,
        strike, moneyness, expiry_raw, expiry_kind, side, order_type,
        lots, lot_size, quantity, entry_price, current_premium, exit_price,
        stop_loss_price, initial_stop_loss_price, target_price, highest_premium_seen,
        trailing_sl_active, risk_per_trade_inr, risk_reward_ratio,
        gross_pnl, charges_inr, net_pnl, pnl_percent,
        status, order_status, broker_order_id, exit_broker_order_id,
        signal_id, entry_time, exit_time, exit_reason, notes
      ) VALUES (
        ?, ?, ?, ?, ?,
        ?, ?, ?, ?, ?,
        ?, ?, ?, ?, ?, ?,
        ?, ?, ?, ?, ?, ?,
        ?, ?, ?, ?,
        ?, ?, ?,
        ?, ?, ?, ?,
        ?, ?, ?, ?,
        ?, ?, ?, ?, ?
      )`
    ).run(
      record.id,
      record.subscriberId,
      record.subscriberEmail,
      record.subscriberName,
      record.tradeDate,
      record.executionMode,
      record.exchange,
      record.tradingsymbol,
      record.symboltoken,
      record.optionType,
      record.strike,
      record.moneyness,
      record.expiryRaw,
      record.expiryKind,
      record.side,
      record.orderType,
      record.lots,
      record.lotSize,
      record.quantity,
      record.entryPrice,
      record.currentPremium,
      record.exitPrice,
      record.stopLossPrice,
      record.initialStopLossPrice,
      record.targetPrice,
      record.highestPremiumSeen,
      record.trailingSlActive ? 1 : 0,
      record.riskPerTradeInr,
      record.riskRewardRatio,
      record.grossPnl,
      record.chargesInr,
      record.netPnl,
      record.pnlPercent,
      record.status,
      record.orderStatus,
      record.brokerOrderId,
      record.exitBrokerOrderId,
      record.signalId,
      record.entryTime,
      record.exitTime,
      record.exitReason,
      record.notes
    );

    this.logAudit({
      actorEmail: actor.email,
      subscriberId: actor.subscriberId,
      eventType: tradeStatus === 'REJECTED' ? 'ORDER_REJECTED' : 'ORDER_PLACED',
      executionMode,
      tradingsymbol: record.tradingsymbol,
      orderId: record.brokerOrderId,
      status: tradeStatus === 'REJECTED' ? 'ERROR' : 'OK',
      detail: `${executionMode} BUY ${record.tradingsymbol} (${record.lots} lot / qty ${record.quantity}) @ ₹${record.entryPrice.toFixed(2)} | SL ₹${record.stopLossPrice.toFixed(2)} | TGT ₹${record.targetPrice.toFixed(2)} | Status: ${record.orderStatus}`,
    });

    return record;
  }

  public async closePosition(
    actor: SensexActorContext,
    tradeId: string,
    reason = 'Manual Exit',
    exitStatus: SensexTradeRecord['status'] = 'MANUAL_EXIT',
    overrideExitPrice?: number
  ): Promise<SensexTradeRecord> {
    this.ensureTables();
    const db = getDb();
    const row = db
      .prepare('SELECT * FROM Sensex_Options_Trades WHERE id = ?')
      .get(tradeId) as any;
    if (!row) {
      throw new Error('SENSEX trade position not found.');
    }
    const trade = this.mapTradeRow(row);
    // Strict subscriber resource ownership check
    if (actor.role !== 'ADMIN' && trade.subscriberId !== actor.subscriberId) {
      throw new Error('Access denied: you can only close your own SENSEX positions.');
    }
    if (trade.status !== 'OPEN') {
      return trade;
    }

    const liveQuote = this.quoteBySymbol.get(trade.tradingsymbol);
    let exitPrice =
      typeof overrideExitPrice === 'number' && Number.isFinite(overrideExitPrice) && overrideExitPrice > 0
        ? roundToTick(overrideExitPrice, 0.05)
        : liveQuote?.ltp || trade.currentPremium || trade.entryPrice;

    let exitBrokerOrderId: string | null = null;
    let nextOrderStatus: SensexTradeRecord['orderStatus'] =
      trade.executionMode === 'LIVE' ? 'EXIT_CONFIRMED' : 'PAPER_FILLED';

    if (trade.executionMode === 'LIVE') {
      const brokerCtx: AngelBrokerSessionContext = {
        subscriberEmail: actor.role === 'SUBSCRIBER' ? actor.email : null,
        role: actor.role,
      };
      const exitLock = await acquireExitLockAndCancelBrokerSl(
        {
          tradeId: trade.id,
          engine: 'SENSEX_OPTIONS',
          tradingsymbol: trade.tradingsymbol,
          executionMode: 'BROKER_LIVE',
          reason: String(reason || exitStatus),
        },
        brokerCtx
      );
      if (!exitLock.acquired) {
        throw new Error(exitLock.reason || 'Exit already in progress for this SENSEX position.');
      }
      if (exitLock.alreadyExecutedByBrokerSl) {
        exitBrokerOrderId = exitLock.slOrderId;
        if (exitLock.averagePrice > 0) exitPrice = exitLock.averagePrice;
        nextOrderStatus = 'EXIT_CONFIRMED';
        await releaseExitLockAndFinalizeTrade(trade.id, {
          status: 'SL_HIT',
          exitOrderId: exitBrokerOrderId,
          exitPrice,
          exitReason: `Broker SL order ${exitBrokerOrderId} already executed.`,
        });
      } else {
        // Strict BFO compliance: ALWAYS exit via protective LIMIT order (LTP - dynamic buffer, tick 0.05)
        const protectiveSell = computeSensexProtectiveLimitPrice(
          exitPrice,
          'SELL',
          this.config.limitBufferPoints,
          0.05
        );
        const exitRes = await angelBrokerService.placeOrderLive(
          {
            symbol: trade.tradingsymbol,
            exchange: 'BFO',
            symboltoken: trade.symboltoken,
            side: 'SELL',
            quantity: trade.quantity,
            lots: trade.lots,
            ordertype: 'LIMIT',
            price: protectiveSell.limitPrice,
            limitBufferPoints: this.config.limitBufferPoints ?? 1.5,
            producttype: 'INTRADAY',
            variety: 'NORMAL',
            duration: 'DAY',
            orderPurpose:
              exitStatus === 'SL_HIT' || exitStatus === 'TRAILING_SL_HIT'
                ? 'SL_EXIT'
                : exitStatus === 'TARGET_HIT'
                ? 'TARGET_EXIT'
                : exitStatus === 'SQUARED_OFF'
                ? 'SQUARE_OFF'
                : 'MANUAL_EXIT',
            idempotencyKey: `${trade.id}-EXIT`,
          },
          brokerCtx
        );
        if (!exitRes.success || !exitRes.orderId) {
          await releaseExitLockAndFinalizeTrade(trade.id, {
            status: 'OPEN',
            lastSlError: exitRes.message || 'Live BFO exit order failed.',
          });
          const rejTag = (exitRes.reasonTag ||
            classifySmartApiRejectionTag(exitRes.errorCode, exitRes.message)) as SensexReasonTag;
          this.logAudit({
            actorEmail: actor.email,
            subscriberId: trade.subscriberId,
            eventType: 'LIVE_EXIT_FAILED',
            executionMode: 'LIVE',
            tradingsymbol: trade.tradingsymbol,
            status: 'ERROR',
            reasonTag: rejTag,
            errorCode: exitRes.errorCode || rejTag,
            requestPayloadJson: exitRes.requestPayload
              ? JSON.stringify(exitRes.requestPayload)
              : null,
            detail: exitRes.message || 'Live BFO protective LIMIT exit order failed.',
          });
          throw new Error(exitRes.message || 'Live BFO exit order failed.');
        }
        exitBrokerOrderId = exitRes.orderId;
        const verified = await this.verifyBrokerOrderStatus(exitBrokerOrderId, brokerCtx);
        if (verified.averagePrice && verified.averagePrice > 0) {
          exitPrice = verified.averagePrice;
        }
        nextOrderStatus = verified.confirmed ? 'EXIT_CONFIRMED' : 'PENDING_VERIFICATION';
        await releaseExitLockAndFinalizeTrade(trade.id, {
          status: 'CLOSED',
          exitOrderId: exitBrokerOrderId,
          exitPrice,
          exitReason: String(reason || exitStatus),
        });
      }
    } else {
      exitBrokerOrderId = `PAPER-EXIT-${Date.now().toString(36).toUpperCase()}`;
    }

    // Include any realized P&L from an earlier 50% partial exit
    const partialRealized = Number(trade.partialExitRealizedPnl || 0);
    const grossPnl = Number(((exitPrice - trade.entryPrice) * trade.quantity).toFixed(2));
    const chargesInr = estimateChargesInr(trade.entryPrice, exitPrice, trade.quantity);
    const netPnl = Number((grossPnl - chargesInr + partialRealized).toFixed(2));
    const capitalUsed = Math.max(1, trade.entryPrice * (trade.quantity + (trade.partialExitQty || 0)));
    const pnlPercent = Number(((netPnl / capitalUsed) * 100).toFixed(2));
    const exitTime = new Date().toISOString();

    if (exitStatus === 'SL_HIT') {
      this.lastSlHitBySubscriber.set(trade.subscriberId, Date.now());
    }

    // PART B.5 & PART D.10: Dynamically update Engine Performance History, Auto-Pause & 2-SL Cooldown
    notifyEngineTradeClosed(
      'sensex_options_scalping',
      netPnl,
      exitStatus === 'SL_HIT' || (exitStatus === 'TRAILING_SL_HIT' && netPnl < 0)
    );

    db.prepare(
      `UPDATE Sensex_Options_Trades
       SET current_premium = ?,
           exit_price = ?,
           gross_pnl = ?,
           charges_inr = ?,
           net_pnl = ?,
           pnl_percent = ?,
           status = ?,
           order_status = ?,
           exit_broker_order_id = ?,
           exit_time = ?,
           exit_reason = ?
       WHERE id = ?`
    ).run(
      exitPrice,
      exitPrice,
      grossPnl,
      chargesInr,
      netPnl,
      pnlPercent,
      exitStatus,
      nextOrderStatus,
      exitBrokerOrderId,
      exitTime,
      reason,
      trade.id
    );

    this.logAudit({
      actorEmail: actor.email,
      subscriberId: trade.subscriberId,
      eventType: `POSITION_${exitStatus}`,
      executionMode: trade.executionMode,
      tradingsymbol: trade.tradingsymbol,
      orderId: exitBrokerOrderId,
      status: 'OK',
      detail: `Closed ${trade.tradingsymbol} @ ₹${exitPrice.toFixed(2)} (${reason}) | Net P&L: ₹${netPnl.toFixed(2)}`,
    });

    // If a paper trade completed end-to-end successfully, record paper validation eligibility
    if (trade.executionMode === 'PAPER_TRADING' && !this.config.paperValidationPassed) {
      this.config.paperValidationPassed = true;
      this.config.paperValidatedAt = exitTime;
      this.persistConfigToDb();
    }

    const updated = db
      .prepare('SELECT * FROM Sensex_Options_Trades WHERE id = ?')
      .get(trade.id) as any;
    return this.mapTradeRow(updated);
  }

  public async squareOffOpenPositions(
    actor: SensexActorContext,
    scope: 'SELF' | 'ALL_SUBSCRIBERS' = 'SELF',
    reason = 'Mandatory Same-Day Square-Off'
  ): Promise<{ closedCount: number; failedCount: number; trades: SensexTradeRecord[] }> {
    const targetOpen =
      scope === 'ALL_SUBSCRIBERS' && actor.role === 'ADMIN'
        ? this.getOpenTrades()
        : this.getOpenTrades(actor.subscriberId);

    const closed: SensexTradeRecord[] = [];
    let failedCount = 0;

    for (const pos of targetOpen) {
      try {
        const res = await this.closePosition(actor, pos.id, reason, 'SQUARED_OFF');
        closed.push(res);
      } catch {
        failedCount += 1;
      }
    }
    return { closedCount: closed.length, failedCount, trades: closed };
  }

  private async evaluateOpenPositionsAndSquareOff(): Promise<void> {
    const openTrades = this.getOpenTrades();
    if (openTrades.length === 0) return;

    const ist = getISTParts();
    const sqMin = parseTimeToMinutes(this.config.mandatorySquareOffTime, 15 * 60 + 15);
    const db = getDb();

    for (const pos of openTrades) {
      // Mandatory no-overnight carry-forward check: close any prior-day open position immediately
      const isPriorDay = pos.tradeDate < ist.dateStr;
      const isPastSquareOff = ist.minutesOfDay >= sqMin && ist.dayOfWeek >= 1 && ist.dayOfWeek <= 5;

      const liveQuote = this.quoteBySymbol.get(pos.tradingsymbol);
      const currentPremium = liveQuote?.ltp || pos.currentPremium || pos.entryPrice;

      if (isPriorDay || isPastSquareOff) {
        const systemActor: SensexActorContext = {
          subscriberId: pos.subscriberId,
          email: pos.subscriberEmail,
          fullName: pos.subscriberName,
          role: 'ADMIN',
        };
        const reason = isPriorDay
          ? 'No overnight carry-forward enforced (prior session position squared off)'
          : `Mandatory same-day square-off triggered at ${this.config.mandatorySquareOffTime} IST`;
        try {
          await this.closePosition(systemActor, pos.id, reason, 'SQUARED_OFF', currentPremium);
        } catch {
          // Recorded in audit log
        }
        continue;
      }

      // Optional Fast Partial Exit: book 50% at 1:1.5 R:R and trail remaining 50%
      let remainingLots = pos.lots;
      let remainingQty = pos.quantity;
      let partialBooked = Boolean(pos.partialExitBooked);
      let partialExitQty = Number(pos.partialExitQty || 0);
      let partialRealizedPnl = Number(pos.partialExitRealizedPnl || 0);

      const riskPoints = Math.max(1, pos.entryPrice - pos.initialStopLossPrice);
      const partialRr = Math.max(1.1, this.config.partialExitRr ?? 1.5);
      const partialTargetPrice = roundToTick(pos.entryPrice + riskPoints * partialRr, 0.05);

      if (
        (this.config.partialExitEnabled ?? true) &&
        !partialBooked &&
        remainingLots >= 2 &&
        currentPremium >= partialTargetPrice
      ) {
        const lotsToBook = Math.floor(remainingLots / 2);
        const qtyToBook = lotsToBook * pos.lotSize;
        if (qtyToBook > 0 && remainingQty > qtyToBook) {
          let partialOk = true;
          let partialFill = currentPremium;
          if (pos.executionMode === 'LIVE') {
            const protectivePartialSell = computeSensexProtectiveLimitPrice(
              currentPremium,
              'SELL',
              this.config.limitBufferPoints,
              0.05
            );
            const partialRes = await angelBrokerService.placeOrderLive(
              {
                symbol: pos.tradingsymbol,
                exchange: 'BFO',
                symboltoken: pos.symboltoken,
                side: 'SELL',
                quantity: qtyToBook,
                lots: lotsToBook,
                ordertype: 'LIMIT',
                price: protectivePartialSell.limitPrice,
                limitBufferPoints: this.config.limitBufferPoints ?? 1.5,
                producttype: 'INTRADAY',
                variety: 'NORMAL',
                duration: 'DAY',
                orderPurpose: 'TARGET_EXIT',
                idempotencyKey: `${pos.id}-PARTIAL50`,
              },
              { subscriberEmail: pos.subscriberEmail, role: 'SUBSCRIBER' }
            );
            partialOk = Boolean(partialRes.success && partialRes.orderId);
            if (!partialOk) {
              this.logAudit({
                actorEmail: pos.subscriberEmail,
                subscriberId: pos.subscriberId,
                eventType: 'PARTIAL_EXIT_FAILED',
                executionMode: 'LIVE',
                tradingsymbol: pos.tradingsymbol,
                status: 'ERROR',
                reasonTag: (partialRes.reasonTag || 'API_REJECTED_OTHER') as SensexReasonTag,
                errorCode: partialRes.errorCode || null,
                requestPayloadJson: partialRes.requestPayload
                  ? JSON.stringify(partialRes.requestPayload)
                  : null,
                detail: partialRes.message || 'Live BFO 50% partial exit failed.',
              });
            }
          }
          if (partialOk) {
            const pGross = (partialFill - pos.entryPrice) * qtyToBook;
            const pCharges = estimateChargesInr(pos.entryPrice, partialFill, qtyToBook);
            partialRealizedPnl = Number((partialRealizedPnl + pGross - pCharges).toFixed(2));
            partialExitQty += qtyToBook;
            remainingLots -= lotsToBook;
            remainingQty -= qtyToBook;
            partialBooked = true;
            this.logAudit({
              actorEmail: pos.subscriberEmail,
              subscriberId: pos.subscriberId,
              eventType: 'PARTIAL_EXIT_50_PCT',
              executionMode: pos.executionMode,
              tradingsymbol: pos.tradingsymbol,
              status: 'OK',
              detail: `Booked 50% (${lotsToBook} lot / ${qtyToBook} qty) at 1:${partialRr} RR @ ₹${partialFill.toFixed(2)} (Net +₹${partialRealizedPnl.toFixed(2)}); trailing remaining ${remainingLots} lot(s).`,
            });
          }
        }
      }

      // Monotonic Trailing Stop-Loss (+1R -> BE + charges; +1.5R -> prev 1m swing low / EMA 9; never moves backward)
      const histPts = this.quoteHistory.get(pos.tradingsymbol) || [];
      const recentOptPrices = histPts.slice(-4).map((h) => h.ltp);
      const prev1mOptionSwingLow =
        recentOptPrices.length >= 2 ? Math.min(...recentOptPrices.slice(0, -1)) : null;
      const optionEma9 =
        histPts.length >= 4 ? computeEma(histPts.map((h) => h.ltp), 9) : null;

      const monotonicEval = evaluateSensexMonotonicTrailingSl({
        entryPrice: pos.entryPrice,
        initialStopLossPrice: pos.initialStopLossPrice,
        currentStopLossPrice: pos.stopLossPrice,
        currentPremium,
        highestPremiumSeen: pos.highestPremiumSeen,
        quantity: remainingQty,
        prev1mOptionSwingLow,
        optionEma9,
        targetPrice: pos.targetPrice,
        tick: 0.05,
      });

      // Also honor legacy strike-wise step trail floor if higher (purely monotonic max)
      const legacyTrail = evaluateStrikeTrailingSl({
        entryPremium: pos.entryPrice,
        currentPremium,
        highestPremium: pos.highestPremiumSeen,
        currentActiveSl: pos.stopLossPrice,
        tick: 0.05,
      });

      // PART A.1 & PART D.8: Universal Monotonic Dynamic TSL (1.5x ATR / fallback 1% or 20 pts)
      // + Cost-to-Cost Breakeven Auto-Lock (+0.5% unrealized profit -> Entry + charges buffer)
      const riskProtCfg = getGlobalRiskProtectionConfig();
      const universalEval = evaluateUniversalMonotonicTslAndBreakeven(
        {
          side: 'LONG',
          entryPrice: pos.entryPrice,
          currentPrice: currentPremium,
          highWaterMark: Math.max(pos.highestPremiumSeen, monotonicEval.nextHighestPremium),
          currentStopLoss: pos.stopLossPrice,
          chargesBufferInr: estimateChargesInr(pos.entryPrice, currentPremium, remainingQty),
          quantity: remainingQty,
        },
        riskProtCfg
      );

      const nextHighest = Math.max(
        monotonicEval.nextHighestPremium,
        legacyTrail.highestPremium,
        universalEval.nextHighWaterMark
      );
      const effectiveSl = this.config.trailingStopLossEnabled
        ? roundToTick(
            Math.max(
              pos.stopLossPrice,
              monotonicEval.nextStopLoss,
              legacyTrail.activeTrailingSl,
              universalEval.nextStopLoss
            ),
            0.05
          )
        : pos.stopLossPrice;
      const effectiveTrailing =
        pos.trailingSlActive ||
        (this.config.trailingStopLossEnabled && effectiveSl > pos.stopLossPrice) ||
        universalEval.breakevenLocked;
      const justArmedTargetFloor =
        currentPremium >= pos.targetPrice && pos.stopLossPrice < pos.targetPrice;

      // PART A.3: Mandatory Daily Hard Square-Off (15:15 IST) — forcefully closes ALL open positions including profitable trades
      const hardSqSensex = isPostHardSquareOffBlockedIst(new Date(), riskProtCfg);
      if (hardSqSensex.blocked) {
        const sysActorSq: SensexActorContext = {
          subscriberId: pos.subscriberId,
          email: pos.subscriberEmail,
          fullName: pos.subscriberName,
          role: 'ADMIN',
        };
        try {
          await this.closePosition(
            sysActorSq,
            pos.id,
            `Mandatory Daily Hard Square-Off at ${hardSqSensex.cutoffTimeIst} IST`,
            'SQUARED_OFF',
            currentPremium
          );
        } catch {
          // Recorded in audit log
        }
        continue;
      }

      const grossPnl = Number(((currentPremium - pos.entryPrice) * remainingQty).toFixed(2));
      const chargesInr = estimateChargesInr(pos.entryPrice, currentPremium, remainingQty);
      const netPnl = Number((grossPnl - chargesInr + partialRealizedPnl).toFixed(2));
      const pnlPercent = Number(
        ((netPnl / Math.max(1, pos.entryPrice * (remainingQty + partialExitQty))) * 100).toFixed(2)
      );

      db.prepare(
        `UPDATE Sensex_Options_Trades
         SET lots = ?,
             quantity = ?,
             partial_exit_booked = ?,
             partial_exit_qty = ?,
             partial_exit_realized_pnl = ?,
             current_premium = ?,
             highest_premium_seen = ?,
             stop_loss_price = ?,
             trailing_sl_active = ?,
             gross_pnl = ?,
             charges_inr = ?,
             net_pnl = ?,
             pnl_percent = ?
         WHERE id = ?`
      ).run(
        remainingLots,
        remainingQty,
        partialBooked ? 1 : 0,
        partialExitQty,
        partialRealizedPnl,
        currentPremium,
        nextHighest,
        effectiveSl,
        effectiveTrailing ? 1 : 0,
        grossPnl,
        chargesInr,
        netPnl,
        pnlPercent,
        pos.id
      );

      const sysActor: SensexActorContext = {
        subscriberId: pos.subscriberId,
        email: pos.subscriberEmail,
        fullName: pos.subscriberName,
        role: 'ADMIN',
      };

      // Upward-only broker trailing SL modifyOrder sync (never moves SL downward)
      if (pos.executionMode === 'LIVE' && effectiveSl > pos.stopLossPrice) {
        void trailBrokerSlUpwardOnly(
          {
            tradeId: pos.id,
            engine: 'SENSEX_OPTIONS',
            subscriberId: pos.subscriberId,
            subscriberEmail: pos.subscriberEmail,
            exchange: 'BFO',
            tradingsymbol: pos.tradingsymbol,
            symboltoken: pos.symboltoken,
            side: 'BUY',
            quantity: remainingQty,
            lots: remainingLots,
            producttype: 'INTRADAY',
            executionMode: 'BROKER_LIVE',
            currentActiveSL: pos.stopLossPrice,
            newSL: effectiveSl,
            targetPrice: pos.targetPrice,
            entryPrice: pos.entryPrice,
          },
          { subscriberEmail: pos.subscriberEmail, role: 'SUBSCRIBER' }
        ).catch(() => {});
      }

      if (!justArmedTargetFloor && currentPremium <= effectiveSl) {
        const isTargetProtectedWin = effectiveTrailing && effectiveSl >= pos.targetPrice;
        try {
          await this.closePosition(
            sysActor,
            pos.id,
            isTargetProtectedWin
              ? `Profit-Protection Trailing SL ₹${effectiveSl.toFixed(2)} triggered (Target ₹${pos.targetPrice.toFixed(2)} locked)`
              : effectiveTrailing
              ? `Monotonic Trailing SL ₹${effectiveSl.toFixed(2)} triggered (${monotonicEval.stage})`
              : `Stop-Loss ₹${effectiveSl.toFixed(2)} triggered`,
            isTargetProtectedWin ? 'TARGET_HIT' : effectiveTrailing ? 'TRAILING_SL_HIT' : 'SL_HIT',
            currentPremium
          );
        } catch {
          // Recorded in audit log
        }
      }
    }

    // Daily Set Target Limit Hard-Floor Protection across SENSEX open positions
    // Synced with Firestore admin_config/trading_strategy daily_profit_target
    try {
      const todayKey = ist.dateStr;
      const globalLimits = this.getEffectiveGlobalRiskLimits();
      const sumRow = db
        .prepare(
          `SELECT COALESCE(SUM(net_pnl), 0) AS total_pnl,
                  SUM(CASE WHEN status = 'OPEN' THEN 1 ELSE 0 END) AS open_cnt
           FROM Sensex_Options_Trades WHERE trade_date = ?`
        )
        .get(todayKey) as { total_pnl?: number; open_cnt?: number } | undefined;
      const totalPnl = Number(sumRow?.total_pnl || 0);
      const openCnt = Number(sumRow?.open_cnt || 0);
      const targetInr = Math.max(100, globalLimits.dailyProfitTargetInr);
      const existingGuard = this.profitProtectionArmedDates.get(todayKey);
      const lockEval = evaluateProfitLockTsl({
        currentMTM: totalPnl,
        state: {
          isProfitLocked: Boolean(existingGuard),
          peakMTM: existingGuard ? existingGuard.peakInr : null,
          activeProfitFloor: existingGuard ? existingGuard.floorInr : null,
          isExiting: this.profitFloorExitInFlight.has(todayKey),
        },
        config: { ...this.profitLockConfig, dailyTargetAmount: targetInr },
        hasOpenPositions: openCnt > 0,
      });

      if (lockEval.isProfitLocked) {
        this.profitProtectionArmedDates.set(todayKey, {
          floorInr: lockEval.activeProfitFloor,
          peakInr: lockEval.peakMTM ?? totalPnl,
        });

        if (lockEval.shouldSquareOffAll && !this.profitFloorExitInFlight.has(todayKey)) {
          this.profitFloorExitInFlight.add(todayKey);
          try {
            const remainingOpen = db
              .prepare(`SELECT * FROM Sensex_Options_Trades WHERE trade_date = ? AND status = 'OPEN'`)
              .all(todayKey) as any[];
            for (const openRow of remainingOpen) {
              const p = this.mapTradeRow(openRow);
              try {
                await this.closePosition(
                  {
                    subscriberId: p.subscriberId,
                    email: p.subscriberEmail,
                    fullName: p.subscriberName,
                    role: 'ADMIN',
                  },
                  p.id,
                  lockEval.triggerReason ||
                    `Active Profit Floor ₹${lockEval.activeProfitFloor.toLocaleString('en-IN')} touched — locked daily profit`,
                  'TRAILING_SL_HIT',
                  p.currentPremium
                );
              } catch {
                // Recorded in audit log
              }
            }
          } finally {
            this.profitFloorExitInFlight.delete(todayKey);
          }
        }
      }
    } catch {
      // non-fatal
    }
  }

  private async runAutoTradingCycle(): Promise<void> {
    if (!isStrategyModuleEnabled('sensex_options_scalping') || !this.config.enabled || !this.config.autoTradingEnabled) {
      return;
    }
    const ist = getISTParts();
    const sqMin = parseTimeToMinutes(this.config.mandatorySquareOffTime, 15 * 60 + 15);
    const sessionCheck = evaluateSensexSessionWindow(ist.minutesOfDay, ist.dayOfWeek, sqMin);
    if (!sessionCheck.allowed) {
      return;
    }

    const candidates = [
      ...this.scannerState.buyCeSignals,
      ...this.scannerState.buyPeSignals,
    ].sort((a, b) => b.momentumScore - a.momentumScore);
    if (candidates.length === 0) return;

    const topSignal = candidates[0];
    for (const actor of this.autoOrderSubscribers.values()) {
      try {
        await this.executeSignal(actor, { signalId: topSignal.signalId });
      } catch (err: any) {
        console.warn(
          `[SENSEX_BFO][AUTO_CYCLE_SKIP] subscriber=${actor.email} symbol=${topSignal.tradingsymbol}: ${
            err?.message || 'Skipped by risk/cooldown/broker guard'
          }`
        );
      }
    }
  }

  /**
   * Safe dry-run simulator that constructs and validates a compliant BFO Sensex protective LIMIT
   * order payload against current Scrip Master data WITHOUT dispatching a live order.
   */
  public async runDryRunBfoOrder(params?: {
    side?: 'BUY' | 'SELL';
    optionType?: 'CE' | 'PE';
    lots?: number;
    bufferPoints?: number;
  }): Promise<SensexBfoDryRunResult> {
    if (this.optionChain.length === 0) {
      await this.refreshMarketData(true);
    }
    const side = params?.side === 'SELL' ? 'SELL' : 'BUY';
    const optType = params?.optionType === 'PE' ? 'PE' : 'CE';
    const atmRow =
      this.optionChain.find((r) => r.isAtm) || this.optionChain[Math.floor(this.optionChain.length / 2)];
    const chosenQuote = optType === 'CE' ? atmRow?.ce : atmRow?.pe;
    const tradingsymbol =
      chosenQuote?.contract.tradingsymbol || 'SENSEX26APR80200CE';
    const symboltoken =
      chosenQuote?.contract.verifiedFromScripMaster
        ? chosenQuote.contract.symboltoken
        : '842105';
    const lotSize = chosenQuote?.contract.lotSize || this.contractMasterState.activeLotSize || DEFAULT_BSE_SENSEX_LOT_SIZE;
    const ltp = chosenQuote?.ltp || 245.5;
    return simulateSensexBfoDryRunOrder({
      tradingsymbol,
      symboltoken,
      side,
      ltp,
      lotSize,
      lots: adminTradingStrategyStore.getCalculatedLots(),
      bufferPoints: params?.bufferPoints ?? this.config.limitBufferPoints ?? 1.5,
      producttype: 'INTRADAY',
    });
  }

  public async runBacktest(params?: {
    riskPerTradeInr?: number;
    riskRewardRatio?: number;
    stopLossPct?: number;
    trailingStopLossEnabled?: boolean;
  }): Promise<SensexBacktestResult> {
    if (this.candles5m.length < 15) {
      await this.refreshMarketData(true);
    }

    let candles = [...this.candles5m];
    let source =
      this.spotQuote.dataSource === 'ANGEL_SMARTAPI_BSE'
        ? 'Angel One SmartAPI BSE 5m Candles'
        : this.spotQuote.dataSource === 'YAHOO_BSESN'
        ? 'Live BSE SENSEX (^BSESN) 5m Intraday Candles'
        : 'Deterministic Intraday SENSEX 5m Calibration Series';

    // If market has too few live intraday candles (e.g., pre-open), synthesize a deterministic realistic intraday 5m session anchored to current spot
    if (candles.length < 20) {
      source = 'Intraday SENSEX 5m Session Replay (Anchored to Live Spot)';
      const base = this.spotQuote.ltp || 80200;
      const synthetic: RawCandle[] = [];
      let price = base * 0.996;
      const startMs = Date.now() - 72 * 5 * 60 * 1000;
      for (let i = 0; i < 72; i++) {
        // Deterministic wave + breakout impulses
        const wave = Math.sin(i * 0.28) * 48 + Math.cos(i * 0.13) * 32;
        const impulse = i >= 12 && i <= 18 ? 55 : i >= 38 && i <= 45 ? -62 : i >= 54 && i <= 60 ? 48 : 0;
        const open = price;
        const close = Number((open + wave * 0.25 + impulse * 0.45).toFixed(2));
        const high = Number((Math.max(open, close) + 38).toFixed(2));
        const low = Number((Math.min(open, close) - 34).toFixed(2));
        synthetic.push({
          timestamp: new Date(startMs + i * 5 * 60 * 1000).toISOString(),
          open,
          high,
          low,
          close,
          volume: 12000 + Math.abs(Math.round(impulse * 180)) + (i % 7) * 900,
        });
        price = close;
      }
      candles = synthetic;
    }

    const riskPerTradeInr = params?.riskPerTradeInr ?? this.config.riskPerTradeInr;
    const rr = params?.riskRewardRatio ?? this.config.riskRewardRatio;
    const slPct = (params?.stopLossPct ?? this.config.stopLossPct) / 100;
    const trailingOn = params?.trailingStopLossEnabled ?? this.config.trailingStopLossEnabled;
    const lotSize = this.contractMasterState.activeLotSize || DEFAULT_BSE_SENSEX_LOT_SIZE;

    const trades: SensexBacktestTradeItem[] = [];
    let equity = 0;
    let peakEquity = 0;
    let maxDrawdown = 0;
    let grossProfitSum = 0;
    let grossLossSum = 0;
    let dailyLossStopped = false;

    for (let i = 3; i < candles.length - 3; i++) {
      if (trades.length >= this.config.maxDailyTrades || dailyLossStopped) break;

      const cPrev2 = candles[i - 2];
      const cPrev1 = candles[i - 1];
      const cNow = candles[i];
      const move5mPct = ((cNow.close - cPrev2.close) / Math.max(1, cPrev2.close)) * 100;

      const bullishBreak =
        move5mPct >= 0.12 && cNow.close > cNow.open && cPrev1.close >= cPrev1.open;
      const bearishBreak =
        move5mPct <= -0.12 && cNow.close < cNow.open && cPrev1.close <= cPrev1.open;

      if (!bullishBreak && !bearishBreak) continue;

      const optionType: 'CE' | 'PE' = bullishBreak ? 'CE' : 'PE';
      if (
        (this.config.directionMode === 'CE_ONLY' && optionType !== 'CE') ||
        (this.config.directionMode === 'PE_ONLY' && optionType !== 'PE')
      ) {
        continue;
      }

      const strike = Math.round(cNow.close / SENSEX_STRIKE_STEP) * SENSEX_STRIKE_STEP;
      const entryPremium = roundToTick(Math.max(110, cNow.close * 0.0038), 0.05);
      const initialSl = roundToTick(entryPremium * (1 - slPct), 0.05);
      const slPts = Math.max(1, entryPremium - initialSl);
      const target = roundToTick(entryPremium + slPts * rr, 0.05);
      const lots = adminTradingStrategyStore.getCalculatedLots();
      const quantity = lots * lotSize;

      let activeSl = initialSl;
      let highestPrem = entryPremium;
      let trailingActive = false;
      let exitPremium = entryPremium;
      let outcome: SensexBacktestTradeItem['outcome'] = 'EOD_SQUARE_OFF';
      let exitBar = Math.min(candles.length - 1, i + 12);

      for (let j = i + 1; j <= Math.min(candles.length - 1, i + 18); j++) {
        const bar = candles[j];
        const spotDelta = bar.close - cNow.close;
        const directionalSpotDelta = optionType === 'CE' ? spotDelta : -spotDelta;
        // Realistic ATM option delta (~0.52) + slight gamma & intraday theta
        const barPrem = roundToTick(
          Math.max(5, entryPremium + directionalSpotDelta * 0.52 - (j - i) * 0.9),
          0.05
        );
        const barHighPrem = roundToTick(
          Math.max(
            barPrem,
            entryPremium +
              (optionType === 'CE' ? bar.high - cNow.close : cNow.close - bar.low) * 0.52
          ),
          0.05
        );
        const barLowPrem = roundToTick(
          Math.max(
            2,
            entryPremium +
              (optionType === 'CE' ? bar.low - cNow.close : cNow.close - bar.high) * 0.52
          ),
          0.05
        );

        if (barHighPrem > highestPrem) highestPrem = barHighPrem;
        if (trailingOn && ((highestPrem - entryPremium) / entryPremium) * 100 >= this.config.trailingTriggerPct) {
          trailingActive = true;
          activeSl = Math.max(
            activeSl,
            roundToTick(highestPrem * (1 - this.config.trailingStepPct / 100), 0.05)
          );
        }

        if (barLowPrem <= activeSl) {
          exitPremium = activeSl;
          outcome = trailingActive ? 'TRAILING_SL' : 'SL_HIT';
          exitBar = j;
          break;
        }
        if (barHighPrem >= target) {
          exitPremium = target;
          outcome = 'TARGET_HIT';
          exitBar = j;
          break;
        }
        exitPremium = barPrem;
        exitBar = j;
      }

      const grossPnl = Number(((exitPremium - entryPremium) * quantity).toFixed(2));
      const chargesInr = estimateChargesInr(entryPremium, exitPremium, quantity);
      const netPnl = Number((grossPnl - chargesInr).toFixed(2));

      equity = Number((equity + netPnl).toFixed(2));
      if (equity > peakEquity) peakEquity = equity;
      maxDrawdown = Math.max(maxDrawdown, Number((peakEquity - equity).toFixed(2)));
      if (netPnl >= 0) grossProfitSum += netPnl;
      else grossLossSum += Math.abs(netPnl);
      if (equity <= -Math.abs(this.config.maxDailyLossInr)) {
        dailyLossStopped = true;
      }

      trades.push({
        timestamp: cNow.timestamp,
        optionType,
        strike,
        entryPremium,
        exitPremium,
        stopLoss: activeSl,
        target,
        lots,
        quantity,
        outcome,
        grossPnl,
        chargesInr,
        netPnl,
      });

      i = exitBar + 1;
    }

    const winningTrades = trades.filter((t) => t.netPnl > 0).length;
    const losingTrades = trades.filter((t) => t.netPnl <= 0).length;
    const winRatePct =
      trades.length > 0 ? Number(((winningTrades / trades.length) * 100).toFixed(1)) : 0;
    const profitFactor =
      grossLossSum > 0
        ? Number((grossProfitSum / grossLossSum).toFixed(2))
        : grossProfitSum > 0
        ? 9.99
        : 0;

    const closes = candles.map((c) => c.close);
    const result: SensexBacktestResult = {
      runAt: new Date().toISOString(),
      source,
      candlesAnalyzed: candles.length,
      spotRange: {
        low: Number(Math.min(...closes).toFixed(2)),
        high: Number(Math.max(...closes).toFixed(2)),
        start: Number(candles[0].close.toFixed(2)),
        end: Number(candles[candles.length - 1].close.toFixed(2)),
      },
      lotSize,
      riskPerTradeInr,
      riskRewardRatio: rr,
      totalTrades: trades.length,
      winningTrades,
      losingTrades,
      winRatePct,
      netPnl: equity,
      maxDrawdownInr: maxDrawdown,
      profitFactor,
      trades,
    };

    this.lastBacktest = result;
    return result;
  }

  public async getDashboardData(
    actor: SensexActorContext,
    options?: { expiryRaw?: string | null; forceRefresh?: boolean }
  ): Promise<SensexDashboardData> {
    this.ensureTables();
    // Register active subscriber for background auto-trading cycle if enabled
    this.autoOrderSubscribers.set(actor.subscriberId, actor);

    const needsRefresh =
      options?.forceRefresh ||
      Boolean(options?.expiryRaw && options.expiryRaw !== this.selectedExpiryRaw) ||
      this.optionChain.length === 0 ||
      Date.now() - this.lastRefreshedAtMs >= AUTO_REFRESH_INTERVAL_MS;

    if (needsRefresh) {
      await this.refreshMarketData(Boolean(options?.forceRefresh), options?.expiryRaw || null, {
        subscriberEmail: actor.role === 'SUBSCRIBER' ? actor.email : null,
        role: actor.role,
      });
    }

    const ist = getISTParts();
    const sqMin = parseTimeToMinutes(this.config.mandatorySquareOffTime, 15 * 60 + 15);
    const isWeekday = ist.dayOfWeek >= 1 && ist.dayOfWeek <= 5;
    const marketOpen = isWeekday && ist.minutesOfDay >= 9 * 60 + 15 && ist.minutesOfDay <= 15 * 60 + 30;
    const sessionCheck = evaluateSensexSessionWindow(ist.minutesOfDay, ist.dayOfWeek, sqMin);
    const withinTradingWindow = sessionCheck.allowed;
    const pastSquareOffTime = sessionCheck.pastSquareOff;

    // Strict subscriber isolation: each subscriber sees ONLY their own SENSEX trades & P&L
    const openPositions = this.getOpenTrades(actor.subscriberId);
    const todayTrades = this.getTodayTrades(actor.subscriberId, ist.dateStr);
    const recentHistory = this.getRecentHistory(actor.subscriberId, 40);

    const realizedPnl = Number(
      todayTrades
        .filter((t) => t.status !== 'OPEN' && t.status !== 'REJECTED')
        .reduce((acc, t) => acc + t.netPnl, 0)
        .toFixed(2)
    );
    const unrealizedPnl = Number(
      openPositions.reduce((acc, t) => acc + t.netPnl, 0).toFixed(2)
    );
    const liveNetPnl = Number((realizedPnl + unrealizedPnl).toFixed(2));
    const nonRejectedToday = todayTrades.filter((t) => t.status !== 'REJECTED');
    const winningTrades = nonRejectedToday.filter((t) => t.status !== 'OPEN' && t.netPnl > 0).length;
    const losingTrades = nonRejectedToday.filter((t) => t.status !== 'OPEN' && t.netPnl <= 0).length;
    const globalLimits = this.getEffectiveGlobalRiskLimits();
    const dailyLossLimitReached =
      globalLimits.pauseAfterMaxLoss && liveNetPnl <= -Math.abs(globalLimits.maxDailyLossInr);
    const dailyProfitLocked =
      globalLimits.pauseAfterTarget &&
      liveNetPnl >= globalLimits.dailyProfitTargetInr &&
      openPositions.length === 0;
    const dailyTradeLimitReached = nonRejectedToday.length >= this.config.maxDailyTrades;
    const cooldownRemainingSec = this.getPostSlCooldownRemainingSec(actor.subscriberId);
    const cooldownActive = cooldownRemainingSec > 0;

    let tradingBlockedReason: string | null = null;
    let tradingBlockedTag: SensexReasonTag | null = null;
    if (!this.config.enabled) {
      tradingBlockedReason = 'SENSEX trading disabled by Admin.';
      tradingBlockedTag = 'SKIPPED_DISABLED';
    } else if (dailyLossLimitReached) {
      tradingBlockedReason = `Max daily loss circuit breaker (₹${globalLimits.maxDailyLossInr.toLocaleString('en-IN')}) reached.`;
      tradingBlockedTag = 'SKIPPED_DAILY_LOSS_LIMIT';
    } else if (dailyProfitLocked) {
      tradingBlockedReason = `Daily profit-lock target (₹${globalLimits.dailyProfitTargetInr.toLocaleString('en-IN')}) achieved.`;
      tradingBlockedTag = 'SKIPPED_DAILY_PROFIT_LOCK';
    } else if (cooldownActive) {
      tradingBlockedReason = `Post-SL cooldown active (${Math.ceil(cooldownRemainingSec / 60)}m ${cooldownRemainingSec % 60}s remaining).`;
      tradingBlockedTag = 'SKIPPED_COOLDOWN';
    } else if (dailyTradeLimitReached) {
      tradingBlockedReason = `Max daily trade limit (${this.config.maxDailyTrades}) reached.`;
      tradingBlockedTag = 'SKIPPED_MAX_TRADES';
    } else if (openPositions.length >= this.config.maxOpenPositions) {
      tradingBlockedReason = `Max open positions (${this.config.maxOpenPositions}) active.`;
      tradingBlockedTag = 'SKIPPED_MAX_OPEN_POSITIONS';
    }

    const lastRefIso =
      this.lastRefreshedAtMs > 0
        ? new Date(this.lastRefreshedAtMs).toISOString()
        : new Date().toISOString();
    const nextRefIso = new Date(
      (this.lastRefreshedAtMs || Date.now()) + AUTO_REFRESH_INTERVAL_MS
    ).toISOString();

    return {
      segmentName: 'SENSEX OPTIONS',
      exchange: 'BSE / BFO',
      istDate: ist.dateStr,
      istTime: ist.timeStr,
      marketOpen,
      withinTradingWindow,
      pastSquareOffTime,
      refreshIntervalSeconds: Math.round(AUTO_REFRESH_INTERVAL_MS / 1000),
      lastRefreshedAt: lastRefIso,
      nextRefreshAt: nextRefIso,
      indexQuote: this.spotQuote,
      contractMaster: this.contractMasterState,
      config: this.getConfig(),
      liveSafety: this.getLiveSafetyState(),
      scanner: this.scannerState,
      optionChain: this.optionChain,
      summary: {
        openPositionsCount: openPositions.length,
        todayTradesCount: nonRejectedToday.length,
        remainingTrades: Math.max(0, this.config.maxDailyTrades - nonRejectedToday.length),
        realizedPnl,
        unrealizedPnl,
        liveNetPnl,
        winningTrades,
        losingTrades,
        dailyLossLimitReached,
        dailyTradeLimitReached,
        cooldownActive,
        cooldownRemainingSec,
        tradingBlockedReason,
        tradingBlockedTag,
      },
      openPositions,
      todayTrades,
      recentHistory,
      lastBacktest: this.lastBacktest,
    };
  }
}

export const sensexOptionsEngine = new SensexOptionsEngine();
