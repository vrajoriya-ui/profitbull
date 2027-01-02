import { FieldValue } from 'firebase-admin/firestore';
import { getAdminFirestore } from './firebaseAdminFirestore';
import type { SubscriberTradeRecord } from '../src/types/scanner';

// ============================================================================
// CANONICAL FIRESTORE TRADE HISTORY STORE
// Single source of truth for ALL closed trades across ProfitBull engines.
// - Never throws unhandled errors into exit paths.
// - Always logs [TRADE_HISTORY_WRITE_FAILED] on Firestore write failure.
// - Reads avoid composite indexes by querying bounded single-field slices
//   and filtering status / IST date range safely in memory.
// ============================================================================

export const TRADE_HISTORY_COLLECTION = 'trade_history';
export const LEGACY_ACTIVE_TRADES_COLLECTION = 'active_trades';

export const VALID_CLOSED_STATUSES = new Set<string>([
  'CLOSED',
  'EXITED',
  'COMPLETED',
  'SQUARED_OFF',
  'SL_HIT',
  'TARGET_HIT',
  'TRAILING_SL_HIT',
  'MANUAL_EXIT',
  'EMERGENCY_EXITED',
  'PROFIT_FLOOR_HIT',
]);

export interface NormalizedTradeHistoryDoc {
  tradeId: string;
  subscriberId: string;
  accountId: string;
  subscriberName: string;
  subscriberEmail: string;
  clientCode: string | null;
  symbol: string;
  exchange: string;
  engine: string;
  strategy: string;
  side: 'BUY' | 'SELL';
  quantity: number;
  lots: number;
  entryPrice: number;
  exitPrice: number;
  realizedPnl: number;
  pnl: number;
  netPnl: number;
  exitReason: string;
  exitReasonDetail: string | null;
  exitOrderId: string | null;
  entryOrderId: string | null;
  executionMode: 'BROKER_LIVE' | 'PAPER_TRADING';
  status: 'CLOSED';
  originalStatus: string;
  openedAt: string;
  openedAtMs: number;
  closedAt: string;
  closedAtMs: number;
  dateIST: string;
  sourceCollection?: string;
  engine_id?: string | null;
  segment?: string | null;
  entry_time?: string | null;
  exit_time?: string | null;
  is_expiry_day?: boolean | null;
  realized_pnl?: number | null;
  mfe?: number | null;
  mae?: number | null;
}

export interface ClosedTradeWriteInput {
  tradeId: string;
  subscriberId?: string | null;
  accountId?: string | null;
  subscriberName?: string | null;
  subscriberEmail?: string | null;
  clientCode?: string | null;
  symbol?: string | null;
  exchange?: string | null;
  engine?: string | null;
  engine_id?: string | null;
  segment?: string | null;
  strategy?: string | null;
  side?: string | null;
  quantity?: number | null;
  lots?: number | null;
  entryPrice?: number | null;
  exitPrice?: number | null;
  realizedPnl?: number | null;
  realized_pnl?: number | null;
  exitReason?: string | null;
  exitOrderId?: string | null;
  entryOrderId?: string | null;
  executionMode?: string | null;
  originalStatus?: string | null;
  openedAt?: unknown;
  closedAt?: unknown;
  entry_time?: string | null;
  exit_time?: string | null;
  is_expiry_day?: boolean | null;
  mfe?: number | null;
  mae?: number | null;
}

export function sanitizeTradeHistoryDocId(tradeId: string): string {
  const cleaned = String(tradeId || '')
    .trim()
    .replace(/[^A-Za-z0-9_.-]/g, '_')
    .slice(0, 128);
  return cleaned || `trade_${Date.now()}`;
}

