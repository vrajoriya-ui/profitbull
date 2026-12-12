/**
 * Unified, Deduplicated Risk-Management, Entry-Qualification & Exit Safeguard Rules
 *
 * Single source of truth shared across ProfitBull trading engines:
 * 1. Entry & Signal Qualification Gates:
 *    - MTF Alignment: 15m EMA 21/50 + 15m Supertrend(10,2) must confirm 1m/5m direction
 *    - Sideways / Chop Dead-Zone: 15m ADX < 22 OR ATR compression/squeeze -> hard NO_TRADE lock
 *    - Option Chain & IV Guard: opposing-side OI unwinding (short covering) + ATM IV crush protection
 *    - Strict Liquidity & Spread: bid-ask spread <= 0.5% of premium + minimum 1-min volume check
 * 2. Dynamic Exit & Theta Shield:
 *    - Cost-to-cost breakeven lock at 1:1 R:R (Entry + brokerage/taxes)
 *    - Partial 50% booking at 1:1.5 R:R + 9-EMA / Supertrend runner trailing
 *    - Time-based stagnation exit (Theta Shield): 3–4 candles (15–20 min on 5m chart)
 * 3. Time-of-Day, Expiry & Circuit Breakers:
 *    - Trading window: block 09:15–09:25 AM IST and after 03:10 PM IST
 *    - Expiry day contract shift: after 01:30 PM IST block current-week ATM/OTM & route to Next-Week Expiry
 *    - Daily Kill-Switch: 2.5% capital loss OR 2 consecutive SLs -> auto-pause Live -> Paper mode
 *    - Profit Lock Sizing Reduction: +4% to +5% daily realized profit -> 50% position sizing reduction
 *    - Re-entry cooldown: 15-minute cooldown per symbol/strike after an SL hit
 */

import type { NseOptionChainSnapshot } from '../src/types/scanner';

// ── Unified Safeguard Threshold Constants ────────────────────────────────────

export const STRICT_MAX_BID_ASK_SPREAD_PCT = 0.5;
export const MIN_OPTION_1M_VOLUME = 50;
export const MIN_UNDERLYING_1M_VOLUME = 500;

export const MTF_15M_ADX_DEADZONE_MIN = 22;
export const ATR_SQUEEZE_COMPRESSION_RATIO = 0.72;

export const IV_SPIKE_BASELINE_RATIO = 1.12;
export const IV_CRUSH_DROP_FROM_PEAK_PCT = 8.0;
export const IV_CRUSH_MIN_ABS_DROP_PTS = 2.0;
export const IV_HISTORY_WINDOW_MS = 20 * 60 * 1000;

export const THETA_SHIELD_MIN_CANDLES = 3;
export const THETA_SHIELD_DEFAULT_CANDLES = 4; // 4 x 5m = 20 min (3–4 candles = 15–20 min)
export const THETA_SHIELD_MIN_MINUTES = 15;
export const THETA_SHIELD_MAX_MINUTES = 20;

export const OPENING_VOLATILITY_BLOCK_START_MIN = 9 * 60 + 15; // 09:15 IST
export const OPENING_VOLATILITY_BLOCK_END_MIN = 9 * 60 + 25; // 09:25 IST
export const CLOSING_ENTRY_HARD_CUTOFF_MIN = 15 * 60 + 10; // 15:10 IST (03:10 PM)
export const EXPIRY_SHIFT_CUTOFF_MIN = 13 * 60 + 30; // 13:30 IST (01:30 PM)

export const DAILY_KILL_SWITCH_LOSS_PCT = 2.5;
export const DAILY_KILL_SWITCH_CONSECUTIVE_SL = 2;
export const DAILY_PROFIT_REDUCE_SIZE_PCT = 4.0;
export const DAILY_PROFIT_SIZE_MULTIPLIER = 0.5;
export const SYMBOL_SL_REENTRY_COOLDOWN_MIN = 15;

// ── 1A. Multi-Timeframe (15-min EMA 21/50 + Supertrend) Alignment ────────────

export interface Mtf15mAlignmentInput {
  close15m: number;
  ema21_15m: number;
  ema50_15m: number;
  supertrend15m: 'GREEN' | 'RED' | 'NEUTRAL';
  executionDirection: 'CE' | 'PE';
}

