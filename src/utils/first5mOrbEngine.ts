export type OrbDirection = 'CE' | 'PE';
export type OrbCandleColor = 'GREEN' | 'RED' | 'DOJI';
export type OrbStrategyStatus = 'ACTIVE' | 'PAUSED' | 'SL HIT';
export type OrbTrailStatus =
  | 'INITIAL SL'
  | 'BREAKEVEN LOCKED'
  | 'TRAILING'
  | 'EXITED';
export type OrbTrailMode = 'STEP_0_5R' | 'PREV_5M_CANDLE';
export type OrbExitReason = 'Active TSL' | 'Breakeven SL' | 'Initial SL' | 'EOD';

export interface OrbInstrumentSpec {
  symbol: string;
  label: string;
  lotSize: number;
  strikeStep: number;
  breakoutBufferPts: number;
  maxCandleRangePct: number;
  minCandleRangePts: number;
  defaultOptionRiskPct: number;
  expiryDay: string;
}

export const ORB_INSTRUMENTS: Record<string, OrbInstrumentSpec> = {
  NIFTY: {
    symbol: 'NIFTY',
    label: 'NIFTY 50',
    lotSize: 75,
    strikeStep: 50,
    breakoutBufferPts: 3,
    maxCandleRangePct: 0.55,
    minCandleRangePts: 15,
    defaultOptionRiskPct: 20,
    expiryDay: 'Thursday',
  },
  BANKNIFTY: {
    symbol: 'BANKNIFTY',
    label: 'BANK NIFTY',
    lotSize: 30,
    strikeStep: 100,
    breakoutBufferPts: 8,
    maxCandleRangePct: 0.65,
    minCandleRangePts: 40,
    defaultOptionRiskPct: 20,
    expiryDay: 'Wednesday',
  },
  FINNIFTY: {
    symbol: 'FINNIFTY',
    label: 'FIN NIFTY',
    lotSize: 65,
    strikeStep: 50,
    breakoutBufferPts: 3,
    maxCandleRangePct: 0.55,
    minCandleRangePts: 15,
    defaultOptionRiskPct: 20,
    expiryDay: 'Tuesday',
  },
  RELIANCE: {
    symbol: 'RELIANCE',
    label: 'RELIANCE (F&O)',
    lotSize: 250,
    strikeStep: 20,
    breakoutBufferPts: 0.5,
    maxCandleRangePct: 1.5,
    minCandleRangePts: 2,
    defaultOptionRiskPct: 18,
    expiryDay: 'Monthly',
  },
};

export interface OrbConfig {
  capitalAllocated: number;
  dailyMaxLoss: number;
  maxTradesPerDay: number;
  maxConsecutiveLosses: number;
  coolOffMinutes: number;
  riskCapPctOnPremium: number;
  breakevenTriggerR: number;
  stepSizeR: number;
  dojiBodyRatioMin: number;
  maxGapPct: number;
  lastEntryTimeIst: string;
  eodSquareOffIst: string;
  slippageBufferPts: number;
  trailMode: OrbTrailMode;
  isExpiryDay: boolean;
}

export const DEFAULT_ORB_CONFIG: OrbConfig = {
  capitalAllocated: 100_000,
  dailyMaxLoss: 4_000,
  maxTradesPerDay: 2,
  maxConsecutiveLosses: 2,
  coolOffMinutes: 20,
  riskCapPctOnPremium: 20,
  breakevenTriggerR: 1.0,
  stepSizeR: 0.5,
  dojiBodyRatioMin: 0.2,
  maxGapPct: 1.2,
  lastEntryTimeIst: '10:30',
  eodSquareOffIst: '15:15',
  slippageBufferPts: 1.0,
  trailMode: 'STEP_0_5R',
  isExpiryDay: false,
};

export interface OrbCandle {
  timeIst: string;
  open: number;
  high: number;
  low: number;
  close: number;
  optionHigh?: number;
  optionLow?: number;
  optionClose?: number;
}

export interface OrbValidationResult {
  color: OrbCandleColor;
  direction: OrbDirection | null;
  rangePts: number;
  rangePct: number;
  bodyRatio: number;
  triggerPrice: number | null;
  invalidationPrice: number | null;
  valid: boolean;
  skipReason: string | null;
}

export interface OrbTslState {
  direction: OrbDirection;
  entryPrice: number;
  initialSl: number;
  riskUnitR: number;
  currentSl: number;
  peakFavorablePrice: number;
  breakevenActivated: boolean;
  stepsCompleted: number;
  currentR: number;
  status: OrbTrailStatus;
}

