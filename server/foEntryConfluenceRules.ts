import type { LiveCandle } from './liveMarketFetcher';
import type {
  FoEntryConfluenceConfig,
  FoEntryConfluenceEvaluation,
  FoSkippedSignalDiagnostic,
} from '../src/types/scanner';

const sharedFoSkippedDiagnostics: FoSkippedSignalDiagnostic[] = [];
const sharedFoSkippedDedup = new Map<string, number>();

function formatIstNow(nowMs: number): { iso: string; timeStr: string } {
  const ist = new Date(nowMs + 330 * 60 * 1000);
  const hh = String(ist.getUTCHours()).padStart(2, '0');
  const min = String(ist.getUTCMinutes()).padStart(2, '0');
  const sec = String(ist.getUTCSeconds()).padStart(2, '0');
  return {
    iso: new Date(nowMs).toISOString(),
    timeStr: `${hh}:${min}:${sec} IST`,
  };
}

export function recordFoSkippedSignalDiagnostic(
  entry: Omit<FoSkippedSignalDiagnostic, 'id' | 'timestamp' | 'istTime'>
): void {
  const dedupKey = `${entry.symbol}:${entry.direction}:${entry.primaryReason}`;
  const nowMs = Date.now();
  const prevTs = sharedFoSkippedDedup.get(dedupKey) || 0;
  if (nowMs - prevTs < 15_000) return;
  sharedFoSkippedDedup.set(dedupKey, nowMs);

  const ist = formatIstNow(nowMs);
  const item: FoSkippedSignalDiagnostic = {
    ...entry,
    id: `FODIAG-${entry.symbol}-${nowMs}-${Math.floor(Math.random() * 1000)}`,
    timestamp: ist.iso,
    istTime: ist.timeStr,
  };
  sharedFoSkippedDiagnostics.unshift(item);
  if (sharedFoSkippedDiagnostics.length > 100) {
    sharedFoSkippedDiagnostics.length = 100;
  }
}

export function getFoSkippedSignalDiagnostics(limit = 60): FoSkippedSignalDiagnostic[] {
  const safeLimit = Math.max(1, Math.min(100, Math.floor(limit)));
  return sharedFoSkippedDiagnostics.slice(0, safeLimit);
}

// ============================================================================
// F&O OPTIONS ENTRY CONFLUENCE MODEL (PRICE ACTION + VOLUME + MOMENTUM)
// ============================================================================
// STRICT SCOPE:
// - Applies ONLY to Index Options (NIFTY, BANKNIFTY, SENSEX, FINNIFTY) and
//   NSE F&O Stock Options (exchange === 'NFO' | 'BFO').
// - NEVER applies to MCX commodities or any exit/TSL/breakeven/partial-book/
//   time-exit/slippage/daily-cap/risk modules.
// ============================================================================

export const DEFAULT_FO_ENTRY_CONFLUENCE_CONFIG: FoEntryConfluenceConfig = {
  enabled: true,
  breakout_body_atr_min: 1.3,
  wick_rejection_min_pct: 40,
  max_extension_atr: 2.0,
  require_vwap_alignment: true,
  volume_lookback_candles: 20,
  volume_surge_multiplier: 1.8,
  pullback_contraction_max_ratio: 1.0,
  adx_min_threshold: 20,
  require_adx_rising: true,
  rsi_ce_min: 58,
  rsi_ce_max: 72,
  rsi_pe_min: 28,
  rsi_pe_max: 42,
  require_ema9_ema21_alignment: true,
  swing_lookback_candles: 8,
};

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

