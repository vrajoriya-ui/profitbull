import { angelBrokerService, type AngelBrokerSessionContext } from './angelBrokerService';
import {
  acquireExitLockAndCancelBrokerSl,
  placeInitialBrokerSlWithFailClosed,
  releaseExitLockAndFinalizeTrade,
  trailBrokerSlUpwardOnly,
} from './brokerStopLossGuard';
import { adminTradingStrategyStore } from './adminTradingStrategyStore';
import { getIstClockParts } from './globalRiskProtectionService';
import { getDb } from './db';

export interface OhlcvCandle {
  timestamp: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number;
}

export type WebhookSlExchange = 'NSE' | 'NFO' | 'BFO' | 'MCX';
export type WebhookSlSource = 'payload' | 'atr' | 'default';

export interface AttachWebhookAtrSlParams {
  tradeId: string;
  subscriberId: string;
  subscriberEmail: string;
  clientCode: string | null;
  exchange: WebhookSlExchange;
  tradingsymbol: string;
  symboltoken: string;
  underlyingSymbol: string;
  mappedAction: 'CE' | 'PE';
  side?: 'BUY' | 'SELL';
  quantity: number;
  lots: number;
  producttype?: 'INTRADAY' | 'CARRYFORWARD';
  executionMode: 'BROKER_LIVE' | 'PAPER_TRADING';
  entryOrderId: string;
  fallbackEntryPrice: number;
  payloadStopLoss?: number | null;
  tickSize?: number;
}

export interface AttachWebhookAtrSlResult {
  attached: boolean;
  protected: boolean;
  slOrderId: string | null;
  entryPrice: number;
  initialSl: number | null;
  source: WebhookSlSource | null;
  reason?: string;
}

interface TrackedWebhookAtrPosition {
  tradeId: string;
  subscriberId: string;
  subscriberEmail: string;
  clientCode: string | null;
  exchange: WebhookSlExchange;
  tradingsymbol: string;
  symboltoken: string;
  underlyingSymbol: string;
  side: 'BUY' | 'SELL';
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
  slSource: WebhookSlSource;
  initialSL: number;
  currentSL: number;
  highestLTP: number;
  lowestLTP: number;
  breakevenApplied: boolean;
  partialExitApplied: boolean;
  partialExitOrderId: string | null;
  tslStep: number;
  tickSize: number;
  lastModifyAtMs: number;
  registeredAtMs: number;
  ctx?: AngelBrokerSessionContext;
}

const INDICATOR_CACHE_TTL_MS = 60_000;
const TSL_POLL_INTERVAL_MS = 10_000;
const TSL_MODIFY_COOLDOWN_MS = 8_000;
const MAX_POSITION_WATCH_AGE_MS = 24 * 60 * 60 * 1000;

const indicatorCache = new Map<
  string,
  { atr: number | null; ema9: number | null; cachedAtMs: number }
>();
const trackedWebhookPositions = new Map<string, TrackedWebhookAtrPosition>();

let schemaReady = false;
let watcherTimer: ReturnType<typeof setInterval> | null = null;
let watcherTickInFlight = false;

function ensureTslTableSchema(): void {
  if (schemaReady) return;
  try {
    const db = getDb();
    db.exec(`
      CREATE TABLE IF NOT EXISTS webhook_tsl_positions (
        trade_id TEXT PRIMARY KEY,
        subscriber_id TEXT NOT NULL,
        subscriber_email TEXT NOT NULL,
        client_code TEXT,
        exchange TEXT NOT NULL,
        tradingsymbol TEXT NOT NULL,
        symboltoken TEXT NOT NULL,
        underlying_symbol TEXT NOT NULL,
        side TEXT NOT NULL DEFAULT 'BUY',
        quantity INTEGER NOT NULL,
        lots INTEGER NOT NULL,
        lot_size INTEGER NOT NULL,
        producttype TEXT NOT NULL DEFAULT 'INTRADAY',
        execution_mode TEXT NOT NULL DEFAULT 'BROKER_LIVE',
        entry_order_id TEXT NOT NULL,
        sl_order_id TEXT,
        entry_price REAL NOT NULL,
        initial_sl REAL NOT NULL,
        sl_price REAL NOT NULL,
        trailing_sl REAL NOT NULL,
        highest_price REAL NOT NULL,
        lowest_price REAL NOT NULL,
        risk_distance REAL NOT NULL,
        atr REAL NOT NULL,
        ema9 REAL,
        atr_multiplier REAL NOT NULL,
        sl_source TEXT NOT NULL DEFAULT 'atr',
        breakeven_applied INTEGER NOT NULL DEFAULT 0,
        partial_exit_applied INTEGER NOT NULL DEFAULT 0,
        partial_exit_order_id TEXT,
        tsl_step INTEGER NOT NULL DEFAULT 0,
        tick_size REAL NOT NULL DEFAULT 0.05,
        last_modify_at_ms INTEGER NOT NULL,
        registered_at_ms INTEGER NOT NULL,
        status TEXT NOT NULL DEFAULT 'OPEN',
        exit_order_id TEXT,
        closed_reason TEXT,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_webhook_tsl_status ON webhook_tsl_positions(status);
    `);
    try {
      db.exec(`ALTER TABLE webhook_tsl_positions ADD COLUMN tsl_step INTEGER NOT NULL DEFAULT 0;`);
    } catch {
      // Column already exists on migrated DB
    }
    schemaReady = true;
  } catch (err: any) {
    console.error(`[TSL_MONITOR][DB_SCHEMA_ERROR] reason=${err?.message || String(err)}`);
  }
}

