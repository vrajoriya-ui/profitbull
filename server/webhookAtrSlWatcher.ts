import { angelBrokerService, type AngelBrokerSessionContext } from './angelBrokerService';
import {
  placeInitialBrokerSlWithFailClosed,
  trailBrokerSlUpwardOnly,
} from './brokerStopLossGuard';
import { getAdminFirestore, APP_CONFIG_COLLECTION } from './firebaseAdminFirestore';
import { getGlobalRiskProtectionConfig } from './globalRiskProtectionService';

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
  producttype: 'INTRADAY' | 'CARRYFORWARD';
  executionMode: 'BROKER_LIVE' | 'PAPER_TRADING';
  entryOrderId: string;
  slOrderId: string | null;
  entryPrice: number;
  atr: number;
  atrMultiplier: number;
  atrSource: 'ATR_14_5M' | 'FALLBACK_SL_PCT';
  initialSL: number;
  currentSL: number;
  highestLTP: number;
  targetPrice: number;
  tickSize: number;
  lastModifyAtMs: number;
  registeredAtMs: number;
  ctx?: AngelBrokerSessionContext;
}

const ATR_CACHE_TTL_MS = 60_000;
const TSL_POLL_INTERVAL_MS = 15_000;
const TSL_MODIFY_COOLDOWN_MS = 10_000;
const MAX_POSITION_WATCH_AGE_MS = 24 * 60 * 60 * 1000;
const ADMIN_SETTINGS_CACHE_TTL_MS = 60_000;

const atrCache = new Map<
  string,
  { atr: number; cachedAtMs: number }
>();
const trackedWebhookPositions = new Map<string, TrackedWebhookAtrPosition>();

let watcherTimer: ReturnType<typeof setInterval> | null = null;
let watcherTickInFlight = false;
let adminSlSettingsCache: {
  cachedAtMs: number;
  atrMultiplier: number;
  defaultSlPct: number;
} | null = null;

export function roundToOptionTick(value: number, tick = 0.05): number {
  const safeTick = Number.isFinite(tick) && tick >= 0.01 ? tick : 0.05;
  if (!Number.isFinite(value) || value <= 0) return safeTick;
  return Number(Math.max(safeTick, Math.round(value / safeTick) * safeTick).toFixed(2));
}

/**
 * Computes Wilder's 14-period Average True Range (ATR(14)) from OHLCV candles.
 * Uses standard Wilder smoothing when >= 15 candles exist, or SMA of True Range
 * when 2..14 valid candles exist so freshly listed intraday contracts still work.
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

function formatIstAngelCandleDate(date: Date): string {
  const ist = new Date(date.getTime() + 5.5 * 60 * 60 * 1000);
  const yyyy = ist.getUTCFullYear();
  const mm = String(ist.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(ist.getUTCDate()).padStart(2, '0');
  const hh = String(ist.getUTCHours()).padStart(2, '0');
  const min = String(ist.getUTCMinutes()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd} ${hh}:${min}`;
}

async function resolveAtrSlSettings(
  underlyingSymbol: string
): Promise<{ atrMultiplier: number; defaultSlPct: number }> {
  const globalRisk = getGlobalRiskProtectionConfig();
  const baseMultiplier =
    Number.isFinite(globalRisk.tslAtrMultiplier) && globalRisk.tslAtrMultiplier > 0
      ? Number(globalRisk.tslAtrMultiplier)
      : 1.5;

  const nowMs = Date.now();
  if (adminSlSettingsCache && nowMs - adminSlSettingsCache.cachedAtMs < ADMIN_SETTINGS_CACHE_TTL_MS) {
    return {
      atrMultiplier: adminSlSettingsCache.atrMultiplier,
      defaultSlPct: adminSlSettingsCache.defaultSlPct,
    };
  }

  let atrMultiplier = baseMultiplier;
  let defaultSlPct = 15; // Safe ProfitBull long-option default SL %

  try {
    const db = getAdminFirestore();
    if (db) {
      const snap = await db.collection(APP_CONFIG_COLLECTION).doc('global_admin_settings').get();
      if (snap.exists) {
        const data = snap.data() as Record<string, any>;
        const symKey = String(underlyingSymbol || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
        const customMult = Number(
          data?.symbolAtrMultipliers?.[symKey] ??
            data?.atrSlMultiplier ??
            data?.atr_sl_multiplier ??
            data?.tslAtrMultiplier
        );
        if (Number.isFinite(customMult) && customMult >= 0.5 && customMult <= 5) {
          atrMultiplier = customMult;
        }
        const customSlPct = Number(
          data?.symbolDefaultSlPct?.[symKey] ??
            data?.defaultSlPct ??
            data?.default_sl_pct ??
            data?.stopLossPct ??
            data?.stop_loss_pct
        );
        if (Number.isFinite(customSlPct) && customSlPct >= 1 && customSlPct <= 50) {
          defaultSlPct = customSlPct;
        }
      }
    }
  } catch {
    // Non-fatal: fall back cleanly to global risk config & 15% default
  }

  adminSlSettingsCache = {
    cachedAtMs: nowMs,
    atrMultiplier,
    defaultSlPct,
  };
  return { atrMultiplier, defaultSlPct };
}

/**
 * Fetches 5-minute historical candles from Angel One SmartAPI for the executed contract
 * (cached for 60s per exchange/symboltoken to respect Angel One rate limits) and computes ATR(14).
 */