export interface OrbTradeRecord {
  id: string;
  date: string;
  time: string;
  exitTime: string;
  symbol: string;
  strikeLabel: string;
  setup: OrbDirection;
  lots: number;
  qty: number;
  entry: number;
  exit: number;
  initialSl: number;
  finalTsl: number;
  exitReason: OrbExitReason;
  grossPnl: number;
  charges: number;
  netPnl: number;
  rMultiple: number;
  cumulativePnl: number;
}

export function roundToTick(value: number, tick = 0.05): number {
  return Math.round(value / tick) * tick;
}

/**
 * Estimates round-trip Indian F&O option buying brokerage + statutory taxes.
 */
export function estimateOptionCharges(entryPrice: number, exitPrice: number, qty: number): number {
  const buyTurnover = Math.max(0, entryPrice * qty);
  const sellTurnover = Math.max(0, exitPrice * qty);
  const totalTurnover = buyTurnover + sellTurnover;

  const brokerage = 40; // ₹20 buy + ₹20 sell
  const stt = sellTurnover * 0.001; // 0.1% on sell side (options)
  const exchangeTxn = totalTurnover * 0.00035; // ~0.035% NSE options premium
  const sebi = totalTurnover * 0.000001; // ₹10 per crore
  const stampDuty = buyTurnover * 0.00003; // 0.003% on buy side
  const gst = (brokerage + exchangeTxn + sebi) * 0.18;

  return Number((brokerage + stt + exchangeTxn + sebi + stampDuty + gst).toFixed(2));
}

export function selectOptionStrike(
  spotPrice: number,
  direction: OrbDirection,
  spec: OrbInstrumentSpec,
  isExpiryDay: boolean
): { strike: number; moneyness: string; label: string } {
  const atm = Math.round(spotPrice / spec.strikeStep) * spec.strikeStep;
  const strike = isExpiryDay
    ? direction === 'CE'
      ? atm - spec.strikeStep
      : atm + spec.strikeStep
    : atm;
  const moneyness = isExpiryDay ? 'ITM-1' : 'ATM';
  return {
    strike,
    moneyness,
    label: `${spec.symbol} ${strike} ${direction} (${moneyness})`,
  };
}

/**
 * Validates the 9:15–9:20 AM IST first 5-minute candle against core and filter rules.
 */
export function evaluateFirst5mCandle(
  candle: OrbCandle,
  prevClose: number,
  spec: OrbInstrumentSpec,
  config: OrbConfig
): OrbValidationResult {
  const rangePts = Math.max(0, candle.high - candle.low);
  const rangePct = candle.open > 0 ? (rangePts / candle.open) * 100 : 0;
  const body = Math.abs(candle.close - candle.open);
  const bodyRatio = rangePts > 0 ? body / rangePts : 0;
  const gapPct = prevClose > 0 ? (Math.abs(candle.open - prevClose) / prevClose) * 100 : 0;

  let color: OrbCandleColor = 'DOJI';
  if (candle.close > candle.open) color = 'GREEN';
  else if (candle.close < candle.open) color = 'RED';

  if (rangePts === 0 || color === 'DOJI' || bodyRatio < config.dojiBodyRatioMin) {
    return {
      color: 'DOJI',
      direction: null,
      rangePts: Number(rangePts.toFixed(2)),
      rangePct: Number(rangePct.toFixed(2)),
      bodyRatio: Number(bodyRatio.toFixed(2)),
      triggerPrice: null,
      invalidationPrice: null,
      valid: false,
      skipReason: `Doji / Indecision candle (body ${(bodyRatio * 100).toFixed(0)}% < ${(config.dojiBodyRatioMin * 100).toFixed(0)}% min).`,
    };
  }

  if (gapPct > config.maxGapPct) {
    return {
      color,
      direction: color === 'GREEN' ? 'CE' : 'PE',
      rangePts: Number(rangePts.toFixed(2)),
      rangePct: Number(rangePct.toFixed(2)),
      bodyRatio: Number(bodyRatio.toFixed(2)),
      triggerPrice: null,
      invalidationPrice: null,
      valid: false,
      skipReason: `Abnormal open gap (${gapPct.toFixed(2)}% > ${config.maxGapPct.toFixed(2)}% limit). Wait for stabilization.`,
    };
  }

  if (rangePct > spec.maxCandleRangePct) {
    return {
      color,
      direction: color === 'GREEN' ? 'CE' : 'PE',
      rangePts: Number(rangePts.toFixed(2)),
      rangePct: Number(rangePct.toFixed(2)),
      bodyRatio: Number(bodyRatio.toFixed(2)),
      triggerPrice: null,
      invalidationPrice: null,
      valid: false,
      skipReason: `Wide 9:15 candle (${rangePct.toFixed(2)}% > ${spec.maxCandleRangePct.toFixed(2)}% cap). Poor R:R.`,
    };
  }

  if (rangePts < spec.minCandleRangePts) {
    return {
      color,
      direction: color === 'GREEN' ? 'CE' : 'PE',
      rangePts: Number(rangePts.toFixed(2)),
      rangePct: Number(rangePct.toFixed(2)),
      bodyRatio: Number(bodyRatio.toFixed(2)),
      triggerPrice: null,
      invalidationPrice: null,
      valid: false,
      skipReason: `Compressed candle (${rangePts.toFixed(1)} pts < ${spec.minCandleRangePts} pts min). Chop risk.`,
    };
  }

  const isBull = color === 'GREEN';
  return {
    color,
    direction: isBull ? 'CE' : 'PE',
    rangePts: Number(rangePts.toFixed(2)),
    rangePct: Number(rangePct.toFixed(2)),
    bodyRatio: Number(bodyRatio.toFixed(2)),
    triggerPrice: Number(
      (isBull ? candle.high + spec.breakoutBufferPts : candle.low - spec.breakoutBufferPts).toFixed(2)
    ),
    invalidationPrice: Number((isBull ? candle.low : candle.high).toFixed(2)),
    valid: true,
    skipReason: null,
  };
}