function persistPositionToSqlite(
  pos: TrackedWebhookAtrPosition,
  status: 'OPEN' | 'CLOSED' = 'OPEN',
  exitOrderId: string | null = null,
  closedReason: string | null = null
): void {
  try {
    ensureTslTableSchema();
    const db = getDb();
    db.prepare(`
      INSERT INTO webhook_tsl_positions (
        trade_id, subscriber_id, subscriber_email, client_code, exchange,
        tradingsymbol, symboltoken, underlying_symbol, side, quantity, lots, lot_size,
        producttype, execution_mode, entry_order_id, sl_order_id,
        entry_price, initial_sl, sl_price, trailing_sl, highest_price, lowest_price,
        risk_distance, atr, ema9, atr_multiplier, sl_source,
        breakeven_applied, partial_exit_applied, partial_exit_order_id, tsl_step,
        tick_size, last_modify_at_ms, registered_at_ms,
        status, exit_order_id, closed_reason, updated_at
      ) VALUES (
        ?, ?, ?, ?, ?,
        ?, ?, ?, ?, ?, ?, ?,
        ?, ?, ?, ?,
        ?, ?, ?, ?, ?, ?,
        ?, ?, ?, ?, ?,
        ?, ?, ?, ?,
        ?, ?, ?,
        ?, ?, ?, ?
      )
      ON CONFLICT(trade_id) DO UPDATE SET
        quantity = excluded.quantity,
        lots = excluded.lots,
        sl_order_id = excluded.sl_order_id,
        sl_price = excluded.sl_price,
        trailing_sl = excluded.trailing_sl,
        highest_price = excluded.highest_price,
        lowest_price = excluded.lowest_price,
        atr = excluded.atr,
        ema9 = excluded.ema9,
        breakeven_applied = excluded.breakeven_applied,
        partial_exit_applied = excluded.partial_exit_applied,
        partial_exit_order_id = excluded.partial_exit_order_id,
        tsl_step = excluded.tsl_step,
        last_modify_at_ms = excluded.last_modify_at_ms,
        status = excluded.status,
        exit_order_id = COALESCE(excluded.exit_order_id, webhook_tsl_positions.exit_order_id),
        closed_reason = COALESCE(excluded.closed_reason, webhook_tsl_positions.closed_reason),
        updated_at = excluded.updated_at
    `).run(
      pos.tradeId,
      pos.subscriberId,
      pos.subscriberEmail,
      pos.clientCode,
      pos.exchange,
      pos.tradingsymbol,
      pos.symboltoken,
      pos.underlyingSymbol,
      pos.side,
      pos.quantity,
      pos.lots,
      pos.lotSize,
      pos.producttype,
      pos.executionMode,
      pos.entryOrderId,
      pos.slOrderId,
      pos.entryPrice,
      pos.initialSL,
      pos.currentSL,
      pos.currentSL,
      pos.highestLTP,
      pos.lowestLTP,
      pos.riskDistance,
      pos.atr,
      pos.ema9,
      pos.atrMultiplier,
      pos.slSource,
      pos.breakevenApplied ? 1 : 0,
      pos.partialExitApplied ? 1 : 0,
      pos.partialExitOrderId,
      Math.max(0, Math.floor(pos.tslStep || 0)),
      pos.tickSize,
      pos.lastModifyAtMs,
      pos.registeredAtMs,
      status,
      exitOrderId,
      closedReason,
      new Date().toISOString()
    );
  } catch (err: any) {
    console.error(
      `[TSL_MONITOR][DB_WRITE_ERROR] symbol=${pos.tradingsymbol} tradeId=${pos.tradeId} reason=${err?.message || String(err)}`
    );
  }
}

function buildBrokerCtx(
  subscriberId: string,
  subscriberEmail: string
): AngelBrokerSessionContext {
  const isAdmin =
    !subscriberEmail ||
    subscriberEmail.toLowerCase() === 'admin' ||
    subscriberId.toUpperCase() === 'ADMIN';
  return isAdmin ? { role: 'ADMIN' } : { role: 'SUBSCRIBER', subscriberEmail };
}

/**
 * Rehydrates all OPEN TradingView webhook SL/TSL positions from SQLite on server boot
 * so protective stop-losses & trailing stop-losses survive container restarts and logouts.
 */