export async function fetchSymbolAtr14(
  params: {
    exchange: 'NFO' | 'BFO' | 'MCX';
    symboltoken: string;
    tradingsymbol: string;
  },
  ctx?: AngelBrokerSessionContext
): Promise<number | null> {
  const cacheKey = `${params.exchange}:${params.symboltoken}`;
  const nowMs = Date.now();
  const cached = atrCache.get(cacheKey);
  if (cached && nowMs - cached.cachedAtMs < ATR_CACHE_TTL_MS) {
    return cached.atr;
  }

  try {
    // Request last ~3 trading days of 5-minute candles so early morning sessions still have >= 15 bars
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
    if (atr && atr > 0) {
      atrCache.set(cacheKey, { atr, cachedAtMs: nowMs });
      return atr;
    }
  } catch {
    // Handled cleanly by fallback SL %
  }

  return cached?.atr ?? null;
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
    initialSL: number;
    currentSL: number;
    highestLTP: number;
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
      initialSL: p.initialSL,
      currentSL: p.currentSL,
      highestLTP: p.highestLTP,
      atrSource: p.atrSource,
    })),
  };
}

/**
 * Periodic rate-limited trailing stop-loss loop for active TradingView webhook positions.
 * - Updates highestLTP as option price moves in favour.
 * - Computes newTrailSL = roundToTick(highestLTP - atrMultiplier * ATR(14)).
 * - Strictly upward-only: only modifies broker SL when newTrailSL > currentSL.
 */
async function tickWebhookAtrTsl(): Promise<void> {
  if (watcherTickInFlight || trackedWebhookPositions.size === 0) return;
  watcherTickInFlight = true;
  try {
    const nowMs = Date.now();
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

        // Refresh 5m ATR(14) smoothly via 60s cache (falls back to entry ATR)
        const latestAtr =
          pos.atrSource === 'ATR_14_5M'
            ? await fetchSymbolAtr14(
                {
                  exchange: pos.exchange,
                  symboltoken: pos.symboltoken,
                  tradingsymbol: pos.tradingsymbol,
                },
                pos.ctx
              )
            : null;
        const activeAtr = latestAtr && latestAtr > 0 ? latestAtr : pos.atr;
        if (latestAtr && latestAtr > 0) {
          pos.atr = latestAtr;
        }

        const rawTrailSL = pos.highestLTP - pos.atrMultiplier * activeAtr;
        const newTrailSL = roundToOptionTick(rawTrailSL, pos.tickSize);
        const maxSafeTrigger = roundToOptionTick(liveLtp - pos.tickSize, pos.tickSize);

        // Strictly upward-only (never lower SL) and never push trigger >= current LTP
        if (newTrailSL <= pos.currentSL + 0.009) {
          continue;
        }
        if (newTrailSL >= maxSafeTrigger) {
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
            newSL: newTrailSL,
            targetPrice: pos.targetPrice,
            entryPrice: pos.entryPrice,
          },
          pos.ctx
        );

        if (trailRes.alreadyExecutedOnBroker) {
          trackedWebhookPositions.delete(tradeId);
          continue;
        }

        if (trailRes.applied && trailRes.activeSL > oldSL + 0.009) {
          pos.currentSL = trailRes.activeSL;
          if (trailRes.slOrderId) {
            pos.slOrderId = trailRes.slOrderId;
          }
          console.log(
            `[WEBHOOK_ATR_TSL][MOVED] symbol=${pos.tradingsymbol} orderId=${pos.slOrderId || pos.entryOrderId} oldSL=${oldSL.toFixed(2)} newSL=${pos.currentSL.toFixed(2)} highestLTP=${pos.highestLTP.toFixed(2)} atr=${pos.atr.toFixed(2)}`
          );
        }
      } catch (err: any) {
        console.warn(
          `[WEBHOOK_ATR_TSL][TICK_WARN] symbol=${pos.tradingsymbol} orderId=${pos.entryOrderId} reason=${err?.message || String(err)}`
        );
      }

      // Brief pacing delay between open positions to avoid Angel One API bursts
      await new Promise((r) => setTimeout(r, 250));
    }
  } finally {
    watcherTickInFlight = false;
    stopWatcherLoopIfIdle();
  }
}