/**
 * SHARED ACTIVE TRAILING STOP-LOSS FUNCTION
 * Used identically for BOTH Long CE and Long PE option trades.
 * Because both CE and PE are LONG options (buyer pays premium),
 * price moving in favor ALWAYS increases option premium — so SL strictly ratchets UP.
 */
export function updateActiveTrailingSL(
  state: OrbTslState,
  currentPrice: number,
  options: {
    breakevenTriggerR: number;
    stepSizeR: number;
    costBufferPts: number;
    trailMode: OrbTrailMode;
    prevCandleSwingSl?: number;
  }
): { nextState: OrbTslState; hitExit: boolean; exitReason: OrbExitReason | null } {
  const { breakevenTriggerR, stepSizeR, costBufferPts, trailMode, prevCandleSwingSl } = options;
  const riskR = Math.max(0.05, state.riskUnitR);

  // 1. Check stop hit first at the currently active (already locked) SL
  if (currentPrice <= state.currentSl) {
    const exitReason: OrbExitReason =
      state.currentSl >= state.entryPrice + costBufferPts
        ? state.stepsCompleted > 0
          ? 'Active TSL'
          : 'Breakeven SL'
        : 'Initial SL';
    return {
      nextState: {
        ...state,
        currentR: Number(((currentPrice - state.entryPrice) / riskR).toFixed(2)),
        status: 'EXITED',
      },
      hitExit: true,
      exitReason,
    };
  }

  // 2. Track peak favorable price and current R-multiple
  const peakFavorablePrice = Math.max(state.peakFavorablePrice, currentPrice);
  const peakR = (peakFavorablePrice - state.entryPrice) / riskR;
  const currentR = (currentPrice - state.entryPrice) / riskR;

  let candidateSl = state.currentSl;
  let breakevenActivated = state.breakevenActivated;
  let stepsCompleted = state.stepsCompleted;

  // 3. Activation Trigger: Move SL to Cost / Breakeven once >= +1.0R
  if (peakR >= breakevenTriggerR) {
    const beLevel = roundToTick(state.entryPrice + costBufferPts);
    if (beLevel > candidateSl) {
      candidateSl = beLevel;
    }
    breakevenActivated = true;

    // 4. Active Step-Trailing Logic: every +0.5R beyond 1R tightens SL by +0.5R
    const extraR = peakR - breakevenTriggerR;
    const completedSteps = Math.max(0, Math.floor(extraR / stepSizeR));
    if (completedSteps > 0) {
      const stepSl = roundToTick(
        state.entryPrice + costBufferPts + completedSteps * stepSizeR * riskR
      );
      if (stepSl > candidateSl) {
        candidateSl = stepSl;
      }
      stepsCompleted = Math.max(stepsCompleted, completedSteps);
    }

    // Optional swing-candle trailing (prev 5-min option candle low)
    if (trailMode === 'PREV_5M_CANDLE' && typeof prevCandleSwingSl === 'number' && prevCandleSwingSl > 0) {
      const swingSl = roundToTick(prevCandleSwingSl);
      if (swingSl > candidateSl) {
        candidateSl = swingSl;
      }
    }
  }

  // 5. Strict ONE-WAY Rule: Trailing SL can NEVER widen back
  const finalSl = Math.max(state.currentSl, candidateSl);

  const status: OrbTrailStatus =
    stepsCompleted > 0 || finalSl > state.entryPrice + costBufferPts
      ? 'TRAILING'
      : breakevenActivated
      ? 'BREAKEVEN LOCKED'
      : 'INITIAL SL';

  return {
    nextState: {
      ...state,
      peakFavorablePrice: Number(peakFavorablePrice.toFixed(2)),
      currentSl: Number(finalSl.toFixed(2)),
      breakevenActivated,
      stepsCompleted,
      currentR: Number(currentR.toFixed(2)),
      status,
    },
    hitExit: false,
    exitReason: null,
  };
}