export interface Mtf15mAlignmentResult {
  aligned: boolean;
  trend15m: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  counterTrendBlocked: boolean;
  detail: string;
}

export function evaluateMtf15mAlignment(input: Mtf15mAlignmentInput): Mtf15mAlignmentResult {
  const { close15m, ema21_15m, ema50_15m, supertrend15m, executionDirection } = input;
  const bull15m = close15m > ema21_15m && ema21_15m >= ema50_15m && supertrend15m === 'GREEN';
  const bear15m = close15m < ema21_15m && ema21_15m <= ema50_15m && supertrend15m === 'RED';

  const trend15m: 'BULLISH' | 'BEARISH' | 'NEUTRAL' = bull15m
    ? 'BULLISH'
    : bear15m
      ? 'BEARISH'
      : 'NEUTRAL';

  const aligned =
    (executionDirection === 'CE' && trend15m === 'BULLISH') ||
    (executionDirection === 'PE' && trend15m === 'BEARISH');

  const counterTrendBlocked = !aligned;
  const detail = aligned
    ? `15m Confirmed ${trend15m} (Close ${close15m.toFixed(2)}, EMA21 ${ema21_15m.toFixed(2)} ${
        trend15m === 'BULLISH' ? '>=' : '<='
      } EMA50 ${ema50_15m.toFixed(2)}, ST ${supertrend15m})`
    : `Counter-Trend / Unaligned Blocked: 15m is ${trend15m} (Close ${close15m.toFixed(
        2
      )}, EMA21 ${ema21_15m.toFixed(2)}, EMA50 ${ema50_15m.toFixed(2)}, ST ${supertrend15m}) vs ${
        executionDirection === 'CE' ? 'BULLISH (CE)' : 'BEARISH (PE)'
      } signal`;

  return { aligned, trend15m, counterTrendBlocked, detail };
}

// ── 1B. Sideways / Chop Dead-Zone Filter (15m ADX < 22 OR ATR Squeeze) ───────

export interface ChopDeadZoneInput {
  adx15m: number;
  adx5m: number;
  plusDi5m: number;
  minusDi5m: number;
  atrSeries15m: number[];
  atrSeries5m?: number[];
  adx15mThreshold?: number;
  adx5mMinThreshold?: number;
  squeezeRatioThreshold?: number;
}

export interface ChopDeadZoneResult {
  inDeadZone: boolean;
  adx15mPassed: boolean;
  isAtrSqueezed: boolean;
  atrSqueezeRatio: number;
  reason: string;
}

export function computeAtrSqueezeRatio(atrSeries: number[]): number {
  const valid = atrSeries.filter((v) => Number.isFinite(v) && v > 0);
  if (valid.length < 6) return 1.0;
  const current = valid[valid.length - 1];
  const lookback = valid.slice(Math.max(0, valid.length - 21), valid.length - 1);
  if (lookback.length === 0) return 1.0;
  const avg = lookback.reduce((s, v) => s + v, 0) / lookback.length;
  if (avg <= 0) return 1.0;
  return Number((current / avg).toFixed(2));
}