export function parseTimestampMs(raw: unknown): number {
  if (raw === null || raw === undefined || raw === '') return 0;

  // Firestore Timestamp instance
  if (typeof raw === 'object' && raw !== null) {
    const obj = raw as Record<string, any>;
    if (typeof obj.toMillis === 'function') {
      try {
        const ms = Number(obj.toMillis());
        if (Number.isFinite(ms) && ms > 0) return ms;
      } catch {
        // ignore
      }
    }
    if (typeof obj.toDate === 'function') {
      try {
        const dt = obj.toDate();
        if (dt instanceof Date && Number.isFinite(dt.getTime())) return dt.getTime();
      } catch {
        // ignore
      }
    }
    if (raw instanceof Date && Number.isFinite(raw.getTime())) {
      return raw.getTime();
    }
    const sec = obj._seconds ?? obj.seconds;
    const nanos = obj._nanoseconds ?? obj.nanoseconds ?? 0;
    if (typeof sec === 'number' && Number.isFinite(sec)) {
      return Math.floor(sec * 1000 + (Number(nanos) || 0) / 1_000_000);
    }
    return 0;
  }

  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    // Support seconds vs milliseconds cleanly
    return raw < 1e11 ? Math.floor(raw * 1000) : Math.floor(raw);
  }

  const s = String(raw).trim();
  if (!s) return 0;

  // Pure numeric string
  if (/^\d{10,16}$/.test(s)) {
    const n = Number(s);
    return n < 1e11 ? Math.floor(n * 1000) : Math.floor(n);
  }

  // Date-only YYYY-MM-DD interpreted in IST midday to avoid timezone boundary slip
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    const parsed = Date.parse(`${s}T12:00:00.000+05:30`);
    return Number.isFinite(parsed) ? parsed : 0;
  }

  const direct = Date.parse(s);
  if (Number.isFinite(direct) && direct > 0) return direct;

  // "YYYY-MM-DD HH:mm:ss" fallback
  const ymdHms = s.match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}(?::\d{2})?)$/);
  if (ymdHms) {
    const parsed = Date.parse(`${ymdHms[1]}T${ymdHms[2]}+05:30`);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }

  return 0;
}

export function toDateIst(ms: number): string {
  const safeMs = Number.isFinite(ms) && ms > 0 ? ms : Date.now();
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(safeMs));
}

export function toIstClockString(ms: number): string {
  const safeMs = Number.isFinite(ms) && ms > 0 ? ms : Date.now();
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).format(new Date(safeMs));
  return `${parts} IST`;
}

export function getIstDayBoundsMs(dateIst: string): { startMs: number; endMs: number } {
  const clean = /^\d{4}-\d{2}-\d{2}$/.test(String(dateIst || '').trim())
    ? String(dateIst).trim()
    : toDateIst(Date.now());
  const startMs = Date.parse(`${clean}T00:00:00.000+05:30`);
  const endMs = Date.parse(`${clean}T23:59:59.999+05:30`);
  return { startMs, endMs };
}

export function isClosedTradeStatus(rawStatus: unknown): boolean {
  const s = String(rawStatus || '').toUpperCase().trim();
  return VALID_CLOSED_STATUSES.has(s);
}

export function normalizeExitReasonCode(rawReason: unknown, rawStatus?: unknown): string {
  const combined = `${String(rawReason || '')} ${String(rawStatus || '')}`.toUpperCase();
  if (combined.includes('PROFIT_FLOOR') || combined.includes('PROFIT_LOCK') || combined.includes('PROFIT LOCK')) {
    return 'PROFIT_LOCK';
  }
  if (combined.includes('HARD') || combined.includes('15:15') || combined.includes('EOD') || combined.includes('SQUARED_OFF') || combined.includes('SQUARE_OFF') || combined.includes('SQUARE-OFF')) {
    return 'HARD_SQUAREOFF';
  }
  if (combined.includes('STAGNATION')) {
    return 'STAGNATION';
  }
  if (combined.includes('EMERGENCY')) {
    return 'EMERGENCY_EXIT';
  }
  if (combined.includes('TRAILING') || combined.includes('TSL') || combined.includes('BREAKEVEN')) {
    return 'TSL';
  }
  if (combined.includes('TARGET')) {
    return 'TARGET';
  }
  if (combined.includes('MANUAL')) {
    return 'MANUAL';
  }
  if (combined.includes('SL_HIT') || combined.includes('STOP') || combined.includes('BROKER_SL')) {
    return 'SL';
  }
  return 'CLOSED';
}

function toFiniteNumber(val: unknown): number | null {
  if (val === null || val === undefined || val === '') return null;
  const n = Number(val);
  return Number.isFinite(n) ? n : null;
}