export interface OrbScenarioPreset {
  id: string;
  name: string;
  symbol: string;
  date: string;
  description: string;
  prevClose: number;
  firstCandle: OrbCandle;
  entryTime: string;
  optionEntryLtp: number;
  lots: number;
  estimatedDelta: number;
  subsequentOptionPrices: Array<{ time: string; price: number }>;
  isExpiryDay?: boolean;
}

export const ORB_SCENARIO_PRESETS: OrbScenarioPreset[] = [
  {
    id: 'ce-trend-win',
    name: 'NIFTY CE Trend Breakout (+2.0R Trail)',
    symbol: 'NIFTY',
    date: '2026-12-21',
    description: 'Clean GREEN 9:15 candle breaks high at 09:24 IST, hits +1R breakeven lock, steps to +2.0R TSL.',
    prevClose: 24180,
    firstCandle: { timeIst: '09:15', open: 24190, high: 24242, low: 24184, close: 24236 },
    entryTime: '09:24',
    optionEntryLtp: 145,
    lots: 2,
    estimatedDelta: 0.5,
    subsequentOptionPrices: [
      { time: '09:30', price: 158 },
      { time: '09:35', price: 174 }, // +1.0R -> Breakeven locked
      { time: '09:45', price: 192 }, // +1.6R -> Step 1
      { time: '10:00', price: 215 }, // +2.4R -> Step 2
      { time: '10:15', price: 230 }, // +2.9R -> Step 3
      { time: '10:30', price: 204 }, // Pullback touches TSL
    ],
  },
  {
    id: 'pe-trend-win',
    name: 'BANKNIFTY PE Breakdown (+1.5R Trail)',
    symbol: 'BANKNIFTY',
    date: '2026-12-18',
    description: 'Clean RED 9:15 candle breaks low at 09:26 IST, locks breakeven at +1R, trails cleanly.',
    prevClose: 52340,
    firstCandle: { timeIst: '09:15', open: 52310, high: 52348, low: 52212, close: 52226 },
    entryTime: '09:26',
    optionEntryLtp: 320,
    lots: 1,
    estimatedDelta: 0.5,
    subsequentOptionPrices: [
      { time: '09:35', price: 365 },
      { time: '09:45', price: 392 }, // +1.1R -> BE locked
      { time: '09:55', price: 425 }, // +1.6R -> Step 1
      { time: '10:10', price: 465 }, // +2.2R -> Step 2
      { time: '10:25', price: 416 }, // Pullback hits TSL
    ],
  },
  {
    id: 'be-scratch',
    name: 'FINNIFTY CE Breakeven Scratch (0R)',
    symbol: 'FINNIFTY',
    date: '2026-12-17',
    description: 'Hits +1.0R so SL locks at Entry + Cost buffer, then reverses to scratch with zero capital loss.',
    prevClose: 23490,
    firstCandle: { timeIst: '09:15', open: 23500, high: 23548, low: 23494, close: 23540 },
    entryTime: '09:28',
    optionEntryLtp: 110,
    lots: 2,
    estimatedDelta: 0.5,
    subsequentOptionPrices: [
      { time: '09:35', price: 124 },
      { time: '09:45', price: 134 }, // +1.09R -> BE locked
      { time: '09:55', price: 121 },
      { time: '10:05', price: 110 }, // Stops at BE + buffer
    ],
  },
  {
    id: 'initial-sl',
    name: 'NIFTY PE Initial SL Hit (-1.0R)',
    symbol: 'NIFTY',
    date: '2026-12-16',
    description: 'False breakdown below 9:20 low fails immediately and exits at fixed option cap Initial SL.',
    prevClose: 24310,
    firstCandle: { timeIst: '09:15', open: 24305, high: 24355, low: 24298, close: 24300 },
    entryTime: '09:23',
    optionEntryLtp: 130,
    lots: 1,
    estimatedDelta: 0.5,
    subsequentOptionPrices: [
      { time: '09:30', price: 122 },
      { time: '09:35', price: 114 },
      { time: '09:40', price: 102 }, // Hits Initial SL (-20%)
    ],
  },
];