export function hydrateWebhookAtrTslWatcherOnBoot(): number {
  let hydrated = 0;
  try {
    ensureTslTableSchema();
    const db = getDb();
    const cutoffMs = Date.now() - MAX_POSITION_WATCH_AGE_MS;
    const rows = db
      .prepare(`SELECT * FROM webhook_tsl_positions WHERE status = 'OPEN' ORDER BY registered_at_ms ASC`)
      .all() as Array<Record<string, any>>;

    for (const row of rows) {
      const registeredAtMs = Number(row.registered_at_ms || 0);
      if (registeredAtMs < cutoffMs) {
        db.prepare(
          `UPDATE webhook_tsl_positions SET status = 'CLOSED', closed_reason = 'EXPIRED_MAX_AGE', updated_at = ? WHERE trade_id = ?`
        ).run(new Date().toISOString(), String(row.trade_id));
        continue;
      }

      const rawEx = String(row.exchange || 'NFO').toUpperCase();
      const exchange: WebhookSlExchange =
        rawEx === 'MCX' ? 'MCX' : rawEx === 'BFO' ? 'BFO' : rawEx === 'NSE' ? 'NSE' : 'NFO';
      const side: 'BUY' | 'SELL' = String(row.side || 'BUY').toUpperCase() === 'SELL' ? 'SELL' : 'BUY';
      const rawSrc = String(row.sl_source || 'atr').toLowerCase();
      const slSource: WebhookSlSource =
        rawSrc === 'payload' || rawSrc === 'default' ? rawSrc : 'atr';
      const subscriberId = String(row.subscriber_id || 'ADMIN');
      const subscriberEmail = String(row.subscriber_email || '');

      const pos: TrackedWebhookAtrPosition = {
        tradeId: String(row.trade_id),
        subscriberId,
        subscriberEmail,
        clientCode: row.client_code ? String(row.client_code) : null,
        exchange,
        tradingsymbol: String(row.tradingsymbol),
        symboltoken: String(row.symboltoken),
        underlyingSymbol: String(row.underlying_symbol),
        side,
        quantity: Math.max(1, Number(row.quantity || 1)),
        lots: Math.max(1, Number(row.lots || 1)),
        lotSize: Math.max(1, Number(row.lot_size || 1)),
        producttype:
          String(row.producttype || 'INTRADAY').toUpperCase() === 'CARRYFORWARD'
            ? 'CARRYFORWARD'
            : 'INTRADAY',
        executionMode:
          String(row.execution_mode || 'BROKER_LIVE').toUpperCase() === 'PAPER_TRADING'
            ? 'PAPER_TRADING'
            : 'BROKER_LIVE',
        entryOrderId: String(row.entry_order_id),
        slOrderId: row.sl_order_id ? String(row.sl_order_id) : null,
        entryPrice: Number(row.entry_price || 0),
        initialSL: Number(row.initial_sl || row.sl_price || 0),
        currentSL: Number(row.trailing_sl || row.sl_price || row.initial_sl || 0),
        highestLTP: Number(row.highest_price || row.entry_price || 0),
        lowestLTP: Number(row.lowest_price || row.entry_price || 0),
        riskDistance: Math.max(0.05, Number(row.risk_distance || 0.05)),
        atr: Number(row.atr || 0),
        ema9: row.ema9 != null && Number.isFinite(Number(row.ema9)) ? Number(row.ema9) : null,
        atrMultiplier: Number(row.atr_multiplier || 1.5),
        slSource,
        breakevenApplied: Number(row.breakeven_applied || 0) === 1,
        partialExitApplied: Number(row.partial_exit_applied || 0) === 1,
        partialExitOrderId: row.partial_exit_order_id ? String(row.partial_exit_order_id) : null,
        tslStep: Math.max(0, Math.floor(Number(row.tsl_step || 0))),
        tickSize: Math.max(0.01, Number(row.tick_size || 0.05)),
        lastModifyAtMs: Number(row.last_modify_at_ms || 0),
        registeredAtMs,
        ctx: buildBrokerCtx(subscriberId, subscriberEmail),
      };

      trackedWebhookPositions.set(pos.tradeId, pos);
      hydrated += 1;
    }

    if (hydrated > 0) {
      ensureWatcherLoopRunning();
      console.log(`[TSL_MONITOR][HYDRATED] openPositions=${hydrated} pollMs=${TSL_POLL_INTERVAL_MS}`);
    }
  } catch (err: any) {
    console.error(`[TSL_MONITOR][HYDRATE_ERROR] reason=${err?.message || String(err)}`);
  }
  return hydrated;
}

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
    exchange: WebhookSlExchange;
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
    exchange: WebhookSlExchange;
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
  const existing = trackedWebhookPositions.get(tradeId);
  if (existing) {
    persistPositionToSqlite(existing, 'CLOSED', null, 'UNREGISTERED');
  }
  trackedWebhookPositions.delete(tradeId);
  stopWatcherLoopIfIdle();
}

export function getWebhookAtrSlWatcherStatus(): {
  running: boolean;
  trackedCount: number;
  positions: Array<{
    tradeId: string;
    symbol: string;
    side: 'BUY' | 'SELL';
    entryOrderId: string;
    slOrderId: string | null;
    entryPrice: number;
    atr: number;
    ema9: number | null;
    initialSL: number;
    currentSL: number;
    highestLTP: number;
    lowestLTP: number;
    breakevenApplied: boolean;
    partialExitApplied: boolean;
    tslStep: number;
    atrSource: string;
  }>;
} {
  return {
    running: Boolean(watcherTimer),
    trackedCount: trackedWebhookPositions.size,
    positions: Array.from(trackedWebhookPositions.values()).map((p) => ({
      tradeId: p.tradeId,
      symbol: p.tradingsymbol,
      side: p.side,
      entryOrderId: p.entryOrderId,
      slOrderId: p.slOrderId,
      entryPrice: p.entryPrice,
      atr: p.atr,
      ema9: p.ema9,
      initialSL: p.initialSL,
      currentSL: p.currentSL,
      highestLTP: p.highestLTP,
      lowestLTP: p.lowestLTP,
      breakevenApplied: p.breakevenApplied,
      partialExitApplied: p.partialExitApplied,
      tslStep: p.tslStep,
      atrSource: p.slSource,
    })),
  };
}

function getDefaultSlPctForSymbol(exchange: WebhookSlExchange, underlyingSymbol: string): number {
  const sym = underlyingSymbol.toUpperCase();
  if (exchange === 'NSE') return 1.5;
  if (sym.includes('NATURALGAS')) return 12;
  if (sym.includes('SENSEX')) return 15;
  if (sym.includes('BANKNIFTY')) return 15;
  if (sym.includes('NIFTY')) return 15;
  return 15;
}

/**
 * Triggers an immediate protective exit order when live LTP breaches `currentSL`,
 * checking broker SL fill status via atomic exit lock to avoid duplicate orders.
 */