export function computeRealizedPnl(params: {
  side: 'BUY' | 'SELL';
  quantity: number;
  entryPrice: number;
  exitPrice: number;
  explicitPnl?: unknown;
}): number {
  const explicit = toFiniteNumber(params.explicitPnl);
  if (explicit !== null) {
    return Number(explicit.toFixed(2));
  }
  if (params.entryPrice > 0 && params.exitPrice > 0 && params.quantity > 0) {
    const diff =
      params.side === 'SELL'
        ? params.entryPrice - params.exitPrice
        : params.exitPrice - params.entryPrice;
    return Number((diff * params.quantity).toFixed(2));
  }
  return 0;
}

export function isTradeDateExpiryDay(tradeDateIst: string, expiryIsoOrRaw?: string | null): boolean {
  const tradeDate = String(tradeDateIst || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(tradeDate)) return false;
  const raw = String(expiryIsoOrRaw || '').trim();
  if (!raw) return false;
  if (/^\d{4}-\d{2}-\d{2}/.test(raw)) {
    return raw.slice(0, 10) === tradeDate;
  }
  const ms = parseTimestampMs(raw);
  if (ms > 0) {
    return toDateIst(ms) === tradeDate;
  }
  return false;
}

export function normalizeClosedTradeInput(input: ClosedTradeWriteInput): NormalizedTradeHistoryDoc {
  const tradeId = String(input.tradeId || '').trim();
  const side: 'BUY' | 'SELL' = String(input.side || 'BUY').toUpperCase() === 'SELL' ? 'SELL' : 'BUY';
  const quantity = Math.max(0, Math.round(toFiniteNumber(input.quantity) ?? 0));
  const lots = Math.max(1, Math.round(toFiniteNumber(input.lots) ?? 1));
  const entryPrice = Number((toFiniteNumber(input.entryPrice) ?? 0).toFixed(2));
  const exitPrice = Number((toFiniteNumber(input.exitPrice) ?? entryPrice).toFixed(2));
  const realizedPnl = computeRealizedPnl({
    side,
    quantity,
    entryPrice,
    exitPrice,
    explicitPnl: input.realizedPnl ?? input.realized_pnl,
  });

  const nowMs = Date.now();
  const closedAtMs = parseTimestampMs(input.closedAt) || nowMs;
  const openedAtMs = parseTimestampMs(input.openedAt) || closedAtMs;
  const closedAt = new Date(closedAtMs).toISOString();
  const openedAt = new Date(openedAtMs).toISOString();
  const dateIST = toDateIst(closedAtMs);

  const subscriberId = String(input.subscriberId || input.accountId || 'ADMIN').trim() || 'ADMIN';
  const accountId = String(input.accountId || subscriberId).trim() || subscriberId;
  const symbol = String(input.symbol || 'UNKNOWN').trim().toUpperCase() || 'UNKNOWN';
  const rawEx = String(input.exchange || '').trim().toUpperCase();
  const exchange =
    rawEx ||
    (symbol.includes('NATURALGAS') || symbol.includes('CRUDEOIL') || symbol.includes('GOLD') || symbol.includes('SILVER')
      ? 'MCX'
      : symbol.includes('SENSEX') || symbol.includes('BANKEX')
      ? 'BFO'
      : 'NFO');
  const engine = String(input.engine || input.engine_id || input.strategy || 'ALGO_ENGINE').trim() || 'ALGO_ENGINE';
  const strategy = String(input.strategy || engine).trim() || engine;
  const originalStatus = String(input.originalStatus || 'CLOSED').trim().toUpperCase() || 'CLOSED';
  const exitReasonDetail = input.exitReason ? String(input.exitReason).trim() : null;
  const exitReason = normalizeExitReasonCode(exitReasonDetail, originalStatus);
  const executionMode: 'BROKER_LIVE' | 'PAPER_TRADING' =
    String(input.executionMode || 'BROKER_LIVE').toUpperCase() === 'PAPER_TRADING'
      ? 'PAPER_TRADING'
      : 'BROKER_LIVE';
  const mfeRaw = toFiniteNumber(input.mfe);
  const maeRaw = toFiniteNumber(input.mae);
  const mfe = mfeRaw !== null ? Number(mfeRaw.toFixed(2)) : null;
  const mae = maeRaw !== null ? Number(maeRaw.toFixed(2)) : null;

  return {
    tradeId,
    subscriberId,
    accountId,
    subscriberName: String(input.subscriberName || (subscriberId === 'ADMIN' ? 'Administrator' : subscriberId)).trim(),
    subscriberEmail: String(input.subscriberEmail || '').trim(),
    clientCode: input.clientCode ? String(input.clientCode).trim() : null,
    symbol,
    exchange,
    engine,
    strategy,
    side,
    quantity,
    lots,
    entryPrice,
    exitPrice,
    realizedPnl,
    pnl: realizedPnl,
    netPnl: realizedPnl,
    exitReason,
    exitReasonDetail,
    exitOrderId: input.exitOrderId ? String(input.exitOrderId).trim() : null,
    entryOrderId: input.entryOrderId ? String(input.entryOrderId).trim() : null,
    executionMode,
    status: 'CLOSED',
    originalStatus,
    openedAt,
    openedAtMs,
    closedAt,
    closedAtMs,
    dateIST,
    engine_id: input.engine_id ? String(input.engine_id).trim() : engine,
    segment: input.segment ? String(input.segment).trim().toUpperCase() : exchange,
    entry_time: input.entry_time ? String(input.entry_time).trim() : openedAt,
    exit_time: input.exit_time ? String(input.exit_time).trim() : closedAt,
    is_expiry_day: typeof input.is_expiry_day === 'boolean' ? input.is_expiry_day : null,
    realized_pnl: realizedPnl,
    mfe,
    mae,
  };
}

