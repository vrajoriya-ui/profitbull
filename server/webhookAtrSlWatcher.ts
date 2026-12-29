import { angelBrokerService, type AngelBrokerSessionContext } from './angelBrokerService';
import {
  placeInitialBrokerSlWithFailClosed,
  trailBrokerSlUpwardOnly,
} from './brokerStopLossGuard';
import { adminTradingStrategyStore } from './adminTradingStrategyStore';
import { getIstClockParts } from './globalRiskProtectionService';

export interface OhlcvCandle {
  timestamp: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number;
}

export interface AttachWebhookAtrSlParams {
  tradeId: string;
  subscriberId: string;
  subscriberEmail: string;
  clientCode: string | null;
  exchange: 'NFO' | 'BFO' | 'MCX';
  tradingsymbol: string;
  symboltoken: string;
  underlyingSymbol: string;
  mappedAction: 'CE' | 'PE';
  quantity: number;
  lots: number;
  producttype?: 'INTRADAY' | 'CARRYFORWARD';
  executionMode: 'BROKER_LIVE' | 'PAPER_TRADING';
  entryOrderId: string;
  fallbackEntryPrice: number;
  tickSize?: number;
}

interface TrackedWebhookAtrPosition {
  tradeId: string;
  subscriberId: string;
  subscriberEmail: string;
  clientCode: string | null;
  exchange: 'NFO' | 'BFO' | 'MCX';
  tradingsymbol: string;
  symboltoken: string;
  underlyingSymbol: string;
  quantity: number;
  lots: number;
  lotSize: number;
  producttype: 'INTRADAY' | 'CARRYFORWARD';
  executionMode: 'BROKER_LIVE' | 'PAPER_TRADING';
  entryOrderId: string;
  slOrderId: string | null;
  entryPrice: number;
  riskDistance: number;
  atr: number;
  ema9: number | null;
  atrMultiplier: number;
  atrSource: 'ATR_14_5M' | 'FALLBACK_SL_PCT';
  initialSL: number;
  currentSL: number;
  highestLTP: number;
  breakevenApplied: boolean;
  partialExitApplied: boolean;
  partialExitOrderId: string | null;
  tickSize: number;
  lastModifyAtMs: number;
  registeredAtMs: number;
  ctx?: AngelBrokerSessionContext;
}

const INDICATOR_CACHE_TTL_MS = 60_000;
const TSL_POLL_INTERVAL_MS = 15_000;
const TSL_MODIFY_COOLDOWN_MS = 10_000;
const MAX_POSITION_WATCH_AGE_MS = 24 * 60 * 60 * 1000;

const indicatorCache = new Map<
  string,
  { atr: number | null; ema9: number | null; cachedAtMs: number }
>();
const trackedWebhookPositions = new Map<string, TrackedWebhookAtrPosition>();

let watcherTimer: ReturnType<typeof setInterval> | null = null;
let watcherTickInFlight = false;

export function roundToOptionTick(value: number, tick = 0.05): number {
  const safeTick = Number.isFinite(tick) && tick >= 0.01 ? tick : 0.05;
  if (!Number.isFinite(value) || value <= 0) return safeTick;
  return Number(Math.max(safeTick, Math.round(value / safeTick) * safeTick).toFixed(2));
}

/**
 * Computes Wilder's 14-period Average True Range (ATR(14)) from OHLCV candles.
 */
export function calculateAtr14(candles: OhlcvCandle[], period = 14): number | null {
  if (!Array.isArray(candles) || candles.length < 2) return null;
  const trueRanges: number[] = [];

  for (let i = 1; i < candles.length; i++) {
    const cur = candles[i];
    const prev = candles[i - 1];
    if (
      !Number.isFinite(cur.high) ||
      !Number.isFinite(cur.low) ||
      !Number.isFinite(prev.close) ||
      cur.high <= 0 ||
      cur.low <= 0 ||
      prev.close <= 0
    ) {
      continue;
    }
    const tr = Math.max(
      cur.high - cur.low,
      Math.abs(cur.high - prev.close),
      Math.abs(cur.low - prev.close)
    );
    if (Number.isFinite(tr) && tr >= 0) {
      trueRanges.push(tr);
    }
  }

  if (trueRanges.length === 0) return null;
  if (trueRanges.length < period) {
    const avg = trueRanges.reduce((sum, v) => sum + v, 0) / trueRanges.length;
    return avg > 0 ? Number(avg.toFixed(4)) : null;
  }

  let atr = trueRanges.slice(0, period).reduce((sum, v) => sum + v, 0) / period;
  for (let i = period; i < trueRanges.length; i++) {
    atr = (atr * (period - 1) + trueRanges[i]) / period;
  }
  return Number.isFinite(atr) && atr > 0 ? Number(atr.toFixed(4)) : null;
}