export function evaluateChopDeadZone(input: ChopDeadZoneInput): ChopDeadZoneResult {
  const adx15mThreshold = Math.max(
    MTF_15M_ADX_DEADZONE_MIN,
    Number(input.adx15mThreshold ?? MTF_15M_ADX_DEADZONE_MIN)
  );
  const adx5mMin = Number(input.adx5mMinThreshold ?? 20);
  const squeezeThreshold = Number(input.squeezeRatioThreshold ?? ATR_SQUEEZE_COMPRESSION_RATIO);

  const adx15mPassed = Number(input.adx15m || 0) >= adx15mThreshold;
  const ratio15m = computeAtrSqueezeRatio(input.atrSeries15m || []);
  const ratio5m =
    input.atrSeries5m && input.atrSeries5m.length >= 6
      ? computeAtrSqueezeRatio(input.atrSeries5m)
      : 1.0;
  const atrSqueezeRatio = Number(Math.min(ratio15m, ratio5m).toFixed(2));
  const isAtrSqueezed = atrSqueezeRatio < squeezeThreshold;
  const diSpreadOk = Math.abs((input.plusDi5m || 0) - (input.minusDi5m || 0)) >= 3;
  const adx5mOk = Number(input.adx5m || 0) > adx5mMin && diSpreadOk;

  const inDeadZone = !adx15mPassed || isAtrSqueezed;

  const reasons: string[] = [];
  if (!adx15mPassed) {
    reasons.push(`15m ADX(14)=${Number(input.adx15m || 0).toFixed(1)} < ${adx15mThreshold}`);
  }
  if (isAtrSqueezed) {
    reasons.push(`ATR Compression/Squeeze (ratio ${atrSqueezeRatio}x < ${squeezeThreshold}x)`);
  }
  if (!inDeadZone && !adx5mOk) {
    reasons.push(`5m ADX(14)=${Number(input.adx5m || 0).toFixed(1)} <= ${adx5mMin}`);
  }

  return {
    inDeadZone,
    adx15mPassed,
    isAtrSqueezed,
    atrSqueezeRatio,
    reason: inDeadZone
      ? `NO-TRADE DEAD-ZONE LOCKED: ${reasons.join(' & ')}`
      : reasons.length > 0
        ? `5m Trend Weak: ${reasons.join(' & ')}`
        : `Trending Confirmed (15m ADX ${Number(input.adx15m || 0).toFixed(1)} >= ${adx15mThreshold}, ATR ratio ${atrSqueezeRatio}x, 5m ADX ${Number(input.adx5m || 0).toFixed(1)})`,
  };
}

// ── 1C. Option Chain OI Unwinding (Short Covering) & ATM IV Crush Guard ──────

export interface IvSample {
  ts: number;
  iv: number;
}

export interface OptionChainOiIvInput {
  optionChain: NseOptionChainSnapshot | null;
  spotPrice: number;
  strikeStep: number;
  optionType: 'CE' | 'PE';
  ivHistory: IvSample[];
  nowMs?: number;
}

export interface OptionChainOiIvResult {
  passed: boolean;
  opposingOiUnwinding: boolean;
  opposingOiChange: number;
  opposingOiChangePct: number;
  atmIv: number;
  ivCrushDetected: boolean;
  updatedIvHistory: IvSample[];
  detail: string;
}