/**
 * Atomically/idempotently persists a closed trade to the canonical Firestore `trade_history` collection.
 * NEVER throws; always logs `[TRADE_HISTORY_WRITE_FAILED]` with tradeId and error message on failure.
 */
export async function writeClosedTradeToFirestore(input: ClosedTradeWriteInput): Promise<boolean> {
  const tradeId = String(input?.tradeId || '').trim();
  if (!tradeId) {
    console.error('[TRADE_HISTORY_WRITE_FAILED] tradeId=MISSING error=Cannot persist closed trade without tradeId');
    return false;
  }

  try {
    const db = getAdminFirestore();
    const docData = normalizeClosedTradeInput(input);
    const docId = sanitizeTradeHistoryDocId(tradeId);
    await db
      .collection(TRADE_HISTORY_COLLECTION)
      .doc(docId)
      .set(
        {
          ...docData,
          updatedAtServer: FieldValue.serverTimestamp(),
        },
        { merge: true }
      );
    return true;
  } catch (err: any) {
    console.error(
      `[TRADE_HISTORY_WRITE_FAILED] tradeId=${tradeId} error=${err?.message || String(err)}`
    );
    return false;
  }
}

/**
 * Maps any Firestore document from canonical `trade_history` OR legacy `active_trades`
 * (including varying field names like `pnl`, `netPnl`, `exitTime`, `timestamp`, `tradingsymbol`).
 */
