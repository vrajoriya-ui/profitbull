/**
 * Staged 2 + 1 + 1 Lot Scaling (Win-Side Pyramiding) & Configurable Concurrent Trade Limit
 *
 * Pure domain rules shared across PrecisionTradingEngine and FOTradingEngine:
 * - Concurrent trade gatekeeper: active_open_trades < max_concurrent_trades (default: 2)
 * - Per-trade 4-Lot budget (2 + 1 + 1):
 *   - Hard cap: max 4 lots per trade_id; averaging down strictly disabled
 *   - Tranche 1 (Initial Entry): 2 Lots active, 2 Lots reserve; existing initial SL applied
 *   - Tranche 2 (First Win-Side Add): +1 Lot -> 3 Lots total
 *       Trigger: premium >= +18% above Tranche 1 entry OR underlying >= +0.75x ATR in favor,
 *                AND trend valid, AND trade strictly in profit
 *       Idempotency key: `${trade_id}_T2`
 *       SL update: shift SL for all 3 Lots to Weighted Avg Entry Price + 2% (never lower SL)
 *   - Tranche 3 (Second Win-Side Add): +1 Lot -> 4 Lots total (0 reserve)
 *       Trigger: premium >= +35% above Tranche 1 entry AND momentum active AND trade strictly in profit
 *       Idempotency key: `${trade_id}_T3`
 *       SL update: shift SL for all 4 Lots to >= Weighted Avg Entry Price + 15% (never lower SL),
 *                  then trail upward with existing trailing SL logic
 */

export const DEFAULT_MAX_CONCURRENT_TRADES = 2;
export const MIN_CONCURRENT_TRADES = 1;
export const MAX_CONCURRENT_TRADES_CAP = 10;

export const STAGED_MAX_LOTS_PER_TRADE = 4;
export const TRANCHE_1_INITIAL_LOTS = 2;
export const TRANCHE_1_RESERVE_LOTS = 2;
export const TRANCHE_2_ADD_LOTS = 1;
export const TRANCHE_3_ADD_LOTS = 1;

export const TRANCHE_2_PREMIUM_GAIN_PCT = 18;
export const TRANCHE_2_ATR_FAVOR_MULTIPLIER = 0.75;
export const TRANCHE_2_SL_BUFFER_PCT = 2;

export const TRANCHE_3_PREMIUM_GAIN_PCT = 35;
export const TRANCHE_3_SL_PROFIT_LOCK_PCT = 15;

export type TrancheStage = 1 | 2 | 3;

export interface StagedTrancheState {
  tranche_stage: TrancheStage;
  active_lots: number;
  reserve_lots: number;
  weighted_avg_price: number;
  tranche1_entry_price: number;
  spot_price_at_entry: number | null;
  completed_tranche_keys: string[];
  tranche2_order_id?: string | null;
  tranche2_fill_price?: number | null;
  tranche2_filled_at?: string | null;
  tranche3_order_id?: string | null;
  tranche3_fill_price?: number | null;
  tranche3_filled_at?: string | null;
}

export interface EvaluateTrancheScaleInput {
  tradeId: string;
  state: StagedTrancheState;
  currentPremium: number;
  optionType: 'CE' | 'PE';
  currentSpotPrice?: number | null;
  atr14Underlying?: number | null;
  trendValid: boolean;
  momentumActive: boolean;
  currentStopLoss: number;
}

export interface TrancheScaleDecision {
  shouldAdd: boolean;
  reason: string;
  nextStage?: 2 | 3;
  addLots?: number;
  nextActiveLots?: number;
  nextReserveLots?: number;
  idempotencyKey?: string;
  projectedWeightedAvg?: number;
  newStopLossFloor?: number;
  triggerMetric?: string;
}

export function roundOptionTick(price: number): number {
  if (!Number.isFinite(price) || price <= 0) return 0.05;
  return Math.max(0.05, Number((Math.round(price * 20) / 20).toFixed(2)));
}

export function clampMaxConcurrentTrades(value: unknown): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return DEFAULT_MAX_CONCURRENT_TRADES;
  return Math.max(MIN_CONCURRENT_TRADES, Math.min(MAX_CONCURRENT_TRADES_CAP, Math.round(parsed)));
}

/**
 * Gatekeeper check: allow new initial entry strictly when active_open_trades < max_concurrent_trades.
 */