export function evaluateOptionChainOiIvGuard(input: OptionChainOiIvInput): OptionChainOiIvResult {
  const nowMs = input.nowMs ?? Date.now();
  const prunedHistory = (input.ivHistory || []).filter((s) => nowMs - s.ts <= IV_HISTORY_WINDOW_MS);

  if (!input.optionChain || !Array.isArray(input.optionChain.strikes) || input.optionChain.strikes.length === 0) {
    return {
      passed: false,
      opposingOiUnwinding: false,
      opposingOiChange: 0,
      opposingOiChangePct: 0,
      atmIv: 0,
      ivCrushDetected: false,
      updatedIvHistory: prunedHistory,
      detail: 'Live Option Chain unavailable for OI unwinding & IV crush check.',
    };
  }

  const step = Math.max(1, input.strikeStep || 50);
  const atmStrike = Math.round(input.spotPrice / step) * step;
  const opposingType: 'CE' | 'PE' = input.optionType === 'CE' ? 'PE' : 'CE';

  // Inspect ATM and 1-strike adjacent opposing-side contracts for live short covering (OI unwinding)
  const opposingStrikes = input.optionChain.strikes.filter(
    (s) =>
      s.optionType === opposingType &&
      Math.abs(s.strikePrice - atmStrike) <= step * 1.01
  );

  const opposingOiChange = opposingStrikes.reduce(
    (sum, s) => sum + Number(s.changeInOpenInterest || 0),
    0
  );
  const opposingTotalOi = opposingStrikes.reduce(
    (sum, s) => sum + Math.max(0, Number(s.openInterest || 0)),
    0
  );
  const opposingOiChangePct =
    opposingTotalOi > 0
      ? Number(((opposingOiChange / opposingTotalOi) * 100).toFixed(2))
      : opposingStrikes.length > 0
        ? Number(
            (
              opposingStrikes.reduce((s, r) => s + Number(r.pchangeInOpenInterest || 0), 0) /
              opposingStrikes.length
            ).toFixed(2)
          )
        : 0;

  const hasLiveOiDelta = opposingStrikes.some(
    (s) => Number(s.changeInOpenInterest || 0) !== 0 || Number(s.pchangeInOpenInterest || 0) !== 0
  );
  // Opposing-side OI unwinding = short covering (change in opposing OI < 0)
  // If opposing side is actively unwinding, confirmed; if live OI delta exists and opposing side is NOT unwinding, fail.
  const opposingOiUnwinding = hasLiveOiDelta
    ? opposingOiChange < 0 || opposingOiChangePct < 0
    : opposingStrikes.length > 0; // Graceful when broker/feed omits intraday OI delta (0)

  // Compute current ATM IV across ATM CE & PE
  const atmContracts = input.optionChain.strikes.filter(
    (s) => Math.abs(s.strikePrice - atmStrike) < 0.01 && Number(s.impliedVolatility || 0) > 0
  );
  const atmIv =
    atmContracts.length > 0
      ? Number(
          (
            atmContracts.reduce((sum, s) => sum + Number(s.impliedVolatility || 0), 0) /
            atmContracts.length
          ).toFixed(2)
        )
      : 0;

  const updatedIvHistory = atmIv > 0 ? [...prunedHistory, { ts: nowMs, iv: atmIv }].slice(-40) : prunedHistory;

  // IV Crush Detection: ATM IV spiked above recent baseline and is now rapidly dropping from peak
  let ivCrushDetected = false;
  let ivNote = atmIv > 0 ? `ATM IV ${atmIv}%` : 'ATM IV N/A';

  if (atmIv > 0 && updatedIvHistory.length >= 3) {
    const prior = updatedIvHistory.slice(0, -1);
    let peakIv = 0;
    let peakIdx = 0;
    for (let i = 0; i < prior.length; i++) {
      if (prior[i].iv > peakIv) {
        peakIv = prior[i].iv;
        peakIdx = i;
      }
    }
    const prePeakSlice = prior.slice(0, Math.max(1, peakIdx));
    const prePeakAvg =
      prePeakSlice.reduce((sum, s) => sum + s.iv, 0) / Math.max(1, prePeakSlice.length);
    const hadSpike = peakIv >= prePeakAvg * IV_SPIKE_BASELINE_RATIO || peakIv >= 18;
    const dropFromPeakPts = peakIv - atmIv;
    const dropFromPeakPct = peakIv > 0 ? (dropFromPeakPts / peakIv) * 100 : 0;

    if (hadSpike && dropFromPeakPct >= IV_CRUSH_DROP_FROM_PEAK_PCT && dropFromPeakPts >= IV_CRUSH_MIN_ABS_DROP_PTS) {
      ivCrushDetected = true;
      ivNote = `IV CRUSH BLOCKED (ATM IV dropped ${dropFromPeakPct.toFixed(1)}% from peak ${peakIv.toFixed(1)}% -> ${atmIv.toFixed(1)}%)`;
    } else {
      ivNote = `ATM IV ${atmIv.toFixed(1)}% (peak ${peakIv.toFixed(1)}%, stable)`;
    }
  }

  const passed = opposingOiUnwinding && !ivCrushDetected;
  const oiText = hasLiveOiDelta
    ? `${opposingType} OI Δ ${opposingOiChange >= 0 ? '+' : ''}${opposingOiChange} (${opposingOiChangePct >= 0 ? '+' : ''}${opposingOiChangePct}%) ${
        opposingOiUnwinding ? 'Unwinding Confirmed' : 'No Opposing Short-Covering'
      }`
    : `${opposingType} OI Δ feed neutral (no opposing build-up)`;

  return {
    passed,
    opposingOiUnwinding,
    opposingOiChange,
    opposingOiChangePct,
    atmIv,
    ivCrushDetected,
    updatedIvHistory,
    detail: `${oiText} · ${ivNote}`,
  };
}

// ── 1D. Strict Liquidity & Spread Check (<= 0.5% + Minimum 1-min Volume) ─────

export interface LiquiditySpreadCheckInput {
  bidAskSpreadPct: number;
  configuredMaxSpreadPct?: number;
  optionVolume: number;
  underlying5mVolume?: number;
  minOption1mVolume?: number;
}

export interface LiquiditySpreadCheckResult {
  passed: boolean;
  spreadPassed: boolean;
  volumePassed: boolean;
  effectiveMaxSpreadPct: number;
  estimated1mVolume: number;
  detail: string;
}