/**
 * Computes 9-period Exponential Moving Average (5m EMA 9) from OHLCV closes.
 */
export function calculateEma(candles: OhlcvCandle[], period = 9): number | null {
  if (!Array.isArray(candles)) return null;
  const closes = candles
    .map((c) => Number(c.close))
    .filter((v) => Number.isFinite(v) && v > 0);
  if (closes.length < period) return null;

  const k = 2 / (period + 1);
  let ema = closes.slice(0, period).reduce((sum, v) => sum + v, 0) / period;
  for (let i = period; i < closes.length; i++) {
    ema = closes[i] * k + ema * (1 - k);
  }
  return Number.isFinite(ema) && ema > 0 ? Number(ema.toFixed(4)) : null;
}

function formatIstAngelCandleDate(date: Date): string {
  const ist = new Date(date.getTime() + 5.5 * 60 * 60 * 1000);
  const yyyy = ist.getUTCFullYear();
  const mm = String(ist.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(ist.getUTCDate()).padStart(2, '0');
  const hh = String(ist.getUTCHours()).padStart(2, '0');
  const min = String(ist.getUTCMinutes()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd} ${hh}:${min}`;
}

/**
 * Fetches 5-minute candles once per minute (cached 60s) and computes both ATR(14) and EMA(9).
 */
export async function fetchSymbolAtrAndEma9(
  params: {
    exchange: 'NFO' | 'BFO' | 'MCX';
    symboltoken: string;
    tradingsymbol: string;
  },
  ctx?: AngelBrokerSessionContext
): Promise<{ atr: number | null; ema9: number | null }> {
  const cacheKey = `${params.exchange}:${params.symboltoken}`;
  const nowMs = Date.now();
  const cached = indicatorCache.get(cacheKey);
  if (cached && nowMs - cached.cachedAtMs < INDICATOR_CACHE_TTL_MS) {
    return { atr: cached.atr, ema9: cached.ema9 };
  }

  try {
    const toDate = new Date(nowMs);
    const fromDate = new Date(nowMs - 4 * 24 * 60 * 60 * 1000);
    const candles = await angelBrokerService.fetchHistoricalCandles(
      params.exchange,
      params.symboltoken,
      'FIVE_MINUTE',
      formatIstAngelCandleDate(fromDate),
      formatIstAngelCandleDate(toDate),
      ctx
    );
    const atr = calculateAtr14(candles, 14);
    const ema9 = calculateEma(candles, 9);
    if ((atr && atr > 0) || (ema9 && ema9 > 0)) {
      indicatorCache.set(cacheKey, { atr, ema9, cachedAtMs: nowMs });
      return { atr, ema9 };
    }
  } catch {
    // Non-fatal fallback
  }

  return { atr: cached?.atr ?? null, ema9: cached?.ema9 ?? null };
}

export async function fetchSymbolAtr14(
  params: {
    exchange: 'NFO' | 'BFO' | 'MCX';
    symboltoken: string;
    tradingsymbol: string;
  },
  ctx?: AngelBrokerSessionContext
): Promise<number | null> {
  const res = await fetchSymbolAtrAndEma9(params, ctx);
  return res.atr;
}

function ensureWatcherLoopRunning(): void {
  if (watcherTimer) return;
  watcherTimer = setInterval(() => {
    void tickWebhookAtrTsl();
  }, TSL_POLL_INTERVAL_MS);
  watcherTimer.unref?.();
}

function stopWatcherLoopIfIdle(): void {
  if (trackedWebhookPositions.size === 0 && watcherTimer) {
    clearInterval(watcherTimer);
    watcherTimer = null;
  }
}

export function unregisterWebhookAtrPosition(tradeId: string): void {
  trackedWebhookPositions.delete(tradeId);
  stopWatcherLoopIfIdle();
}

export function getWebhookAtrSlWatcherStatus(): {
  running: boolean;
  trackedCount: number;
  positions: Array<{
    tradeId: string;
    symbol: string;
    entryOrderId: string;
    slOrderId: string | null;
    entryPrice: number;
    atr: number;
    ema9: number | null;
    initialSL: number;
    currentSL: number;
    highestLTP: number;
    breakevenApplied: boolean;
    partialExitApplied: boolean;
    atrSource: string;
  }>;
} {
  return {
    running: Boolean(watcherTimer),
    trackedCount: trackedWebhookPositions.size,
    positions: Array.from(trackedWebhookPositions.values()).map((p) => ({
      tradeId: p.tradeId,
      symbol: p.tradingsymbol,
      entryOrderId: p.entryOrderId,
      slOrderId: p.slOrderId,
      entryPrice: p.entryPrice,
      atr: p.atr,
      ema9: p.ema9,
      initialSL: p.initialSL,
      currentSL: p.currentSL,
      highestLTP: p.highestLTP,
      breakevenApplied: p.breakevenApplied,
      partialExitApplied: p.partialExitApplied,
      atrSource: p.atrSource,
    })),
  };
}

/**
 * Periodic rate-limited trade management & trailing stop-loss loop driven directly
 * by unified `admin_config/trading_strategy` (`global_strategy`):
 * 1. Auto Breakeven at configured R:R (default 1:1 R:R).
 * 2. Partial Profit Exit (default 50% qty at 1:2 R:R), letting runner trail uncapped.
 * 3. Active upward-only Trailing SL using ATR(14) / 5m EMA 9.
 * 4. Feeds stop-out outcomes to anti-whipsaw tracker.
 */
async function tickWebhookAtrTsl(): Promise<void> {
  if (watcherTickInFlight || trackedWebhookPositions.size === 0) return;
  watcherTickInFlight = true;
  try {
    const nowMs = Date.now();
    const globalCfg = adminTradingStrategyStore.getGlobalStrategy();
    const istDateStr = getIstClockParts(new Date(nowMs)).dateStr;

    for (const [tradeId, pos] of Array.from(trackedWebhookPositions.entries())) {
      if (nowMs - pos.registeredAtMs > MAX_POSITION_WATCH_AGE_MS) {
        trackedWebhookPositions.delete(tradeId);
        continue;
      }

      try {
        const liveLtp = await angelBrokerService.fetchLiveLtp(
          pos.exchange,
          pos.tradingsymbol,
          pos.symboltoken,
          pos.ctx
        );
        if (!liveLtp || !Number.isFinite(liveLtp) || liveLtp <= 0) {
          continue;
        }

        if (liveLtp > pos.highestLTP) {
          pos.highestLTP = Number(liveLtp.toFixed(2));
        }

        // Refresh 5m ATR(14) & EMA(9) smoothly via 60s cache
        const ind = await fetchSymbolAtrAndEma9(
          {
            exchange: pos.exchange,
            symboltoken: pos.symboltoken,
            tradingsymbol: pos.tradingsymbol,
          },
          pos.ctx
        );
        const activeAtr = ind.atr && ind.atr > 0 ? ind.atr : pos.atr;
        if (ind.atr && ind.atr > 0) pos.atr = ind.atr;
        if (ind.ema9 && ind.ema9 > 0) pos.ema9 = ind.ema9;

        const maxSafeTrigger = roundToOptionTick(liveLtp - pos.tickSize, pos.tickSize);

        // 1. PARTIAL PROFIT EXIT (default: book 50% qty at 1:2 R:R; runner trails uncapped)
        const partialTriggerPrice =
          pos.entryPrice + pos.riskDistance * globalCfg.partialExitTriggerRr;
        if (
          globalCfg.partialExitEnabled &&
          !pos.partialExitApplied &&
          pos.lots >= 2 &&
          liveLtp >= partialTriggerPrice
        ) {
          const exitLots = Math.max(
            1,
            Math.min(pos.lots - 1, Math.floor((pos.lots * globalCfg.partialExitPct) / 100))
          );
          const exitQty = Math.max(1, exitLots * pos.lotSize);
          if (exitQty > 0 && exitQty < pos.quantity) {
            const partialRes = await angelBrokerService.placeOrderLive(
              {
                symbol: pos.tradingsymbol,
                symboltoken: pos.symboltoken,
                side: 'SELL',
                quantity: exitQty,
                lots: exitLots,
                exchange: pos.exchange,
                variety: 'NORMAL',
                producttype: pos.producttype,
                duration: 'DAY',
                ordertype: 'MARKET',
                orderPurpose: 'TARGET_EXIT',
              },
              pos.ctx
            );
            if (partialRes.success && partialRes.orderId) {
              pos.partialExitApplied = true;
              pos.partialExitOrderId = partialRes.orderId;
              pos.lots = Math.max(1, pos.lots - exitLots);
              pos.quantity = Math.max(pos.lotSize, pos.quantity - exitQty);
              adminTradingStrategyStore.recordTradeOutcome(istDateStr, 'WIN');
              console.log(
                `[WEBHOOK_PARTIAL_EXIT][BOOKED] symbol=${pos.tradingsymbol} exitLots=${exitLots} exitQty=${exitQty} runnerQty=${pos.quantity} ltp=${liveLtp.toFixed(2)} orderId=${partialRes.orderId} rr=1:${globalCfg.partialExitTriggerRr}`
              );
            }
          }
        }

        // 2. COMPUTE UPWARD-ONLY CANDIDATE SL (Breakeven + ATR / 5m EMA 9)
        let candidateSL = pos.currentSL;
        let triggerTag = 'TSL';

        // 2a. Auto Breakeven at configured R:R (default 1:1 R:R)
        const beTriggerPrice = pos.entryPrice + pos.riskDistance * globalCfg.breakevenTriggerRr;
        if (
          globalCfg.autoBreakevenEnabled &&
          !pos.breakevenApplied &&
          pos.highestLTP >= beTriggerPrice
        ) {
          const beFloor = roundToOptionTick(pos.entryPrice + pos.tickSize, pos.tickSize);
          if (beFloor > candidateSL && beFloor < maxSafeTrigger) {
            candidateSL = beFloor;
            triggerTag = `BREAKEVEN_1:${globalCfg.breakevenTriggerRr}`;
          }
        }

        // 2b. Runner Trailing SL (ATR / 5m EMA 9 / ATR_OR_EMA9)
        const atrTrail = roundToOptionTick(
          pos.highestLTP - globalCfg.trailingAtrMultiplier * activeAtr,
          pos.tickSize
        );
        const ema9Trail =
          pos.ema9 && pos.ema9 > 0 ? roundToOptionTick(pos.ema9, pos.tickSize) : null;

        let modeTrail = atrTrail;
        if (globalCfg.trailingSlMode === 'EMA9' && ema9Trail) {
          modeTrail = ema9Trail;
        } else if (globalCfg.trailingSlMode === 'ATR_OR_EMA9' && ema9Trail) {
          modeTrail = Math.max(atrTrail, ema9Trail);
        }

        if (modeTrail > candidateSL) {
          candidateSL = modeTrail;
          triggerTag =
            globalCfg.trailingSlMode === 'ATR_OR_EMA9' && ema9Trail && ema9Trail >= atrTrail
              ? 'TSL_EMA9'
              : `TSL_${globalCfg.trailingSlMode}`;
        }

        // Strictly upward-only and never push trigger >= current LTP
        if (candidateSL <= pos.currentSL + 0.009) {
          continue;
        }
        if (candidateSL >= maxSafeTrigger) {
          continue;
        }
        if (nowMs - pos.lastModifyAtMs < TSL_MODIFY_COOLDOWN_MS) {
          continue;
        }

        const oldSL = pos.currentSL;
        pos.lastModifyAtMs = nowMs;

        const trailRes = await trailBrokerSlUpwardOnly(
          {
            tradeId: pos.tradeId,
            engine: 'TRADINGVIEW_WEBHOOK',
            subscriberId: pos.subscriberId,
            subscriberEmail: pos.subscriberEmail,
            clientCode: pos.clientCode,
            exchange: pos.exchange,
            tradingsymbol: pos.tradingsymbol,
            symboltoken: pos.symboltoken,
            side: 'BUY',
            quantity: pos.quantity,
            lots: pos.lots,
            producttype: pos.producttype,
            executionMode: pos.executionMode,
            existingOrderId: pos.slOrderId,
            currentActiveSL: oldSL,
            newSL: candidateSL,
            // Uncapped runner: intentionally no fixed upper target exit
            targetPrice: 0,
            entryPrice: pos.entryPrice,
          },
          pos.ctx
        );

        if (trailRes.alreadyExecutedOnBroker) {
          const outcome: 'WIN' | 'SL' | 'BREAKEVEN' =
            pos.currentSL > pos.entryPrice + pos.tickSize * 2
              ? 'WIN'
              : pos.currentSL >= pos.entryPrice - pos.tickSize
              ? 'BREAKEVEN'
              : 'SL';
          adminTradingStrategyStore.recordTradeOutcome(istDateStr, outcome);
          trackedWebhookPositions.delete(tradeId);
          continue;
        }

        if (trailRes.applied && trailRes.activeSL > oldSL + 0.009) {
          pos.currentSL = trailRes.activeSL;
          if (pos.currentSL >= pos.entryPrice) {
            pos.breakevenApplied = true;
          }
          if (trailRes.slOrderId) {
            pos.slOrderId = trailRes.slOrderId;
          }
          console.log(
            `[WEBHOOK_ATR_TSL][MOVED] reason=${triggerTag} symbol=${pos.tradingsymbol} orderId=${pos.slOrderId || pos.entryOrderId} oldSL=${oldSL.toFixed(2)} newSL=${pos.currentSL.toFixed(2)} highestLTP=${pos.highestLTP.toFixed(2)} atr=${pos.atr.toFixed(2)} ema9=${pos.ema9 ? pos.ema9.toFixed(2) : 'N/A'}`
          );
        }
      } catch (err: any) {
        console.warn(
          `[WEBHOOK_ATR_TSL][TICK_WARN] symbol=${pos.tradingsymbol} orderId=${pos.entryOrderId} reason=${err?.message || String(err)}`
        );
      }

      await new Promise((r) => setTimeout(r, 250));
    }
  } finally {
    watcherTickInFlight = false;
    stopWatcherLoopIfIdle();
  }
}

/**
 * Async post-entry registration for executed TradingView webhook BUY_CE / BUY_PE orders.
 * Uses unified `admin_config/trading_strategy` (`global_strategy`) settings across all engines.
 */
export async function attachWebhookAtrSlAndRegisterTsl(
  params: AttachWebhookAtrSlParams,
  ctx?: AngelBrokerSessionContext
): Promise<void> {
  const tickSize = params.tickSize && params.tickSize >= 0.01 ? params.tickSize : 0.05;
  try {
    const fillInfo = await angelBrokerService.getOrderFillAvgPriceWithRetry(
      params.entryOrderId,
      {
        exchange: params.exchange,
        tradingsymbol: params.tradingsymbol,
        symboltoken: params.symboltoken,
        fallbackPrice: params.fallbackEntryPrice,
        maxRetries: 2,
      },
      ctx
    );

    if (fillInfo.status === 'REJECTED' || fillInfo.status === 'CANCELLED') {
      console.warn(
        `[WEBHOOK_ATR_SL][FAILED] symbol=${params.tradingsymbol} orderId=${params.entryOrderId} reason=Entry order status is ${fillInfo.status}`
      );
      return;
    }

    const entryPrice =
      fillInfo.avgPrice > 0
        ? fillInfo.avgPrice
        : params.fallbackEntryPrice > 0
        ? Number(params.fallbackEntryPrice.toFixed(2))
        : 0;

    if (entryPrice <= 0) {
      console.error(
        `[WEBHOOK_ATR_SL][FAILED] symbol=${params.tradingsymbol} orderId=${params.entryOrderId} reason=Unable to determine executed entry price (avgPrice/LTP unavailable)`
      );
      return;
    }

    const filledQuantity =
      fillInfo.filledQuantity > 0 ? fillInfo.filledQuantity : Math.max(1, params.quantity);
    const safeLots = Math.max(1, Math.floor(params.lots || 1));
    const lotSize = Math.max(1, Math.round(filledQuantity / safeLots));

    // Unified global strategy parameters (initial SL ATR multiplier, trailing mode, etc.)
    const globalCfg = adminTradingStrategyStore.getGlobalStrategy();
    const atrMultiplier = globalCfg.initialSlAtrMultiplier || 1.5;
    const defaultSlPct = 15;

    const ind = await fetchSymbolAtrAndEma9(
      {
        exchange: params.exchange,
        symboltoken: params.symboltoken,
        tradingsymbol: params.tradingsymbol,
      },
      ctx
    );

    let atrSource: 'ATR_14_5M' | 'FALLBACK_SL_PCT' = 'ATR_14_5M';
    let effectiveAtr: number;
    let initialSL: number;

    if (ind.atr && ind.atr > 0) {
      effectiveAtr = ind.atr;
      initialSL = roundToOptionTick(entryPrice - atrMultiplier * effectiveAtr, tickSize);
    } else {
      atrSource = 'FALLBACK_SL_PCT';
      const fallbackDist = Math.max(tickSize, entryPrice * (defaultSlPct / 100));
      effectiveAtr = Number((fallbackDist / atrMultiplier).toFixed(4));
      initialSL = roundToOptionTick(entryPrice - fallbackDist, tickSize);
    }

    if (initialSL >= entryPrice) {
      initialSL = roundToOptionTick(Math.max(tickSize, entryPrice - tickSize), tickSize);
    }
    const riskDistance = Math.max(tickSize, Number((entryPrice - initialSL).toFixed(2)));
    const producttype: 'INTRADAY' | 'CARRYFORWARD' =
      params.producttype === 'CARRYFORWARD' ? 'CARRYFORWARD' : 'INTRADAY';

    const slGuardRes = await placeInitialBrokerSlWithFailClosed(
      {
        tradeId: params.tradeId,
        engine: 'TRADINGVIEW_WEBHOOK',
        subscriberId: params.subscriberId,
        subscriberEmail: params.subscriberEmail,
        clientCode: params.clientCode,
        exchange: params.exchange,
        tradingsymbol: params.tradingsymbol,
        symboltoken: params.symboltoken,
        side: 'BUY',
        quantity: filledQuantity,
        lots: safeLots,
        producttype,
        executionMode: params.executionMode,
        entryOrderId: params.entryOrderId,
        entryPrice,
        initialStopLoss: initialSL,
        // Uncapped runner: no fixed upper target exit
        targetPrice: 0,
        entryFillAlreadyVerified: fillInfo.status === 'COMPLETE',
      },
      ctx
    );

    if (!slGuardRes.protected || slGuardRes.emergencyExitTriggered) {
      const reason =
        slGuardRes.errorMessage ||
        (slGuardRes.emergencyExitTriggered
          ? `Fail-closed emergency exit triggered (${slGuardRes.emergencyExitOrderId || 'FAILED'})`
          : `Broker SL status ${slGuardRes.brokerSLStatus}`);
      console.error(
        `[WEBHOOK_ATR_SL][FAILED] symbol=${params.tradingsymbol} orderId=${params.entryOrderId} reason=${reason}`
      );
      return;
    }

    const activeSL = slGuardRes.activeSL || initialSL;
    console.log(
      `[WEBHOOK_ATR_SL][ATTACHED] symbol=${params.tradingsymbol} entryPrice=${entryPrice.toFixed(2)} atr=${effectiveAtr.toFixed(2)} ema9=${ind.ema9 ? ind.ema9.toFixed(2) : 'N/A'} initialSL=${activeSL.toFixed(2)} orderId=${params.entryOrderId} slOrderId=${slGuardRes.slOrderId || 'LOCAL'} source=${atrSource} mult=${atrMultiplier} tslMode=${globalCfg.trailingSlMode} partialExit=${globalCfg.partialExitEnabled ? `${globalCfg.partialExitPct}%@1:${globalCfg.partialExitTriggerRr}` : 'OFF'}`
    );

    trackedWebhookPositions.set(params.tradeId, {
      tradeId: params.tradeId,
      subscriberId: params.subscriberId,
      subscriberEmail: params.subscriberEmail,
      clientCode: params.clientCode,
      exchange: params.exchange,
      tradingsymbol: params.tradingsymbol,
      symboltoken: params.symboltoken,
      underlyingSymbol: params.underlyingSymbol,
      quantity: filledQuantity,
      lots: safeLots,
      lotSize,
      producttype,
      executionMode: params.executionMode,
      entryOrderId: params.entryOrderId,
      slOrderId: slGuardRes.slOrderId,
      entryPrice,
      riskDistance,
      atr: effectiveAtr,
      ema9: ind.ema9,
      atrMultiplier,
      atrSource,
      initialSL: activeSL,
      currentSL: activeSL,
      highestLTP: entryPrice,
      breakevenApplied: false,
      partialExitApplied: false,
      partialExitOrderId: null,
      tickSize,
      lastModifyAtMs: Date.now(),
      registeredAtMs: Date.now(),
      ctx,
    });
    ensureWatcherLoopRunning();
  } catch (err: any) {
    console.error(
      `[WEBHOOK_ATR_SL][FAILED] symbol=${params.tradingsymbol} orderId=${params.entryOrderId} reason=${err?.message || String(err)}`
    );
  }
}