export function mapRawDocToTradeHistory(
  docId: string,
  data: Record<string, any> | undefined,
  sourceCollection = TRADE_HISTORY_COLLECTION
): NormalizedTradeHistoryDoc | null {
  if (!data || typeof data !== 'object') return null;
  const rawStatus = data.originalStatus || data.status || data.tradeStatus || data.trade_status || '';
  if (!isClosedTradeStatus(rawStatus)) return null;

  const tradeId = String(data.tradeId || data.id || docId || '').trim();
  if (!tradeId) return null;

  const closedRaw =
    data.closedAtMs ??
    data.closedAt ??
    data.exitTime ??
    data.exit_time ??
    data.updatedAtIso ??
    data.updatedAt ??
    data.timestamp ??
    data.createdAtIso ??
    data.createdAt;
  const openedRaw =
    data.openedAtMs ??
    data.openedAt ??
    data.entryTime ??
    data.entry_time ??
    data.createdAtIso ??
    data.createdAt ??
    closedRaw;

  const explicitPnl =
    data.realizedPnl ??
    data.netPnl ??
    data.net_pnl ??
    data.pnl ??
    data.total_pnl ??
    data.totalPnl ??
    null;

  const doc = normalizeClosedTradeInput({
    tradeId,
    subscriberId: data.subscriberId || data.subscriber_id || data.accountId || 'ADMIN',
    accountId: data.accountId || data.subscriberId || data.subscriber_id || 'ADMIN',
    subscriberName: data.subscriberName || data.subscriber_name || null,
    subscriberEmail: data.subscriberEmail || data.subscriber_email || null,
    clientCode: data.clientCode || data.client_code || null,
    symbol: data.symbol || data.tradingsymbol || data.optionSymbol || data.option_symbol || 'UNKNOWN',
    exchange: data.exchange || null,
    engine: data.engine || data.strategy || 'ALGO_ENGINE',
    strategy: data.strategy || data.engine || 'ALGO_ENGINE',
    side: data.side || data.tradeType || data.trade_type || 'BUY',
    quantity: toFiniteNumber(data.quantity) ?? 0,
    lots: toFiniteNumber(data.lots) ?? 1,
    entryPrice: toFiniteNumber(data.entryPrice ?? data.entry_price) ?? 0,
    exitPrice: toFiniteNumber(data.exitPrice ?? data.exit_price) ?? toFiniteNumber(data.entryPrice ?? data.entry_price) ?? 0,
    realizedPnl: explicitPnl !== null ? toFiniteNumber(explicitPnl) : null,
    exitReason: data.exitReasonDetail || data.exitReason || data.exit_reason || rawStatus,
    exitOrderId: data.exitOrderId || data.exit_order_id || null,
    entryOrderId: data.entryOrderId || data.entry_order_id || data.brokerOrderId || null,
    executionMode: data.executionMode || data.execution_mode || 'BROKER_LIVE',
    originalStatus: String(rawStatus).toUpperCase().trim(),
    openedAt: openedRaw,
    closedAt: closedRaw,
  });

  // Preserve explicit dateIST if valid YYYY-MM-DD
  if (typeof data.dateIST === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(data.dateIST.trim())) {
    doc.dateIST = data.dateIST.trim();
  } else if (typeof data.tradeDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(data.tradeDate.trim())) {
    doc.dateIST = data.tradeDate.trim();
  }

  doc.sourceCollection = sourceCollection;
  return doc;
}

export interface ReadClosedTradesOptions {
  startMs?: number;
  endMs?: number;
  subscriberId?: string;
  limit?: number;
  includeLegacyActiveTrades?: boolean;
}

export interface ReadClosedTradesResult {
  trades: NormalizedTradeHistoryDoc[];
  rawCount: number;
  matchedCount: number;
  sourceCollection: string;
  legacyMergedCount: number;
  indexWarning: string | null;
}

/**
 * Reads closed trades from canonical Firestore `trade_history` (plus optional legacy merge from `active_trades`).
 * Avoids composite index requirements by querying bounded single-field slices and filtering in memory.
 */