export function evaluateStrictLiquidityAndSpread(
  input: LiquiditySpreadCheckInput
): LiquiditySpreadCheckResult {
  const effectiveMaxSpreadPct = Math.min(
    STRICT_MAX_BID_ASK_SPREAD_PCT,
    Number.isFinite(Number(input.configuredMaxSpreadPct)) && Number(input.configuredMaxSpreadPct) > 0
      ? Number(input.configuredMaxSpreadPct)
      : STRICT_MAX_BID_ASK_SPREAD_PCT
  );
  const spreadPassed =
    Number.isFinite(input.bidAskSpreadPct) && input.bidAskSpreadPct >= 0 && input.bidAskSpreadPct <= effectiveMaxSpreadPct;

  const min1mVol = Math.max(10, Number(input.minOption1mVolume ?? MIN_OPTION_1M_VOLUME));
  // Option chain reports intraday cumulative volume; estimate average 1-min activity or use 5m underlying candle ÷ 5
  const option1mEst = Math.round(Math.max(0, Number(input.optionVolume || 0)) / 5);
  const underlying1mEst = Math.round(Math.max(0, Number(input.underlying5mVolume || 0)) / 5);
  const estimated1mVolume = option1mEst > 0 ? option1mEst : underlying1mEst;
  const volumePassed =
    option1mEst >= min1mVol ||
    (option1mEst === 0 && underlying1mEst >= MIN_UNDERLYING_1M_VOLUME);

  const passed = spreadPassed && volumePassed;
  const detail = `Spread ${Number(input.bidAskSpreadPct).toFixed(2)}% (max <= ${effectiveMaxSpreadPct}%) · Est. 1m Vol ${estimated1mVolume} (min ${min1mVol})`;

  return {
    passed,
    spreadPassed,
    volumePassed,
    effectiveMaxSpreadPct,
    estimated1mVolume,
    detail,
  };
}

// ── 2C. Time-Based Stagnation Exit (Theta Shield: 15–20 min / 3–4 candles) ──

export interface ThetaShieldInput {
  entryPrice: number;
  highestPremium: number;
  currentPremium: number;
  initialRiskPerUnit: number;
  candlesElapsed5m: number;
  elapsedMinutes: number;
  maxStagnationCandles?: number;
  minProgressRr?: number;
}

export interface ThetaShieldResult {
  shouldExit: boolean;
  progressThresholdPrice: number;
  reason: string;
}

export function evaluateThetaShieldStagnation(input: ThetaShieldInput): ThetaShieldResult {
  const maxCandles = Math.max(
    THETA_SHIELD_MIN_CANDLES,
    Math.min(THETA_SHIELD_DEFAULT_CANDLES, Math.round(input.maxStagnationCandles ?? THETA_SHIELD_DEFAULT_CANDLES))
  );
  const minRr = Math.max(0.25, Math.min(0.6, Number(input.minProgressRr ?? 0.5)));
  const progressThresholdPrice = Number(
    (input.entryPrice + Math.max(0.5, input.initialRiskPerUnit) * minRr).toFixed(2)
  );
  const reachedProgress = input.highestPremium >= progressThresholdPrice;

  const stagnationMinutesLimit = maxCandles * 5; // 3 candles = 15m, 4 candles = 20m
  const timeExceeded =
    input.candlesElapsed5m >= maxCandles || input.elapsedMinutes >= stagnationMinutesLimit;

  if (!reachedProgress && timeExceeded) {
    return {
      shouldExit: true,
      progressThresholdPrice,
      reason: `Theta Shield Stagnation Exit: Option failed to reach +${minRr}R (₹${progressThresholdPrice}) within ${maxCandles} candles (${stagnationMinutesLimit} min; peak ₹${input.highestPremium}, LTP ₹${input.currentPremium}).`,
    };
  }

  return {
    shouldExit: false,
    progressThresholdPrice,
    reason: reachedProgress
      ? `Theta Shield cleared (peak ₹${input.highestPremium} >= ₹${progressThresholdPrice})`
      : `Theta Shield active (${input.candlesElapsed5m}/${maxCandles} 5m candles)`,
  };
}

// ── 3C. Daily Kill-Switch (2.5% Loss OR 2 SLs) & +4% Profit Sizing Reduction ─

