import assert from 'node:assert/strict';
import {
  isBfoSensexSymbol,
  roundToBfoTick,
  computeSensexProtectiveLimitPrice,
  classifySmartApiRejectionTag,
  simulateSensexBfoDryRunOrder,
} from '../server/angelBrokerService';
import {
  evaluateSensexSessionWindow,
  computeSensexScalpingIndicators,
  evaluateSensexMonotonicTrailingSl,
} from '../server/sensexOptionsEngine';

// 1. BFO symbol detection (must include SENSEX options and exclude SENSEX50 / NIFTY)
assert.equal(isBfoSensexSymbol('SENSEX2642480200CE'), true, 'SENSEX option must route to BFO');
assert.equal(isBfoSensexSymbol('SENSEX26APR80200PE'), true, 'Monthly SENSEX option must route to BFO');
assert.equal(isBfoSensexSymbol('SENSEX5026APR25200CE'), false, 'SENSEX50 must NOT pollute SENSEX BFO contracts');
assert.equal(isBfoSensexSymbol('NIFTY26APR24200CE'), false, 'NIFTY must remain NFO, never BFO');

// 2. Protective LIMIT price tick-size rounding (0.05 tick)
assert.equal(roundToBfoTick(247.03), 247.05);
assert.equal(roundToBfoTick(247.02), 247.0);
const buyLimit = computeSensexProtectiveLimitPrice(245.5, 'BUY', 1.5);
const sellLimit = computeSensexProtectiveLimitPrice(245.5, 'SELL', 1.5);
assert.equal(buyLimit.limitPrice, 247.0, 'BUY protective LIMIT must be LTP + buffer rounded to 0.05');
assert.equal(sellLimit.limitPrice, 244.0, 'SELL protective LIMIT must be LTP - buffer rounded to 0.05');
assert.equal(
  Math.round((buyLimit.limitPrice * 100) % 5),
  0,
  'BUY limit price must align strictly to 0.05 tick'
);

// 3. Rejection reason tag classification
assert.equal(classifySmartApiRejectionTag('AB1007', 'Insufficient margin available'), 'API_REJECTED_MARGIN');
assert.equal(classifySmartApiRejectionTag('AB4018', 'Market orders not allowed on BFO'), 'API_REJECTED_ORDER_TYPE');
assert.equal(classifySmartApiRejectionTag('AB4007', 'Invalid lot size multiple'), 'API_REJECTED_LOT_SIZE');
assert.equal(classifySmartApiRejectionTag('AB1010', 'Session expired'), 'API_REJECTED_AUTH');
assert.equal(classifySmartApiRejectionTag('AB2001', 'Symbol token expired'), 'TOKEN_MISSING_OR_EXPIRED');
assert.equal(classifySmartApiRejectionTag('AB1050', 'Static IP whitelist failure'), 'API_REJECTED_IP');

// 4. Dual IST session windows (09:20-11:45 & 13:15-15:10 IST, hard square-off at 15:15)
const WEDNESDAY = 3;
assert.equal(evaluateSensexSessionWindow(9 * 60 + 15, WEDNESDAY).allowed, false, '09:15 IST must be outside scalping window');
assert.equal(evaluateSensexSessionWindow(9 * 60 + 30, WEDNESDAY).allowed, true, '09:30 IST must be inside Morning window');
assert.equal(evaluateSensexSessionWindow(12 * 60 + 30, WEDNESDAY).allowed, false, '12:30 IST midday chop must be blocked');
assert.equal(evaluateSensexSessionWindow(14 * 60 + 10, WEDNESDAY).allowed, true, '14:10 IST must be inside Afternoon window');
assert.equal(evaluateSensexSessionWindow(15 * 60 + 15, WEDNESDAY).pastSquareOff, true, '15:15 IST must trigger hard square-off');