export function sanitizeFoEntryConfluenceConfig(
  raw?: Partial<FoEntryConfluenceConfig> | Record<string, unknown> | null,
  fallback: FoEntryConfluenceConfig = DEFAULT_FO_ENTRY_CONFLUENCE_CONFIG
): FoEntryConfluenceConfig {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const rsiCeMin = clampNum(r.rsi_ce_min, 45, 68, fallback.rsi_ce_min);
  const rsiCeMax = Math.max(
    rsiCeMin + 2,
    clampNum(r.rsi_ce_max, 62, 85, fallback.rsi_ce_max)
  );
  const rsiPeMin = clampNum(r.rsi_pe_min, 15, 40, fallback.rsi_pe_min);
  const rsiPeMax = Math.max(
    rsiPeMin + 2,
    clampNum(r.rsi_pe_max, 32, 55, fallback.rsi_pe_max)
  );

  return {
    enabled: r.enabled !== undefined ? Boolean(r.enabled) : fallback.enabled,
    breakout_body_atr_min: clampNum(
      r.breakout_body_atr_min,
      0.5,
      3.0,
      fallback.breakout_body_atr_min
    ),
    wick_rejection_min_pct: clampNum(
      r.wick_rejection_min_pct,
      20,
      70,
      fallback.wick_rejection_min_pct,
      true
    ),
    max_extension_atr: clampNum(
      r.max_extension_atr,
      0.5,
      5.0,
      fallback.max_extension_atr
    ),
    require_vwap_alignment:
      r.require_vwap_alignment !== undefined
        ? Boolean(r.require_vwap_alignment)
        : fallback.require_vwap_alignment,
    volume_lookback_candles: clampNum(
      r.volume_lookback_candles,
      5,
      50,
      fallback.volume_lookback_candles,
      true
    ),
    volume_surge_multiplier: clampNum(
      r.volume_surge_multiplier,
      1.0,
      5.0,
      fallback.volume_surge_multiplier
    ),
    pullback_contraction_max_ratio: clampNum(
      r.pullback_contraction_max_ratio,
      0.4,
      1.5,
      fallback.pullback_contraction_max_ratio
    ),
    adx_min_threshold: clampNum(
      r.adx_min_threshold,
      10,
      45,
      fallback.adx_min_threshold
    ),
    require_adx_rising:
      r.require_adx_rising !== undefined
        ? Boolean(r.require_adx_rising)
        : fallback.require_adx_rising,
    rsi_ce_min: rsiCeMin,
    rsi_ce_max: Math.min(85, rsiCeMax),
    rsi_pe_min: rsiPeMin,
    rsi_pe_max: Math.min(55, rsiPeMax),
    require_ema9_ema21_alignment:
      r.require_ema9_ema21_alignment !== undefined
        ? Boolean(r.require_ema9_ema21_alignment)
        : fallback.require_ema9_ema21_alignment,
    swing_lookback_candles: clampNum(
      r.swing_lookback_candles,
      3,
      20,
      fallback.swing_lookback_candles,
      true
    ),
  };
}

const MCX_SYMBOLS = new Set([
  'CRUDEOIL',
  'CRUDEOILM',
  'NATURALGAS',
  'NATGASMINI',
  'GOLD',
  'GOLDM',
  'GOLDPETAL',
  'SILVER',
  'SILVERM',
  'SILVERMIC',
  'COPPER',
  'ZINC',
  'ALUMINIUM',
  'LEAD',
  'NICKEL',
]);

/**
 * Scope Guard: returns true ONLY for NSE/BSE F&O Index Options (NIFTY, BANKNIFTY,
 * SENSEX, FINNIFTY) and NSE F&O Stock Options. Always returns false for MCX.
 */
export function isFoOptionsInstrument(
  symbol: string,
  exchange?: string | null
): boolean {
  const ex = String(exchange || '').toUpperCase().trim();
  const sym = String(symbol || '').toUpperCase().trim();
  if (ex === 'MCX' || MCX_SYMBOLS.has(sym)) return false;
  if (ex === 'NFO' || ex === 'BFO') return true;
  if (sym === 'NIFTY' || sym === 'BANKNIFTY' || sym === 'SENSEX' || sym === 'FINNIFTY') {
    return true;
  }
  return false;
}

/**
 * Computes trigger candle volume relative to the preceding N-period (default 20)
 * average volume on the execution timeframe.
 */