export function runOrbScenario(
  preset: OrbScenarioPreset,
  config: OrbConfig
): {
  validation: OrbValidationResult;
  trade: OrbTradeRecord | null;
  steps: Array<{ time: string; price: number; sl: number; currentR: number; status: OrbTrailStatus }>;
} {
  const spec = ORB_INSTRUMENTS[preset.symbol] || ORB_INSTRUMENTS.NIFTY;
  const validation = evaluateFirst5mCandle(preset.firstCandle, preset.prevClose, spec, config);
  if (!validation.valid || !validation.direction) {
    return { validation, trade: null, steps: [] };
  }

  const strike = selectOptionStrike(
    preset.firstCandle.close,
    validation.direction,
    spec,
    preset.isExpiryDay ?? config.isExpiryDay
  );

  // Tighter of opposite-end candle SL (scaled by delta) vs fixed % cap on option premium
  const candleRiskPts = validation.rangePts * preset.estimatedDelta;
  const premiumCapPts = (preset.optionEntryLtp * config.riskCapPctOnPremium) / 100;
  const riskUnitR = Number(Math.max(1, Math.min(candleRiskPts, premiumCapPts)).toFixed(2));
  const initialSl = Number(roundToTick(preset.optionEntryLtp - riskUnitR).toFixed(2));

  let state: OrbTslState = {
    direction: validation.direction,
    entryPrice: preset.optionEntryLtp,
    initialSl,
    riskUnitR,
    currentSl: initialSl,
    peakFavorablePrice: preset.optionEntryLtp,
    breakevenActivated: false,
    stepsCompleted: 0,
    currentR: 0,
    status: 'INITIAL SL',
  };

  const steps: Array<{
    time: string;
    price: number;
    sl: number;
    currentR: number;
    status: OrbTrailStatus;
  }> = [{ time: preset.entryTime, price: preset.optionEntryLtp, sl: initialSl, currentR: 0, status: 'INITIAL SL' }];

  let exitPrice = preset.optionEntryLtp;
  let exitTime = config.eodSquareOffIst;
  let exitReason: OrbExitReason = 'EOD';

  for (const tick of preset.subsequentOptionPrices) {
    const res = updateActiveTrailingSL(state, tick.price, {
      breakevenTriggerR: config.breakevenTriggerR,
      stepSizeR: config.stepSizeR,
      costBufferPts: config.slippageBufferPts,
      trailMode: config.trailMode,
    });
    if (res.hitExit && res.exitReason) {
      exitPrice = state.currentSl;
      exitTime = tick.time;
      exitReason = res.exitReason;
      state = res.nextState;
      steps.push({
        time: tick.time,
        price: exitPrice,
        sl: state.currentSl,
        currentR: Number(((exitPrice - preset.optionEntryLtp) / riskUnitR).toFixed(2)),
        status: 'EXITED',
      });
      break;
    }
    state = res.nextState;
    steps.push({
      time: tick.time,
      price: tick.price,
      sl: state.currentSl,
      currentR: state.currentR,
      status: state.status,
    });
    exitPrice = tick.price;
    exitTime = tick.time;
  }

  const qty = preset.lots * spec.lotSize;
  const grossPnl = Number(((exitPrice - preset.optionEntryLtp) * qty).toFixed(2));
  const charges = estimateOptionCharges(preset.optionEntryLtp, exitPrice, qty);
  const netPnl = Number((grossPnl - charges).toFixed(2));
  const rMultiple = Number(((exitPrice - preset.optionEntryLtp) / riskUnitR).toFixed(2));

  return {
    validation,
    steps,
    trade: {
      id: `${preset.id}-${Date.now()}`,
      date: preset.date,
      time: preset.entryTime,
      exitTime,
      symbol: preset.symbol,
      strikeLabel: strike.label,
      setup: validation.direction,
      lots: preset.lots,
      qty,
      entry: preset.optionEntryLtp,
      exit: exitPrice,
      initialSl,
      finalTsl: state.currentSl,
      exitReason,
      grossPnl,
      charges,
      netPnl,
      rMultiple,
      cumulativePnl: netPnl,
    },
  };
}