export async function readClosedTradesFromFirestore(
  options: ReadClosedTradesOptions = {}
): Promise<ReadClosedTradesResult> {
  const safeLimit = Math.max(10, Math.min(1000, Math.floor(options.limit ?? 500)));
  const includeLegacy = options.includeLegacyActiveTrades !== false;
  const startMs = typeof options.startMs === 'number' && options.startMs > 0 ? options.startMs : 0;
  const endMs = typeof options.endMs === 'number' && options.endMs > 0 ? options.endMs : 0;
  const subscriberFilter = options.subscriberId && options.subscriberId !== 'ALL' ? options.subscriberId.trim() : '';

  const merged = new Map<string, NormalizedTradeHistoryDoc>();
  let rawCount = 0;
  let legacyMergedCount = 0;
  let indexWarning: string | null = null;

  try {
    const db = getAdminFirestore();

    // 1. Canonical collection: `trade_history` (single-field orderBy only -> no composite index needed)
    let thDocs: Array<{ id: string; data: () => Record<string, any> }> = [];
    try {
      const snap = await db
        .collection(TRADE_HISTORY_COLLECTION)
        .orderBy('closedAtMs', 'desc')
        .limit(safeLimit)
        .get();
      thDocs = snap.docs as any;
    } catch (err: any) {
      const msg = String(err?.message || err);
      if (/requires an index|FAILED_PRECONDITION/i.test(msg)) {
        indexWarning = msg;
        console.warn(`[TRADE_HISTORY_INDEX_NOTE] collection=${TRADE_HISTORY_COLLECTION} error=${msg}`);
      }
      // Safe fallback scan with explicit limit (never throws or requires index)
      const fallbackSnap = await db.collection(TRADE_HISTORY_COLLECTION).limit(safeLimit).get();
      thDocs = fallbackSnap.docs as any;
    }

    rawCount += thDocs.length;
    for (const docSnap of thDocs) {
      const mapped = mapRawDocToTradeHistory(docSnap.id, docSnap.data(), TRADE_HISTORY_COLLECTION);
      if (!mapped) continue;
      if (subscriberFilter && mapped.subscriberId !== subscriberFilter && mapped.accountId !== subscriberFilter) {
        continue;
      }
      if (startMs > 0 && mapped.closedAtMs < startMs) continue;
      if (endMs > 0 && mapped.closedAtMs > endMs) continue;
      merged.set(mapped.tradeId, mapped);
    }

    // 2. Legacy closed records inside `active_trades` (canonical `trade_history` always wins on duplicate)
    if (includeLegacy) {
      try {
        const legacySnap = await db.collection(LEGACY_ACTIVE_TRADES_COLLECTION).limit(300).get();
        rawCount += legacySnap.docs.length;
        for (const docSnap of legacySnap.docs) {
          const mapped = mapRawDocToTradeHistory(
            docSnap.id,
            docSnap.data() as Record<string, any>,
            LEGACY_ACTIVE_TRADES_COLLECTION
          );
          if (!mapped) continue;
          if (merged.has(mapped.tradeId)) continue;
          if (subscriberFilter && mapped.subscriberId !== subscriberFilter && mapped.accountId !== subscriberFilter) {
            continue;
          }
          if (startMs > 0 && mapped.closedAtMs < startMs) continue;
          if (endMs > 0 && mapped.closedAtMs > endMs) continue;
          merged.set(mapped.tradeId, mapped);
          legacyMergedCount += 1;
        }
      } catch (legacyErr: any) {
        console.warn(
          `[TRADE_HISTORY_LEGACY_READ_WARN] collection=${LEGACY_ACTIVE_TRADES_COLLECTION} error=${legacyErr?.message || String(legacyErr)}`
        );
      }
    }
  } catch (err: any) {
    console.error(
      `[TRADE_HISTORY_READ_FAILED] collection=${TRADE_HISTORY_COLLECTION} error=${err?.message || String(err)}`
    );
  }

  const trades = Array.from(merged.values()).sort((a, b) => b.closedAtMs - a.closedAtMs);
  return {
    trades,
    rawCount,
    matchedCount: trades.length,
    sourceCollection: TRADE_HISTORY_COLLECTION,
    legacyMergedCount,
    indexWarning,
  };
}

/**
 * Idempotently copies existing closed trades from legacy `active_trades` into canonical `trade_history`.
 * Never deletes or mutates `active_trades` and skips OPEN positions.
 */
export async function backfillClosedActiveTradesToTradeHistory(): Promise<{
  scanned: number;
  backfilled: number;
  failed: number;
}> {
  let scanned = 0;
  let backfilled = 0;
  let failed = 0;
  try {
    const db = getAdminFirestore();
    const snap = await db.collection(LEGACY_ACTIVE_TRADES_COLLECTION).limit(500).get();
    scanned = snap.size;

    for (const docSnap of snap.docs) {
      const data = (docSnap.data() || {}) as Record<string, any>;
      if (!isClosedTradeStatus(data.status)) continue;
      const mapped = mapRawDocToTradeHistory(docSnap.id, data, LEGACY_ACTIVE_TRADES_COLLECTION);
      if (!mapped) continue;

      const ok = await writeClosedTradeToFirestore({
        tradeId: mapped.tradeId,
        subscriberId: mapped.subscriberId,
        accountId: mapped.accountId,
        subscriberName: mapped.subscriberName,
        subscriberEmail: mapped.subscriberEmail,
        clientCode: mapped.clientCode,
        symbol: mapped.symbol,
        exchange: mapped.exchange,
        engine: mapped.engine,
        strategy: mapped.strategy,
        side: mapped.side,
        quantity: mapped.quantity,
        lots: mapped.lots,
        entryPrice: mapped.entryPrice,
        exitPrice: mapped.exitPrice,
        realizedPnl: mapped.realizedPnl,
        exitReason: mapped.exitReasonDetail || mapped.exitReason,
        exitOrderId: mapped.exitOrderId,
        entryOrderId: mapped.entryOrderId,
        executionMode: mapped.executionMode,
        originalStatus: mapped.originalStatus,
        openedAt: mapped.openedAtMs,
        closedAt: mapped.closedAtMs,
      });
      if (ok) backfilled += 1;
      else failed += 1;
    }
  } catch (err: any) {
    console.error(`[TRADE_HISTORY_BACKFILL_FAILED] error=${err?.message || String(err)}`);
  }
  return { scanned, backfilled, failed };
}