export function canOpenNewConcurrentTrade(
  activeOpenTrades: number,
  maxConcurrentTrades: number = DEFAULT_MAX_CONCURRENT_TRADES,
): { allowed: boolean; activeOpenTrades: number; maxConcurrentTrades: number; reason?: string } {
  const limit = clampMaxConcurrentTrades(maxConcurrentTrades);
  const active = Math.max(0, Math.floor(Number(activeOpenTrades) || 0));
  if (active >= limit) {
    return {
      allowed: false,
      activeOpenTrades: active,
      maxConcurrentTrades: limit,
      reason: `Concurrent trade limit reached (${active}/${limit} active open trades). Skipping new entries until an active trade closes.`,
    };
  }
  return {
    allowed: true,
    activeOpenTrades: active,
    maxConcurrentTrades: limit,
  };
}

/**
 * Create isolated initial state for a newly opened trade_id (Tranche 1: 2 Lots active + 2 Lots reserve = 4 Lots max).
 */
export function createInitialTrancheState(
  entryPrice: number,
  spotPriceAtEntry?: number | null,
  initialLots: number = TRANCHE_1_INITIAL_LOTS,
): StagedTrancheState {
  const safePrice = Number.isFinite(entryPrice) && entryPrice > 0 ? Number(entryPrice.toFixed(2)) : 0.05;
  const clampedInitial = Math.max(1, Math.min(STAGED_MAX_LOTS_PER_TRADE, Math.round(initialLots)));
  const reserve = Math.max(0, STAGED_MAX_LOTS_PER_TRADE - clampedInitial);
  const safeSpot =
    spotPriceAtEntry !== undefined && spotPriceAtEntry !== null && Number.isFinite(Number(spotPriceAtEntry)) && Number(spotPriceAtEntry) > 0
      ? Number(Number(spotPriceAtEntry).toFixed(2))
      : null;

  return {
    tranche_stage: 1,
    active_lots: clampedInitial,
    reserve_lots: reserve,
    weighted_avg_price: safePrice,
    tranche1_entry_price: safePrice,
    spot_price_at_entry: safeSpot,
    completed_tranche_keys: [],
    tranche2_order_id: null,
    tranche2_fill_price: null,
    tranche2_filled_at: null,
    tranche3_order_id: null,
    tranche3_fill_price: null,
    tranche3_filled_at: null,
  };
}

/**
 * Safely hydrate a persisted tranche state (survives server restarts & backward-compatible with pre-existing trades).
 */