export function computeVolumeRatioN(
  candles: LiveCandle[],
  lookback = 20
): {
  ratio: number;
  currentVolume: number;
  avgVolume: number;
  prevCandlesRatioMin: number;
  expandingVsPrev: boolean;
} {
  const n = Math.max(5, Math.min(50, Math.round(lookback || 20)));
  if (!candles || candles.length < 2) {
    const cur = candles?.[candles.length - 1]?.volume || 0;
    return {
      ratio: 0,
      currentVolume: Math.round(cur),
      avgVolume: 0,
      prevCandlesRatioMin: 0,
      expandingVsPrev: false,
    };
  }
  const current = candles[candles.length - 1];
  const prevCandle = candles[candles.length - 2];
  const windowStart = Math.max(0, candles.length - 1 - n);
  const prior = candles.slice(windowStart, candles.length - 1);
  const vols = prior.map((c) => Math.max(0, Number(c.volume) || 0));
  const avg = vols.length > 0 ? vols.reduce((s, v) => s + v, 0) / vols.length : 0;
  const curVol = Math.max(0, Number(current.volume) || 0);
  const prevVol = Math.max(0, Number(prevCandle.volume) || 0);

  // Pullback contraction check across the 1–3 candles immediately preceding trigger
  const pullbackSlice = prior.slice(-Math.min(3, prior.length));
  const pullbackRatios =
    avg > 0
      ? pullbackSlice.map((c) => Math.max(0, Number(c.volume) || 0) / avg)
      : [];
  const prevCandlesRatioMin =
    pullbackRatios.length > 0 ? Number(Math.min(...pullbackRatios).toFixed(2)) : 0;

  if (avg <= 0) {
    return {
      ratio: 0,
      currentVolume: Math.round(curVol),
      avgVolume: 0,
      prevCandlesRatioMin: 0,
      expandingVsPrev: curVol > prevVol,
    };
  }

  return {
    ratio: Number((curVol / avg).toFixed(2)),
    currentVolume: Math.round(curVol),
    avgVolume: Math.round(avg),
    prevCandlesRatioMin,
    expandingVsPrev: curVol > prevVol,
  };
}

export interface FoEntryConfluenceInput {
  symbol: string;
  exchange: string;
  direction: 'CE' | 'PE';
  candles5m: LiveCandle[];
  spotPrice: number;
  vwap5m: number;
  vwap15m: number;
  atr14_5m: number;
  ema9Series5m: number[];
  ema21Series5m: number[];
  adx14Current: number;
  adx14Prev: number;
  rsi14_5m: number;
  config?: Partial<FoEntryConfluenceConfig> | null;
}

/**
 * Evaluates the strict 3-pillar F&O Options entry confluence model on 5m candle close:
 *   Pillar A: Price Action Structure (Breakout >= 1.3x ATR body OR Higher-Low/Lower-High
 *             Pullback Rejection with >=40% wick or engulfing + Spot/VWAP alignment +
 *             No Chasing <= 2.0x ATR extension)
 *   Pillar B: Volume Confirmation (>= 1.8x 20-period average volume + contracting pullback
 *             volume < 1.0x avg followed by expansion for pullback entries)
 *   Pillar C: Momentum Confirmation (ADX(14) >= 20 and rising + RSI(14) CE 58–72 / PE 28–42
 *             + Price on correct side of 5m EMA 9 & EMA 21 with 9 EMA sloped in trade direction)
 */