/**
 * Converts a canonical Firestore trade document to the existing `SubscriberTradeRecord` UI/API shape.
 */
export function toSubscriberTradeRecord(doc: NormalizedTradeHistoryDoc): SubscriberTradeRecord {
  const denom = Math.max(0.01, doc.entryPrice * Math.max(1, doc.quantity));
  const pnlPercent = doc.entryPrice > 0 && doc.quantity > 0
    ? Number(((doc.realizedPnl / denom) * 100).toFixed(2))
    : 0;
  const optionType: 'CE' | 'PE' | null = doc.symbol.endsWith('CE')
    ? 'CE'
    : doc.symbol.endsWith('PE')
    ? 'PE'
    : null;
  const durationSec = Math.max(0, Math.floor((doc.closedAtMs - doc.openedAtMs) / 1000));
  const h = Math.floor(durationSec / 3600);
  const m = Math.floor((durationSec % 3600) / 60);
  const s = durationSec % 60;
  const tradeDuration = h > 0 ? `${h}h ${m}m ${s}s` : m > 0 ? `${m}m ${s}s` : `${s}s`;

  const displayStatus: SubscriberTradeRecord['tradeStatus'] =
    doc.exitReason === 'TARGET'
      ? 'TARGET_HIT'
      : doc.exitReason === 'SL' || doc.exitReason === 'TSL'
      ? 'SL_HIT'
      : doc.exitReason === 'MANUAL'
      ? 'MANUAL_EXIT'
      : 'SQUARED_OFF';

  return {
    id: doc.tradeId,
    subscriberId: doc.subscriberId,
    subscriberName: doc.subscriberName || doc.subscriberId,
    subscriberEmail: doc.subscriberEmail || '',
    subscriberMobile: null,
    symbol: doc.symbol,
    stockName: doc.symbol,
    optionSymbol: optionType ? doc.symbol : null,
    tradeType: doc.side,
    quantity: doc.quantity,
    entryPrice: doc.entryPrice,
    exitPrice: doc.exitPrice,
    pnl: doc.realizedPnl,
    pnlPercent,
    tradeDate: doc.dateIST,
    tradeTime: `${toIstClockString(doc.openedAtMs)} → ${toIstClockString(doc.closedAtMs)}`,
    tradeStatus: displayStatus,
    executionMode: doc.executionMode,
    brokerOrderId: doc.entryOrderId,
    instrumentType: optionType ? 'ATM_OPTION' : 'EQUITY',
    optionType,
    isArchivedPreReset: false,
    metadata: {
      exchange: doc.exchange,
      engine: doc.engine,
      strategy: doc.strategy,
      exitReason: doc.exitReason,
      exitReasonDetail: doc.exitReasonDetail,
      exitOrderId: doc.exitOrderId,
      numberOfLots: doc.lots,
      tradeDuration,
      sourceCollection: doc.sourceCollection || TRADE_HISTORY_COLLECTION,
    },
    createdAt: doc.openedAt,
    updatedAt: doc.closedAt,
  };
}

/**
 * Computes TODAY'S TOTAL P&L strictly matching today's `dateIST` (Asia/Kolkata).
 */
export async function getTodayTotalPnlIstFromFirestore(
  subscriberId?: string
): Promise<{ dateIST: string; totalRealizedPnl: number; tradeCount: number; tradeIds: string[] }> {
  const dateIST = toDateIst(Date.now());
  const { startMs, endMs } = getIstDayBoundsMs(dateIST);
  const res = await readClosedTradesFromFirestore({
    startMs,
    endMs,
    subscriberId,
    limit: 500,
    includeLegacyActiveTrades: true,
  });
  let totalRealizedPnl = 0;
  const tradeIds: string[] = [];
  for (const t of res.trades) {
    if (t.dateIST !== dateIST) continue;
    totalRealizedPnl += t.realizedPnl;
    tradeIds.push(t.tradeId);
  }
  return {
    dateIST,
    totalRealizedPnl: Number(totalRealizedPnl.toFixed(2)),
    tradeCount: tradeIds.length,
    tradeIds,
  };
}
