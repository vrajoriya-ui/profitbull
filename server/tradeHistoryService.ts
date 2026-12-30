import crypto from 'crypto';
import { getDb } from './db';
import { calculateFOCharges, isMcxCommoditySymbol } from '../src/utils/optionUtils';
import {
  getIstDayBoundsMs,
  isClosedTradeStatus,
  readClosedTradesFromFirestore,
  toSubscriberTradeRecord,
  writeClosedTradeToFirestore,
} from './tradeHistoryFirestoreStore';
import type {
  AlgoTradeOrder,
  DailyPerformanceRecord,
  DailyPerformanceSummaryMetrics,
  DailyTradeDisplayStatus,
  DailyTradingRecordItem,
  PerformanceDayAggregate,
  SubscriberTradeRecord,
  TradeDirectionType,
  AdminTradeHistoryFilter,
  AdminTradeHistoryResponse,
  AdminTradeHistorySubscriberOption,
  TradingHistorySummary,
  SubscriptionSessionResponse,
} from '../src/types/scanner';

function formatTradeDuration(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds) || seconds < 0) return '—';
  const total = Math.max(0, Math.floor(seconds));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h}h ${m}m ${s}s`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

function parseIstClockSeconds(clockStr?: string | null): number | null {
  if (!clockStr) return null;
  const match = String(clockStr).match(/(\d{1,2}):(\d{2})(?::(\d{2}))?/);
  if (!match) return null;
  return Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3] || 0);
}

function resolveDisplayStatus(rawStatus: string): DailyTradeDisplayStatus {
  const s = String(rawStatus || '').toUpperCase().trim();
  if (s === 'OPEN') return 'Open';
  if (s === 'TARGET_HIT' || s === 'TARGET HIT') return 'Target Hit';
  if (s === 'SL_HIT' || s === 'STOP_LOSS' || s === 'STOP LOSS' || s === 'SCRATCH / STOP') return 'Stop Loss';
  return 'Closed';
}

function resolveInstrumentCategory(
  symbol: string,
  metaCategory?: unknown
): 'NIFTY' | 'BANK NIFTY' | 'Stock F&O' | 'Commodity F&O' {
  const sym = String(symbol || '').toUpperCase().trim();
  const cat = String(metaCategory || '').toUpperCase().trim();
  if (cat === 'COMMODITY' || cat === 'MCX' || isMcxCommoditySymbol(sym)) return 'Commodity F&O';
  if (cat === 'NIFTY' || sym === 'NIFTY' || sym === 'NIFTY 50') return 'NIFTY';
  if (cat === 'BANKNIFTY' || sym === 'BANKNIFTY' || sym === 'BANK NIFTY') return 'BANK NIFTY';
  return 'Stock F&O';
}

function shiftIstDateDays(baseDateStr: string, daysDelta: number): string {
  const [y, m, d] = baseDateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, (m || 1) - 1, d || 1));
  dt.setUTCDate(dt.getUTCDate() + daysDelta);
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(dt.getUTCDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

function getISTDateAndTime(): { tradeDate: string; tradeTime: string } {
  const now = new Date();
  const utcTs = now.getTime() + now.getTimezoneOffset() * 60000;
  const ist = new Date(utcTs + 330 * 60000);
  const yyyy = ist.getFullYear();
  const mm = String(ist.getMonth() + 1).padStart(2, '0');
  const dd = String(ist.getDate()).padStart(2, '0');
  const hh = String(ist.getHours()).padStart(2, '0');
  const min = String(ist.getMinutes()).padStart(2, '0');
  const ss = String(ist.getSeconds()).padStart(2, '0');
  return {
    tradeDate: `${yyyy}-${mm}-${dd}`,
    tradeTime: `${hh}:${min}:${ss} IST`,
  };
}

function parseJsonSafe(raw?: string | null): Record<string, unknown> | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

const ARCHIVED_HISTORICAL_RECORDS: Array<{
  id: string;
  date: string;
  symbol: string;
  name: string;
  bias: 'BULLISH WATCHLIST' | 'BEARISH WATCHLIST';
  alertType: 'BUY CALL BREAKOUT' | 'BUY PUT BREAKDOWN';
  alertTime: string;
  alertPrice: number;
  referenceLevel: number;
  dayHigh: number;
  dayLow: number;
  maxFavorableGainPct: number;
  closePrice: number;
  quantity: number;
  pnl: number;
  outcome: 'TARGET HIT' | 'PARTIAL GAIN' | 'SCRATCH / STOP' | 'TRAILED';
}> = [
  {
    id: 'perf-1',
    date: '2026-11-03',
    symbol: 'TATAMOTORS',
    name: 'Tata Motors Ltd.',
    bias: 'BULLISH WATCHLIST',
    alertType: 'BUY CALL BREAKOUT',
    alertTime: '09:27:14 IST',
    alertPrice: 948.5,
    referenceLevel: 946.0,
    dayHigh: 974.2,
    dayLow: 943.0,
    maxFavorableGainPct: 2.71,
    closePrice: 968.8,
    quantity: 105,
    pnl: 2131.5,
    outcome: 'TARGET HIT',
  },
  {
    id: 'perf-2',
    date: '2026-11-03',
    symbol: 'BEL',
    name: 'Bharat Electronics Ltd.',
    bias: 'BULLISH WATCHLIST',
    alertType: 'BUY CALL BREAKOUT',
    alertTime: '09:29:40 IST',
    alertPrice: 298.2,
    referenceLevel: 297.0,
    dayHigh: 306.5,
    dayLow: 296.5,
    maxFavorableGainPct: 2.78,
    closePrice: 304.1,
    quantity: 335,
    pnl: 1976.5,
    outcome: 'TARGET HIT',
  },
  {
    id: 'perf-3',
    date: '2026-11-02',
    symbol: 'INDUSINDBK',
    name: 'IndusInd Bank Ltd.',
    bias: 'BEARISH WATCHLIST',
    alertType: 'BUY PUT BREAKDOWN',
    alertTime: '09:31:05 IST',
    alertPrice: 1042.0,
    referenceLevel: 1045.0,
    dayHigh: 1046.0,
    dayLow: 1012.0,
    maxFavorableGainPct: 2.88,
    closePrice: 1018.5,
    quantity: 95,
    pnl: 2232.5,
    outcome: 'TARGET HIT',
  },
  {
    id: 'perf-4',
    date: '2026-11-02',
    symbol: 'DIXON',
    name: 'Dixon Technologies',
    bias: 'BULLISH WATCHLIST',
    alertType: 'BUY CALL BREAKOUT',
    alertTime: '09:26:12 IST',
    alertPrice: 15480.0,
    referenceLevel: 15420.0,
    dayHigh: 15820.0,
    dayLow: 15400.0,
    maxFavorableGainPct: 2.19,
    closePrice: 15710.0,
    quantity: 6,
    pnl: 1380.0,
    outcome: 'PARTIAL GAIN',
  },
  {
    id: 'perf-5',
    date: '2026-10-31',
    symbol: 'TRENT',
    name: 'Trent Ltd.',
    bias: 'BULLISH WATCHLIST',
    alertType: 'BUY CALL BREAKOUT',
    alertTime: '09:28:55 IST',
    alertPrice: 6985.0,
    referenceLevel: 6950.0,
    dayHigh: 7190.0,
    dayLow: 6935.0,
    maxFavorableGainPct: 2.93,
    closePrice: 7140.0,
    quantity: 14,
    pnl: 2170.0,
    outcome: 'TARGET HIT',
  },
];

class TradeHistoryService {
  constructor() {
    getDb();
    this.seedArchivedHistoricalRecords();
  }

  // Preserves pre-update historical trade records inside the Admin database while marking them
  // archived (`is_archived_pre_reset = 1`) so subscriber pages start completely clean.
  private seedArchivedHistoricalRecords(): void {
    const db = getDb();
    const stmt = db.prepare(
      `INSERT OR IGNORE INTO Subscriber_Trade_History
       (id, subscriber_id, subscriber_name, subscriber_email, subscriber_mobile, symbol, stock_name, option_symbol,
        trade_type, quantity, entry_price, exit_price, pnl, pnl_percent, trade_date, trade_time, trade_status,
        execution_mode, broker_order_id, instrument_type, option_type, is_archived_pre_reset, metadata_json, created_at, updated_at)
       VALUES (?, 'ARCHIVE_SYSTEM', 'Pre-Update System Archive', NULL, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'HISTORICAL_ARCHIVE', NULL, 'EQUITY', ?, 1, ?, ?, ?)`
    );

    for (const rec of ARCHIVED_HISTORICAL_RECORDS) {
      const tradeType: TradeDirectionType = rec.alertType === 'BUY CALL BREAKOUT' ? 'BUY' : 'SELL';
      const optionType = tradeType === 'BUY' ? 'CE' : 'PE';
      const pnlPct = Number(
        (
          ((tradeType === 'BUY' ? rec.closePrice - rec.alertPrice : rec.alertPrice - rec.closePrice) /
            Math.max(0.01, rec.alertPrice)) *
          100
        ).toFixed(2)
      );
      const iso = `${rec.date}T09:30:00.000Z`;
      stmt.run(
        rec.id,
        rec.symbol,
        rec.name,
        rec.symbol,
        tradeType,
        rec.quantity,
        rec.alertPrice,
        rec.closePrice,
        rec.pnl,
        pnlPct,
        rec.date,
        rec.alertTime,
        rec.outcome,
        optionType,
        JSON.stringify({
          bias: rec.bias,
          alertType: rec.alertType,
          referenceLevel: rec.referenceLevel,
          dayHigh: rec.dayHigh,
          dayLow: rec.dayLow,
          maxFavorableGainPct: rec.maxFavorableGainPct,
          outcome: rec.outcome,
        }),
        iso,
        iso
      );
    }
  }

  private mapRow(row: any): SubscriberTradeRecord {
    return {
      id: row.id,
      subscriberId: row.subscriber_id,
      subscriberName: row.subscriber_name,
      subscriberEmail: row.subscriber_email || null,
      subscriberMobile: row.subscriber_mobile || null,
      symbol: row.symbol,
      stockName: row.stock_name,
      optionSymbol: row.option_symbol || null,
      tradeType: (row.trade_type === 'SELL' ? 'SELL' : 'BUY') as TradeDirectionType,
      quantity: Number(row.quantity || 0),
      entryPrice: Number(row.entry_price || 0),
      exitPrice: row.exit_price === null || row.exit_price === undefined ? null : Number(row.exit_price),
      pnl: Number(row.pnl || 0),
      pnlPercent: Number(row.pnl_percent || 0),
      tradeDate: row.trade_date,
      tradeTime: row.trade_time,
      tradeStatus: row.trade_status,
      executionMode: row.execution_mode || 'PAPER_TRADING',
      brokerOrderId: row.broker_order_id || null,
      instrumentType: row.instrument_type || null,
      optionType: row.option_type || null,
      isArchivedPreReset: Boolean(row.is_archived_pre_reset),
      metadata: parseJsonSafe(row.metadata_json),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  private computeSummary(trades: SubscriberTradeRecord[]): TradingHistorySummary {
    const openTrades = trades.filter((t) => t.tradeStatus === 'OPEN').length;
    const closedList = trades.filter((t) => t.tradeStatus !== 'OPEN');
    const winningTrades = closedList.filter((t) => t.pnl > 0).length;
    const losingTrades = closedList.filter((t) => t.pnl < 0).length;
    const totalPnl = Number(trades.reduce((acc, t) => acc + t.pnl, 0).toFixed(2));
    return {
      totalTrades: trades.length,
      openTrades,
      closedTrades: closedList.length,
      winningTrades,
      losingTrades,
      totalPnl,
    };
  }

  private resolveSubscriberProfile(params: {
    subscriberId?: string | null;
    email?: string | null;
    fullName?: string | null;
    mobileNumber?: string | null;
  }): {
    subscriberId: string;
    subscriberName: string;
    subscriberEmail: string | null;
    subscriberMobile: string | null;
  } {
    const db = getDb();
    let userRow: any = null;
    if (params.subscriberId) {
      userRow = db.prepare('SELECT id, email, full_name, phone FROM Users WHERE id = ?').get(params.subscriberId);
    }
    if (!userRow && params.email) {
      userRow = db
        .prepare('SELECT id, email, full_name, phone FROM Users WHERE email = ?')
        .get(params.email.trim().toLowerCase());
    }
    if (!userRow) {
      const err: any = new Error('Subscriber account not found for trade mapping.');
      err.statusCode = 404;
      throw err;
    }

    const approved = db
      .prepare('SELECT full_name, mobile_number FROM Approved_Emails WHERE email = ?')
      .get(userRow.email) as { full_name?: string | null; mobile_number?: string | null } | undefined;

    const subscriberMobile = userRow.phone || approved?.mobile_number || params.mobileNumber || null;
    const subscriberName =
      params.fullName?.trim() ||
      approved?.full_name ||
      userRow.full_name ||
      subscriberMobile ||
      userRow.email;

    return {
      subscriberId: userRow.id,
      subscriberName,
      subscriberEmail: userRow.email,
      subscriberMobile,
    };
  }

  public recordTrade(params: {
    id?: string;
    subscriberId?: string | null;
    subscriberEmail?: string | null;
    subscriberName?: string | null;
    subscriberMobile?: string | null;
    symbol: string;
    stockName?: string;
    optionSymbol?: string | null;
    tradeType: 'BUY' | 'SELL';
    quantity: number;
    entryPrice: number;
    exitPrice?: number | null;
    tradeDate?: string;
    tradeTime?: string;
    tradeStatus?: string;
    executionMode?: string;
    brokerOrderId?: string | null;
    instrumentType?: 'ATM_OPTION' | 'EQUITY' | string | null;
    optionType?: 'CE' | 'PE' | string | null;
    metadata?: Record<string, unknown> | null;
  }): SubscriberTradeRecord {
    const profile = this.resolveSubscriberProfile({
      subscriberId: params.subscriberId,
      email: params.subscriberEmail,
      fullName: params.subscriberName,
      mobileNumber: params.subscriberMobile,
    });

    const cleanSymbol = String(params.symbol || '')
      .trim()
      .toUpperCase()
      .replace(/[^A-Z0-9._-]/g, '');
    if (!cleanSymbol) {
      const err: any = new Error('Valid stock symbol is required.');
      err.statusCode = 400;
      throw err;
    }

    const tradeType: TradeDirectionType =
      String(params.tradeType || '').toUpperCase() === 'SELL' ? 'SELL' : 'BUY';
    const quantity = Math.floor(Number(params.quantity || 0));
    const entryPrice = Number(params.entryPrice || 0);

    if (!Number.isFinite(quantity) || quantity <= 0) {
      const err: any = new Error('Trade quantity must be a positive integer.');
      err.statusCode = 400;
      throw err;
    }
    if (!Number.isFinite(entryPrice) || entryPrice <= 0) {
      const err: any = new Error('Valid entry price (> 0) is required.');
      err.statusCode = 400;
      throw err;
    }

    const hasExit =
      params.exitPrice !== undefined &&
      params.exitPrice !== null &&
      Number.isFinite(Number(params.exitPrice)) &&
      Number(params.exitPrice) > 0;
    const exitPrice = hasExit ? Number(Number(params.exitPrice).toFixed(2)) : null;

    const rawDiff =
      exitPrice !== null
        ? tradeType === 'BUY'
          ? exitPrice - entryPrice
          : entryPrice - exitPrice
        : 0;
    const pnl = exitPrice !== null ? Number((rawDiff * quantity).toFixed(2)) : 0;
    const pnlPercent =
      exitPrice !== null ? Number(((rawDiff / Math.max(0.01, entryPrice)) * 100).toFixed(2)) : 0;

    const istNow = getISTDateAndTime();
    const tradeDate = params.tradeDate?.trim() || istNow.tradeDate;
    const tradeTime = params.tradeTime?.trim() || istNow.tradeTime;
    const tradeStatus =
      params.tradeStatus?.trim().toUpperCase() ||
      (exitPrice !== null ? (pnl >= 0 ? 'TARGET_HIT' : 'SL_HIT') : 'OPEN');

    const nowIso = new Date().toISOString();
    const id = params.id?.trim() || `trd_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    const stockName = String(params.stockName || cleanSymbol).trim();
    const executionMode = String(params.executionMode || 'PAPER_TRADING').trim().toUpperCase();

    const db = getDb();
    db.prepare(
      `INSERT INTO Subscriber_Trade_History
       (id, subscriber_id, subscriber_name, subscriber_email, subscriber_mobile, symbol, stock_name, option_symbol,
        trade_type, quantity, entry_price, exit_price, pnl, pnl_percent, trade_date, trade_time, trade_status,
        execution_mode, broker_order_id, instrument_type, option_type, is_archived_pre_reset, metadata_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`
    ).run(
      id,
      profile.subscriberId,
      profile.subscriberName,
      profile.subscriberEmail,
      profile.subscriberMobile,
      cleanSymbol,
      stockName,
      params.optionSymbol || null,
      tradeType,
      quantity,
      Number(entryPrice.toFixed(2)),
      exitPrice,
      pnl,
      pnlPercent,
      tradeDate,
      tradeTime,
      tradeStatus,
      executionMode,
      params.brokerOrderId || null,
      params.instrumentType || 'EQUITY',
      params.optionType || (tradeType === 'BUY' ? 'CE' : 'PE'),
      params.metadata ? JSON.stringify(params.metadata) : null,
      nowIso,
      nowIso
    );

    const row = db.prepare('SELECT * FROM Subscriber_Trade_History WHERE id = ?').get(id);
    return this.mapRow(row);
  }

  public getTradeById(tradeId: string): SubscriberTradeRecord | null {
    const db = getDb();
    const row = db.prepare('SELECT * FROM Subscriber_Trade_History WHERE id = ?').get(tradeId);
    return row ? this.mapRow(row) : null;
  }

  public getTradeByIdForSession(
    tradeId: string,
    session: SubscriptionSessionResponse
  ): SubscriberTradeRecord {
    const trade = this.getTradeById(tradeId);
    if (!trade) {
      const err: any = new Error('Trade record not found.');
      err.statusCode = 404;
      err.errorCode = 'TRADE_NOT_FOUND';
      throw err;
    }

    if (session.role !== 'ADMIN') {
      if (!session.subscriberId || trade.subscriberId !== session.subscriberId || trade.isArchivedPreReset) {
        const err: any = new Error('Access denied: You can only view your own trading history.');
        err.statusCode = 403;
        err.errorCode = 'TRADE_ACCESS_DENIED';
        throw err;
      }
    }

    return trade;
  }

  public getSubscriberTrades(params: {
    session: SubscriptionSessionResponse;
    requestedSubscriberId?: string;
    symbol?: string;
    tradeType?: string;
    dateFrom?: string;
    dateTo?: string;
    pnlFilter?: string;
  }): { trades: SubscriberTradeRecord[]; summary: TradingHistorySummary } {
    const { session, requestedSubscriberId } = params;

    // Strictly reject any attempt by a subscriber to query another subscriber's ID
    if (
      session.role !== 'ADMIN' &&
      requestedSubscriberId &&
      requestedSubscriberId !== session.subscriberId
    ) {
      const err: any = new Error('Access denied: Subscribers can only access their own trading history.');
      err.statusCode = 403;
      err.errorCode = 'TRADE_ACCESS_DENIED';
      throw err;
    }

    const effectiveSubscriberId =
      session.role === 'ADMIN' && requestedSubscriberId
        ? requestedSubscriberId
        : session.subscriberId || '';

    if (!effectiveSubscriberId) {
      return {
        trades: [],
        summary: {
          totalTrades: 0,
          openTrades: 0,
          closedTrades: 0,
          winningTrades: 0,
          losingTrades: 0,
          totalPnl: 0,
        },
      };
    }

    const where: string[] = ['subscriber_id = ?'];
    const args: Array<string | number> = [effectiveSubscriberId];

    // Keep subscriber's own historical records (including pre-reset) while strictly isolating by subscriber_id

    if (params.symbol && params.symbol.trim() && params.symbol.trim().toUpperCase() !== 'ALL') {
      where.push('UPPER(symbol) = UPPER(?)');
      args.push(params.symbol.trim());
    }
    if (params.tradeType === 'BUY' || params.tradeType === 'SELL') {
      where.push('trade_type = ?');
      args.push(params.tradeType);
    }
    if (params.dateFrom && params.dateFrom.trim()) {
      where.push('trade_date >= ?');
      args.push(params.dateFrom.trim());
    }
    if (params.dateTo && params.dateTo.trim()) {
      where.push('trade_date <= ?');
      args.push(params.dateTo.trim());
    }
    if (params.pnlFilter === 'PROFIT') {
      where.push('pnl > 0');
    } else if (params.pnlFilter === 'LOSS') {
      where.push('pnl < 0');
    } else if (params.pnlFilter === 'BREAKEVEN') {
      where.push('pnl = 0');
    }

    const db = getDb();
    const rows = db
      .prepare(
        `SELECT * FROM Subscriber_Trade_History
         WHERE ${where.join(' AND ')}
         ORDER BY trade_date DESC, created_at DESC`
      )
      .all(...args) as any[];

    const trades = rows.map((r) => this.mapRow(r));
    return {
      trades,
      summary: this.computeSummary(trades),
    };
  }

  private static readonly ANGEL_API_ONLY_SQL =
    `execution_mode = 'BROKER_LIVE' AND is_archived_pre_reset = 0 AND broker_order_id IS NOT NULL AND TRIM(broker_order_id) != '' AND broker_order_id NOT LIKE 'PAPER-%' AND broker_order_id NOT LIKE 'AO-ORD-%'`;

  public getSubscriberPerformanceRecords(
    subscriberId: string | null | undefined,
    isAdmin: boolean
  ): DailyPerformanceRecord[] {
    const db = getDb();
    let rows: any[] = [];

    if (isAdmin) {
      rows = db
        .prepare(
          `SELECT * FROM Subscriber_Trade_History
           WHERE trade_status != 'OPEN' AND ${TradeHistoryService.ANGEL_API_ONLY_SQL}
           ORDER BY trade_date DESC, created_at DESC
           LIMIT 200`
        )
        .all() as any[];
    } else if (subscriberId) {
      rows = db
        .prepare(
          `SELECT * FROM Subscriber_Trade_History
           WHERE subscriber_id = ? AND trade_status != 'OPEN' AND ${TradeHistoryService.ANGEL_API_ONLY_SQL}
           ORDER BY trade_date DESC, created_at DESC`
        )
        .all(subscriberId) as any[];
    }

    return rows.map((r) => {
      const meta = parseJsonSafe(r.metadata_json) || {};
      const isBuy = r.trade_type !== 'SELL';
      const entryPrice = Number(r.entry_price || 0);
      const exitPrice = Number(r.exit_price ?? entryPrice);
      const rawStatus = String(r.trade_status || '').toUpperCase();
      let outcome: DailyPerformanceRecord['outcome'] = 'PARTIAL GAIN';
      if (rawStatus === 'TARGET HIT' || rawStatus === 'TARGET_HIT') {
        outcome = 'TARGET HIT';
      } else if (rawStatus === 'SL_HIT' || rawStatus === 'SCRATCH / STOP') {
        outcome = 'SCRATCH / STOP';
      } else if (rawStatus === 'TRAILED') {
        outcome = 'TRAILED';
      }

      return {
        id: r.id,
        date: r.trade_date,
        symbol: r.symbol,
        name: r.stock_name,
        bias:
          (meta.bias as any) || (isBuy ? 'BULLISH WATCHLIST' : 'BEARISH WATCHLIST'),
        alertType:
          (meta.alertType as any) || (isBuy ? 'BUY CALL BREAKOUT' : 'BUY PUT BREAKDOWN'),
        alertTime: r.trade_time,
        alertPrice: entryPrice,
        referenceLevel: Number(meta.referenceLevel ?? entryPrice),
        dayHigh: Number(meta.dayHigh ?? Math.max(entryPrice, exitPrice)),
        dayLow: Number(meta.dayLow ?? Math.min(entryPrice, exitPrice)),
        maxFavorableGainPct: Number(meta.maxFavorableGainPct ?? Math.max(0, Number(r.pnl_percent || 0))),
        closePrice: exitPrice,
        quantity: Number(r.quantity || 0),
        pnl: Number(r.pnl || 0),
        outcome,
      };
    });
  }

  public mapRowToDailyTradingRecord(row: any): DailyTradingRecordItem {
    const meta = parseJsonSafe(row.metadata_json) || {};
    const entryPrice = Number(row.entry_price || 0);
    const exitPrice =
      row.exit_price !== null && row.exit_price !== undefined ? Number(row.exit_price) : null;
    const quantity = Number(row.quantity || 0);
    const lotSize = Number(meta.lotSize || quantity || 1);
    const lots = Number(meta.numberOfLots || (lotSize > 0 ? Math.max(1, Math.round(quantity / lotSize)) : 1));
    const tradeVolume = Number(meta.tradeVolume || quantity);
    const targetPrice =
      typeof meta.targetPrice === 'number' && Number.isFinite(meta.targetPrice)
        ? Number(meta.targetPrice)
        : null;
    const stopLossPrice =
      typeof meta.stopLossPrice === 'number' && Number.isFinite(meta.stopLossPrice)
        ? Number(meta.stopLossPrice)
        : null;

    let riskRewardRatio =
      typeof meta.riskRewardRatio === 'number' && Number.isFinite(meta.riskRewardRatio)
        ? Number(meta.riskRewardRatio)
        : 2.0;
    if (
      (meta.riskRewardRatio === undefined || meta.riskRewardRatio === null) &&
      targetPrice !== null &&
      stopLossPrice !== null &&
      entryPrice > 0
    ) {
      const risk = Math.abs(entryPrice - stopLossPrice);
      const reward = Math.abs(targetPrice - entryPrice);
      if (risk > 0) riskRewardRatio = Number((reward / risk).toFixed(2));
    }

    const grossPnl =
      typeof meta.grossPnl === 'number' && Number.isFinite(meta.grossPnl)
        ? Number(meta.grossPnl)
        : Number(row.pnl || 0);
    const chargesTotal =
      typeof meta.chargesTotal === 'number' && Number.isFinite(meta.chargesTotal)
        ? Number(meta.chargesTotal)
        : 0;
    const netPnl =
      typeof meta.netPnl === 'number' && Number.isFinite(meta.netPnl)
        ? Number(meta.netPnl)
        : Number(row.pnl || 0);

    const rawTime = String(row.trade_time || '');
    const timeParts = rawTime.split('→').map((p) => p.trim());
    const entryTime = timeParts[0] || rawTime;
    const exitTime =
      row.trade_status === 'OPEN' ? null : timeParts[1] || (exitPrice !== null ? entryTime : null);

    let durationSeconds: number | null =
      typeof meta.durationSeconds === 'number' && Number.isFinite(meta.durationSeconds)
        ? Number(meta.durationSeconds)
        : null;

    if (durationSeconds === null) {
      if (row.trade_status === 'OPEN') {
        const entryIso = typeof meta.entryTimestampIso === 'string' ? meta.entryTimestampIso : row.created_at;
        const parsed = entryIso ? Date.parse(entryIso) : NaN;
        if (Number.isFinite(parsed)) {
          durationSeconds = Math.max(0, Math.round((Date.now() - parsed) / 1000));
        }
      } else {
        const entryIso = typeof meta.entryTimestampIso === 'string' ? meta.entryTimestampIso : row.created_at;
        const exitIso = typeof meta.exitTimestampIso === 'string' ? meta.exitTimestampIso : row.updated_at;
        const eMs = entryIso ? Date.parse(entryIso) : NaN;
        const xMs = exitIso ? Date.parse(exitIso) : NaN;
        if (Number.isFinite(eMs) && Number.isFinite(xMs) && xMs > eMs) {
          durationSeconds = Math.max(1, Math.round((xMs - eMs) / 1000));
        } else {
          const s1 = parseIstClockSeconds(entryTime);
          const s2 = parseIstClockSeconds(exitTime);
          if (s1 !== null && s2 !== null && s2 >= s1) {
            durationSeconds = Math.max(1, s2 - s1);
          }
        }
      }
    }

    const tradeDuration =
      row.trade_status === 'OPEN'
        ? `${formatTradeDuration(durationSeconds)} (live)`
        : typeof meta.tradeDuration === 'string' && meta.tradeDuration !== '—'
        ? meta.tradeDuration
        : formatTradeDuration(durationSeconds);

    const optTypeRaw = String(row.option_type || '').toUpperCase();
    const optionType: 'CE' | 'PE' | 'FUT' | 'EQ' =
      optTypeRaw === 'CE' ? 'CE' : optTypeRaw === 'PE' ? 'PE' : optTypeRaw === 'FUT' ? 'FUT' : 'EQ';

    return {
      id: row.id,
      subscriberId: row.subscriber_id,
      subscriberName: row.subscriber_name,
      subscriberMobile: row.subscriber_mobile || null,
      tradeDate: row.trade_date,
      tradeTime: rawTime,
      entryTime,
      exitTime,
      instrumentCategory: resolveInstrumentCategory(row.symbol, meta.underlyingCategory),
      instrumentName: row.stock_name || row.symbol,
      symbol: row.symbol,
      optionSymbol: row.option_symbol || null,
      optionType,
      direction: (row.trade_type === 'SELL' ? 'SELL' : 'BUY') as 'BUY' | 'SELL',
      entryPrice,
      exitPrice,
      quantity,
      lots,
      lotSize,
      tradeVolume,
      targetPrice,
      stopLossPrice,
      pnl: Number(netPnl.toFixed(2)),
      grossPnl: Number(grossPnl.toFixed(2)),
      chargesTotal: Number(chargesTotal.toFixed(2)),
      pnlPercent: Number(row.pnl_percent || 0),
      riskRewardRatio,
      tradeStatus: row.trade_status,
      displayStatus: resolveDisplayStatus(row.trade_status),
      durationSeconds,
      tradeDuration,
      executionMode: row.execution_mode || 'PAPER_TRADING',
      brokerOrderId: row.broker_order_id || null,
      exitBrokerOrderId: typeof meta.exitBrokerOrderId === 'string' ? meta.exitBrokerOrderId : null,
      exitBrokerVerified: Boolean(meta.exitBrokerVerified),
      isTop2HighVolume: Boolean(meta.isTop2HighVolume),
      volumeRank: typeof meta.volumeRank === 'number' ? meta.volumeRank : null,
      isRecoveredHistorical:
        Boolean(row.is_archived_pre_reset) ||
        String(row.execution_mode || '').toUpperCase() === 'HISTORICAL_ARCHIVE',
      orderBookStatus: typeof meta.orderBookStatus === 'string' ? (meta.orderBookStatus as any) : null,
      orderBookSyncedAt: typeof meta.orderBookSyncedAt === 'string' ? meta.orderBookSyncedAt : null,
      orderBookText: typeof meta.orderBookText === 'string' ? meta.orderBookText : null,
    };
  }

  private computePerformanceSummary(
    records: DailyTradingRecordItem[],
    period: 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'ALL',
    dateLabel: string
  ): DailyPerformanceSummaryMetrics {
    const openRecords = records.filter((r) => r.displayStatus === 'Open');
    const openTrades = openRecords.length;
    const closed = records.filter((r) => r.displayStatus !== 'Open');
    const winningTrades = closed.filter((r) => r.pnl > 0).length;
    const losingTrades = closed.filter((r) => r.pnl < 0).length;
    const targetHitTrades = records.filter((r) => r.displayStatus === 'Target Hit').length;
    const stopLossTrades = records.filter((r) => r.displayStatus === 'Stop Loss').length;

    const totalProfit = Number(
      closed
        .filter((r) => r.pnl > 0)
        .reduce((acc, r) => acc + r.pnl, 0)
        .toFixed(2)
    );
    const totalLoss = Number(
      Math.abs(
        closed
          .filter((r) => r.pnl < 0)
          .reduce((acc, r) => acc + r.pnl, 0)
      ).toFixed(2)
    );
    const realizedPnl = Number((totalProfit - totalLoss).toFixed(2));
    const unrealizedPnl = Number(
      openRecords.reduce((acc, r) => acc + r.pnl, 0).toFixed(2)
    );
    const netPnl = Number((realizedPnl + unrealizedPnl).toFixed(2));
    const winRatePct =
      closed.length > 0 ? Number(((winningTrades / closed.length) * 100).toFixed(1)) : 0;

    const rrValues = records
      .map((r) => r.riskRewardRatio)
      .filter((v) => Number.isFinite(v) && v > 0);
    const avgRiskRewardRatio =
      rrValues.length > 0
        ? Number((rrValues.reduce((a, b) => a + b, 0) / rrValues.length).toFixed(2))
        : 2.0;

    const totalTradedVolume = records.reduce((acc, r) => acc + (Number(r.tradeVolume) || 0), 0);

    return {
      period,
      dateLabel,
      totalTrades: records.length,
      openTrades,
      closedTrades: closed.length,
      winningTrades,
      losingTrades,
      targetHitTrades,
      stopLossTrades,
      winRatePct,
      totalProfit,
      totalLoss,
      realizedPnl,
      unrealizedPnl,
      netPnl,
      avgRiskRewardRatio,
      totalTradedVolume,
    };
  }

  public getPerformanceDashboardData(params: {
    session: SubscriptionSessionResponse;
    period?: 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'ALL';
    date?: string;
    dateFrom?: string;
    dateTo?: string;
    subscriberId?: string;
    includeArchived?: boolean;
  }): {
    todayDate: string;
    firstTradeDate: string | null;
    period: 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'ALL';
    selectedDate: string | null;
    todaySummary: DailyPerformanceSummaryMetrics;
    periodSummary: DailyPerformanceSummaryMetrics;
    allTimeSummary: DailyPerformanceSummaryMetrics;
    dailyBreakdown: PerformanceDayAggregate[];
    records: DailyTradingRecordItem[];
  } {
    const { session } = params;
    const isAdmin = session.role === 'ADMIN';
    const ist = getISTDateAndTime();
    const todayDate = ist.tradeDate;
    const period: 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'ALL' =
      params.period === 'WEEKLY' || params.period === 'MONTHLY' || params.period === 'ALL'
        ? params.period
        : 'DAILY';

    if (!isAdmin && params.subscriberId && params.subscriberId !== session.subscriberId) {
      const err: any = new Error('Access denied: Subscribers can only view their own performance records.');
      err.statusCode = 403;
      err.errorCode = 'TRADE_ACCESS_DENIED';
      throw err;
    }

    // My Trading Performance · Daily Performance Summary captures Angel One API live trade records ONLY
    const db = getDb();
    const baseWhere: string[] = [TradeHistoryService.ANGEL_API_ONLY_SQL];
    const baseArgs: Array<string | number> = [];

    if (!isAdmin) {
      if (!session.subscriberId) {
        const empty = this.computePerformanceSummary([], period, todayDate);
        const emptyAll = this.computePerformanceSummary([], 'ALL', 'From Day One');
        return {
          todayDate,
          firstTradeDate: null,
          period,
          selectedDate: params.date || null,
          todaySummary: this.computePerformanceSummary([], 'DAILY', todayDate),
          periodSummary: empty,
          allTimeSummary: emptyAll,
          dailyBreakdown: [],
          records: [],
        };
      }
      baseWhere.push('subscriber_id = ?');
      baseArgs.push(session.subscriberId);
    } else {
      if (params.subscriberId && params.subscriberId !== 'ALL') {
        baseWhere.push('subscriber_id = ?');
        baseArgs.push(params.subscriberId);
      }
    }

    const baseClause = baseWhere.join(' AND ');

    // Load complete historical ledger from Day One to power Today Summary, All-Time Summary, and Day-Wise Breakdown
    const allHistoryRows = db
      .prepare(
        `SELECT * FROM Subscriber_Trade_History
         WHERE ${baseClause}
         ORDER BY trade_date DESC, created_at DESC
         LIMIT 2500`
      )
      .all(...baseArgs) as any[];
    const allHistoryRecords = allHistoryRows.map((r) => this.mapRowToDailyTradingRecord(r));

    const firstTradeDate =
      allHistoryRecords.length > 0
        ? allHistoryRecords.reduce(
            (min, rec) => (rec.tradeDate && rec.tradeDate < min ? rec.tradeDate : min),
            allHistoryRecords[0].tradeDate
          )
        : null;

    const todayRecords = allHistoryRecords.filter((rec) => rec.tradeDate === todayDate);
    const todaySummary = this.computePerformanceSummary(todayRecords, 'DAILY', todayDate);
    const allTimeLabel = firstTradeDate ? `Day 1 (${firstTradeDate}) to ${todayDate}` : 'All Recorded Sessions';
    const allTimeSummary = this.computePerformanceSummary(allHistoryRecords, 'ALL', allTimeLabel);

    const periodWhere = [...baseWhere];
    const periodArgs = [...baseArgs];
    let dateLabel = todayDate;

    // Only apply single-date filter when in DAILY mode (or explicit date range) so Weekly/Monthly/All never get locked to one date
    const cleanDate = period === 'DAILY' && params.date?.trim() ? params.date.trim() : null;
    if (cleanDate) {
      periodWhere.push('trade_date = ?');
      periodArgs.push(cleanDate);
      dateLabel = cleanDate;
    } else if (params.dateFrom?.trim() || params.dateTo?.trim()) {
      if (params.dateFrom?.trim()) {
        periodWhere.push('trade_date >= ?');
        periodArgs.push(params.dateFrom.trim());
      }
      if (params.dateTo?.trim()) {
        periodWhere.push('trade_date <= ?');
        periodArgs.push(params.dateTo.trim());
      }
      dateLabel = `${params.dateFrom || firstTradeDate || 'Day 1'} to ${params.dateTo || todayDate}`;
    } else if (period === 'DAILY') {
      periodWhere.push('trade_date = ?');
      periodArgs.push(todayDate);
      dateLabel = todayDate;
    } else if (period === 'WEEKLY') {
      const weekStart = shiftIstDateDays(todayDate, -6);
      periodWhere.push('trade_date >= ?');
      periodArgs.push(weekStart);
      dateLabel = `${weekStart} to ${todayDate}`;
    } else if (period === 'MONTHLY') {
      const monthStart = shiftIstDateDays(todayDate, -29);
      periodWhere.push('trade_date >= ?');
      periodArgs.push(monthStart);
      dateLabel = `${monthStart} to ${todayDate}`;
    } else {
      dateLabel = allTimeLabel;
    }

    const periodClause = periodWhere.length > 0 ? periodWhere.join(' AND ') : '1 = 1';
    const periodRows = db
      .prepare(
        `SELECT * FROM Subscriber_Trade_History
         WHERE ${periodClause}
         ORDER BY trade_date DESC, created_at DESC
         LIMIT 2000`
      )
      .all(...periodArgs) as any[];

    const records = periodRows.map((r) => this.mapRowToDailyTradingRecord(r));
    const periodSummary = this.computePerformanceSummary(records, period, dateLabel);

    // Build Day-Wise Breakdown across ALL recorded sessions from Day One so every past session is visible & clickable
    const byDate = new Map<string, DailyTradingRecordItem[]>();
    for (const rec of allHistoryRecords) {
      const list = byDate.get(rec.tradeDate) || [];
      list.push(rec);
      byDate.set(rec.tradeDate, list);
    }

    const dailyBreakdown: PerformanceDayAggregate[] = Array.from(byDate.entries())
      .sort((a, b) => b[0].localeCompare(a[0]))
      .map(([dt, list]) => {
        const s = this.computePerformanceSummary(list, 'DAILY', dt);
        return {
          date: dt,
          totalTrades: s.totalTrades,
          winningTrades: s.winningTrades,
          losingTrades: s.losingTrades,
          targetHits: s.targetHitTrades,
          slHits: s.stopLossTrades,
          winRatePct: s.winRatePct,
          totalProfit: s.totalProfit,
          totalLoss: s.totalLoss,
          netPnl: s.netPnl,
          totalVolume: s.totalTradedVolume,
        };
      });

    return {
      todayDate,
      firstTradeDate,
      period,
      selectedDate: cleanDate,
      todaySummary,
      periodSummary,
      allTimeSummary,
      dailyBreakdown,
      records,
    };
  }

  public exportDailyRecordsCsv(
    records: DailyTradingRecordItem[],
    includeSubscriberColumns: boolean
  ): string {
    const escapeCsv = (val: unknown) => {
      const str = String(val ?? '');
      if (str.includes(',') || str.includes('"') || str.includes('\n')) {
        return `"${str.replace(/"/g, '""')}"`;
      }
      return str;
    };

    const headers = [
      'Trade ID',
      ...(includeSubscriberColumns ? ['Subscriber Name', 'Mobile Number'] : []),
      'Date',
      'Trade Time',
      'Instrument Category',
      'Instrument / Contract',
      'Option Type',
      'Direction',
      'Entry Price',
      'Exit Price',
      'Lots',
      'Quantity',
      'Trade Volume',
      'Target Price',
      'Stop-Loss Price',
      'Net P&L (INR)',
      'Risk-Reward Ratio',
      'Trade Status',
      'Trade Duration',
      'Broker Exit Verified',
      'Execution Mode',
    ];

    const lines = [
      headers.join(','),
      ...records.map((r) =>
        [
          r.id,
          ...(includeSubscriberColumns ? [r.subscriberName, r.subscriberMobile || ''] : []),
          r.tradeDate,
          r.tradeTime,
          r.instrumentCategory,
          r.optionSymbol || r.symbol,
          r.optionType,
          r.direction,
          r.entryPrice,
          r.exitPrice ?? '',
          r.lots,
          r.quantity,
          r.tradeVolume,
          r.targetPrice ?? '',
          r.stopLossPrice ?? '',
          r.pnl,
          `1:${r.riskRewardRatio}`,
          r.displayStatus,
          r.tradeDuration,
          r.exitBrokerVerified ? 'VERIFIED' : r.displayStatus === 'Open' ? 'OPEN' : 'RECORDED',
          r.executionMode,
        ]
          .map(escapeCsv)
          .join(',')
      ),
    ];

    return lines.join('\r\n');
  }

  public getSubscriberAlgoProjection(
    subscriberId: string | null | undefined,
    quoteLtpMap?: Map<string, number>,
    indexSpots?: { nifty?: number; bankNifty?: number }
  ): {
    activePositions: AlgoTradeOrder[];
    tradeHistory: AlgoTradeOrder[];
    totalRealizedPnl: number;
    totalUnrealizedPnl: number;
    usedMargin: number;
  } {
    if (!subscriberId) {
      return {
        activePositions: [],
        tradeHistory: [],
        totalRealizedPnl: 0,
        totalUnrealizedPnl: 0,
        usedMargin: 0,
      };
    }

    const db = getDb();
    const rows = db
      .prepare(
        `SELECT * FROM Subscriber_Trade_History
         WHERE subscriber_id = ? AND is_archived_pre_reset = 0
         ORDER BY created_at DESC`
      )
      .all(subscriberId) as any[];

    const activePositions: AlgoTradeOrder[] = [];
    const tradeHistory: AlgoTradeOrder[] = [];
    let totalRealizedPnl = 0;
    let totalUnrealizedPnl = 0;
    let usedMargin = 0;

    const seenOpen = new Set<string>();
    const seenClosed = new Set<string>();

    const istNow = getISTDateAndTime();
    for (const r of rows) {
      const meta = parseJsonSafe(r.metadata_json) || {};
      const tradeType: 'BUY' | 'SELL' = r.trade_type === 'SELL' ? 'SELL' : 'BUY';
      const entryPrice = Number(r.entry_price || 0);
      const quantity = Number(r.quantity || 0);
      const isOpen = r.trade_status === 'OPEN';
      const isOption = r.instrument_type === 'ATM_OPTION';

      const symUpper = String(r.symbol || '').toUpperCase();
      const mappedSpotFromQuote =
        symUpper === 'NIFTY' || symUpper === 'NIFTY 50'
          ? indexSpots?.nifty ?? quoteLtpMap?.get(r.symbol)
          : symUpper === 'BANKNIFTY' || symUpper === 'BANK NIFTY'
          ? indexSpots?.bankNifty ?? quoteLtpMap?.get(r.symbol)
          : quoteLtpMap?.get(r.symbol) ?? quoteLtpMap?.get(symUpper);
      const liveSpotPrice =
        typeof mappedSpotFromQuote === 'number' && mappedSpotFromQuote > 0
          ? mappedSpotFromQuote
          : typeof meta.liveSpotPrice === 'number' && meta.liveSpotPrice > 0
          ? meta.liveSpotPrice
          : typeof meta.underlyingSpotPrice === 'number' && meta.underlyingSpotPrice > 0
          ? meta.underlyingSpotPrice
          : undefined;

      let liveMarkPrice = entryPrice;
      let liveOptionPrem: number | undefined =
        typeof meta.currentOptionPremium === 'number' ? meta.currentOptionPremium : undefined;

      if (isOption) {
        const optType = String(r.option_type || 'CE').toUpperCase();
        let prem = isOpen
          ? Number(meta.currentOptionPremium ?? meta.currentPrice ?? entryPrice)
          : Number(r.exit_price ?? entryPrice);
        if (
          isOpen &&
          meta.livePremiumOverride === undefined &&
          typeof liveSpotPrice === 'number' &&
          liveSpotPrice > 0
        ) {
          if (optType === 'FUT') {
            prem = Number(liveSpotPrice.toFixed(2));
          } else if (
            typeof meta.underlyingSpotPrice === 'number' &&
            meta.underlyingSpotPrice > 0
          ) {
            const spotDiff = liveSpotPrice - Number(meta.underlyingSpotPrice);
            const delta = r.symbol === 'NIFTY' || r.symbol === 'BANKNIFTY' ? 0.52 : 0.50;
            const directionalMove = optType === 'PE' ? -spotDiff * delta : spotDiff * delta;
            const entryPrem = Number(meta.optionPremium ?? entryPrice);
            prem = Number(Math.max(0.5, entryPrem + directionalMove).toFixed(2));
          }
        }
        liveOptionPrem = prem;
        liveMarkPrice = prem;
      } else {
        liveMarkPrice = isOpen
          ? liveSpotPrice ?? Number(meta.currentPrice ?? entryPrice)
          : Number(r.exit_price ?? entryPrice);
      }

      const rawDiff =
        tradeType === 'BUY' ? liveMarkPrice - entryPrice : entryPrice - liveMarkPrice;
      const liveGrossPnl = isOpen
        ? Number((rawDiff * quantity).toFixed(2))
        : typeof meta.grossPnl === 'number'
        ? Number(meta.grossPnl)
        : Number(r.pnl || 0);

      let liveChargesTotal: number | undefined =
        typeof meta.chargesTotal === 'number' ? Number(meta.chargesTotal.toFixed(2)) : undefined;
      let liveNetPnl: number | undefined =
        typeof meta.netPnl === 'number' ? Number(meta.netPnl.toFixed(2)) : undefined;

      if (isOpen && isOption) {
        const optType = String(r.option_type || 'CE').toUpperCase();
        const isMcx = meta.exchange === 'MCX' || isMcxCommoditySymbol(r.symbol);
        const charges = calculateFOCharges({
          entryPrice,
          exitPrice: liveMarkPrice,
          quantity: Math.max(1, quantity),
          side: tradeType,
          isClosed: true,
          exchange: isMcx ? 'MCX' : 'NFO',
          contractType: optType === 'FUT' ? 'FUTURE' : 'OPTION',
        });
        liveChargesTotal = charges.total;
        liveNetPnl = Number((liveGrossPnl - charges.total).toFixed(2));
      }

      const pnl = isOpen
        ? isOption && typeof liveNetPnl === 'number'
          ? liveNetPnl
          : liveGrossPnl
        : isOption && typeof liveNetPnl === 'number'
        ? liveNetPnl
        : Number(r.pnl || 0);
      const pnlPercent = isOpen
        ? Number(((rawDiff / Math.max(0.01, entryPrice)) * 100).toFixed(2))
        : Number(r.pnl_percent || 0);

      const defaultTarget =
        tradeType === 'BUY'
          ? Number((entryPrice * 1.015).toFixed(2))
          : Number((entryPrice * 0.985).toFixed(2));
      const defaultSl =
        tradeType === 'BUY'
          ? Number((entryPrice * 0.992).toFixed(2))
          : Number((entryPrice * 1.008).toFixed(2));

      const order: AlgoTradeOrder = {
        id: r.id,
        symbol: r.symbol,
        name: r.stock_name,
        side: tradeType,
        quantity,
        entryPrice,
        currentPrice: liveSpotPrice ?? liveMarkPrice,
        liveSpotPrice: liveSpotPrice ?? (!isOption ? liveMarkPrice : undefined),
        targetPrice: Number(meta.targetPrice ?? defaultTarget),
        stopLossPrice: Number(meta.stopLossPrice ?? defaultSl),
        status: (['OPEN', 'TARGET_HIT', 'SL_HIT', 'SQUARED_OFF', 'MANUAL_EXIT'].includes(r.trade_status)
          ? r.trade_status
          : 'MANUAL_EXIT') as AlgoTradeOrder['status'],
        entryTime: r.trade_time.split(' → ')[0] || r.trade_time,
        exitTime: isOpen ? undefined : r.trade_time.includes('→') ? r.trade_time.split('→')[1] : r.trade_time,
        exitPrice: r.exit_price !== null && r.exit_price !== undefined ? Number(r.exit_price) : undefined,
        pnl,
        pnlPercent,
        matchedCriteria: Array.isArray(meta.matchedCriteria)
          ? (meta.matchedCriteria as string[])
          : ['Subscriber Order'],
        executionMode: r.execution_mode === 'BROKER_LIVE' ? 'BROKER_LIVE' : 'PAPER_TRADING',
        brokerOrderId: r.broker_order_id || undefined,
        instrumentType: (r.instrument_type as 'ATM_OPTION' | 'EQUITY') || 'EQUITY',
        optionType: (r.option_type as 'CE' | 'PE' | 'FUT') || undefined,
        strikePrice: typeof meta.strikePrice === 'number' ? meta.strikePrice : undefined,
        optionSymbol: r.option_symbol || undefined,
        lotSize: typeof meta.lotSize === 'number' ? meta.lotSize : undefined,
        numberOfLots: typeof meta.numberOfLots === 'number' ? meta.numberOfLots : undefined,
        underlyingSpotPrice: typeof meta.underlyingSpotPrice === 'number' ? meta.underlyingSpotPrice : undefined,
        optionPremium: typeof meta.optionPremium === 'number' ? meta.optionPremium : entryPrice,
        currentOptionPremium: isOption ? liveOptionPrem : undefined,
        riskRewardRatio: typeof meta.riskRewardRatio === 'number' ? meta.riskRewardRatio : undefined,
        grossPnl: liveGrossPnl,
        chargesTotal: liveChargesTotal,
        netPnl: liveNetPnl,
        isRecoveryTrade: Boolean(meta.isRecoveryTrade),
        underlyingCategory:
          meta.underlyingCategory === 'NIFTY' ||
          meta.underlyingCategory === 'BANKNIFTY' ||
          meta.underlyingCategory === 'FO_STOCK' ||
          meta.underlyingCategory === 'COMMODITY'
            ? meta.underlyingCategory
            : isMcxCommoditySymbol(r.symbol)
            ? 'COMMODITY'
            : undefined,
        productType: 'INTRADAY',
        priceUpdatedAt: isOpen ? (typeof meta.priceUpdatedAt === 'string' ? meta.priceUpdatedAt : istNow.tradeTime) : undefined,
        orderBookStatus: typeof meta.orderBookStatus === 'string' ? (meta.orderBookStatus as any) : undefined,
        orderBookSyncedAt: typeof meta.orderBookSyncedAt === 'string' ? meta.orderBookSyncedAt : null,
        orderBookText: typeof meta.orderBookText === 'string' ? meta.orderBookText : null,
      };

      if (isOpen) {
        if (!seenOpen.has(order.id)) {
          seenOpen.add(order.id);
          activePositions.push(order);
          totalUnrealizedPnl += order.pnl;
          usedMargin += entryPrice * quantity;
        }
      } else {
        if (!seenClosed.has(order.id)) {
          seenClosed.add(order.id);
          tradeHistory.push(order);
          totalRealizedPnl += order.pnl;
        }
      }
    }

    return {
      activePositions,
      tradeHistory,
      totalRealizedPnl: Number(totalRealizedPnl.toFixed(2)),
      totalUnrealizedPnl: Number(totalUnrealizedPnl.toFixed(2)),
      usedMargin: Number(usedMargin.toFixed(2)),
    };
  }

  /**
   * Isolated Paper Trading projection: strictly returns execution_mode = 'PAPER_TRADING' trades
   * for the dedicated Paper Trading Option Dashboard (never mixes with Angel One live API trades).
   */
  public getPaperTradingProjection(
    subscriberId: string | null | undefined,
    quoteLtpMap?: Map<string, number>,
    indexSpots?: { nifty?: number; bankNifty?: number },
    startingCapital = 200000
  ): {
    todayDate: string;
    startingCapital: number;
    usedMargin: number;
    availableCapital: number;
    totalRealizedPnl: number;
    totalUnrealizedPnl: number;
    netPnl: number;
    winRatePct: number;
    totalTrades: number;
    openCount: number;
    closedCount: number;
    winningTrades: number;
    losingTrades: number;
    activePositions: AlgoTradeOrder[];
    tradeHistory: AlgoTradeOrder[];
  } {
    const ist = getISTDateAndTime();
    const full = this.getSubscriberAlgoProjection(subscriberId, quoteLtpMap, indexSpots);
    const activePositions = full.activePositions.filter((p) => p.executionMode === 'PAPER_TRADING');
    const tradeHistory = full.tradeHistory.filter((t) => t.executionMode === 'PAPER_TRADING');

    const totalUnrealizedPnl = Number(
      activePositions.reduce((acc, p) => acc + Number(p.pnl || 0), 0).toFixed(2)
    );
    const totalRealizedPnl = Number(
      tradeHistory.reduce((acc, t) => acc + Number(t.pnl || 0), 0).toFixed(2)
    );
    const usedMargin = Number(
      activePositions.reduce((acc, p) => acc + Number(p.entryPrice || 0) * Number(p.quantity || 0), 0).toFixed(2)
    );
    const netPnl = Number((totalRealizedPnl + totalUnrealizedPnl).toFixed(2));
    const availableCapital = Number(Math.max(0, startingCapital + totalRealizedPnl - usedMargin).toFixed(2));
    const winningTrades = tradeHistory.filter((t) => t.pnl > 0).length;
    const losingTrades = tradeHistory.filter((t) => t.pnl < 0).length;
    const closedCount = tradeHistory.length;
    const winRatePct =
      closedCount > 0 ? Number(((winningTrades / closedCount) * 100).toFixed(1)) : 0;

    return {
      todayDate: ist.tradeDate,
      startingCapital,
      usedMargin,
      availableCapital,
      totalRealizedPnl,
      totalUnrealizedPnl,
      netPnl,
      winRatePct,
      totalTrades: activePositions.length + closedCount,
      openCount: activePositions.length,
      closedCount,
      winningTrades,
      losingTrades,
      activePositions,
      tradeHistory,
    };
  }

  /**
   * Resets only PAPER_TRADING records for a subscriber (archives them so live Angel One API history is untouched).
   */
  public resetPaperTradesForSubscriber(subscriberId: string): number {
    if (!subscriberId) return 0;
    const db = getDb();
    const nowIso = new Date().toISOString();
    const res = db
      .prepare(
        `UPDATE Subscriber_Trade_History
         SET is_archived_pre_reset = 1, updated_at = ?
         WHERE subscriber_id = ? AND execution_mode = 'PAPER_TRADING' AND is_archived_pre_reset = 0`
      )
      .run(nowIso, subscriberId);
    // Also clear paper-specific dedup keys for today so signals can be re-practiced
    db.prepare(
      `DELETE FROM FO_Signal_Execution_Dedup
       WHERE subscriber_id = ? AND dedup_key LIKE 'PAPER:%'`
    ).run(subscriberId);
    return Number(res.changes || 0);
  }

  public getOpenPositionSymbols(): string[] {
    const db = getDb();
    const rows = db
      .prepare(
        `SELECT DISTINCT UPPER(symbol) AS sym FROM Subscriber_Trade_History
         WHERE trade_status = 'OPEN' AND is_archived_pre_reset = 0`
      )
      .all() as Array<{ sym: string }>;
    return rows.map((r) => r.sym).filter(Boolean);
  }

  public closeTrade(params: {
    tradeId: string;
    session: SubscriptionSessionResponse;
    exitPrice?: number;
    exitTime?: string;
    status?: 'MANUAL_EXIT' | 'SQUARED_OFF' | 'TARGET_HIT' | 'SL_HIT';
  }): SubscriberTradeRecord {
    const existing = this.getTradeById(params.tradeId);
    if (!existing) {
      const err: any = new Error('Trade position not found.');
      err.statusCode = 404;
      err.errorCode = 'TRADE_NOT_FOUND';
      throw err;
    }

    if (params.session.role !== 'ADMIN' && existing.subscriberId !== params.session.subscriberId) {
      const err: any = new Error('Access denied: You can only close your own open positions.');
      err.statusCode = 403;
      err.errorCode = 'TRADE_ACCESS_DENIED';
      throw err;
    }

    if (existing.tradeStatus !== 'OPEN') {
      return existing;
    }

    const ist = getISTDateAndTime();
    const exitTime = params.exitTime?.trim() || ist.tradeTime;
    const exitPrice =
      typeof params.exitPrice === 'number' && Number.isFinite(params.exitPrice) && params.exitPrice > 0
        ? Number(params.exitPrice.toFixed(2))
        : existing.entryPrice;

    const rawDiff =
      existing.tradeType === 'BUY'
        ? exitPrice - existing.entryPrice
        : existing.entryPrice - exitPrice;
    const pnl = Number((rawDiff * existing.quantity).toFixed(2));
    const pnlPercent = Number(((rawDiff / Math.max(0.01, existing.entryPrice)) * 100).toFixed(2));
    const nextStatus = params.status || 'MANUAL_EXIT';
    const nextTime = existing.tradeTime.includes('→')
      ? existing.tradeTime
      : `${existing.tradeTime} → ${exitTime}`;
    const nowIso = new Date().toISOString();

    const db = getDb();
    db.prepare(
      `UPDATE Subscriber_Trade_History
       SET exit_price = ?, pnl = ?, pnl_percent = ?, trade_time = ?, trade_status = ?, updated_at = ?
       WHERE id = ?`
    ).run(exitPrice, pnl, pnlPercent, nextTime, nextStatus, nowIso, existing.id);

    const closed = this.getTradeById(existing.id)!;
    const closedMeta = (closed.metadata || {}) as Record<string, any>;
    void writeClosedTradeToFirestore({
      tradeId: closed.id,
      subscriberId: closed.subscriberId,
      accountId: closed.subscriberId,
      subscriberName: closed.subscriberName,
      subscriberEmail: closed.subscriberEmail,
      symbol: closed.optionSymbol || closed.symbol,
      exchange: typeof closedMeta.exchange === 'string' ? closedMeta.exchange : null,
      engine: typeof closedMeta.engine === 'string' ? closedMeta.engine : 'SUBSCRIBER_TRADE',
      strategy: typeof closedMeta.strategy === 'string' ? closedMeta.strategy : 'SUBSCRIBER_TRADE',
      side: closed.tradeType,
      quantity: closed.quantity,
      lots: Number(closedMeta.numberOfLots || 1),
      entryPrice: closed.entryPrice,
      exitPrice,
      realizedPnl: pnl,
      exitReason: typeof closedMeta.exitReason === 'string' ? closedMeta.exitReason : nextStatus,
      entryOrderId: closed.brokerOrderId,
      executionMode: closed.executionMode,
      originalStatus: nextStatus,
      openedAt: closed.createdAt,
      closedAt: nowIso,
    });
    return closed;
  }

  public squareOffAllForSubscriber(
    subscriberId: string,
    exitTime: string,
    quoteLtpMap?: Map<string, number>
  ): number {
    if (!subscriberId) return 0;
    const db = getDb();
    const openRows = db
      .prepare(
        `SELECT * FROM Subscriber_Trade_History
         WHERE subscriber_id = ? AND trade_status = 'OPEN' AND is_archived_pre_reset = 0`
      )
      .all(subscriberId) as any[];

    if (openRows.length === 0) return 0;

    const nowIso = new Date().toISOString();
    const upd = db.prepare(
      `UPDATE Subscriber_Trade_History
       SET exit_price = ?, pnl = ?, pnl_percent = ?, trade_time = ?, trade_status = 'SQUARED_OFF', updated_at = ?
       WHERE id = ?`
    );

    for (const r of openRows) {
      const entryPrice = Number(r.entry_price || 0);
      const quantity = Number(r.quantity || 0);
      const exitPrice = Number((quoteLtpMap?.get(r.symbol) ?? entryPrice).toFixed(2));
      const rawDiff = r.trade_type === 'SELL' ? entryPrice - exitPrice : exitPrice - entryPrice;
      const pnl = Number((rawDiff * quantity).toFixed(2));
      const pnlPercent = Number(((rawDiff / Math.max(0.01, entryPrice)) * 100).toFixed(2));
      const nextTime = String(r.trade_time || '').includes('→')
        ? r.trade_time
        : `${r.trade_time} → ${exitTime}`;
      upd.run(exitPrice, pnl, pnlPercent, nextTime, nowIso, r.id);
      const rMeta = parseJsonSafe(r.metadata_json) || {};
      void writeClosedTradeToFirestore({
        tradeId: String(r.id),
        subscriberId: String(r.subscriber_id || subscriberId),
        accountId: String(r.subscriber_id || subscriberId),
        subscriberName: String(r.subscriber_name || subscriberId),
        subscriberEmail: String(r.subscriber_email || ''),
        symbol: String(r.option_symbol || r.symbol || 'UNKNOWN'),
        exchange: typeof rMeta.exchange === 'string' ? rMeta.exchange : null,
        engine: typeof rMeta.engine === 'string' ? rMeta.engine : 'SQUARE_OFF',
        strategy: typeof rMeta.strategy === 'string' ? rMeta.strategy : 'SQUARE_OFF',
        side: String(r.trade_type || 'BUY'),
        quantity,
        lots: Number(rMeta.numberOfLots || 1),
        entryPrice,
        exitPrice,
        realizedPnl: pnl,
        exitReason: 'HARD_SQUAREOFF',
        entryOrderId: r.broker_order_id ? String(r.broker_order_id) : null,
        executionMode: String(r.execution_mode || 'BROKER_LIVE'),
        originalStatus: 'SQUARED_OFF',
        openedAt: r.created_at || nowIso,
        closedAt: nowIso,
      });
    }

    return openRows.length;
  }

  public syncAdminAlgoOrders(orders: AlgoTradeOrder[], isOpenList: boolean): void {
    const db = getDb();
    const adminUser = db
      .prepare(
        `SELECT u.id, u.email, u.full_name, u.phone
         FROM Admin_Users a
         JOIN Users u ON LOWER(u.email) = LOWER(a.email)
         WHERE a.is_active = 1
         LIMIT 1`
      )
      .get() as
      | { id: string; email: string; full_name: string; phone: string | null }
      | undefined;

    if (!adminUser || orders.length === 0) return;
    const ist = getISTDateAndTime();
    const nowIso = new Date().toISOString();

    for (const o of orders) {
      const existing = db
        .prepare('SELECT id, metadata_json FROM Subscriber_Trade_History WHERE id = ?')
        .get(o.id) as { id: string; metadata_json?: string | null } | undefined;
      const tradeTime =
        o.exitTime && !isOpenList ? `${o.entryTime} → ${o.exitTime}` : o.entryTime || ist.tradeTime;
      const exitVal = isOpenList ? null : o.exitPrice ?? o.currentOptionPremium ?? o.currentPrice;
      const prevMeta = parseJsonSafe(existing?.metadata_json) || {};
      const metadataJson = JSON.stringify({
        ...prevMeta,
        targetPrice: o.targetPrice,
        stopLossPrice: o.stopLossPrice,
        matchedCriteria: o.matchedCriteria,
        currentPrice: o.currentPrice,
        ...(o.orderBookStatus ? { orderBookStatus: o.orderBookStatus } : {}),
        ...(o.orderBookSyncedAt ? { orderBookSyncedAt: o.orderBookSyncedAt } : {}),
      });

      if (existing) {
        db.prepare(
          `UPDATE Subscriber_Trade_History
           SET exit_price = ?, pnl = ?, pnl_percent = ?, trade_time = ?, trade_status = ?, metadata_json = ?, updated_at = ?
           WHERE id = ? AND subscriber_id = ?`
        ).run(
          exitVal,
          Number((o.pnl || 0).toFixed(2)),
          Number((o.pnlPercent || 0).toFixed(2)),
          tradeTime,
          o.status,
          metadataJson,
          nowIso,
          o.id,
          adminUser.id
        );
      } else {
        db.prepare(
          `INSERT OR IGNORE INTO Subscriber_Trade_History
           (id, subscriber_id, subscriber_name, subscriber_email, subscriber_mobile, symbol, stock_name, option_symbol,
            trade_type, quantity, entry_price, exit_price, pnl, pnl_percent, trade_date, trade_time, trade_status,
            execution_mode, broker_order_id, instrument_type, option_type, is_archived_pre_reset, metadata_json, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`
        ).run(
          o.id,
          adminUser.id,
          adminUser.full_name || 'Administrator',
          adminUser.email,
          adminUser.phone || null,
          o.symbol,
          o.name,
          o.optionSymbol || null,
          o.side,
          o.quantity,
          Number((o.entryPrice || 0).toFixed(2)),
          exitVal,
          Number((o.pnl || 0).toFixed(2)),
          Number((o.pnlPercent || 0).toFixed(2)),
          ist.tradeDate,
          tradeTime,
          o.status,
          o.executionMode,
          o.brokerOrderId || null,
          o.instrumentType || 'ATM_OPTION',
          o.optionType || null,
          metadataJson,
          nowIso,
          nowIso
        );
      }

      if (!isOpenList && isClosedTradeStatus(o.status)) {
        void writeClosedTradeToFirestore({
          tradeId: o.id,
          subscriberId: adminUser.id,
          accountId: adminUser.id,
          subscriberName: adminUser.full_name || 'Administrator',
          subscriberEmail: adminUser.email,
          symbol: o.optionSymbol || o.symbol,
          engine: 'ALGO_ENGINE',
          strategy: 'ALGO_ENGINE',
          side: o.side,
          quantity: o.quantity,
          entryPrice: Number((o.entryPrice || 0).toFixed(2)),
          exitPrice: Number((exitVal ?? o.entryPrice ?? 0).toFixed(2)),
          realizedPnl: Number((o.pnl || 0).toFixed(2)),
          exitReason: o.orderBookStatus || o.status,
          entryOrderId: o.brokerOrderId || null,
          executionMode: o.executionMode,
          originalStatus: o.status,
          openedAt: o.entryTime || nowIso,
          closedAt: nowIso,
        });
      }
    }
  }

  public listAdminAllTrades(filters: AdminTradeHistoryFilter = {}): AdminTradeHistoryResponse {
    const db = getDb();
    const where: string[] = ['1 = 1'];
    const args: Array<string | number> = [];

    if (filters.search && filters.search.trim()) {
      const q = `%${filters.search.trim().toLowerCase()}%`;
      where.push(
        `(LOWER(subscriber_name) LIKE ? OR LOWER(subscriber_id) LIKE ? OR LOWER(symbol) LIKE ? OR LOWER(stock_name) LIKE ? OR LOWER(COALESCE(subscriber_mobile, '')) LIKE ?)`
      );
      args.push(q, q, q, q, q);
    }

    if (filters.subscriberId && filters.subscriberId.trim() && filters.subscriberId !== 'ALL') {
      where.push('subscriber_id = ?');
      args.push(filters.subscriberId.trim());
    }

    if (filters.symbol && filters.symbol.trim() && filters.symbol.trim().toUpperCase() !== 'ALL') {
      where.push('UPPER(symbol) LIKE UPPER(?)');
      args.push(`%${filters.symbol.trim()}%`);
    }

    if (filters.tradeType === 'BUY' || filters.tradeType === 'SELL') {
      where.push('trade_type = ?');
      args.push(filters.tradeType);
    }

    if (filters.dateFrom && filters.dateFrom.trim()) {
      where.push('trade_date >= ?');
      args.push(filters.dateFrom.trim());
    }

    if (filters.dateTo && filters.dateTo.trim()) {
      where.push('trade_date <= ?');
      args.push(filters.dateTo.trim());
    }

    if (filters.pnlFilter === 'PROFIT') {
      where.push('pnl > 0');
    } else if (filters.pnlFilter === 'LOSS') {
      where.push('pnl < 0');
    } else if (filters.pnlFilter === 'BREAKEVEN') {
      where.push('pnl = 0');
    }

    const rows = db
      .prepare(
        `SELECT * FROM Subscriber_Trade_History
         WHERE ${where.join(' AND ')}
         ORDER BY trade_date DESC, created_at DESC
         LIMIT 500`
      )
      .all(...args) as any[];

    const trades = rows.map((r) => this.mapRow(r));
    const summary = this.computeSummary(trades);

    // Distinct subscriber list combining Users + distinct trade owners
    const userSubRows = db
      .prepare(
        `SELECT DISTINCT u.id AS subscriberId,
                COALESCE(a.full_name, u.full_name, u.phone, u.email) AS subscriberName,
                COALESCE(u.phone, a.mobile_number) AS mobileNumber
         FROM Users u
         LEFT JOIN Approved_Emails a ON LOWER(a.email) = LOWER(u.email)
         ORDER BY subscriberName ASC`
      )
      .all() as Array<Record<string, unknown>>;

    const tradeSubRows = db
      .prepare(
        `SELECT DISTINCT subscriber_id AS subscriberId,
                subscriber_name AS subscriberName,
                subscriber_mobile AS mobileNumber
         FROM Subscriber_Trade_History
         ORDER BY subscriber_name ASC`
      )
      .all() as Array<Record<string, unknown>>;

    const toSubOption = (r: Record<string, unknown>): AdminTradeHistorySubscriberOption => ({
      subscriberId: String(r.subscriberId || ''),
      subscriberName: String(r.subscriberName || ''),
      mobileNumber: r.mobileNumber ? String(r.mobileNumber) : null,
    });

    const userSubs = userSubRows.map(toSubOption);
    const tradeSubs = tradeSubRows.map(toSubOption);

    const subMap = new Map<string, AdminTradeHistorySubscriberOption>();
    for (const s of [...tradeSubs, ...userSubs]) {
      if (s.subscriberId && !subMap.has(s.subscriberId)) {
        subMap.set(s.subscriberId, s);
      }
    }

    const symbolRows = db
      .prepare('SELECT DISTINCT symbol FROM Subscriber_Trade_History ORDER BY symbol ASC')
      .all() as Array<Record<string, unknown>>;

    return {
      trades,
      summary,
      subscribers: Array.from(subMap.values()),
      symbols: symbolRows.map((r) => String(r.symbol || '')).filter(Boolean),
    };
  }

  public async getSubscriberTradesAsync(params: {
    session: SubscriptionSessionResponse;
    requestedSubscriberId?: string;
    symbol?: string;
    tradeType?: string;
    dateFrom?: string;
    dateTo?: string;
    pnlFilter?: string;
  }): Promise<{ trades: SubscriberTradeRecord[]; summary: TradingHistorySummary }> {
    // Run existing strict access checks + local SQLite query first
    const localRes = this.getSubscriberTrades(params);
    const effectiveSubscriberId =
      params.session.role === 'ADMIN' && params.requestedSubscriberId
        ? params.requestedSubscriberId
        : params.session.subscriberId || '';
    if (!effectiveSubscriberId) return localRes;

    const startMs =
      params.dateFrom && params.dateFrom.trim()
        ? getIstDayBoundsMs(params.dateFrom.trim()).startMs
        : undefined;
    const endMs =
      params.dateTo && params.dateTo.trim()
        ? getIstDayBoundsMs(params.dateTo.trim()).endMs
        : undefined;

    const fsRes = await readClosedTradesFromFirestore({
      subscriberId: effectiveSubscriberId,
      startMs,
      endMs,
      limit: 500,
      includeLegacyActiveTrades: true,
    });

    const merged = new Map<string, SubscriberTradeRecord>();
    for (const t of localRes.trades) {
      merged.set(t.id, t);
    }

    const symFilter = params.symbol?.trim().toUpperCase();
    for (const doc of fsRes.trades) {
      if (symFilter && symFilter !== 'ALL' && doc.symbol.toUpperCase() !== symFilter) continue;
      if (params.tradeType === 'BUY' || params.tradeType === 'SELL') {
        if (doc.side !== params.tradeType) continue;
      }
      if (params.pnlFilter === 'PROFIT' && doc.realizedPnl <= 0) continue;
      if (params.pnlFilter === 'LOSS' && doc.realizedPnl >= 0) continue;
      if (params.pnlFilter === 'BREAKEVEN' && doc.realizedPnl !== 0) continue;
      merged.set(doc.tradeId, toSubscriberTradeRecord(doc));
    }

    const trades = Array.from(merged.values()).sort((a, b) => {
      const bt = Date.parse(b.updatedAt || b.createdAt || '') || 0;
      const at = Date.parse(a.updatedAt || a.createdAt || '') || 0;
      return bt - at;
    });
    return {
      trades,
      summary: this.computeSummary(trades),
    };
  }

  public async listAdminAllTradesAsync(
    filters: AdminTradeHistoryFilter = {}
  ): Promise<AdminTradeHistoryResponse> {
    const localRes = this.listAdminAllTrades(filters);
    const startMs =
      filters.dateFrom && filters.dateFrom.trim()
        ? getIstDayBoundsMs(filters.dateFrom.trim()).startMs
        : undefined;
    const endMs =
      filters.dateTo && filters.dateTo.trim()
        ? getIstDayBoundsMs(filters.dateTo.trim()).endMs
        : undefined;

    const fsRes = await readClosedTradesFromFirestore({
      subscriberId:
        filters.subscriberId && filters.subscriberId !== 'ALL'
          ? filters.subscriberId.trim()
          : undefined,
      startMs,
      endMs,
      limit: 500,
      includeLegacyActiveTrades: true,
    });

    const merged = new Map<string, SubscriberTradeRecord>();
    for (const t of localRes.trades) {
      merged.set(t.id, t);
    }

    const searchQ = filters.search?.trim().toLowerCase() || '';
    const symQ =
      filters.symbol && filters.symbol.trim().toUpperCase() !== 'ALL'
        ? filters.symbol.trim().toUpperCase()
        : '';

    const subMap = new Map<string, AdminTradeHistorySubscriberOption>();
    for (const s of localRes.subscribers) {
      if (s.subscriberId) subMap.set(s.subscriberId, s);
    }
    const symSet = new Set<string>(localRes.symbols);

    for (const doc of fsRes.trades) {
      if (doc.symbol) symSet.add(doc.symbol);
      if (doc.subscriberId && !subMap.has(doc.subscriberId)) {
        subMap.set(doc.subscriberId, {
          subscriberId: doc.subscriberId,
          subscriberName: doc.subscriberName || doc.subscriberId,
          mobileNumber: null,
        });
      }
      if (symQ && !doc.symbol.toUpperCase().includes(symQ)) continue;
      if (filters.tradeType === 'BUY' || filters.tradeType === 'SELL') {
        if (doc.side !== filters.tradeType) continue;
      }
      if (filters.pnlFilter === 'PROFIT' && doc.realizedPnl <= 0) continue;
      if (filters.pnlFilter === 'LOSS' && doc.realizedPnl >= 0) continue;
      if (filters.pnlFilter === 'BREAKEVEN' && doc.realizedPnl !== 0) continue;
      if (searchQ) {
        const hay = `${doc.subscriberName} ${doc.subscriberId} ${doc.symbol} ${doc.engine} ${doc.exitReason}`.toLowerCase();
        if (!hay.includes(searchQ)) continue;
      }
      // Canonical Firestore record overrides stale local copy for closed trades
      merged.set(doc.tradeId, toSubscriberTradeRecord(doc));
    }

    const trades = Array.from(merged.values()).sort((a, b) => {
      const bt = Date.parse(b.updatedAt || b.createdAt || '') || 0;
      const at = Date.parse(a.updatedAt || a.createdAt || '') || 0;
      return bt - at;
    });

    return {
      trades,
      summary: this.computeSummary(trades),
      subscribers: Array.from(subMap.values()),
      symbols: Array.from(symSet).sort(),
    };
  }

  public exportTradesCsv(
    trades: SubscriberTradeRecord[],
    includeSubscriberColumns: boolean
  ): string {
    const escapeCsv = (val: unknown) => {
      const str = String(val ?? '');
      if (str.includes(',') || str.includes('"') || str.includes('\n')) {
        return `"${str.replace(/"/g, '""')}"`;
      }
      return str;
    };

    const headers = includeSubscriberColumns
      ? [
          'Trade ID',
          'Subscriber Name',
          'Subscriber ID',
          'Mobile Number',
          'Instrument Category',
          'Stock Name',
          'Symbol',
          'Option Type',
          'Trade Type',
          'Entry Price',
          'Exit Price',
          'Lots',
          'Quantity',
          'Trade Volume',
          'Target Price',
          'Stop-Loss Price',
          'Risk-Reward Ratio',
          'Profit / Loss (INR)',
          'Return %',
          'Trade Date',
          'Trade Time',
          'Trade Duration',
          'Trade Status',
          'Broker Exit Verified',
          'Execution Mode',
        ]
      : [
          'Trade ID',
          'Instrument Category',
          'Stock Name',
          'Symbol',
          'Option Type',
          'Trade Type',
          'Entry Price',
          'Exit Price',
          'Lots',
          'Quantity',
          'Trade Volume',
          'Target Price',
          'Stop-Loss Price',
          'Risk-Reward Ratio',
          'Profit / Loss (INR)',
          'Return %',
          'Trade Date',
          'Trade Time',
          'Trade Duration',
          'Trade Status',
          'Broker Exit Verified',
          'Execution Mode',
        ];

    const lines = [
      headers.join(','),
      ...trades.map((t) => {
        const meta = (t.metadata || {}) as Record<string, any>;
        const category = resolveInstrumentCategory(t.symbol, meta.underlyingCategory);
        const lots = Number(meta.numberOfLots || 1);
        const tradeVolume = Number(meta.tradeVolume || t.quantity || 0);
        const targetPrice = meta.targetPrice ?? '';
        const stopLossPrice = meta.stopLossPrice ?? '';
        const rr = meta.riskRewardRatio ? `1:${meta.riskRewardRatio}` : '1:2';
        const duration = meta.tradeDuration || '—';
        const exitVerified = meta.exitBrokerVerified
          ? 'VERIFIED'
          : t.tradeStatus === 'OPEN'
          ? 'OPEN'
          : 'RECORDED';
        const base = includeSubscriberColumns
          ? [
              t.id,
              t.subscriberName,
              t.subscriberId,
              t.subscriberMobile || '',
              category,
              t.stockName,
              t.optionSymbol || t.symbol,
              t.optionType || 'EQ',
              t.tradeType,
              t.entryPrice,
              t.exitPrice ?? '',
              lots,
              t.quantity,
              tradeVolume,
              targetPrice,
              stopLossPrice,
              rr,
              t.pnl,
              t.pnlPercent,
              t.tradeDate,
              t.tradeTime,
              duration,
              t.tradeStatus,
              exitVerified,
              t.executionMode,
            ]
          : [
              t.id,
              category,
              t.stockName,
              t.optionSymbol || t.symbol,
              t.optionType || 'EQ',
              t.tradeType,
              t.entryPrice,
              t.exitPrice ?? '',
              lots,
              t.quantity,
              tradeVolume,
              targetPrice,
              stopLossPrice,
              rr,
              t.pnl,
              t.pnlPercent,
              t.tradeDate,
              t.tradeTime,
              duration,
              t.tradeStatus,
              exitVerified,
              t.executionMode,
            ];
        return base.map(escapeCsv).join(',');
      }),
    ];

    return lines.join('\r\n');
  }
}

export const tradeHistoryService = new TradeHistoryService();