// 5. Sensex scalping indicators (5m EMA9 > EMA21 & VWAP, ADX(14), RSI(14), ATR(14), Vol >= 1.2x)
const nowMs = Date.now();
const candles1m = Array.from({ length: 45 }, (_, i) => {
  const base = 80000 + i * 8;
  return {
    timestamp: new Date(nowMs - (45 - i) * 60_000).toISOString(),
    open: base - 3,
    high: base + 12,
    low: base - 6,
    close: base + 6,
    volume: i === 44 ? 4200 : 1500,
  };
});
const candles5m = Array.from({ length: 30 }, (_, i) => {
  const base = 79700 + i * 25;
  return {
    timestamp: new Date(nowMs - (30 - i) * 300_000).toISOString(),
    open: base - 10,
    high: base + 24,
    low: base - 14,
    close: base + 18,
    volume: 6500,
  };
});
const ind = computeSensexScalpingIndicators({
  candles1m,
  candles5m,
  timeframeExec: '1m',
  istMinutesOfDay: 10 * 60 + 15,
  dayOfWeek: WEDNESDAY,
});
assert.ok(ind.ema9_5m > ind.ema21_5m, 'Uptrend 5m EMA9 must be above EMA21');
assert.ok(ind.spotAboveVwap, 'Uptrend spot must be above 5m VWAP');
assert.equal(ind.trend5mDirection, 'BULLISH', '5m trend direction must be BULLISH');
assert.ok(ind.adx14 >= 18, `Uptrend ADX(14) should be >= 18, got ${ind.adx14}`);
assert.ok(ind.rsi14 > 52, `Uptrend RSI(14) should be > 52, got ${ind.rsi14}`);
assert.ok(ind.volumeRatio20 >= 1.2, `Breakout volume ratio should be >= 1.2x, got ${ind.volumeRatio20}`);
assert.ok(ind.atr14 > 0, 'ATR(14) must be positive');

// 6. Monotonic Trailing SL (+1R -> Breakeven + charges; +1.5R -> prev 1m swing low / EMA9; never moves backward)
const step1R = evaluateSensexMonotonicTrailingSl({
  entryPrice: 200,
  initialStopLossPrice: 180, // 1R = 20 pts
  currentStopLossPrice: 180,
  currentPremium: 222, // +1.1R
  highestPremiumSeen: 222,
  quantity: 20,
  prev1mOptionSwingLow: 210,
  optionEma9: 212,
});
assert.ok(step1R.nextStopLoss > 200, 'At +1R, SL must move above entry (breakeven + charges buffer)');
assert.equal(step1R.stage, 'BREAKEVEN_1R');

const step15R = evaluateSensexMonotonicTrailingSl({
  entryPrice: 200,
  initialStopLossPrice: 180,
  currentStopLossPrice: step1R.nextStopLoss,
  currentPremium: 235, // +1.75R
  highestPremiumSeen: 235,
  quantity: 20,
  prev1mOptionSwingLow: 224.2,
  optionEma9: 226.4,
});
assert.ok(step15R.nextStopLoss >= 224.15, 'Above +1.5R, SL must trail up below prev 1m swing low / EMA 9');
assert.equal(step15R.stage, 'SWING_TRAIL_1_5R');

const pullback = evaluateSensexMonotonicTrailingSl({
  entryPrice: 200,
  initialStopLossPrice: 180,
  currentStopLossPrice: step15R.nextStopLoss,
  currentPremium: 227,
  highestPremiumSeen: step15R.nextHighestPremium,
  quantity: 20,
  prev1mOptionSwingLow: 215,
  optionEma9: 218,
});
assert.equal(
  pullback.nextStopLoss,
  step15R.nextStopLoss,
  'Monotonic TSL must NEVER move backward on pullback'
);

// 7. Safe dry-run BFO protective LIMIT order payload & simulated SmartAPI response
const dryRun = simulateSensexBfoDryRunOrder({
  tradingsymbol: 'SENSEX26APR80200CE',
  symboltoken: '842105',
  side: 'BUY',
  ltp: 245.5,
  lotSize: 20,
  lots: 1,
  bufferPoints: 1.5,
});
assert.equal(dryRun.requestPayload.exchange, 'BFO');
assert.equal(dryRun.requestPayload.ordertype, 'LIMIT');
assert.equal(dryRun.requestPayload.price, '247.00');
assert.equal(dryRun.requestPayload.quantity, '20');
assert.equal(dryRun.simulatedResponse.status, true);

console.log('ALL SENSEX BFO EXECUTION & SCALPING ASSERTIONS PASSED.');
console.log('SAFE DRY-RUN BFO LIMIT ORDER OUTPUT:');
console.log(JSON.stringify(dryRun, null, 2));