async function triggerBreachExit(
  pos: TrackedWebhookAtrPosition,
  liveLtp: number,
  istDateStr: string
): Promise<void> {
  const exitSide: 'BUY' | 'SELL' = pos.side === 'BUY' ? 'SELL' : 'BUY';
  const lockRes = await acquireExitLockAndCancelBrokerSl(
    {
      tradeId: pos.tradeId,
      engine: 'TRADINGVIEW_WEBHOOK',
      tradingsymbol: pos.tradingsymbol,
      slOrderId: pos.slOrderId,
      reason: `TSL_BREACH_LTP_${liveLtp.toFixed(2)}_SL_${pos.currentSL.toFixed(2)}`,
      executionMode: pos.executionMode,
    },
    pos.ctx
  );

  if (lockRes.alreadyExecutedByBrokerSl) {
    const exitId = lockRes.slOrderId || pos.slOrderId || 'BROKER_SL_FILLED';
    console.log(
      `[TSL_MONITOR][TRIGGERED] symbol=${pos.tradingsymbol} ltp=${liveLtp.toFixed(2)} slPrice=${pos.currentSL.toFixed(2)} exitOrderId=${exitId}`
    );
    await releaseExitLockAndFinalizeTrade(pos.tradeId, {
      status: 'SL_HIT',
      brokerSLStatus: 'SL_HIT',
      exitOrderId: exitId,
      exitPrice: lockRes.averagePrice || liveLtp,
      exitReason: 'BROKER_SL_FILLED',
    });
    persistPositionToSqlite(pos, 'CLOSED', exitId, 'BROKER_SL_FILLED');
    const isWin =
      pos.side === 'BUY'
        ? pos.currentSL > pos.entryPrice + pos.tickSize * 2
        : pos.currentSL < pos.entryPrice - pos.tickSize * 2;
    const isBe = Math.abs(pos.currentSL - pos.entryPrice) <= pos.tickSize * 2;
    adminTradingStrategyStore.recordTradeOutcome(istDateStr, isWin ? 'WIN' : isBe ? 'BREAKEVEN' : 'SL');
    trackedWebhookPositions.delete(pos.tradeId);
    return;
  }

  if (!lockRes.acquired) {
    return;
  }

  let exitOrderId: string | null = null;
  let exitErr: string | null = null;
  try {
    const exitRes = await angelBrokerService.placeOrderLive(
      {
        symbol: pos.tradingsymbol,
        symboltoken: pos.symboltoken,
        side: exitSide,
        quantity: pos.quantity,
        lots: pos.lots,
        exchange: pos.exchange,
        variety: 'NORMAL',
        producttype: pos.producttype,
        duration: 'DAY',
        ordertype: 'MARKET',
        orderPurpose: 'SL_EXIT',
        idempotencyKey: `TSL-EXIT-${pos.tradeId}`,
      },
      pos.ctx
    );
    if (exitRes.success && exitRes.orderId) {
      exitOrderId = exitRes.orderId;
    } else {
      exitErr = exitRes.message || exitRes.errorCode || 'TSL exit rejected by broker';
    }
  } catch (err: any) {
    exitErr = err?.message || String(err);
  }

  if (exitOrderId) {
    console.log(
      `[TSL_MONITOR][TRIGGERED] symbol=${pos.tradingsymbol} ltp=${liveLtp.toFixed(2)} slPrice=${pos.currentSL.toFixed(2)} exitOrderId=${exitOrderId}`
    );
    await releaseExitLockAndFinalizeTrade(pos.tradeId, {
      status: 'SL_HIT',
      brokerSLStatus: 'SL_HIT',
      exitOrderId,
      exitPrice: liveLtp,
      exitReason: `TSL breach at LTP ${liveLtp.toFixed(2)} (SL ${pos.currentSL.toFixed(2)})`,
    });
    persistPositionToSqlite(pos, 'CLOSED', exitOrderId, 'TSL_BREACH_EXIT_PLACED');
    const isWin =
      pos.side === 'BUY'
        ? pos.currentSL > pos.entryPrice + pos.tickSize * 2
        : pos.currentSL < pos.entryPrice - pos.tickSize * 2;
    const isBe = Math.abs(pos.currentSL - pos.entryPrice) <= pos.tickSize * 2;
    adminTradingStrategyStore.recordTradeOutcome(istDateStr, isWin ? 'WIN' : isBe ? 'BREAKEVEN' : 'SL');
    trackedWebhookPositions.delete(pos.tradeId);
  } else {
    console.error(
      `[TSL_MONITOR][TRIGGERED] symbol=${pos.tradingsymbol} ltp=${liveLtp.toFixed(2)} slPrice=${pos.currentSL.toFixed(2)} exitOrderId=FAILED reason=${exitErr || 'UNKNOWN'}`
    );
    await releaseExitLockAndFinalizeTrade(pos.tradeId, {
      status: 'OPEN',
      lastSlError: exitErr || 'TSL breach exit failed; will retry on next poll',
    });
  }
}