export function normalizeTrancheState(
  raw: Partial<StagedTrancheState> | null | undefined,
  fallbackEntryPrice: number,
  fallbackActiveLots: number,
  fallbackSpotAtEntry?: number | null,
): StagedTrancheState {
  if (!raw || typeof raw !== 'object') {
    const safeLots = Math.max(1, Math.min(STAGED_MAX_LOTS_PER_TRADE, Math.round(fallbackActiveLots || TRANCHE_1_INITIAL_LOTS)));
    return createInitialTrancheState(fallbackEntryPrice, fallbackSpotAtEntry, safeLots);
  }

  const tranche1Price =
    Number.isFinite(Number(raw.tranche1_entry_price)) && Number(raw.tranche1_entry_price) > 0
      ? Number(Number(raw.tranche1_entry_price).toFixed(2))
      : Number(Math.max(0.05, fallbackEntryPrice).toFixed(2));

  const activeLots = Math.max(
    1,
    Math.min(
      STAGED_MAX_LOTS_PER_TRADE,
      Math.round(Number(raw.active_lots) || fallbackActiveLots || TRANCHE_1_INITIAL_LOTS),
    ),
  );

  const reserveLots = Number.isFinite(Number(raw.reserve_lots))
    ? Math.max(0, Math.min(STAGED_MAX_LOTS_PER_TRADE - activeLots, Math.round(Number(raw.reserve_lots))))
    : Math.max(0, STAGED_MAX_LOTS_PER_TRADE - activeLots);

  const rawStage = Number(raw.tranche_stage);
  const stage: TrancheStage = rawStage === 3 ? 3 : rawStage === 2 ? 2 : 1;

  const weightedAvg =
    Number.isFinite(Number(raw.weighted_avg_price)) && Number(raw.weighted_avg_price) > 0
      ? Number(Number(raw.weighted_avg_price).toFixed(2))
      : tranche1Price;

  const completedKeys = Array.isArray(raw.completed_tranche_keys)
    ? Array.from(new Set(raw.completed_tranche_keys.filter((k): k is string => typeof k === 'string' && k.trim().length > 0)))
    : [];

  const spotAtEntry =
    raw.spot_price_at_entry !== undefined &&
    raw.spot_price_at_entry !== null &&
    Number.isFinite(Number(raw.spot_price_at_entry)) &&
    Number(raw.spot_price_at_entry) > 0
      ? Number(Number(raw.spot_price_at_entry).toFixed(2))
      : fallbackSpotAtEntry !== undefined &&
          fallbackSpotAtEntry !== null &&
          Number.isFinite(Number(fallbackSpotAtEntry)) &&
          Number(fallbackSpotAtEntry) > 0
        ? Number(Number(fallbackSpotAtEntry).toFixed(2))
        : null;

  return {
    tranche_stage: stage,
    active_lots: activeLots,
    reserve_lots: reserveLots,
    weighted_avg_price: weightedAvg,
    tranche1_entry_price: tranche1Price,
    spot_price_at_entry: spotAtEntry,
    completed_tranche_keys: completedKeys,
    tranche2_order_id: raw.tranche2_order_id ?? null,
    tranche2_fill_price:
      raw.tranche2_fill_price !== undefined && raw.tranche2_fill_price !== null && Number.isFinite(Number(raw.tranche2_fill_price))
        ? Number(Number(raw.tranche2_fill_price).toFixed(2))
        : null,
    tranche2_filled_at: raw.tranche2_filled_at ?? null,
    tranche3_order_id: raw.tranche3_order_id ?? null,
    tranche3_fill_price:
      raw.tranche3_fill_price !== undefined && raw.tranche3_fill_price !== null && Number.isFinite(Number(raw.tranche3_fill_price))
        ? Number(Number(raw.tranche3_fill_price).toFixed(2))
        : null,
    tranche3_filled_at: raw.tranche3_filled_at ?? null,
  };
}

export function computeWeightedAveragePrice(
  prevAvgPrice: number,
  prevLots: number,
  addPrice: number,
  addLots: number,
): number {
  const totalLots = prevLots + addLots;
  if (totalLots <= 0) return roundOptionTick(addPrice || prevAvgPrice);
  const avg = (prevAvgPrice * prevLots + addPrice * addLots) / totalLots;
  return Number(avg.toFixed(2));
}

export function computeTrancheStopLossFloor(stage: 2 | 3, weightedAvgPrice: number): number {
  const pct = stage === 2 ? TRANCHE_2_SL_BUFFER_PCT : TRANCHE_3_SL_PROFIT_LOCK_PCT;
  return roundOptionTick(weightedAvgPrice * (1 + pct / 100));
}

export function buildTrancheIdempotencyKey(tradeId: string, stage: 2 | 3): string {
  return `${tradeId}_T${stage}`;
}

/**
 * Evaluate whether an open position qualifies for Tranche 2 (+1 Lot -> 3 Lots)
 * or Tranche 3 (+1 Lot -> 4 Lots).
 *
 * Strictly enforces:
 * - Max 4 Lots hard cap per trade_id
 * - NO averaging down (must be strictly in profit over both Tranche 1 entry & weighted avg)
 * - Idempotency keys (`${trade_id}_T2` and `${trade_id}_T3`)
 * - Sequential stage progression (Stage 1 -> Stage 2 -> Stage 3)
 */