export function evaluateFoEntryConfluence(
  input: FoEntryConfluenceInput
): FoEntryConfluenceEvaluation {
  const cfg = sanitizeFoEntryConfluenceConfig(input.config);
  const { direction, candles5m, spotPrice, atr14_5m } = input;
  const isBull = direction === 'CE';

  if (!isFoOptionsInstrument(input.symbol, input.exchange) || !cfg.enabled) {
    return {
      applied: false,
      passed: true,
      direction,
      entrySetupType: 'NONE',
      priceActionPassed: true,
      volumePassed: true,
      momentumPassed: true,
      bodyAtrRatio: 0,
      wickRejectionPct: 0,
      extensionAtr: 0,
      volumeRatio20: 0,
      avg20Volume: 0,
      pullbackContractingVol: true,
      adx14: input.adx14Current,
      adx14Prev: input.adx14Prev,
      adxRising: true,
      rsi14: input.rsi14_5m,
      ema9: input.ema9Series5m[input.ema9Series5m.length - 1] ?? 0,
      ema9Prev: input.ema9Series5m[input.ema9Series5m.length - 2] ?? 0,
      ema21: input.ema21Series5m[input.ema21Series5m.length - 1] ?? 0,
      emaAligned: true,
      vwapAligned: true,
      summary: !cfg.enabled
        ? 'F&O Confluence Filter disabled in Settings Console'
        : 'Non-F&O instrument (MCX / other) — F&O confluence rules bypassed',
      skippedReasons: [],
    };
  }

  const skippedReasons: string[] = [];

  if (!candles5m || candles5m.length < 5 || atr14_5m <= 0) {
    const reason = `Skipped ${direction}: Insufficient 5m candles or ATR(14) for confluence evaluation`;
    return {
      applied: true,
      passed: false,
      direction,
      entrySetupType: 'NONE',
      priceActionPassed: false,
      volumePassed: false,
      momentumPassed: false,
      bodyAtrRatio: 0,
      wickRejectionPct: 0,
      extensionAtr: 0,
      volumeRatio20: 0,
      avg20Volume: 0,
      pullbackContractingVol: false,
      adx14: input.adx14Current,
      adx14Prev: input.adx14Prev,
      adxRising: false,
      rsi14: input.rsi14_5m,
      ema9: 0,
      ema9Prev: 0,
      ema21: 0,
      emaAligned: false,
      vwapAligned: false,
      summary: reason,
      skippedReasons: [reason],
    };
  }

  const last = candles5m[candles5m.length - 1];
  const prev = candles5m[candles5m.length - 2];
  const open5m = Number(last.open);
  const close5m = Number(last.close);
  const high5m = Number(last.high);
  const low5m = Number(last.low);

  const range5m = Math.max(0.0001, high5m - low5m);
  const body5m = Math.abs(close5m - open5m);
  const prevBody5m = Math.abs(prev.close - prev.open);
  const lowerWick = Math.max(0, Math.min(open5m, close5m) - low5m);
  const upperWick = Math.max(0, high5m - Math.max(open5m, close5m));
  const bodyToRangeRatio = body5m / range5m;
  const bodyAtrRatio = Number((body5m / atr14_5m).toFixed(2));
  const lowerWickPct = Number(((lowerWick / range5m) * 100).toFixed(1));
  const upperWickPct = Number(((upperWick / range5m) * 100).toFixed(1));
  const relevantWickPct = isBull ? lowerWickPct : upperWickPct;

  const ema9 = Number((input.ema9Series5m[input.ema9Series5m.length - 1] ?? close5m).toFixed(2));
  const ema9Prev = Number(
    (input.ema9Series5m[input.ema9Series5m.length - 2] ?? ema9).toFixed(2)
  );
  const ema21 = Number(
    (input.ema21Series5m[input.ema21Series5m.length - 1] ?? close5m).toFixed(2)
  );

  // Reference VWAP (prefer 5m VWAP when positive, fall back to 15m VWAP)
  const effectiveVwap = input.vwap5m > 0 ? input.vwap5m : input.vwap15m;
  const altVwap = input.vwap15m > 0 ? input.vwap15m : effectiveVwap;

  // Immediate 5m swing high / low across prior N candles (excluding signal candle)
  const swingWindowStart = Math.max(0, candles5m.length - 1 - cfg.swing_lookback_candles);
  const swingCandles = candles5m.slice(swingWindowStart, candles5m.length - 1);
  const priorSwingHigh =
    swingCandles.length > 0 ? Math.max(...swingCandles.map((c) => c.high)) : prev.high;
  const priorSwingLow =
    swingCandles.length > 0 ? Math.min(...swingCandles.map((c) => c.low)) : prev.low;

  // ==========================================================================
  // PILLAR A: PRICE ACTION STRUCTURE (MANDATORY)
  // ==========================================================================
  const directionalClose = isBull ? close5m > open5m : close5m < open5m;
  const isDojiCandle = bodyToRangeRatio < 0.22;

  // 1) Breakout / Breakdown setup
  const brokeSwing = isBull ? close5m > priorSwingHigh : close5m < priorSwingLow;
  const breakoutStrongBody = bodyAtrRatio >= cfg.breakout_body_atr_min && !isDojiCandle;
  const isBreakoutEntry = directionalClose && brokeSwing && breakoutStrongBody;

  // 2) Pullback Rejection setup (higher-low for CE / lower-high for PE near VWAP or key support/EMA21)
  const keyLevels = [effectiveVwap, altVwap, ema21].filter((v) => Number.isFinite(v) && v > 0);
  const proximityBand = 0.85 * atr14_5m;
  const touchedKeyZone = isBull
    ? keyLevels.some((lvl) => low5m <= lvl + proximityBand && close5m >= lvl)
    : keyLevels.some((lvl) => high5m >= lvl - proximityBand && close5m <= lvl);

  const higherLowHeld = low5m >= priorSwingLow;
  const lowerHighHeld = high5m <= priorSwingHigh;
  const wickRejectionMet = relevantWickPct >= cfg.wick_rejection_min_pct;
  const bullishEngulfing =
    isBull &&
    close5m > open5m &&
    prev.close <= prev.open &&
    close5m >= prev.open &&
    open5m <= prev.close &&
    body5m > prevBody5m &&
    !isDojiCandle;
  const bearishEngulfing =
    !isBull &&
    close5m < open5m &&
    prev.close >= prev.open &&
    close5m <= prev.open &&
    open5m >= prev.close &&
    body5m > prevBody5m &&
    !isDojiCandle;

  const isPullbackRejectionEntry = isBull
    ? directionalClose && higherLowHeld && touchedKeyZone && (wickRejectionMet || bullishEngulfing)
    : directionalClose && lowerHighHeld && touchedKeyZone && (wickRejectionMet || bearishEngulfing);

  const entrySetupType: 'BREAKOUT' | 'PULLBACK_REJECTION' | 'NONE' = isBreakoutEntry
    ? 'BREAKOUT'
    : isPullbackRejectionEntry
      ? 'PULLBACK_REJECTION'
      : 'NONE';

  // 3) Spot vs VWAP Alignment
  const vwapAligned =
    !cfg.require_vwap_alignment ||
    effectiveVwap <= 0 ||
    (isBull ? spotPrice > effectiveVwap : spotPrice < effectiveVwap);

  // 4) No Chasing / Max Extension Gate (distance from VWAP & EMA9 in ATR multiples)
  const distFromVwapAtr =
    effectiveVwap > 0 ? Math.abs(close5m - effectiveVwap) / atr14_5m : 0;
  const distFromEma9Atr = ema9 > 0 ? Math.abs(close5m - ema9) / atr14_5m : 0;
  const extensionAtr = Number(Math.max(distFromVwapAtr, distFromEma9Atr).toFixed(2));
  const notOverExtended = extensionAtr <= cfg.max_extension_atr;

  if (!directionalClose) {
    skippedReasons.push(
      `Skipped ${direction}: 5m candle closed against direction (O=${open5m.toFixed(1)}, C=${close5m.toFixed(1)})`
    );
  } else if (entrySetupType === 'NONE') {
    if (brokeSwing && !breakoutStrongBody) {
      skippedReasons.push(
        `Skipped ${direction}: Breakout body ${bodyAtrRatio.toFixed(2)}x ATR < ${cfg.breakout_body_atr_min}x required${isDojiCandle ? ' (doji/indecision)' : ''}`
      );
    } else if (isDojiCandle && !wickRejectionMet) {
      skippedReasons.push(
        `Skipped ${direction}: Indecision/doji candle (body ${(bodyToRangeRatio * 100).toFixed(0)}% of range, wick ${relevantWickPct.toFixed(0)}% < ${cfg.wick_rejection_min_pct}%)`
      );
    } else {
      skippedReasons.push(
        `Skipped ${direction}: No clean 5m swing ${isBull ? 'breakout (> ' + priorSwingHigh.toFixed(1) + ')' : 'breakdown (< ' + priorSwingLow.toFixed(1) + ')'} or VWAP/support pullback rejection (wick ${relevantWickPct.toFixed(0)}%, body ${bodyAtrRatio.toFixed(2)}x ATR)`
      );
    }
  }

  if (!vwapAligned) {
    skippedReasons.push(
      `Skipped ${direction}: Spot ${spotPrice.toFixed(1)} ${isBull ? 'below' : 'above'} VWAP ${effectiveVwap.toFixed(1)}`
    );
  }

  if (!notOverExtended) {
    skippedReasons.push(
      `Skipped ${direction}: Extended ${extensionAtr.toFixed(2)}x ATR > ${cfg.max_extension_atr.toFixed(1)}x max (wait for pullback)`
    );
  }

  const priceActionPassed =
    entrySetupType !== 'NONE' && vwapAligned && notOverExtended;

  // ==========================================================================
  // PILLAR B: VOLUME CONFIRMATION (MANDATORY)
  // ==========================================================================
  const volStats = computeVolumeRatioN(candles5m, cfg.volume_lookback_candles);
  const volumeSurgeMet = volStats.ratio >= cfg.volume_surge_multiplier;
  const pullbackContractingVol =
    entrySetupType !== 'PULLBACK_REJECTION' ||
    (volStats.prevCandlesRatioMin > 0 &&
      volStats.prevCandlesRatioMin < cfg.pullback_contraction_max_ratio &&
      volStats.expandingVsPrev);

  if (!volumeSurgeMet) {
    skippedReasons.push(
      `Skipped ${direction}: Volume ${volStats.ratio.toFixed(2)}x < ${cfg.volume_surge_multiplier.toFixed(1)}x required (${cfg.volume_lookback_candles}-bar avg)`
    );
  }
  if (entrySetupType === 'PULLBACK_REJECTION' && !pullbackContractingVol) {
    skippedReasons.push(
      `Skipped ${direction}: Pullback volume not contracting (min ${volStats.prevCandlesRatioMin.toFixed(2)}x vs <${cfg.pullback_contraction_max_ratio.toFixed(1)}x avg or trigger not expanding)`
    );
  }

  const volumePassed = volumeSurgeMet && pullbackContractingVol;

  // ==========================================================================
  // PILLAR C: MOMENTUM CONFIRMATION (MANDATORY)
  // ==========================================================================
  const adxCurrent = Number((input.adx14Current || 0).toFixed(2));
  const adxPrev = Number((input.adx14Prev || 0).toFixed(2));
  const adxThresholdMet = adxCurrent >= cfg.adx_min_threshold;
  const adxRising = !cfg.require_adx_rising || adxCurrent > adxPrev;

  if (!adxThresholdMet) {
    skippedReasons.push(
      `Skipped ${direction}: ADX(14) ${adxCurrent.toFixed(1)} < ${cfg.adx_min_threshold} required (choppy/sideways)`
    );
  } else if (!adxRising) {
    skippedReasons.push(
      `Skipped ${direction}: ADX(14) ${adxCurrent.toFixed(1)} not rising vs prev ${adxPrev.toFixed(1)}`
    );
  }

  const rsi = Number((input.rsi14_5m || 0).toFixed(1));
  let rsiPassed = false;
  if (isBull) {
    if (rsi > cfg.rsi_ce_max) {
      skippedReasons.push(
        `Skipped CE: RSI ${rsi.toFixed(1)} overbought (> ${cfg.rsi_ce_max})`
      );
    } else if (rsi < cfg.rsi_ce_min) {
      skippedReasons.push(
        `Skipped CE: RSI ${rsi.toFixed(1)} < ${cfg.rsi_ce_min} bullish momentum zone`
      );
    } else {
      rsiPassed = true;
    }
  } else {
    if (rsi < cfg.rsi_pe_min) {
      skippedReasons.push(
        `Skipped PE: RSI ${rsi.toFixed(1)} oversold (< ${cfg.rsi_pe_min})`
      );
    } else if (rsi > cfg.rsi_pe_max) {
      skippedReasons.push(
        `Skipped PE: RSI ${rsi.toFixed(1)} > ${cfg.rsi_pe_max} bearish momentum zone`
      );
    } else {
      rsiPassed = true;
    }
  }

  const ema9SlopeOk = isBull ? ema9 > ema9Prev : ema9 < ema9Prev;
  const priceSideOfEmasOk = isBull
    ? close5m > ema9 && close5m > ema21
    : close5m < ema9 && close5m < ema21;
  const emaAligned =
    !cfg.require_ema9_ema21_alignment || (priceSideOfEmasOk && ema9SlopeOk);

  if (!emaAligned) {
    const slopeText = ema9SlopeOk ? 'slope OK' : `EMA9 slope ${isBull ? 'not rising' : 'not falling'}`;
    const sideText = priceSideOfEmasOk
      ? 'price side OK'
      : `Close ${close5m.toFixed(1)} vs EMA9 ${ema9.toFixed(1)} / EMA21 ${ema21.toFixed(1)}`;
    skippedReasons.push(
      `Skipped ${direction}: EMA 9/21 alignment failed (${sideText}, ${slopeText})`
    );
  }

  const momentumPassed = adxThresholdMet && adxRising && rsiPassed && emaAligned;
  const passed = priceActionPassed && volumePassed && momentumPassed;

  const summary = passed
    ? `${direction} ${entrySetupType === 'BREAKOUT' ? 'Breakout' : 'Pullback Rejection'} confirmed · Body ${bodyAtrRatio}x ATR · Ext ${extensionAtr}x ATR · Vol ${volStats.ratio}x (${cfg.volume_lookback_candles}-avg) · ADX ${adxCurrent}↑ · RSI ${rsi}`
    : skippedReasons[0] || `Skipped ${direction}: Confluence check incomplete`;

  return {
    applied: true,
    passed,
    direction,
    entrySetupType,
    priceActionPassed,
    volumePassed,
    momentumPassed,
    bodyAtrRatio,
    wickRejectionPct: relevantWickPct,
    extensionAtr,
    volumeRatio20: volStats.ratio,
    avg20Volume: volStats.avgVolume,
    pullbackContractingVol,
    adx14: adxCurrent,
    adx14Prev: adxPrev,
    adxRising,
    rsi14: rsi,
    ema9,
    ema9Prev,
    ema21,
    emaAligned,
    vwapAligned,
    summary,
    skippedReasons,
  };
}