/**
 * Async post-entry registration for executed TradingView webhook BUY_CE / BUY_PE orders.
 * 1. Fetches actual executed fill avgPrice from Angel One order book (2 short retries, LTP fallback).
 * 2. Calculates ATR(14) on 5-minute Angel One historical candles (falls back to Admin default SL %).
 * 3. Computes initialSL = roundToTick(entryPrice - 1.5 * ATR) (configurable multiplier).
 * 4. Attaches fail-closed protective broker STOPLOSS_LIMIT order via placeInitialBrokerSlWithFailClosed.
 * 5. Registers the live position in the upward-only ATR trailing stop-loss watcher.
 */
export async function attachWebhookAtrSlAndRegisterTsl(
  params: AttachWebhookAtrSlParams,
  ctx?: AngelBrokerSessionContext
): Promise<void> {
  const tickSize = params.tickSize && params.tickSize >= 0.01 ? params.tickSize : 0.05;
  try {
    // 1. Fetch actual fill/average entry price (2 short retries if OMS pending; LTP fallback)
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

    // 2. Calculate 5m ATR(14) or fall back cleanly to configured default SL % from Admin Settings
    const { atrMultiplier, defaultSlPct } = await resolveAtrSlSettings(params.underlyingSymbol);
    const liveAtr = await fetchSymbolAtr14(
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

    if (liveAtr && liveAtr > 0) {
      effectiveAtr = liveAtr;
      initialSL = roundToOptionTick(entryPrice - atrMultiplier * effectiveAtr, tickSize);
    } else {
      atrSource = 'FALLBACK_SL_PCT';
      const fallbackDist = Math.max(tickSize, entryPrice * (defaultSlPct / 100));
      effectiveAtr = Number((fallbackDist / atrMultiplier).toFixed(4));
      initialSL = roundToOptionTick(entryPrice - fallbackDist, tickSize);
    }

    // Clamp initialSL strictly below entryPrice and >= 1 tick
    if (initialSL >= entryPrice) {
      initialSL = roundToOptionTick(Math.max(tickSize, entryPrice - tickSize), tickSize);
    }
    const targetPrice = roundToOptionTick(entryPrice + 2 * (entryPrice - initialSL), tickSize);
    const producttype: 'INTRADAY' | 'CARRYFORWARD' =
      params.producttype === 'CARRYFORWARD' ? 'CARRYFORWARD' : 'INTRADAY';

    // 3. Place fail-closed protective SL order using existing ProfitBull broker guard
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
        lots: params.lots,
        producttype,
        executionMode: params.executionMode,
        entryOrderId: params.entryOrderId,
        entryPrice,
        initialStopLoss: initialSL,
        targetPrice,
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
      `[WEBHOOK_ATR_SL][ATTACHED] symbol=${params.tradingsymbol} entryPrice=${entryPrice.toFixed(2)} atr=${effectiveAtr.toFixed(2)} initialSL=${activeSL.toFixed(2)} orderId=${params.entryOrderId} slOrderId=${slGuardRes.slOrderId || 'LOCAL'} source=${atrSource} mult=${atrMultiplier} fillSource=${fillInfo.source}`
    );

    // 4. Register in ProfitBull's upward-only ATR trailing SL watcher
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
      lots: params.lots,
      producttype,
      executionMode: params.executionMode,
      entryOrderId: params.entryOrderId,
      slOrderId: slGuardRes.slOrderId,
      entryPrice,
      atr: effectiveAtr,
      atrMultiplier,
      atrSource,
      initialSL: activeSL,
      currentSL: activeSL,
      highestLTP: entryPrice,
      targetPrice,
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