export interface DailyCircuitBreakerInput {
  accountCapitalInr: number;
  dailyRealizedPnl: number;
  dailyMtmPnl: number;
  configuredMaxLossInr?: number;
  consecutiveLosses: number;
}

export interface DailyCircuitBreakerResult {
  capitalLoss25PctLimitInr: number;
  effectiveDailyLossCapInr: number;
  dailyLossKillSwitchHit: boolean;
  consecutiveSlKillSwitchHit: boolean;
  shouldAutoPauseLiveToPaper: boolean;
  killSwitchReason: string | null;
  profitTarget4PctInr: number;
  dailyRealizedProfitPct: number;
  reducePositionSizeBy50Pct: boolean;
  positionSizeMultiplier: number;
}

export function evaluateDailyKillSwitchAndProfitSizing(
  input: DailyCircuitBreakerInput
): DailyCircuitBreakerResult {
  const capital = Math.max(10000, Number(input.accountCapitalInr || 100000));
  const capitalLoss25PctLimitInr = Number(((capital * DAILY_KILL_SWITCH_LOSS_PCT) / 100).toFixed(2));
  const configuredCap =
    typeof input.configuredMaxLossInr === 'number' && input.configuredMaxLossInr > 0
      ? input.configuredMaxLossInr
      : capitalLoss25PctLimitInr;
  // Strictly honor the tighter of configured daily max loss and 2.5% capital kill-switch
  const effectiveDailyLossCapInr = Math.min(configuredCap, capitalLoss25PctLimitInr);

  const dailyLossKillSwitchHit =
    input.dailyRealizedPnl <= -capitalLoss25PctLimitInr ||
    input.dailyMtmPnl <= -effectiveDailyLossCapInr;
  const consecutiveSlKillSwitchHit =
    Number(input.consecutiveLosses || 0) >= DAILY_KILL_SWITCH_CONSECUTIVE_SL;
  const shouldAutoPauseLiveToPaper = dailyLossKillSwitchHit || consecutiveSlKillSwitchHit;

  let killSwitchReason: string | null = null;
  if (dailyLossKillSwitchHit) {
    killSwitchReason = `Daily Kill-Switch Triggered: Loss hit ₹${Math.abs(
      Math.min(input.dailyRealizedPnl, input.dailyMtmPnl)
    ).toFixed(0)} (>= ${DAILY_KILL_SWITCH_LOSS_PCT}% capital limit ₹${capitalLoss25PctLimitInr.toFixed(
      0
    )} / cap ₹${effectiveDailyLossCapInr.toFixed(0)}). Live Trading auto-paused to Paper Mode for the rest of the day.`;
  } else if (consecutiveSlKillSwitchHit) {
    killSwitchReason = `Daily Kill-Switch Triggered: ${input.consecutiveLosses} consecutive Stop-Losses hit. Live Trading auto-paused to Paper Mode for the rest of the day.`;
  }

  const profitTarget4PctInr = Number(((capital * DAILY_PROFIT_REDUCE_SIZE_PCT) / 100).toFixed(2));
  const dailyRealizedProfitPct = Number(((input.dailyRealizedPnl / capital) * 100).toFixed(2));
  const reducePositionSizeBy50Pct = input.dailyRealizedPnl >= profitTarget4PctInr;

  return {
    capitalLoss25PctLimitInr,
    effectiveDailyLossCapInr,
    dailyLossKillSwitchHit,
    consecutiveSlKillSwitchHit,
    shouldAutoPauseLiveToPaper,
    killSwitchReason,
    profitTarget4PctInr,
    dailyRealizedProfitPct,
    reducePositionSizeBy50Pct,
    positionSizeMultiplier: reducePositionSizeBy50Pct ? DAILY_PROFIT_SIZE_MULTIPLIER : 1.0,
  };
}

/**
 * Apply 50% sizing reduction cleanly when daily realized profit >= +4% of capital.
 */
export function applyProfitLockLotReduction(lots: number, reduceBy50Pct: boolean): number {
  const safeLots = Math.max(1, Math.round(lots));
  if (!reduceBy50Pct) return safeLots;
  return Math.max(1, Math.floor(safeLots * DAILY_PROFIT_SIZE_MULTIPLIER));
}