export function evaluateNextTrancheScale(input: EvaluateTrancheScaleInput): TrancheScaleDecision {
  const {
    tradeId,
    state,
    currentPremium,
    optionType,
    currentSpotPrice,
    atr14Underlying,
    trendValid,
    momentumActive,
    currentStopLoss,
  } = input;

  if (!Number.isFinite(currentPremium) || currentPremium <= 0) {
    return { shouldAdd: false, reason: 'Invalid live option premium' };
  }

  if (state.tranche_stage >= 3 || state.active_lots >= STAGED_MAX_LOTS_PER_TRADE || state.reserve_lots <= 0) {
    return {
      shouldAdd: false,
      reason: `Hard 4-Lot cap reached (stage=${state.tranche_stage}, active=${state.active_lots}, reserve=${state.reserve_lots})`,
    };
  }

  // HARD GUARD: NEVER add lots when a trade is in loss (averaging down strictly disabled).
  if (currentPremium <= state.tranche1_entry_price || currentPremium <= state.weighted_avg_price) {
    return {
      shouldAdd: false,
      reason: 'Averaging down blocked: position is not in profit',
    };
  }

  const premiumGainPct = ((currentPremium - state.tranche1_entry_price) / state.tranche1_entry_price) * 100;

  // Underlying favorable move in ATR units (CE -> spot rising; PE -> spot falling)
  let underlyingFavorAtr = 0;
  if (
    state.spot_price_at_entry !== null &&
    state.spot_price_at_entry > 0 &&
    currentSpotPrice !== undefined &&
    currentSpotPrice !== null &&
    Number.isFinite(currentSpotPrice) &&
    currentSpotPrice > 0 &&
    atr14Underlying !== undefined &&
    atr14Underlying !== null &&
    Number.isFinite(atr14Underlying) &&
    atr14Underlying > 0
  ) {
    const directionalMove =
      optionType === 'CE'
        ? currentSpotPrice - state.spot_price_at_entry
        : state.spot_price_at_entry - currentSpotPrice;
    underlyingFavorAtr = directionalMove / atr14Underlying;
  }

  // ── TRANCHE 2: +1 Lot (2 -> 3 Lots) ───────────────────────────────────────
  if (state.tranche_stage === 1) {
    const keyT2 = buildTrancheIdempotencyKey(tradeId, 2);
    if (state.completed_tranche_keys.includes(keyT2)) {
      return { shouldAdd: false, reason: `Idempotency guard: ${keyT2} already completed` };
    }

    const addLots = Math.min(TRANCHE_2_ADD_LOTS, state.reserve_lots, STAGED_MAX_LOTS_PER_TRADE - state.active_lots);
    if (addLots <= 0) {
      return { shouldAdd: false, reason: 'No reserve lots available for Tranche 2' };
    }

    const premiumTrigger = premiumGainPct >= TRANCHE_2_PREMIUM_GAIN_PCT;
    const atrTrigger = underlyingFavorAtr >= TRANCHE_2_ATR_FAVOR_MULTIPLIER;

    if ((premiumTrigger || atrTrigger) && trendValid) {
      const nextActiveLots = state.active_lots + addLots;
      const nextReserveLots = Math.max(0, STAGED_MAX_LOTS_PER_TRADE - nextActiveLots);
      const projectedWeightedAvg = computeWeightedAveragePrice(
        state.weighted_avg_price,
        state.active_lots,
        currentPremium,
        addLots,
      );
      const slFloor = computeTrancheStopLossFloor(2, projectedWeightedAvg);
      const newStopLossFloor = roundOptionTick(Math.max(currentStopLoss || 0, slFloor));

      const triggerMetric = premiumTrigger
        ? `Premium +${premiumGainPct.toFixed(1)}% (>= +${TRANCHE_2_PREMIUM_GAIN_PCT}%)`
        : `Underlying +${underlyingFavorAtr.toFixed(2)}x ATR (>= +${TRANCHE_2_ATR_FAVOR_MULTIPLIER}x ATR)`;

      return {
        shouldAdd: true,
        reason: `Tranche 2 win-side scale triggered (${triggerMetric}, trend valid)`,
        nextStage: 2,
        addLots,
        nextActiveLots,
        nextReserveLots,
        idempotencyKey: keyT2,
        projectedWeightedAvg,
        newStopLossFloor,
        triggerMetric,
      };
    }

    return {
      shouldAdd: false,
      reason: `Tranche 2 waiting (gain=${premiumGainPct.toFixed(1)}%/${TRANCHE_2_PREMIUM_GAIN_PCT}%, atrMove=${underlyingFavorAtr.toFixed(2)}x/${TRANCHE_2_ATR_FAVOR_MULTIPLIER}x, trendValid=${trendValid})`,
    };
  }

  // ── TRANCHE 3: +1 Lot (3 -> 4 Lots) ───────────────────────────────────────
  if (state.tranche_stage === 2) {
    const keyT3 = buildTrancheIdempotencyKey(tradeId, 3);
    if (state.completed_tranche_keys.includes(keyT3)) {
      return { shouldAdd: false, reason: `Idempotency guard: ${keyT3} already completed` };
    }

    const addLots = Math.min(TRANCHE_3_ADD_LOTS, state.reserve_lots, STAGED_MAX_LOTS_PER_TRADE - state.active_lots);
    if (addLots <= 0) {
      return { shouldAdd: false, reason: 'No reserve lots available for Tranche 3' };
    }

    if (premiumGainPct >= TRANCHE_3_PREMIUM_GAIN_PCT && momentumActive) {
      const nextActiveLots = state.active_lots + addLots;
      const nextReserveLots = Math.max(0, STAGED_MAX_LOTS_PER_TRADE - nextActiveLots);
      const projectedWeightedAvg = computeWeightedAveragePrice(
        state.weighted_avg_price,
        state.active_lots,
        currentPremium,
        addLots,
      );
      const slFloor = computeTrancheStopLossFloor(3, projectedWeightedAvg);
      const newStopLossFloor = roundOptionTick(Math.max(currentStopLoss || 0, slFloor));

      return {
        shouldAdd: true,
        reason: `Tranche 3 final win-side scale triggered (Premium +${premiumGainPct.toFixed(1)}% >= +${TRANCHE_3_PREMIUM_GAIN_PCT}%, momentum active)`,
        nextStage: 3,
        addLots,
        nextActiveLots,
        nextReserveLots,
        idempotencyKey: keyT3,
        projectedWeightedAvg,
        newStopLossFloor,
        triggerMetric: `Premium +${premiumGainPct.toFixed(1)}% (>= +${TRANCHE_3_PREMIUM_GAIN_PCT}%)`,
      };
    }

    return {
      shouldAdd: false,
      reason: `Tranche 3 waiting (gain=${premiumGainPct.toFixed(1)}%/${TRANCHE_3_PREMIUM_GAIN_PCT}%, momentumActive=${momentumActive})`,
    };
  }

  return { shouldAdd: false, reason: 'All tranches completed' };
}