export const PINE_SCRIPT_V5_PSEUDOCODE = `//@version=5
strategy("Profit Bull - 9:15–9:20 First 5m Breakout + Common Active TSL",
     overlay=true, initial_capital=100000, process_orders_on_close=false)

// === INPUTS ===
bufferPts      = input.float(3.0,   "Breakout Buffer (pts)")
dojiMinRatio   = input.float(0.20,  "Min Body/Range Ratio (Doji Filter)")
maxRangePct    = input.float(0.55,  "Max 9:15 Candle Range (%)")
maxGapPct      = input.float(1.20,  "Max Opening Gap (%)")
riskCapPct     = input.float(20.0,  "Option SL Cap (%) - Whichever Tighter")
beTriggerR     = input.float(1.0,   "Breakeven Activation (R)")
stepSizeR      = input.float(0.5,   "Step-Trail Increment (R)")
costBufferPts  = input.float(1.5,   "Brokerage & Slippage Buffer (pts)")
maxTradesDay   = input.int(2,       "Max Trades Per Day")
lastEntryHHMM  = input.int(1030,    "Last Entry Time (IST)")
eodExitHHMM    = input.int(1515,    "EOD Square-Off Time (IST)")
trailPrev5m    = input.bool(false,  "Also Trail Using Previous 5m Candle Swing")

// === SESSION & FIRST 5-MIN CANDLE (09:15–09:20 IST) ===
inFirst5m = (hour(time, "Asia/Kolkata") == 9 and minute(time, "Asia/Kolkata") == 15)
hhmm      = hour(time, "Asia/Kolkata") * 100 + minute(time, "Asia/Kolkata")
isNewDay  = ta.change(time("D")) != 0

var float orbHigh     = na
var float orbLow      = na
var float orbOpen     = na
var float orbClose    = na
var int   orbDir      = 0    // +1 = CE (GREEN), -1 = PE (RED), 0 = INVALID/DOJI
var bool  orbValid    = false
var bool  oppositeHit = false
var int   tradesToday = 0

// Shared TSL state
var float entryPx     = na
var float initialSL   = na
var float activeTSL   = na
var float riskR       = na
var float peakPx      = na
var bool  beLocked    = false
var int   tradeDir    = 0

if isNewDay
    orbHigh := na, orbLow := na, orbOpen := na, orbClose := na
    orbDir := 0, orbValid := false, oppositeHit := false, tradesToday := 0
    entryPx := na, initialSL := na, activeTSL := na, riskR := na
    peakPx := na, beLocked := false, tradeDir := 0

if inFirst5m and barstate.isconfirmed
    orbOpen  := open
    orbHigh  := high
    orbLow   := low
    orbClose := close
    rng       = orbHigh - orbLow
    bodyRatio = rng > 0 ? math.abs(orbClose - orbOpen) / rng : 0
    rngPct    = orbOpen > 0 ? (rng / orbOpen) * 100 : 0
    gapPct    = close[1] > 0 ? (math.abs(orbOpen - close[1]) / close[1]) * 100 : 0

    isDoji = (orbClose == orbOpen) or (bodyRatio < dojiMinRatio)
    if not isDoji and rngPct <= maxRangePct and gapPct <= maxGapPct
        orbDir   := orbClose > orbOpen ? 1 : -1
        orbValid := true

// === SHARED ACTIVE TRAILING STOP-LOSS FUNCTION (CE & PE) ===
f_updateActiveTSL(int dir, float price, float prevLow, float prevHigh,
                  float _entry, float _riskR, float _curSL, float _peak, bool _be) =>
    float newPeak  = dir == 1 ? math.max(_peak, price) : math.min(_peak, price)
    float favMove  = dir == 1 ? (newPeak - _entry) : (_entry - newPeak)
    float peakR    = _riskR > 0 ? favMove / _riskR : 0.0
    float candSL   = _curSL
    bool  newBE    = _be

    // 1. Activate Breakeven at +1.0R (+ cost buffer)
    if peakR >= beTriggerR
        float beLevel = dir == 1 ? (_entry + costBufferPts) : (_entry - costBufferPts)
        candSL := dir == 1 ? math.max(candSL, beLevel) : math.min(candSL, beLevel)
        newBE  := true

        // 2. Step-Trail every additional +0.5R
        int steps = math.max(0, math.floor((peakR - beTriggerR) / stepSizeR))
        if steps > 0
            float stepSL = dir == 1
                 ? (_entry + costBufferPts + steps * stepSizeR * _riskR)
                 : (_entry - costBufferPts - steps * stepSizeR * _riskR)
            candSL := dir == 1 ? math.max(candSL, stepSL) : math.min(candSL, stepSL)

        // 3. Optional previous 5m candle swing trailing
        if trailPrev5m
            candSL := dir == 1 ? math.max(candSL, prevLow) : math.min(candSL, prevHigh)

    // 4. Strict ONE-WAY ratchet (never widen SL)
    float lockedSL = dir == 1 ? math.max(_curSL, candSL) : math.min(_curSL, candSL)
    [lockedSL, newPeak, newBE]

// === ENTRY EXECUTION (CE / PE) ===
canEnter = orbValid and not oppositeHit and tradesToday < maxTradesDay
     and hhmm >= 920 and hhmm <= lastEntryHHMM and strategy.position_size == 0

// Edge Case: Cancel setup if opposite side breaks FIRST
if orbValid and strategy.position_size == 0
    if (orbDir == 1 and low <= orbLow) or (orbDir == -1 and high >= orbHigh)
        oppositeHit := true

if canEnter
    if orbDir == 1 and high >= (orbHigh + bufferPts)
        // Bullish Setup -> Long Call (Buy CE via broker bridge)
        entryPx     := orbHigh + bufferPts
        candleRisk   = orbHigh + bufferPts - orbLow
        capRisk      = entryPx * (riskCapPct / 100.0)
        riskR       := math.min(candleRisk, capRisk)
        initialSL   := entryPx - riskR
        activeTSL   := initialSL
        peakPx      := entryPx
        beLocked    := false
        tradeDir    := 1
        tradesToday += 1
        strategy.entry("LONG_CE", strategy.long)

    else if orbDir == -1 and low <= (orbLow - bufferPts)
        // Bearish Setup -> Long Put (Buy PE via broker bridge)
        entryPx     := orbLow - bufferPts
        candleRisk   = orbHigh - (orbLow - bufferPts)
        capRisk      = entryPx * (riskCapPct / 100.0)
        riskR       := math.min(candleRisk, capRisk)
        initialSL   := entryPx + riskR
        activeTSL   := initialSL
        peakPx      := entryPx
        beLocked    := false
        tradeDir    := -1
        tradesToday += 1
        strategy.entry("LONG_PE", strategy.short)

// === MANAGE OPEN POSITION WITH SHARED ACTIVE TSL ===
if strategy.position_size != 0 and tradeDir != 0
    float favorablePrice = tradeDir == 1 ? high : low
    [uSL, uPeak, uBE] = f_updateActiveTSL(
         tradeDir, favorablePrice, low[1], high[1],
         entryPx, riskR, activeTSL, peakPx, beLocked)
    activeTSL := uSL
    peakPx    := uPeak
    beLocked  := uBE

    // Immediate exit on TSL touch or EOD 15:15 IST
    if tradeDir == 1
        strategy.exit("EXIT_CE_TSL", "LONG_CE", stop=activeTSL)
    else
        strategy.exit("EXIT_PE_TSL", "LONG_PE", stop=activeTSL)

    if hhmm >= eodExitHHMM
        strategy.close_all(comment="EOD Square-Off 15:15 IST")`;