/**
 * Periodic rate-limited trade management & trailing stop-loss loop driven directly
 * by unified `admin_config/trading_strategy` (`global_strategy`):
 * 1. Immediate breach detection & protective exit order across NSE, NFO, BFO, MCX.
 * 2. Auto Breakeven at configured R:R (default 1:1 R:R).
 * 3. Partial Profit Exit (default 50% qty at 1:2 R:R), letting runner trail uncapped.
 * 4. Strict upward-only (BUY) / downward-only (SELL) Trailing SL persisted to SQLite on every ratchet.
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
        persistPositionToSqlite(pos, 'CLOSED', null, 'EXPIRED_MAX_AGE');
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

        let extremaChanged = false;
        if (liveLtp > pos.highestLTP) {
          pos.highestLTP = Number(liveLtp.toFixed(2));
          extremaChanged = true;
        }
        if (pos.lowestLTP <= 0 || liveLtp < pos.lowestLTP) {
          pos.lowestLTP = Number(liveLtp.toFixed(2));
          extremaChanged = true;
        }
        if (extremaChanged) {
          persistPositionToSqlite(pos, 'OPEN');
        }

        // 0. IMMEDIATE SL / TSL BREACH CHECK (handles gaps, fast moves, or rejected/local SL)
        const isBreached =
          pos.side === 'BUY' ? liveLtp <= pos.currentSL : liveLtp >= pos.currentSL;
        if (isBreached) {
          await triggerBreachExit(pos, liveLtp, istDateStr);
          continue;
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

        // 1. PARTIAL PROFIT EXIT (default: book 50% qty at 1:2 R:R; runner trails uncapped)
        const partialTriggerPrice =
          pos.side === 'BUY'
            ? pos.entryPrice + pos.riskDistance * globalCfg.partialExitTriggerRr
            : pos.entryPrice - pos.riskDistance * globalCfg.partialExitTriggerRr;
        const hitPartialTrigger =
          pos.side === 'BUY' ? liveLtp >= partialTriggerPrice : liveLtp <= partialTriggerPrice;
        if (
          globalCfg.partialExitEnabled &&
          !pos.partialExitApplied &&
          pos.lots >= 2 &&
          hitPartialTrigger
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
                side: pos.side === 'BUY' ? 'SELL' : 'BUY',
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
              persistPositionToSqlite(pos, 'OPEN');
              adminTradingStrategyStore.recordTradeOutcome(istDateStr, 'WIN');
              console.log(
                `[WEBHOOK_PARTIAL_EXIT][BOOKED] symbol=${pos.tradingsymbol} exitLots=${exitLots} exitQty=${exitQty} runnerQty=${pos.quantity} ltp=${liveLtp.toFixed(2)} orderId=${partialRes.orderId} rr=1:${globalCfg.partialExitTriggerRr}`
              );
            }
          }
        }

        // 2. COMPUTE MONOTONIC CANDIDATE SL (Upward-only for BUY, Downward-only for SELL)
        let candidateSL = pos.currentSL;
        let isStrictlyBetter = false;

        if (pos.side === 'BUY') {
          const maxSafeTrigger = roundToOptionTick(liveLtp - pos.tickSize, pos.tickSize);
          const beTriggerPrice = pos.entryPrice + pos.riskDistance * globalCfg.breakevenTriggerRr;
          if (
            globalCfg.autoBreakevenEnabled &&
            !pos.breakevenApplied &&
            pos.highestLTP >= beTriggerPrice
          ) {
            const beFloor = roundToOptionTick(pos.entryPrice + pos.tickSize, pos.tickSize);
            if (beFloor > candidateSL && beFloor < maxSafeTrigger) {
              candidateSL = beFloor;
            }
          }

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

          if (modeTrail > candidateSL && modeTrail < maxSafeTrigger) {
            candidateSL = modeTrail;
          }
          isStrictlyBetter = candidateSL > pos.currentSL + 0.009 && candidateSL < maxSafeTrigger;
        } else {
          const minSafeTrigger = roundToOptionTick(liveLtp + pos.tickSize, pos.tickSize);
          const beTriggerPrice = pos.entryPrice - pos.riskDistance * globalCfg.breakevenTriggerRr;
          if (
            globalCfg.autoBreakevenEnabled &&
            !pos.breakevenApplied &&
            pos.lowestLTP <= beTriggerPrice
          ) {
            const beCeil = roundToOptionTick(
              Math.max(pos.tickSize, pos.entryPrice - pos.tickSize),
              pos.tickSize
            );
            if (beCeil < candidateSL && beCeil > minSafeTrigger) {
              candidateSL = beCeil;
            }
          }

          const atrTrail = roundToOptionTick(
            pos.lowestLTP + globalCfg.trailingAtrMultiplier * activeAtr,
            pos.tickSize
          );
          const ema9Trail =
            pos.ema9 && pos.ema9 > 0 ? roundToOptionTick(pos.ema9, pos.tickSize) : null;
          let modeTrail = atrTrail;
          if (globalCfg.trailingSlMode === 'EMA9' && ema9Trail) {
            modeTrail = ema9Trail;
          } else if (globalCfg.trailingSlMode === 'ATR_OR_EMA9' && ema9Trail) {
            modeTrail = Math.min(atrTrail, ema9Trail);
          }

          if (modeTrail < candidateSL && modeTrail > minSafeTrigger) {
            candidateSL = modeTrail;
          }
          isStrictlyBetter = candidateSL < pos.currentSL - 0.009 && candidateSL > minSafeTrigger;
        }

        if (!isStrictlyBetter) {
          continue;
        }
        if (nowMs - pos.lastModifyAtMs < TSL_MODIFY_COOLDOWN_MS) {
          continue;
        }

        const oldSL = pos.currentSL;
        pos.lastModifyAtMs = nowMs;

        // Modify live broker SL order if we hold a broker slOrderId; otherwise ratchet tracked local SL
        if (pos.slOrderId && pos.executionMode === 'BROKER_LIVE') {
          const trailRes = await trailBrokerSlUpwardOnly(
            {
              tradeId: pos.tradeId,
              engine: 'TRADINGVIEW_WEBHOOK',
              subscriberId: pos.subscriberId,
              subscriberEmail: pos.subscriberEmail,
              clientCode: pos.clientCode,
              exchange: pos.exchange === 'NSE' ? 'NFO' : pos.exchange,
              tradingsymbol: pos.tradingsymbol,
              symboltoken: pos.symboltoken,
              side: pos.side,
              quantity: pos.quantity,
              lots: pos.lots,
              producttype: pos.producttype,
              executionMode: pos.executionMode,
              existingOrderId: pos.slOrderId,
              currentActiveSL: oldSL,
              newSL: candidateSL,
              targetPrice: 0,
              entryPrice: pos.entryPrice,
            },
            pos.ctx
          );

          if (trailRes.alreadyExecutedOnBroker) {
            console.log(
              `[TSL_MONITOR][TRIGGERED] symbol=${pos.tradingsymbol} ltp=${liveLtp.toFixed(2)} slPrice=${pos.currentSL.toFixed(2)} exitOrderId=${trailRes.slOrderId || pos.slOrderId}`
            );
            persistPositionToSqlite(pos, 'CLOSED', trailRes.slOrderId || pos.slOrderId, 'BROKER_SL_FILLED');
            const isWin =
              pos.side === 'BUY'
                ? pos.currentSL > pos.entryPrice + pos.tickSize * 2
                : pos.currentSL < pos.entryPrice - pos.tickSize * 2;
            const isBe = Math.abs(pos.currentSL - pos.entryPrice) <= pos.tickSize * 2;
            adminTradingStrategyStore.recordTradeOutcome(
              istDateStr,
              isWin ? 'WIN' : isBe ? 'BREAKEVEN' : 'SL'
            );
            trackedWebhookPositions.delete(tradeId);
            continue;
          }

          if (trailRes.applied) {
            pos.currentSL = trailRes.activeSL;
            if (trailRes.slOrderId) {
              pos.slOrderId = trailRes.slOrderId;
            }
          } else {
            // Keep monotonic tracked local SL so breach protection still fires immediately on reversal
            pos.currentSL = candidateSL;
          }
        } else {
          pos.currentSL = candidateSL;
        }

        if (
          (pos.side === 'BUY' && pos.currentSL >= pos.entryPrice) ||
          (pos.side === 'SELL' && pos.currentSL <= pos.entryPrice)
        ) {
          pos.breakevenApplied = true;
        }

        pos.tslStep = Math.max(0, Math.floor(pos.tslStep || 0)) + 1;
        persistPositionToSqlite(pos, 'OPEN');
        console.log(
          `[TV_WEBHOOK][TSL_UPDATE] symbol=${pos.tradingsymbol} ltp=${liveLtp.toFixed(2)} oldSl=${oldSL.toFixed(2)} newSl=${pos.currentSL.toFixed(2)} tslStep=${pos.tslStep} slOrderId=${pos.slOrderId || 'LOCAL'}`
        );
        console.log(
          `[TSL_MONITOR][RATCHET] symbol=${pos.tradingsymbol} ltp=${liveLtp.toFixed(2)} oldSl=${oldSL.toFixed(2)} newSl=${pos.currentSL.toFixed(2)}`
        );
      } catch (err: any) {
        console.warn(
          `[TSL_MONITOR][TICK_WARN] symbol=${pos.tradingsymbol} orderId=${pos.entryOrderId} reason=${err?.message || String(err)}`
        );
      }

      await new Promise((r) => setTimeout(r, 200));
    }
  } finally {
    watcherTickInFlight = false;
    stopWatcherLoopIfIdle();
  }
}

/**
 * Post-entry protective SL placement & TSL registration for executed TradingView webhook orders.
 * Called awaited (NOT fire-and-forget setImmediate) so Cloud Run never throttles CPU before SL is placed.
 * Priority: payload `sl`/`stopLoss` -> 5m ATR(14) -> configured default percentage.
 * Persists initial SL and every subsequent TSL ratchet to SQLite `webhook_tsl_positions`.
 */