/**
 * Produce the next immutable StagedTrancheState after an add-on fill completes,
 * recalculating weighted_avg_price and exact SL floor from the actual fill price.
 */
export function applyTrancheFill(
  prevState: StagedTrancheState,
  decision: TrancheScaleDecision,
  actualFillPrice: number,
  orderId: string | null,
  currentStopLoss: number,
  filledAtIso: string = new Date().toISOString(),
): { nextState: StagedTrancheState; newStopLoss: number } {
  const stage = decision.nextStage ?? (prevState.tranche_stage === 1 ? 2 : 3);
  const addLots = decision.addLots ?? 1;
  const fillPrice = Number.isFinite(actualFillPrice) && actualFillPrice > 0 ? Number(actualFillPrice.toFixed(2)) : prevState.weighted_avg_price;

  const nextActiveLots = Math.min(STAGED_MAX_LOTS_PER_TRADE, prevState.active_lots + addLots);
  const nextReserveLots = Math.max(0, STAGED_MAX_LOTS_PER_TRADE - nextActiveLots);
  const nextWeightedAvg = computeWeightedAveragePrice(prevState.weighted_avg_price, prevState.active_lots, fillPrice, addLots);
  const slFloor = computeTrancheStopLossFloor(stage, nextWeightedAvg);
  const newStopLoss = roundOptionTick(Math.max(currentStopLoss || 0, slFloor));

  const nextKeys = decision.idempotencyKey
    ? Array.from(new Set([...prevState.completed_tranche_keys, decision.idempotencyKey]))
    : [...prevState.completed_tranche_keys];

  const nextState: StagedTrancheState = {
    ...prevState,
    tranche_stage: stage,
    active_lots: nextActiveLots,
    reserve_lots: nextReserveLots,
    weighted_avg_price: nextWeightedAvg,
    completed_tranche_keys: nextKeys,
    ...(stage === 2
      ? {
          tranche2_order_id: orderId,
          tranche2_fill_price: fillPrice,
          tranche2_filled_at: filledAtIso,
        }
      : {
          tranche3_order_id: orderId,
          tranche3_fill_price: fillPrice,
          tranche3_filled_at: filledAtIso,
        }),
  };

  return { nextState, newStopLoss };
}