export const PYTHON_PSEUDOCODE = `from dataclasses import dataclass
from typing import Optional, Literal

Direction = Literal["CE", "PE"]

@dataclass
class TradeState:
    direction: Direction         # "CE" or "PE" (both are LONG option positions)
    entry_price: float           # Option premium entry price
    initial_sl: float            # Tighter of ORB opposite end (delta-adj) or % cap
    risk_unit_r: float           # 1R = entry_price - initial_sl
    active_tsl: float            # Strictly ratchets UP only (never widens)
    peak_price: float            # Highest option premium reached since entry
    be_locked: bool = False
    steps_completed: int = 0

def update_active_trailing_sl(
    state: TradeState,
    current_ltp: float,
    be_trigger_r: float = 1.0,
    step_size_r: float = 0.5,
    cost_buffer_pts: float = 1.0,
    prev_5m_option_low: Optional[float] = None,
) -> tuple[TradeState, bool, Optional[str]]:
    """
    SHARED Active Trailing Stop-Loss engine called by BOTH CE and PE trades.
    Since CE & PE are long option purchases, favorable movement = premium UP.
    """
    # 1. Check stop-out against currently locked TSL FIRST
    if current_ltp <= state.active_tsl:
        if state.steps_completed > 0:
            reason = "Active TSL"
        elif state.be_locked:
            reason = "Breakeven SL"
        else:
            reason = "Initial SL"
        return state, True, reason

    # 2. Track high watermark & R-multiple
    state.peak_price = max(state.peak_price, current_ltp)
    peak_r = (state.peak_price - state.entry_price) / max(state.risk_unit_r, 0.05)

    candidate_sl = state.active_tsl

    # 3. Activation Trigger: Move SL to Cost / Breakeven at +1.0R
    if peak_r >= be_trigger_r:
        be_level = state.entry_price + cost_buffer_pts
        candidate_sl = max(candidate_sl, be_level)
        state.be_locked = True

        # 4. Step-Trail: For every extra +0.5R, trail SL forward by +0.5R
        extra_steps = max(0, int((peak_r - be_trigger_r) // step_size_r))
        if extra_steps > 0:
            step_sl = state.entry_price + cost_buffer_pts + (extra_steps * step_size_r * state.risk_unit_r)
            candidate_sl = max(candidate_sl, step_sl)
            state.steps_completed = max(state.steps_completed, extra_steps)

        # Optional: Trail below previous 5-min candle low
        if prev_5m_option_low is not None:
            candidate_sl = max(candidate_sl, prev_5m_option_low)

    # 5. ONE-WAY RULE: Strictly tighten (never widen back)
    state.active_tsl = round(max(state.active_tsl, candidate_sl), 2)
    return state, False, None

def run_orb_session(first_5m, ticks, prev_close, config):
    # --- Validate 09:15–09:20 candle ---
    rng = first_5m["high"] - first_5m["low"]
    body_ratio = abs(first_5m["close"] - first_5m["open"]) / rng if rng > 0 else 0
    if first_5m["close"] == first_5m["open"] or body_ratio < config["doji_min_ratio"]:
        return {"status": "SKIPPED", "reason": "DOJI_CANDLE"}

    setup: Direction = "CE" if first_5m["close"] > first_5m["open"] else "PE"
    trigger = first_5m["high"] + config["buffer"] if setup == "CE" else first_5m["low"] - config["buffer"]
    invalidation = first_5m["low"] if setup == "CE" else first_5m["high"]

    trade: Optional[TradeState] = None
    for tick in ticks:
        # Mandatory EOD exit
        if tick["time"] >= "15:15" and trade:
            return {"status": "EXITED", "reason": "EOD", "exit": tick["opt_ltp"], "setup": setup}

        # Waiting for entry
        if trade is None:
            if tick["time"] > "10:30":
                return {"status": "SKIPPED", "reason": "LATE_BREAKOUT"}
            if (setup == "CE" and tick["spot"] <= invalidation) or (setup == "PE" and tick["spot"] >= invalidation):
                return {"status": "SKIPPED", "reason": "OPPOSITE_SIDE_BROKEN_FIRST"}
            triggered = (setup == "CE" and tick["spot"] >= trigger) or (setup == "PE" and tick["spot"] <= trigger)
            if triggered:
                entry = tick["opt_ltp"]
                candle_risk = rng * tick["delta"]
                cap_risk = entry * (config["risk_cap_pct"] / 100.0)
                risk_r = min(candle_risk, cap_risk)
                trade = TradeState(
                    direction=setup,
                    entry_price=entry,
                    initial_sl=round(entry - risk_r, 2),
                    risk_unit_r=risk_r,
                    active_tsl=round(entry - risk_r, 2),
                    peak_price=entry,
                )
        else:
            # Shared Active TSL handles BOTH CE & PE identically
            trade, exited, reason = update_active_trailing_sl(
                trade, tick["opt_ltp"],
                be_trigger_r=1.0,
                step_size_r=0.5,
                cost_buffer_pts=config["cost_buffer"],
                prev_5m_option_low=tick.get("prev_5m_opt_low"),
            )
            if exited:
                return {"status": "EXITED", "reason": reason, "exit": trade.active_tsl, "setup": setup}
`;