export async function attachWebhookAtrSlAndRegisterTsl(
  params: AttachWebhookAtrSlParams,
  ctx?: AngelBrokerSessionContext
): Promise<AttachWebhookAtrSlResult> {
  const tickSize = params.tickSize && params.tickSize >= 0.01 ? params.tickSize : 0.05;
  const side: 'BUY' | 'SELL' = params.side === 'SELL' ? 'SELL' : 'BUY';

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
      const reason = `Entry order status is ${fillInfo.status}`;
      console.warn(
        `[TV_WEBHOOK][SL_FAILED] symbol=${params.tradingsymbol} reason=${reason} brokerResponse=${JSON.stringify(fillInfo)}`
      );
      return {
        attached: false,
        protected: false,
        slOrderId: null,
        entryPrice: 0,
        initialSl: null,
        source: null,
        reason,
      };
    }

    let entryPrice =
      fillInfo.avgPrice > 0
        ? fillInfo.avgPrice
        : params.fallbackEntryPrice > 0
        ? Number(params.fallbackEntryPrice.toFixed(2))
        : 0;

    if (entryPrice <= 0) {
      const liveFallbackLtp = await angelBrokerService
        .fetchLiveLtp(params.exchange, params.tradingsymbol, params.symboltoken, ctx)
        .catch(() => null);
      if (liveFallbackLtp && liveFallbackLtp > 0) {
        entryPrice = Number(liveFallbackLtp.toFixed(2));
      }
    }

    if (entryPrice <= 0) {
      const reason = 'Unable to determine executed entry price (avgPrice/LTP unavailable)';
      console.error(
        `[TV_WEBHOOK][SL_FAILED] symbol=${params.tradingsymbol} reason=${reason} brokerResponse=${JSON.stringify(fillInfo)}`
      );
      return {
        attached: false,
        protected: false,
        slOrderId: null,
        entryPrice: 0,
        initialSl: null,
        source: null,
        reason,
      };
    }

    const filledQuantity =
      fillInfo.filledQuantity > 0 ? fillInfo.filledQuantity : Math.max(1, params.quantity);
    const safeLots = Math.max(1, Math.floor(params.lots || 1));
    const lotSize = Math.max(1, Math.round(filledQuantity / safeLots));

    // Unified global strategy parameters (initial SL ATR multiplier, trailing mode, etc.)
    const globalCfg = adminTradingStrategyStore.getGlobalStrategy();
    const atrMultiplier = globalCfg.initialSlAtrMultiplier || 1.5;
    const defaultSlPct = getDefaultSlPctForSymbol(params.exchange, params.underlyingSymbol);

    const ind = await fetchSymbolAtrAndEma9(
      {
        exchange: params.exchange,
        symboltoken: params.symboltoken,
        tradingsymbol: params.tradingsymbol,
      },
      ctx
    );

    let slSource: WebhookSlSource;
    let effectiveAtr: number;
    let initialSL: number;

    const payloadSlNum =
      typeof params.payloadStopLoss === 'number' &&
      Number.isFinite(params.payloadStopLoss) &&
      params.payloadStopLoss > 0
        ? roundToOptionTick(params.payloadStopLoss, tickSize)
        : null;
    const payloadSlValidSide =
      payloadSlNum !== null &&
      (side === 'BUY' ? payloadSlNum < entryPrice : payloadSlNum > entryPrice);

    if (payloadSlValidSide && payloadSlNum !== null) {
      slSource = 'payload';
      initialSL = payloadSlNum;
      const dist = Math.max(tickSize, Math.abs(entryPrice - initialSL));
      effectiveAtr = ind.atr && ind.atr > 0 ? ind.atr : Number((dist / atrMultiplier).toFixed(4));
    } else if (ind.atr && ind.atr > 0) {
      slSource = 'atr';
      effectiveAtr = ind.atr;
      initialSL =
        side === 'BUY'
          ? roundToOptionTick(entryPrice - atrMultiplier * effectiveAtr, tickSize)
          : roundToOptionTick(entryPrice + atrMultiplier * effectiveAtr, tickSize);
    } else {
      slSource = 'default';
      const fallbackDist = Math.max(tickSize, entryPrice * (defaultSlPct / 100));
      effectiveAtr = Number((fallbackDist / atrMultiplier).toFixed(4));
      initialSL =
        side === 'BUY'
          ? roundToOptionTick(entryPrice - fallbackDist, tickSize)
          : roundToOptionTick(entryPrice + fallbackDist, tickSize);
    }

    if (side === 'BUY' && initialSL >= entryPrice) {
      initialSL = roundToOptionTick(Math.max(tickSize, entryPrice - tickSize), tickSize);
    } else if (side === 'SELL' && initialSL <= entryPrice) {
      initialSL = roundToOptionTick(entryPrice + tickSize, tickSize);
    }

    const riskDistance = Math.max(tickSize, Number(Math.abs(entryPrice - initialSL).toFixed(2)));
    const producttype: 'INTRADAY' | 'CARRYFORWARD' =
      params.producttype === 'CARRYFORWARD' ? 'CARRYFORWARD' : 'INTRADAY';

    const SL_MAX_ATTEMPTS = 3;
    let slGuardRes: Awaited<ReturnType<typeof placeInitialBrokerSlWithFailClosed>> | null = null;
    let lastSlThrowReason: string | null = null;

    for (let attempt = 1; attempt <= SL_MAX_ATTEMPTS; attempt++) {
      try {
        slGuardRes = await placeInitialBrokerSlWithFailClosed(
          {
            tradeId: params.tradeId,
            engine: 'TRADINGVIEW_WEBHOOK',
            subscriberId: params.subscriberId,
            subscriberEmail: params.subscriberEmail,
            clientCode: params.clientCode,
            exchange: params.exchange === 'NSE' ? 'NFO' : params.exchange,
            tradingsymbol: params.tradingsymbol,
            symboltoken: params.symboltoken,
            side,
            quantity: filledQuantity,
            lots: safeLots,
            producttype,
            executionMode: params.executionMode,
            entryOrderId: params.entryOrderId,
            entryPrice,
            initialStopLoss: initialSL,
            targetPrice: 0,
            entryFillAlreadyVerified: fillInfo.status === 'COMPLETE',
          },
          ctx
        );
        lastSlThrowReason = null;
        if (slGuardRes.protected || slGuardRes.emergencyExitTriggered) {
          break;
        }
        const retryReason = slGuardRes.errorMessage || `status=${slGuardRes.brokerSLStatus}`;
        if (attempt < SL_MAX_ATTEMPTS) {
          console.warn(
            `[TV_WEBHOOK][SL_RETRY] symbol=${params.tradingsymbol} attempt=${attempt}/${SL_MAX_ATTEMPTS} reason=${retryReason}`
          );
          await new Promise((r) => setTimeout(r, 1000));
        }
      } catch (slAttemptErr: any) {
        lastSlThrowReason = slAttemptErr?.message || String(slAttemptErr);
        if (attempt < SL_MAX_ATTEMPTS) {
          console.warn(
            `[TV_WEBHOOK][SL_RETRY] symbol=${params.tradingsymbol} attempt=${attempt}/${SL_MAX_ATTEMPTS} reason=${lastSlThrowReason}`
          );
          await new Promise((r) => setTimeout(r, 1000));
        }
      }
    }

    const finalSlGuardRes: Awaited<ReturnType<typeof placeInitialBrokerSlWithFailClosed>> =
      slGuardRes ?? {
        protected: false,
        isBrokerOrder: false,
        slOrderId: null,
        activeSL: initialSL,
        brokerSLStatus: 'MISSING_ALERT',
        retryCount: SL_MAX_ATTEMPTS,
        emergencyExitTriggered: false,
        emergencyExitOrderId: null,
        emergencyExitSucceeded: false,
        errorMessage: lastSlThrowReason || 'SL placement failed after 3 attempts',
      };

    const activeSL = finalSlGuardRes.activeSL || initialSL;
    const basePos: TrackedWebhookAtrPosition = {
      tradeId: params.tradeId,
      subscriberId: params.subscriberId,
      subscriberEmail: params.subscriberEmail,
      clientCode: params.clientCode,
      exchange: params.exchange,
      tradingsymbol: params.tradingsymbol,
      symboltoken: params.symboltoken,
      underlyingSymbol: params.underlyingSymbol,
      side,
      quantity: filledQuantity,
      lots: safeLots,
      lotSize,
      producttype,
      executionMode: params.executionMode,
      entryOrderId: params.entryOrderId,
      slOrderId: finalSlGuardRes.slOrderId || null,
      entryPrice,
      riskDistance,
      atr: effectiveAtr,
      ema9: ind.ema9,
      atrMultiplier,
      slSource,
      initialSL: activeSL,
      currentSL: activeSL,
      highestLTP: entryPrice,
      lowestLTP: entryPrice,
      breakevenApplied: false,
      partialExitApplied: false,
      partialExitOrderId: null,
      tslStep: 0,
      tickSize,
      lastModifyAtMs: Date.now(),
      registeredAtMs: Date.now(),
      ctx,
    };

    if (!finalSlGuardRes.protected || finalSlGuardRes.emergencyExitTriggered) {
      const reason =
        finalSlGuardRes.errorMessage ||
        lastSlThrowReason ||
        (finalSlGuardRes.emergencyExitTriggered
          ? `Fail-closed emergency exit triggered (${finalSlGuardRes.emergencyExitOrderId || 'FAILED'})`
          : `Broker SL status ${finalSlGuardRes.brokerSLStatus}`);
      console.error(
        `[TV_WEBHOOK][SL_FAIL] symbol=${params.tradingsymbol} reason=${reason}`
      );
      console.error(
        `[TV_WEBHOOK][SL_FAILED] symbol=${params.tradingsymbol} reason=${reason} brokerResponse=${JSON.stringify({
          protected: finalSlGuardRes.protected,
          brokerSLStatus: finalSlGuardRes.brokerSLStatus,
          retryCount: finalSlGuardRes.retryCount,
          emergencyExitTriggered: finalSlGuardRes.emergencyExitTriggered,
          emergencyExitOrderId: finalSlGuardRes.emergencyExitOrderId,
          errorMessage: finalSlGuardRes.errorMessage,
        })}`
      );

      if (finalSlGuardRes.emergencyExitTriggered && finalSlGuardRes.emergencyExitSucceeded) {
        persistPositionToSqlite(
          basePos,
          'CLOSED',
          finalSlGuardRes.emergencyExitOrderId || null,
          'FAIL_CLOSED_EMERGENCY_EXIT'
        );
        return {
          attached: false,
          protected: false,
          slOrderId: null,
          entryPrice,
          initialSl: activeSL,
          source: slSource,
          reason,
        };
      }

      // Position is still open on broker without a resting SL order -> keep local SQLite tracker
      // active so the TSL monitor watches live LTP and fires an immediate exit on breach.
      basePos.slOrderId = null;
      trackedWebhookPositions.set(params.tradeId, basePos);
      persistPositionToSqlite(basePos, 'OPEN');
      ensureWatcherLoopRunning();
      return {
        attached: true,
        protected: false,
        slOrderId: null,
        entryPrice,
        initialSl: activeSL,
        source: slSource,
        reason,
      };
    }

    console.log(
      `[TV_WEBHOOK][SL_OK] symbol=${params.tradingsymbol} entryPrice=${entryPrice.toFixed(2)} slPrice=${activeSL.toFixed(2)} slOrderId=${finalSlGuardRes.slOrderId || 'LOCAL'} source=${slSource}`
    );
    console.log(
      `[TV_WEBHOOK][SL_PLACED] symbol=${params.tradingsymbol} entryPrice=${entryPrice.toFixed(2)} slPrice=${activeSL.toFixed(2)} slOrderId=${finalSlGuardRes.slOrderId || 'LOCAL'} source=${slSource}`
    );

    trackedWebhookPositions.set(params.tradeId, basePos);
    persistPositionToSqlite(basePos, 'OPEN');
    ensureWatcherLoopRunning();

    return {
      attached: true,
      protected: true,
      slOrderId: finalSlGuardRes.slOrderId || null,
      entryPrice,
      initialSl: activeSL,
      source: slSource,
    };
  } catch (err: any) {
    const reason = err?.message || String(err);
    console.error(
      `[TV_WEBHOOK][SL_FAIL] symbol=${params.tradingsymbol} reason=${reason}`
    );
    console.error(
      `[TV_WEBHOOK][SL_FAILED] symbol=${params.tradingsymbol} reason=${reason} brokerResponse=${JSON.stringify({
        error: reason,
        code: err?.code || null,
      })}`
    );
    return {
      attached: false,
      protected: false,
      slOrderId: null,
      entryPrice: 0,
      initialSl: null,
      source: null,
      reason,
    };
  }
}
