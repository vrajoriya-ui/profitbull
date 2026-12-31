import { angelBrokerService, type AngelBrokerSessionContext } from './angelBrokerService';
import {
  ACTIVE_TRADES_COLLECTION,
  acquireExitLockAndCancelBrokerSl,
  placeInitialBrokerSlWithFailClosed,
  releaseExitLockAndFinalizeTrade,
  trailBrokerSlUpwardOnly,
  updateTradeProfitLockFields,
  type ActiveTradeSlRecord,
} from './brokerStopLossGuard';
import { getAdminFirestore } from './firebaseAdminFirestore';
import { adminTradingStrategyStore } from './adminTradingStrategyStore';
import { getIstClockParts } from './globalRiskProtectionService';
import { getDb } from './db';
import {
  getIstDayBoundsMs,
  readClosedTradesFromFirestore,
} from './tradeHistoryFirestoreStore';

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
  highestFavorablePrice: number;
  lowestFavorablePrice: number;
  initialSlDistance: number;
  currentProfitPoints: number;
  entryTimestamp: number;
  tslStage: number;
  breakevenApplied: boolean;
  partialExitApplied: boolean;
  partialExitOrderId: string | null;
  tslStep: number;
  peakProfit: number;
  floorProfit: number | null;
  profitLockActive: boolean;
  profitLockClosing: boolean;
  tickSize: number;
  lastModifyAtMs: number;
  registeredAtMs: number;
  ctx?: AngelBrokerSessionContext;
}

/**
 * Central ₹-based Profit-Floor Ratchet (One-Way Trailing Profit Lock) thresholds.
 * Edit these values in one place to tune per-trade MTM profit protection.
 */
export const PROFIT_FLOOR_RATCHET_CONFIG = {
  breakevenTriggerInr: 1000, // Tier 1: peakProfit >= ₹1,000 -> lock ₹150 break-even+ buffer
  breakevenFloorInr: 150,
  tier2TriggerInr: 2000, // Tier 2: ₹2,000–₹3,499 -> lock 50% of peakProfit
  tier2LockPct: 0.5,
  tier3TriggerInr: 3500, // Tier 3: ₹3,500–₹4,999 -> lock 60% of peakProfit
  tier3LockPct: 0.6,
  tier4TriggerInr: 5000, // Tier 4: >= ₹5,000 -> trail (peakProfit - ₹1,200), uncapped upside
  tier4TrailBufferInr: 1200,
} as const;

/**
 * Pure one-way ₹ Profit-Floor calculation from peak unrealized profit.
 * Returns null below Tier 1 so initial SL remains in control.
 */
export function calculateProfitFloor(peakProfit: number): number | null {
  if (!Number.isFinite(peakProfit) || peakProfit < PROFIT_FLOOR_RATCHET_CONFIG.breakevenTriggerInr) {
    return null;
  }
  if (peakProfit < PROFIT_FLOOR_RATCHET_CONFIG.tier2TriggerInr) {
    return PROFIT_FLOOR_RATCHET_CONFIG.breakevenFloorInr;
  }
  if (peakProfit < PROFIT_FLOOR_RATCHET_CONFIG.tier3TriggerInr) {
    return Math.floor(peakProfit * PROFIT_FLOOR_RATCHET_CONFIG.tier2LockPct);
  }
  if (peakProfit < PROFIT_FLOOR_RATCHET_CONFIG.tier4TriggerInr) {
    return Math.floor(peakProfit * PROFIT_FLOOR_RATCHET_CONFIG.tier3LockPct);
  }
  return Math.floor(peakProfit - PROFIT_FLOOR_RATCHET_CONFIG.tier4TrailBufferInr);
}

// ============================================================================
// DAILY COMBINED MTM PROFIT LOCK (PER USER, PER IST DAY)
// Persists in Firestore `daily_profit_lock/{uid}_{YYYY-MM-DD}` + SQLite mirror
// ============================================================================

export const DAILY_PROFIT_LOCK_COLLECTION = 'daily_profit_lock';
const DAILY_PROFIT_LOCK_REALIZED_CACHE_TTL_MS = 15_000;
const DAILY_PROFIT_LOCK_LOG_THROTTLE_MS = 30_000;
const DAILY_PROFIT_LOCK_CACHE_MAX = 200;

export interface DailyProfitLockState {
  docId: string;
  uid: string;
  dateIST: string;
  peakDailyMtm: number;
  floorDailyMtm: number;
  profitLockTriggered: boolean;
  tradingHaltedForDay: boolean;
  lastDailyMtm: number;
  realizedPnlToday: number;
  openUnrealizedPnl: number;
  exitDailyMtm: number | null;
  triggeredAt: string | null;
  lastUpdatedAt: string;
}

const dailyProfitLockCache = new Map<string, DailyProfitLockState>();
const dailyProfitLockClosing = new Set<string>();
const dailyRealizedPnlCache = new Map<
  string,
  { realizedPnlToday: number; cachedAtMs: number; source: 'firestore' | 'sqlite' }
>();
const dailyBrokerPositionsCache = new Map<
  string,
  {
    verified: boolean;
    positions: Array<{
      tradingsymbol: string;
      exchange: string;
      producttype: string;
      netqty: number;
      pnl: number;
      ltp: number;
    }>;
    cachedAtMs: number;
  }
>();
const dailyProfitLockLastLogAtMs = new Map<string, number>();

export function normalizeDailyProfitLockUid(rawUid: string | null | undefined): string {
  const clean = String(rawUid || 'admin')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return (clean || 'admin').slice(0, 80);
}

export function buildDailyProfitLockDocId(
  rawUid: string | null | undefined,
  dateIST: string
): string {
  return `${normalizeDailyProfitLockUid(rawUid)}_${dateIST}`;
}

/**
 * Pure one-way Daily Combined MTM Profit-Floor calculation:
 * - < ₹1,000 -> ₹0 (no lock active)
 * - >= ₹1,000 -> ₹150
 * - >= ₹2,000 -> 50% of peakDailyMtm
 * - >= ₹3,500 -> 60% of peakDailyMtm
 * - >= ₹5,000 -> peakDailyMtm - ₹1,200 (e.g., ₹6,400 peak -> ₹5,200 floor)
 */
export function calculateDailyMtmFloor(peakDailyMtm: number): number {
  const floor = calculateProfitFloor(peakDailyMtm);
  return floor !== null && Number.isFinite(floor) && floor > 0 ? Math.floor(floor) : 0;
}

function pruneBoundedMap<T>(map: Map<string, T>, maxSize = DAILY_PROFIT_LOCK_CACHE_MAX): void {
  while (map.size > maxSize) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

function defaultDailyProfitLockState(
  rawUid: string,
  dateIST: string
): DailyProfitLockState {
  const uid = normalizeDailyProfitLockUid(rawUid);
  return {
    docId: `${uid}_${dateIST}`,
    uid,
    dateIST,
    peakDailyMtm: 0,
    floorDailyMtm: 0,
    profitLockTriggered: false,
    tradingHaltedForDay: false,
    lastDailyMtm: 0,
    realizedPnlToday: 0,
    openUnrealizedPnl: 0,
    exitDailyMtm: null,
    triggeredAt: null,
    lastUpdatedAt: new Date().toISOString(),
  };
}

function mergeDailyProfitLockMonotonic(
  base: DailyProfitLockState,
  incoming: Partial<DailyProfitLockState>
): DailyProfitLockState {
  const incomingPeak = Number(incoming.peakDailyMtm);
  const peakDailyMtm = Number.isFinite(incomingPeak)
    ? Math.max(base.peakDailyMtm, incomingPeak)
    : base.peakDailyMtm;
  const incomingFloor = Number(incoming.floorDailyMtm);
  const candidateFromPeak = calculateDailyMtmFloor(peakDailyMtm);
  const floorDailyMtm = Math.max(
    base.floorDailyMtm,
    Number.isFinite(incomingFloor) && incomingFloor > 0 ? incomingFloor : 0,
    candidateFromPeak
  );
  const profitLockTriggered = Boolean(base.profitLockTriggered || incoming.profitLockTriggered);
  const tradingHaltedForDay = Boolean(
    base.tradingHaltedForDay || incoming.tradingHaltedForDay || profitLockTriggered
  );
  return {
    docId: base.docId,
    uid: base.uid,
    dateIST: base.dateIST,
    peakDailyMtm: Number(peakDailyMtm.toFixed(2)),
    floorDailyMtm: Math.floor(floorDailyMtm),
    profitLockTriggered,
    tradingHaltedForDay,
    lastDailyMtm: Number.isFinite(Number(incoming.lastDailyMtm))
      ? Number(Number(incoming.lastDailyMtm).toFixed(2))
      : base.lastDailyMtm,
    realizedPnlToday: Number.isFinite(Number(incoming.realizedPnlToday))
      ? Number(Number(incoming.realizedPnlToday).toFixed(2))
      : base.realizedPnlToday,
    openUnrealizedPnl: Number.isFinite(Number(incoming.openUnrealizedPnl))
      ? Number(Number(incoming.openUnrealizedPnl).toFixed(2))
      : base.openUnrealizedPnl,
    exitDailyMtm:
      base.exitDailyMtm !== null
        ? base.exitDailyMtm
        : incoming.exitDailyMtm !== undefined && incoming.exitDailyMtm !== null && Number.isFinite(Number(incoming.exitDailyMtm))
        ? Number(Number(incoming.exitDailyMtm).toFixed(2))
        : null,
    triggeredAt: base.triggeredAt || (typeof incoming.triggeredAt === 'string' ? incoming.triggeredAt : null),
    lastUpdatedAt:
      typeof incoming.lastUpdatedAt === 'string' && incoming.lastUpdatedAt
        ? incoming.lastUpdatedAt
        : base.lastUpdatedAt,
  };
}

function readDailyProfitLockFromSqlite(docId: string): DailyProfitLockState | null {
  try {
    ensureTslTableSchema();
    const db = getDb();
    const row = db
      .prepare(`SELECT * FROM daily_profit_lock WHERE doc_id = ? LIMIT 1`)
      .get(docId) as Record<string, any> | undefined;
    if (!row) return null;
    return {
      docId: String(row.doc_id),
      uid: String(row.uid || 'admin'),
      dateIST: String(row.date_ist || ''),
      peakDailyMtm: Number.isFinite(Number(row.peak_daily_mtm)) ? Number(row.peak_daily_mtm) : 0,
      floorDailyMtm: Number.isFinite(Number(row.floor_daily_mtm))
        ? Math.max(0, Math.floor(Number(row.floor_daily_mtm)))
        : 0,
      profitLockTriggered: Number(row.profit_lock_triggered || 0) === 1,
      tradingHaltedForDay: Number(row.trading_halted_for_day || 0) === 1,
      lastDailyMtm: Number.isFinite(Number(row.last_daily_mtm)) ? Number(row.last_daily_mtm) : 0,
      realizedPnlToday: Number.isFinite(Number(row.realized_pnl_today))
        ? Number(row.realized_pnl_today)
        : 0,
      openUnrealizedPnl: Number.isFinite(Number(row.open_unrealized_pnl))
        ? Number(row.open_unrealized_pnl)
        : 0,
      exitDailyMtm:
        row.exit_daily_mtm !== null &&
        row.exit_daily_mtm !== undefined &&
        Number.isFinite(Number(row.exit_daily_mtm))
          ? Number(row.exit_daily_mtm)
          : null,
      triggeredAt: row.triggered_at ? String(row.triggered_at) : null,
      lastUpdatedAt: String(row.last_updated_at || new Date().toISOString()),
    };
  } catch {
    return null;
  }
}

function persistDailyProfitLockToSqlite(state: DailyProfitLockState): void {
  try {
    ensureTslTableSchema();
    const db = getDb();
    db.prepare(`
      INSERT INTO daily_profit_lock (
        doc_id, uid, date_ist, peak_daily_mtm, floor_daily_mtm,
        profit_lock_triggered, trading_halted_for_day,
        last_daily_mtm, realized_pnl_today, open_unrealized_pnl,
        exit_daily_mtm, triggered_at, last_updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(doc_id) DO UPDATE SET
        peak_daily_mtm = MAX(daily_profit_lock.peak_daily_mtm, excluded.peak_daily_mtm),
        floor_daily_mtm = MAX(daily_profit_lock.floor_daily_mtm, excluded.floor_daily_mtm),
        profit_lock_triggered = MAX(daily_profit_lock.profit_lock_triggered, excluded.profit_lock_triggered),
        trading_halted_for_day = MAX(daily_profit_lock.trading_halted_for_day, excluded.trading_halted_for_day),
        last_daily_mtm = excluded.last_daily_mtm,
        realized_pnl_today = excluded.realized_pnl_today,
        open_unrealized_pnl = excluded.open_unrealized_pnl,
        exit_daily_mtm = COALESCE(daily_profit_lock.exit_daily_mtm, excluded.exit_daily_mtm),
        triggered_at = COALESCE(daily_profit_lock.triggered_at, excluded.triggered_at),
        last_updated_at = excluded.last_updated_at
    `).run(
      state.docId,
      state.uid,
      state.dateIST,
      state.peakDailyMtm,
      state.floorDailyMtm,
      state.profitLockTriggered ? 1 : 0,
      state.tradingHaltedForDay ? 1 : 0,
      state.lastDailyMtm,
      state.realizedPnlToday,
      state.openUnrealizedPnl,
      state.exitDailyMtm,
      state.triggeredAt,
      state.lastUpdatedAt
    );
  } catch (err: any) {
    console.warn(`[DAILY_PROFIT_LOCK][SQLITE_WARN] docId=${state.docId} reason=${err?.message || String(err)}`);
  }
}

async function persistDailyProfitLockState(state: DailyProfitLockState): Promise<DailyProfitLockState> {
  const existing = dailyProfitLockCache.get(state.docId) || readDailyProfitLockFromSqlite(state.docId);
  const merged = existing ? mergeDailyProfitLockMonotonic(existing, state) : state;
  merged.lastUpdatedAt = new Date().toISOString();
  dailyProfitLockCache.set(merged.docId, merged);
  pruneBoundedMap(dailyProfitLockCache);
  persistDailyProfitLockToSqlite(merged);
  try {
    const db = getAdminFirestore();
    await db
      .collection(DAILY_PROFIT_LOCK_COLLECTION)
      .doc(merged.docId)
      .set(
        {
          uid: merged.uid,
          dateIST: merged.dateIST,
          peakDailyMtm: merged.peakDailyMtm,
          floorDailyMtm: merged.floorDailyMtm,
          profitLockTriggered: merged.profitLockTriggered,
          tradingHaltedForDay: merged.tradingHaltedForDay,
          lastDailyMtm: merged.lastDailyMtm,
          realizedPnlToday: merged.realizedPnlToday,
          openUnrealizedPnl: merged.openUnrealizedPnl,
          exitDailyMtm: merged.exitDailyMtm,
          triggeredAt: merged.triggeredAt,
          lastUpdatedAt: merged.lastUpdatedAt,
        },
        { merge: true }
      );
  } catch (err: any) {
    console.error(
      `[DAILY_PROFIT_LOCK][FIRESTORE_WRITE_FAIL] docId=${merged.docId} reason=${err?.message || String(err)}`
    );
  }
  return merged;
}

/**
 * Loads `daily_profit_lock/{uid}_{YYYY-MM-DD}` monotonically from in-memory + SQLite + Firestore.
 * Guarantees peakDailyMtm / floorDailyMtm can NEVER decrease and triggered/halted can NEVER reset.
 */
export async function loadDailyProfitLockState(
  rawUid: string | null | undefined,
  dateIST: string = getIstClockParts(new Date()).dateStr
): Promise<DailyProfitLockState> {
  const uid = normalizeDailyProfitLockUid(rawUid);
  const docId = `${uid}_${dateIST}`;
  let merged = dailyProfitLockCache.get(docId) || defaultDailyProfitLockState(uid, dateIST);

  const sqliteRow = readDailyProfitLockFromSqlite(docId);
  if (sqliteRow) {
    merged = mergeDailyProfitLockMonotonic(merged, sqliteRow);
  }

  try {
    const db = getAdminFirestore();
    const snap = await db.collection(DAILY_PROFIT_LOCK_COLLECTION).doc(docId).get();
    if (snap.exists) {
      const data = (snap.data() || {}) as Record<string, any>;
      merged = mergeDailyProfitLockMonotonic(merged, {
        peakDailyMtm: data.peakDailyMtm,
        floorDailyMtm: data.floorDailyMtm,
        profitLockTriggered: Boolean(data.profitLockTriggered),
        tradingHaltedForDay: Boolean(data.tradingHaltedForDay),
        lastDailyMtm: data.lastDailyMtm,
        realizedPnlToday: data.realizedPnlToday,
        openUnrealizedPnl: data.openUnrealizedPnl,
        exitDailyMtm: data.exitDailyMtm ?? null,
        triggeredAt: typeof data.triggeredAt === 'string' ? data.triggeredAt : null,
        lastUpdatedAt: typeof data.lastUpdatedAt === 'string' ? data.lastUpdatedAt : merged.lastUpdatedAt,
      });
    }
  } catch (err: any) {
    console.warn(
      `[DAILY_PROFIT_LOCK][FIRESTORE_READ_WARN] docId=${docId} reason=${err?.message || String(err)}`
    );
  }

  dailyProfitLockCache.set(docId, merged);
  pruneBoundedMap(dailyProfitLockCache);
  if (merged.peakDailyMtm > 0 || merged.floorDailyMtm > 0 || merged.profitLockTriggered) {
    persistDailyProfitLockToSqlite(merged);
  }
  return merged;
}

/**
 * Rehydrates all `daily_profit_lock` records for today's IST date on container startup.
 */
export async function rehydrateDailyProfitLocksFromFirestoreOnBoot(): Promise<number> {
  let count = 0;
  const dateIST = getIstClockParts(new Date()).dateStr;
  try {
    ensureTslTableSchema();
    const dbSqlite = getDb();
    const rows = dbSqlite
      .prepare(`SELECT doc_id, uid FROM daily_profit_lock WHERE date_ist = ?`)
      .all(dateIST) as Array<{ doc_id: string; uid: string }>;
    for (const r of rows) {
      const st = readDailyProfitLockFromSqlite(r.doc_id);
      if (st) {
        dailyProfitLockCache.set(st.docId, st);
        count += 1;
      }
    }
  } catch {
    // Non-fatal
  }

  try {
    const db = getAdminFirestore();
    const snap = await db
      .collection(DAILY_PROFIT_LOCK_COLLECTION)
      .where('dateIST', '==', dateIST)
      .limit(100)
      .get();
    for (const docSnap of snap.docs) {
      const d = (docSnap.data() || {}) as Record<string, any>;
      const uid = normalizeDailyProfitLockUid(d.uid || docSnap.id.replace(`_${dateIST}`, ''));
      const base =
        dailyProfitLockCache.get(docSnap.id) || defaultDailyProfitLockState(uid, dateIST);
      const merged = mergeDailyProfitLockMonotonic(base, {
        peakDailyMtm: d.peakDailyMtm,
        floorDailyMtm: d.floorDailyMtm,
        profitLockTriggered: Boolean(d.profitLockTriggered),
        tradingHaltedForDay: Boolean(d.tradingHaltedForDay),
        lastDailyMtm: d.lastDailyMtm,
        realizedPnlToday: d.realizedPnlToday,
        openUnrealizedPnl: d.openUnrealizedPnl,
        exitDailyMtm: d.exitDailyMtm ?? null,
        triggeredAt: typeof d.triggeredAt === 'string' ? d.triggeredAt : null,
        lastUpdatedAt: typeof d.lastUpdatedAt === 'string' ? d.lastUpdatedAt : base.lastUpdatedAt,
      });
      dailyProfitLockCache.set(merged.docId, merged);
      persistDailyProfitLockToSqlite(merged);
      count += 1;
      console.log(
        `[DAILY_PROFIT_LOCK][REHYDRATED] docId=${merged.docId} peakDailyMtm=${merged.peakDailyMtm.toFixed(2)} floorDailyMtm=${merged.floorDailyMtm} profitLockTriggered=${merged.profitLockTriggered} tradingHaltedForDay=${merged.tradingHaltedForDay}`
      );
    }
  } catch (err: any) {
    console.warn(`[DAILY_PROFIT_LOCK][REHYDRATE_WARN] reason=${err?.message || String(err)}`);
  }
  return count;
}

function isAdminIdentifier(rawEmailOrId: string | null | undefined): boolean {
  const adminEmail = String(process.env.ADMIN_EMAIL || 'vrajoriya@gmail.com')
    .trim()
    .toLowerCase();
  const clean = String(rawEmailOrId || '').trim().toLowerCase();
  return !clean || clean === 'admin' || clean === adminEmail;
}

/**
 * Fetches today's accurate realized P&L for a specific user from canonical Firestore
 * `trade_history` (+ legacy `active_trades`), falling back to SQLite closed trade tables
 * if Firestore is unreachable. Results are cached briefly per user (15s).
 */
export async function fetchRealizedPnlTodayForUser(
  rawUid: string | null | undefined,
  dateIST: string = getIstClockParts(new Date()).dateStr,
  options?: { forceRefresh?: boolean }
): Promise<number> {
  const uid = normalizeDailyProfitLockUid(rawUid);
  const cacheKey = `${uid}_${dateIST}`;
  const nowMs = Date.now();
  const cached = dailyRealizedPnlCache.get(cacheKey);
  if (
    !options?.forceRefresh &&
    cached &&
    nowMs - cached.cachedAtMs < DAILY_PROFIT_LOCK_REALIZED_CACHE_TTL_MS
  ) {
    return cached.realizedPnlToday;
  }

  const rawLower = String(rawUid || '').trim().toLowerCase();
  const treatAsAdmin = isAdminIdentifier(rawUid);

  try {
    const { startMs, endMs } = getIstDayBoundsMs(dateIST);
    const res = await readClosedTradesFromFirestore({
      startMs,
      endMs,
      limit: 500,
      includeLegacyActiveTrades: true,
    });
    let sum = 0;
    let matchedAny = false;
    for (const t of res.trades) {
      if (t.dateIST !== dateIST) continue;
      const tEmail = String(t.subscriberEmail || '').trim().toLowerCase();
      const tSubId = String(t.subscriberId || '').trim().toLowerCase();
      const tAccId = String(t.accountId || '').trim().toLowerCase();
      const tUidNorm = normalizeDailyProfitLockUid(tEmail || tSubId || tAccId);
      const matchesUser =
        (rawLower && (tEmail === rawLower || tSubId === rawLower || tAccId === rawLower)) ||
        tUidNorm === uid ||
        (treatAsAdmin &&
          (tSubId === 'admin' ||
            tAccId === 'admin' ||
            tUidNorm === 'admin' ||
            isAdminIdentifier(tEmail)));
      if (!matchesUser) continue;
      sum += Number.isFinite(Number(t.realizedPnl)) ? Number(t.realizedPnl) : 0;
      matchedAny = true;
    }
    const total = Number(sum.toFixed(2));
    if (matchedAny || res.rawCount > 0) {
      dailyRealizedPnlCache.set(cacheKey, {
        realizedPnlToday: total,
        cachedAtMs: nowMs,
        source: 'firestore',
      });
      pruneBoundedMap(dailyRealizedPnlCache);
      return total;
    }
  } catch (err: any) {
    console.warn(
      `[DAILY_PROFIT_LOCK][REALIZED_FS_WARN] docId=${cacheKey} reason=${err?.message || String(err)}`
    );
  }

  // SQLite fallback for closed trades today
  let sqlSum = 0;
  try {
    const db = getDb();
    if (treatAsAdmin) {
      try {
        const sRow = db
          .prepare(
            `SELECT COALESCE(SUM(CASE WHEN status = 'CLOSED' THEN net_pnl ELSE 0 END), 0) AS closed_pnl
               FROM Sensex_Options_Trades
              WHERE subscriber_id = 'admin' AND trade_date = ?`
          )
          .get(dateIST) as { closed_pnl?: number } | undefined;
        sqlSum += Number(sRow?.closed_pnl || 0);
      } catch {
        // Optional table
      }
    }
    try {
      const fRow = treatAsAdmin
        ? (db
            .prepare(
              `SELECT COALESCE(SUM(CASE WHEN trade_status = 'CLOSED' THEN pnl ELSE 0 END), 0) AS closed_pnl
                 FROM Subscriber_Trade_History
                WHERE (LOWER(subscriber_id) = 'admin' OR LOWER(subscriber_id) = ? OR LOWER(subscriber_id) IN (SELECT LOWER(id) FROM Admin_Users WHERE is_active = 1))
                  AND trade_date = ?
                  AND is_archived_pre_reset = 0`
            )
            .get(rawLower || 'admin', dateIST) as { closed_pnl?: number } | undefined)
        : (db
            .prepare(
              `SELECT COALESCE(SUM(CASE WHEN trade_status = 'CLOSED' THEN pnl ELSE 0 END), 0) AS closed_pnl
                 FROM Subscriber_Trade_History
                WHERE LOWER(subscriber_id) = ?
                  AND trade_date = ?
                  AND is_archived_pre_reset = 0`
            )
            .get(rawLower, dateIST) as { closed_pnl?: number } | undefined);
      sqlSum += Number(fRow?.closed_pnl || 0);
    } catch {
      // Optional table
    }
  } catch {
    // Non-fatal
  }

  const total = Number(sqlSum.toFixed(2));
  dailyRealizedPnlCache.set(cacheKey, {
    realizedPnlToday: total,
    cachedAtMs: nowMs,
    source: 'sqlite',
  });
  pruneBoundedMap(dailyRealizedPnlCache);
  return total;
}

/**
 * Checks `daily_profit_lock/{uid}_{YYYY-MM-DD}` before any new webhook entry order.
 * Also re-evaluates realized P&L today against the floor so cross-restart or external-exit
 * profit locks cannot be bypassed. Fail-closed: if halted or triggered, returns `blocked: true`.
 */
export async function checkDailyProfitLockBlocked(
  rawUid: string | null | undefined,
  dateIST: string = getIstClockParts(new Date()).dateStr
): Promise<{
  blocked: boolean;
  reason: string;
  state: DailyProfitLockState;
}> {
  let state = await loadDailyProfitLockState(rawUid, dateIST);
  if (state.tradingHaltedForDay || state.profitLockTriggered) {
    return {
      blocked: true,
      reason: `Blocked: Daily profit lock already triggered for today (peak ₹${state.peakDailyMtm.toFixed(2)}, floor ₹${state.floorDailyMtm}, exit ₹${(state.exitDailyMtm ?? state.lastDailyMtm).toFixed(2)})`,
      state,
    };
  }

  // Also refresh realized P&L today in case trades closed outside the watcher loop
  const realizedPnlToday = await fetchRealizedPnlTodayForUser(rawUid, dateIST, {
    forceRefresh: true,
  });
  let openUnrealizedPnl = 0;
  const targetUid = normalizeDailyProfitLockUid(rawUid);
  for (const pos of trackedWebhookPositions.values()) {
    const posUid = normalizeDailyProfitLockUid(pos.subscriberEmail || pos.subscriberId);
    if (posUid !== targetUid) continue;
    openUnrealizedPnl += Number(pos.currentProfitPoints || 0) * pos.quantity;
  }
  const dailyMtm = Number((realizedPnlToday + openUnrealizedPnl).toFixed(2));
  let updated = false;
  if (dailyMtm > state.peakDailyMtm) {
    state.peakDailyMtm = dailyMtm;
    const candidate = calculateDailyMtmFloor(state.peakDailyMtm);
    if (candidate > state.floorDailyMtm) {
      state.floorDailyMtm = candidate;
    }
    updated = true;
  }
  state.lastDailyMtm = dailyMtm;
  state.realizedPnlToday = realizedPnlToday;
  state.openUnrealizedPnl = Number(openUnrealizedPnl.toFixed(2));

  if (state.floorDailyMtm > 0 && dailyMtm <= state.floorDailyMtm) {
    state.profitLockTriggered = true;
    state.tradingHaltedForDay = true;
    state.exitDailyMtm = dailyMtm;
    state.triggeredAt = new Date().toISOString();
    state = await persistDailyProfitLockState(state);
    console.log(
      `[DAILY_PROFIT_LOCK][TRIGGERED] docId=${state.docId} uid=${state.uid} dateIST=${state.dateIST} peakDailyMtm=${state.peakDailyMtm.toFixed(2)} floorDailyMtm=${state.floorDailyMtm} exitDailyMtm=${dailyMtm.toFixed(2)} source=WEBHOOK_ENTRY_CHECK`
    );
    return {
      blocked: true,
      reason: `Blocked: Daily profit lock already triggered for today (peak ₹${state.peakDailyMtm.toFixed(2)}, floor ₹${state.floorDailyMtm}, dailyMtm ₹${dailyMtm.toFixed(2)})`,
      state,
    };
  }

  if (updated) {
    state = await persistDailyProfitLockState(state);
  }

  return {
    blocked: false,
    reason: '',
    state,
  };
}

/**
 * Updates daily realized P&L cache & ratchets peak/floor right after a trade closes,
 * so even closing the final open position preserves the day's high-water mark immediately.
 */
function notifyDailyProfitLockAfterTradeClose(
  pos: TrackedWebhookAtrPosition,
  dateIST: string
): void {
  const rawUid = pos.subscriberEmail || pos.subscriberId || 'admin';
  const uid = normalizeDailyProfitLockUid(rawUid);
  dailyRealizedPnlCache.delete(`${uid}_${dateIST}`);
  void (async () => {
    try {
      const realizedPnlToday = await fetchRealizedPnlTodayForUser(rawUid, dateIST, {
        forceRefresh: true,
      });
      let openUnrealizedPnl = 0;
      for (const other of trackedWebhookPositions.values()) {
        if (normalizeDailyProfitLockUid(other.subscriberEmail || other.subscriberId) !== uid) {
          continue;
        }
        openUnrealizedPnl += Number(other.currentProfitPoints || 0) * other.quantity;
      }
      const dailyMtm = Number((realizedPnlToday + openUnrealizedPnl).toFixed(2));
      const state = await loadDailyProfitLockState(rawUid, dateIST);
      const nextPeak = Math.max(state.peakDailyMtm, dailyMtm);
      const nextFloor = Math.max(state.floorDailyMtm, calculateDailyMtmFloor(nextPeak));
      const changed = nextPeak > state.peakDailyMtm || nextFloor > state.floorDailyMtm;
      const breached = nextFloor > 0 && dailyMtm <= nextFloor && !state.profitLockTriggered;
      if (changed || breached) {
        const nextState: DailyProfitLockState = {
          ...state,
          peakDailyMtm: Number(nextPeak.toFixed(2)),
          floorDailyMtm: nextFloor,
          lastDailyMtm: dailyMtm,
          realizedPnlToday,
          openUnrealizedPnl: Number(openUnrealizedPnl.toFixed(2)),
          profitLockTriggered: state.profitLockTriggered || breached,
          tradingHaltedForDay: state.tradingHaltedForDay || breached,
          exitDailyMtm: breached ? dailyMtm : state.exitDailyMtm,
          triggeredAt: breached ? new Date().toISOString() : state.triggeredAt,
        };
        await persistDailyProfitLockState(nextState);
        if (breached) {
          console.log(
            `[DAILY_PROFIT_LOCK][TRIGGERED] docId=${nextState.docId} uid=${nextState.uid} dateIST=${nextState.dateIST} peakDailyMtm=${nextState.peakDailyMtm.toFixed(2)} floorDailyMtm=${nextState.floorDailyMtm} exitDailyMtm=${dailyMtm.toFixed(2)} source=POST_TRADE_CLOSE`
          );
        }
      }
    } catch {
      // Non-fatal background refresh
    }
  })();
}

/**
 * Squares off a single tracked position as part of the Daily Combined MTM Profit Lock.
 * Cancels pending broker SL via atomic exit lock first to prevent double exits.
 */
async function triggerDailyProfitLockSquareOff(
  pos: TrackedWebhookAtrPosition,
  liveLtp: number,
  istDateStr: string,
  reasonText: string
): Promise<boolean> {
  if (isExitRetryCoolingDown(pos.tradeId) || activeExitInFlight.has(pos.tradeId)) {
    return false;
  }
  activeExitInFlight.add(pos.tradeId);
  try {
    const exitSide: 'BUY' | 'SELL' = pos.side === 'BUY' ? 'SELL' : 'BUY';
    let lockRes: Awaited<ReturnType<typeof acquireExitLockAndCancelBrokerSl>>;
    try {
      lockRes = await acquireExitLockAndCancelBrokerSl(
        {
          tradeId: pos.tradeId,
          engine: 'TRADINGVIEW_WEBHOOK',
          tradingsymbol: pos.tradingsymbol,
          slOrderId: pos.slOrderId,
          reason: 'DAILY_PROFIT_LOCK_HIT',
          executionMode: pos.executionMode,
        },
        pos.ctx
      );
    } catch (cancelErr: any) {
      const cancelMsg = cancelErr?.message || String(cancelErr);
      maybeBackoffStaticIpExit(pos.tradeId, cancelMsg);
      console.error(
        `[DAILY_PROFIT_LOCK][CANCEL_SL_FAIL] symbol=${pos.tradingsymbol} reason=${cancelMsg}`
      );
      return false;
    }

    const exitPrice = liveLtp > 0 ? liveLtp : pos.entryPrice;
    if (lockRes.alreadyExecutedByBrokerSl) {
      const exitId = lockRes.slOrderId || pos.slOrderId || 'BROKER_SL_FILLED';
      await releaseExitLockAndFinalizeTrade(pos.tradeId, {
        status: 'SL_HIT',
        brokerSLStatus: 'SL_HIT',
        exitOrderId: exitId,
        exitPrice: lockRes.averagePrice || exitPrice,
        exitReason: 'DAILY_PROFIT_LOCK_HIT',
      });
      persistPositionToSqlite(pos, 'CLOSED', exitId, 'DAILY_PROFIT_LOCK_HIT');
      exitRetryBlockedUntilMs.delete(pos.tradeId);
      trackedWebhookPositions.delete(pos.tradeId);
      stopWatcherLoopIfIdle();
      return true;
    }

    if (!lockRes.acquired) {
      return false;
    }

    let exitOrderId: string | null = null;
    let exitErr: string | null = null;
    if (pos.executionMode !== 'BROKER_LIVE') {
      exitOrderId = `PAPER-DPL-EXIT-${Date.now()}`;
    } else {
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
            orderPurpose: 'SQUARE_OFF',
            idempotencyKey: `DPL-EXIT-${pos.tradeId}`,
          },
          pos.ctx
        );
        if (exitRes.success && exitRes.orderId) {
          exitOrderId = exitRes.orderId;
        } else {
          exitErr = exitRes.message || exitRes.errorCode || 'Daily profit lock exit rejected by broker';
        }
      } catch (err: any) {
        exitErr = err?.message || String(err);
      }
    }

    if (exitOrderId) {
      await releaseExitLockAndFinalizeTrade(pos.tradeId, {
        status: 'CLOSED',
        brokerSLStatus: 'CLOSED',
        exitOrderId,
        exitPrice,
        exitReason: reasonText,
      });
      await updateTradeProfitLockFields(pos.tradeId, {
        peakProfit: pos.peakProfit,
        floorProfit: pos.floorProfit,
        profitLockActive: true,
        profitLockClosing: false,
      });
      pos.profitLockClosing = false;
      persistPositionToSqlite(pos, 'CLOSED', exitOrderId, 'DAILY_PROFIT_LOCK_HIT');
      const pnl =
        pos.side === 'BUY'
          ? (exitPrice - pos.entryPrice) * pos.quantity
          : (pos.entryPrice - exitPrice) * pos.quantity;
      adminTradingStrategyStore.recordTradeOutcome(
        istDateStr,
        pnl > 0 ? 'WIN' : pnl === 0 ? 'BREAKEVEN' : 'SL'
      );
      exitRetryBlockedUntilMs.delete(pos.tradeId);
      trackedWebhookPositions.delete(pos.tradeId);
      stopWatcherLoopIfIdle();
      return true;
    }

    maybeBackoffStaticIpExit(pos.tradeId, exitErr);
    pos.profitLockClosing = false;
    persistPositionToSqlite(pos, 'OPEN');
    console.error(
      `[DAILY_PROFIT_LOCK][EXIT_FAIL] symbol=${pos.tradingsymbol} reason=${exitErr || 'UNKNOWN'}`
    );
    await releaseExitLockAndFinalizeTrade(pos.tradeId, {
      status: 'OPEN',
      lastSlError: exitErr || 'Daily profit lock exit failed; will retry on next poll',
    });
    return false;
  } finally {
    activeExitInFlight.delete(pos.tradeId);
  }
}

/**
 * Evaluates Combined Daily MTM (realized today + open unrealized across tracked & live broker positions)
 * for a single user, ratchets the one-way floor, logs a throttled verification line, and squares off
 * ALL open positions immediately when `floorDailyMtm > 0 && dailyMtm <= floorDailyMtm`.
 */
async function evaluateDailyMtmProfitLockForUser(params: {
  rawUid: string;
  userPositions: Array<{ pos: TrackedWebhookAtrPosition; liveLtp: number; unrealizedInr: number }>;
  istDateStr: string;
  nowMs: number;
}): Promise<void> {
  const uid = normalizeDailyProfitLockUid(params.rawUid);
  const docId = `${uid}_${params.istDateStr}`;
  const sampleCtx = params.userPositions[0]?.pos.ctx;
  const hasLiveBrokerPos = params.userPositions.some(
    (u) => u.pos.executionMode === 'BROKER_LIVE'
  );

  // 1. Load latest persisted state (Firestore + SQLite + memory, monotonic merge)
  let state = await loadDailyProfitLockState(params.rawUid, params.istDateStr);

  // 2. Realized P&L today (canonical Firestore trade_history + legacy active_trades + SQLite fallback)
  const realizedPnlToday = await fetchRealizedPnlTodayForUser(params.rawUid, params.istDateStr);

  // 3. Open unrealized P&L across tracked positions + any untracked live broker positions
  const trackedSymbols = new Set(
    params.userPositions.map((u) => u.pos.tradingsymbol.trim().toUpperCase())
  );
  let openUnrealizedPnl = params.userPositions.reduce((sum, u) => sum + u.unrealizedInr, 0);

  let untrackedBrokerPositions: Array<{
    tradingsymbol: string;
    exchange: string;
    producttype: string;
    netqty: number;
    pnl: number;
    ltp: number;
  }> = [];

  if (hasLiveBrokerPos) {
    const bpCache = dailyBrokerPositionsCache.get(docId);
    if (bpCache && params.nowMs - bpCache.cachedAtMs < DAILY_PROFIT_LOCK_REALIZED_CACHE_TTL_MS) {
      untrackedBrokerPositions = bpCache.positions.filter(
        (p) => !trackedSymbols.has(p.tradingsymbol.trim().toUpperCase())
      );
    } else {
      try {
        const strict = await angelBrokerService.fetchBrokerPositionsStrict(sampleCtx);
        if (strict.verified) {
          const cleanList = strict.positions.map((p) => ({
            tradingsymbol: String(p.tradingsymbol || ''),
            exchange: String(p.exchange || 'NFO'),
            producttype: String(p.producttype || 'INTRADAY'),
            netqty: Number(p.netqty || 0),
            pnl: Number(p.pnl || 0),
            ltp: Number(p.ltp || 0),
          }));
          dailyBrokerPositionsCache.set(docId, {
            verified: true,
            positions: cleanList,
            cachedAtMs: params.nowMs,
          });
          pruneBoundedMap(dailyBrokerPositionsCache);
          untrackedBrokerPositions = cleanList.filter(
            (p) => !trackedSymbols.has(p.tradingsymbol.trim().toUpperCase())
          );
        }
      } catch {
        // Keep tracked positions MTM if broker getPosition is transiently unavailable
      }
    }
    for (const bp of untrackedBrokerPositions) {
      if (Number.isFinite(bp.pnl)) {
        openUnrealizedPnl += bp.pnl;
      }
    }
  }

  openUnrealizedPnl = Number(openUnrealizedPnl.toFixed(2));
  const dailyMtm = Number((realizedPnlToday + openUnrealizedPnl).toFixed(2));

  // 4. One-way ratchet update
  const prevPeak = state.peakDailyMtm;
  const prevFloor = state.floorDailyMtm;
  if (dailyMtm > state.peakDailyMtm) {
    state.peakDailyMtm = dailyMtm;
  }
  const candidateFloor = calculateDailyMtmFloor(state.peakDailyMtm);
  state.floorDailyMtm = Math.max(state.floorDailyMtm, candidateFloor);
  state.lastDailyMtm = dailyMtm;
  state.realizedPnlToday = realizedPnlToday;
  state.openUnrealizedPnl = openUnrealizedPnl;

  const ratchetedUp = state.peakDailyMtm > prevPeak || state.floorDailyMtm > prevFloor;
  if (ratchetedUp) {
    state = await persistDailyProfitLockState(state);
    console.log(
      `[DAILY_PROFIT_LOCK][RATCHET] docId=${state.docId} uid=${state.uid} dateIST=${state.dateIST} dailyMtm=${dailyMtm.toFixed(2)} peakDailyMtm=${state.peakDailyMtm.toFixed(2)} floorDailyMtm=${state.floorDailyMtm} tradingHaltedForDay=${state.tradingHaltedForDay}`
    );
  }

  // 5. Throttled verification log line on ticks
  const lastLogAt = dailyProfitLockLastLogAtMs.get(docId) || 0;
  if (ratchetedUp || params.nowMs - lastLogAt >= DAILY_PROFIT_LOCK_LOG_THROTTLE_MS) {
    dailyProfitLockLastLogAtMs.set(docId, params.nowMs);
    pruneBoundedMap(dailyProfitLockLastLogAtMs);
    console.log(
      `[DAILY_PROFIT_LOCK][TICK] uid=${state.uid} dateIST=${state.dateIST} dailyMtm=${dailyMtm.toFixed(2)} realizedPnlToday=${realizedPnlToday.toFixed(2)} openUnrealizedPnl=${openUnrealizedPnl.toFixed(2)} peakDailyMtm=${state.peakDailyMtm.toFixed(2)} floorDailyMtm=${state.floorDailyMtm} tradingHaltedForDay=${state.tradingHaltedForDay}`
    );
  }

  // 6. Enforce square-off if floor breached OR if already halted for the day with remaining open positions
  const floorBreached =
    state.floorDailyMtm > 0 && dailyMtm <= state.floorDailyMtm && !dailyProfitLockClosing.has(docId);
  const alreadyHaltedWithOpenPos =
    (state.profitLockTriggered || state.tradingHaltedForDay) &&
    params.userPositions.length > 0 &&
    !dailyProfitLockClosing.has(docId);

  if (!floorBreached && !alreadyHaltedWithOpenPos) {
    return;
  }

  dailyProfitLockClosing.add(docId);
  try {
    // Persist halt flag FIRST (fail-closed) before sending broker exits
    if (!state.profitLockTriggered || !state.tradingHaltedForDay) {
      state = await persistDailyProfitLockState({
        ...state,
        profitLockTriggered: true,
        tradingHaltedForDay: true,
        exitDailyMtm: dailyMtm,
        triggeredAt: state.triggeredAt || new Date().toISOString(),
      });
    }

    const reasonText = `DAILY_PROFIT_LOCK_HIT (peak ₹${state.peakDailyMtm.toFixed(2)}, floor ₹${state.floorDailyMtm}, exit ₹${dailyMtm.toFixed(2)})`;
    let closedCount = 0;

    for (const item of params.userPositions) {
      item.pos.profitLockClosing = true;
      persistPositionToSqlite(item.pos, 'OPEN');
      const ok = await triggerDailyProfitLockSquareOff(
        item.pos,
        item.liveLtp,
        params.istDateStr,
        reasonText
      );
      if (ok) closedCount += 1;
    }

    // Square off any untracked live open broker positions for the same account
    for (const bp of untrackedBrokerPositions) {
      if (!bp.tradingsymbol || !Number.isFinite(bp.netqty) || bp.netqty === 0) continue;
      const exch: WebhookSlExchange =
        bp.exchange === 'MCX' ? 'MCX' : bp.exchange === 'BFO' ? 'BFO' : bp.exchange === 'NSE' ? 'NSE' : 'NFO';
      const prod: 'INTRADAY' | 'CARRYFORWARD' =
        String(bp.producttype || 'INTRADAY').toUpperCase() === 'CARRYFORWARD'
          ? 'CARRYFORWARD'
          : 'INTRADAY';
      try {
        const resolved = await angelBrokerService.resolveContractToken(
          bp.tradingsymbol,
          exch,
          undefined,
          sampleCtx
        );
        if (resolved.resolved && resolved.symboltoken) {
          const sqRes = await angelBrokerService.placeOrderLive(
            {
              symbol: resolved.tradingsymbol,
              symboltoken: resolved.symboltoken,
              side: bp.netqty > 0 ? 'SELL' : 'BUY',
              quantity: Math.abs(bp.netqty),
              lots: 1,
              exchange: exch,
              variety: 'NORMAL',
              producttype: prod,
              duration: 'DAY',
              ordertype: 'MARKET',
              orderPurpose: 'SQUARE_OFF',
              idempotencyKey: `DPL-BP-${docId}-${bp.tradingsymbol}`,
            },
            sampleCtx
          );
          if (sqRes.success && sqRes.orderId) {
            closedCount += 1;
          } else {
            console.error(
              `[DAILY_PROFIT_LOCK][UNTRACKED_EXIT_FAIL] docId=${docId} symbol=${bp.tradingsymbol} reason=${sqRes.message || sqRes.errorCode || 'REJECTED'}`
            );
          }
        }
      } catch (bpErr: any) {
        console.error(
          `[DAILY_PROFIT_LOCK][UNTRACKED_EXIT_FAIL] docId=${docId} symbol=${bp.tradingsymbol} reason=${bpErr?.message || String(bpErr)}`
        );
      }
    }

    dailyRealizedPnlCache.delete(docId);
    dailyBrokerPositionsCache.delete(docId);
    console.log(
      `[DAILY_PROFIT_LOCK][TRIGGERED] docId=${state.docId} uid=${state.uid} dateIST=${state.dateIST} peakDailyMtm=${state.peakDailyMtm.toFixed(2)} floorDailyMtm=${state.floorDailyMtm} exitDailyMtm=${dailyMtm.toFixed(2)} realizedPnlToday=${realizedPnlToday.toFixed(2)} openUnrealizedPnl=${openUnrealizedPnl.toFixed(2)} closedCount=${closedCount}`
    );
  } finally {
    dailyProfitLockClosing.delete(docId);
  }
}

const INDICATOR_CACHE_TTL_MS = 60_000;
const TSL_POLL_INTERVAL_MS = 10_000;
const TSL_MODIFY_COOLDOWN_MS = 8_000;
const TSL_MIN_MODIFY_DELTA_POINTS = 0.25;
const TSL_BREAKEVEN_TRIGGER_R = 0.5;
const TSL_BREAKEVEN_BUFFER_PCT = 0.002;
const TSL_FALLBACK_FIXED_BE_POINTS = 5;
const TSL_LOCK_STAGE2_TRIGGER_R = 1.0;
const TSL_LOCK_STAGE2_LOCK_R = 0.35;
const TSL_LOCK_STAGE3_TRIGGER_R = 1.5;
const TSL_LOCK_STAGE3_LOCK_R = 0.8;
const TSL_DYNAMIC_STAGE4_TRIGGER_R = 2.0;
const TSL_DYNAMIC_STAGE4_TRAIL_PCT = 0.45; // 40%–50% behind peak favorable move (uncapped upside)
const TSL_MODIFY_MAX_RETRIES = 2;
export const MAX_STAGNATION_MINUTES = 20;
const MAX_POSITION_WATCH_AGE_MS = 24 * 60 * 60 * 1000;
const STATIC_IP_EXIT_RETRY_COOLDOWN_MS = 5 * 60_000;

const MAX_INDICATOR_CACHE_SIZE = 200;

const indicatorCache = new Map<
  string,
  { atr: number | null; ema9: number | null; cachedAtMs: number }
>();
const trackedWebhookPositions = new Map<string, TrackedWebhookAtrPosition>();
const exitRetryBlockedUntilMs = new Map<string, number>();
// Unified in-flight exit lock across SL/TSL breach, stagnation, and profit-floor exits
const activeExitInFlight = new Set<string>();

function pruneWatcherCaches(nowMs: number = Date.now()): void {
  for (const [key, entry] of indicatorCache.entries()) {
    if (!entry || nowMs - entry.cachedAtMs >= INDICATOR_CACHE_TTL_MS) {
      indicatorCache.delete(key);
    }
  }
  while (indicatorCache.size > MAX_INDICATOR_CACHE_SIZE) {
    const oldestKey = indicatorCache.keys().next().value;
    if (oldestKey === undefined) break;
    indicatorCache.delete(oldestKey);
  }
  for (const [tradeId, blockedUntil] of exitRetryBlockedUntilMs.entries()) {
    if (!Number.isFinite(blockedUntil) || nowMs >= blockedUntil) {
      exitRetryBlockedUntilMs.delete(tradeId);
    }
  }
}

function isStaticIpGateError(msg: string | null | undefined): boolean {
  return /STATIC IP VERIFICATION FAILED|IP_MISMATCH/i.test(String(msg || ''));
}

function isExitRetryCoolingDown(tradeId: string): boolean {
  const blockedUntil = exitRetryBlockedUntilMs.get(tradeId);
  if (!blockedUntil) return false;
  if (Date.now() >= blockedUntil) {
    exitRetryBlockedUntilMs.delete(tradeId);
    return false;
  }
  return true;
}

function maybeBackoffStaticIpExit(tradeId: string, errMsg: string | null | undefined): void {
  if (isStaticIpGateError(errMsg)) {
    exitRetryBlockedUntilMs.set(tradeId, Date.now() + STATIC_IP_EXIT_RETRY_COOLDOWN_MS);
  }
}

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
        tsl_stage INTEGER NOT NULL DEFAULT 0,
        initial_sl_distance REAL NOT NULL DEFAULT 0,
        highest_favorable_price REAL NOT NULL DEFAULT 0,
        lowest_favorable_price REAL NOT NULL DEFAULT 0,
        current_profit_points REAL NOT NULL DEFAULT 0,
        entry_timestamp INTEGER NOT NULL DEFAULT 0,
        peak_profit REAL NOT NULL DEFAULT 0,
        floor_profit REAL,
        profit_lock_active INTEGER NOT NULL DEFAULT 0,
        profit_lock_closing INTEGER NOT NULL DEFAULT 0,
        tick_size REAL NOT NULL DEFAULT 0.05,
        last_modify_at_ms INTEGER NOT NULL,
        registered_at_ms INTEGER NOT NULL,
        status TEXT NOT NULL DEFAULT 'OPEN',
        exit_order_id TEXT,
        closed_reason TEXT,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_webhook_tsl_status ON webhook_tsl_positions(status);
      CREATE TABLE IF NOT EXISTS daily_profit_lock (
        doc_id TEXT PRIMARY KEY,
        uid TEXT NOT NULL,
        date_ist TEXT NOT NULL,
        peak_daily_mtm REAL NOT NULL DEFAULT 0,
        floor_daily_mtm REAL NOT NULL DEFAULT 0,
        profit_lock_triggered INTEGER NOT NULL DEFAULT 0,
        trading_halted_for_day INTEGER NOT NULL DEFAULT 0,
        last_daily_mtm REAL NOT NULL DEFAULT 0,
        realized_pnl_today REAL NOT NULL DEFAULT 0,
        open_unrealized_pnl REAL NOT NULL DEFAULT 0,
        exit_daily_mtm REAL,
        triggered_at TEXT,
        last_updated_at TEXT NOT NULL
      );
    `);
    const migrations = [
      `ALTER TABLE webhook_tsl_positions ADD COLUMN tsl_step INTEGER NOT NULL DEFAULT 0;`,
      `ALTER TABLE webhook_tsl_positions ADD COLUMN tsl_stage INTEGER NOT NULL DEFAULT 0;`,
      `ALTER TABLE webhook_tsl_positions ADD COLUMN initial_sl_distance REAL NOT NULL DEFAULT 0;`,
      `ALTER TABLE webhook_tsl_positions ADD COLUMN highest_favorable_price REAL NOT NULL DEFAULT 0;`,
      `ALTER TABLE webhook_tsl_positions ADD COLUMN lowest_favorable_price REAL NOT NULL DEFAULT 0;`,
      `ALTER TABLE webhook_tsl_positions ADD COLUMN current_profit_points REAL NOT NULL DEFAULT 0;`,
      `ALTER TABLE webhook_tsl_positions ADD COLUMN entry_timestamp INTEGER NOT NULL DEFAULT 0;`,
      `ALTER TABLE webhook_tsl_positions ADD COLUMN peak_profit REAL NOT NULL DEFAULT 0;`,
      `ALTER TABLE webhook_tsl_positions ADD COLUMN floor_profit REAL;`,
      `ALTER TABLE webhook_tsl_positions ADD COLUMN profit_lock_active INTEGER NOT NULL DEFAULT 0;`,
      `ALTER TABLE webhook_tsl_positions ADD COLUMN profit_lock_closing INTEGER NOT NULL DEFAULT 0;`,
    ];
    for (const sql of migrations) {
      try {
        db.exec(sql);
      } catch {
        // Column already exists on migrated DB
      }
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
        tsl_stage, initial_sl_distance, highest_favorable_price, lowest_favorable_price,
        current_profit_points, entry_timestamp,
        peak_profit, floor_profit, profit_lock_active, profit_lock_closing,
        tick_size, last_modify_at_ms, registered_at_ms,
        status, exit_order_id, closed_reason, updated_at
      ) VALUES (
        ?, ?, ?, ?, ?,
        ?, ?, ?, ?, ?, ?, ?,
        ?, ?, ?, ?,
        ?, ?, ?, ?, ?, ?,
        ?, ?, ?, ?, ?,
        ?, ?, ?, ?,
        ?, ?, ?, ?,
        ?, ?,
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
        tsl_stage = excluded.tsl_stage,
        initial_sl_distance = excluded.initial_sl_distance,
        highest_favorable_price = excluded.highest_favorable_price,
        lowest_favorable_price = excluded.lowest_favorable_price,
        current_profit_points = excluded.current_profit_points,
        entry_timestamp = excluded.entry_timestamp,
        peak_profit = excluded.peak_profit,
        floor_profit = excluded.floor_profit,
        profit_lock_active = excluded.profit_lock_active,
        profit_lock_closing = excluded.profit_lock_closing,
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
      Math.max(0, Math.min(4, Math.floor(pos.tslStage || 0))),
      Number((pos.initialSlDistance || pos.riskDistance || 0).toFixed(4)),
      Number((pos.highestFavorablePrice || pos.highestLTP || pos.entryPrice).toFixed(2)),
      Number((pos.lowestFavorablePrice || pos.lowestLTP || pos.entryPrice).toFixed(2)),
      Number((pos.currentProfitPoints || 0).toFixed(2)),
      Math.max(0, Math.floor(pos.entryTimestamp || pos.registeredAtMs)),
      Number((pos.peakProfit || 0).toFixed(2)),
      pos.floorProfit !== null && Number.isFinite(pos.floorProfit) ? pos.floorProfit : null,
      pos.profitLockActive ? 1 : 0,
      pos.profitLockClosing ? 1 : 0,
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
        highestFavorablePrice: Number(
          row.highest_favorable_price || row.highest_price || row.entry_price || 0
        ),
        lowestFavorablePrice: Number(
          row.lowest_favorable_price || row.lowest_price || row.entry_price || 0
        ),
        initialSlDistance: Number(
          row.initial_sl_distance > 0
            ? row.initial_sl_distance
            : Math.abs(
                Number(row.entry_price || 0) - Number(row.initial_sl || row.sl_price || 0)
              ) || Number(row.risk_distance || 0.05)
        ),
        currentProfitPoints: Number(row.current_profit_points || 0),
        entryTimestamp: Number(row.entry_timestamp || registeredAtMs || Date.now()),
        tslStage: Math.max(0, Math.min(4, Math.floor(Number(row.tsl_stage || 0)))),
        riskDistance: Math.max(0.05, Number(row.risk_distance || 0.05)),
        atr: Number(row.atr || 0),
        ema9: row.ema9 != null && Number.isFinite(Number(row.ema9)) ? Number(row.ema9) : null,
        atrMultiplier: Number(row.atr_multiplier || 1.5),
        slSource,
        breakevenApplied: Number(row.breakeven_applied || 0) === 1,
        partialExitApplied: Number(row.partial_exit_applied || 0) === 1,
        partialExitOrderId: row.partial_exit_order_id ? String(row.partial_exit_order_id) : null,
        tslStep: Math.max(0, Math.floor(Number(row.tsl_step || 0))),
        peakProfit: Number.isFinite(Number(row.peak_profit)) ? Math.max(0, Number(row.peak_profit)) : 0,
        floorProfit:
          row.floor_profit !== null && row.floor_profit !== undefined && Number.isFinite(Number(row.floor_profit))
            ? Number(row.floor_profit)
            : null,
        profitLockActive: Number(row.profit_lock_active || 0) === 1,
        profitLockClosing: Number(row.profit_lock_closing || 0) === 1,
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

    // Also rehydrate locked peakProfit / floorProfit from Firestore on startup so a restart never loses floors
    void rehydrateProfitFloorsFromFirestoreOnBoot();
    // Rehydrate per-user Daily Combined MTM Profit Lock state for today's IST date
    void rehydrateDailyProfitLocksFromFirestoreOnBoot();
  } catch (err: any) {
    console.error(`[TSL_MONITOR][HYDRATE_ERROR] reason=${err?.message || String(err)}`);
  }
  return hydrated;
}

/**
 * Merges persisted peakProfit / floorProfit / profitLockActive / profitLockClosing from Firestore
 * `active_trades` (bounded query) into active tracked positions on container startup.
 */
export async function rehydrateProfitFloorsFromFirestoreOnBoot(): Promise<number> {
  let restored = 0;
  try {
    const db = getAdminFirestore();
    const snap = await db
      .collection(ACTIVE_TRADES_COLLECTION)
      .where('status', '==', 'OPEN')
      .limit(100)
      .get();

    for (const docSnap of snap.docs) {
      const d = docSnap.data() as ActiveTradeSlRecord;
      if (!d || !d.tradeId) continue;
      const fsPeak = Number.isFinite(Number(d.peakProfit)) ? Math.max(0, Number(d.peakProfit)) : 0;
      const fsFloor =
        d.floorProfit !== null && d.floorProfit !== undefined && Number.isFinite(Number(d.floorProfit))
          ? Number(d.floorProfit)
          : null;
      const fsActive = Boolean(d.profitLockActive) && fsFloor !== null;
      const fsClosing = Boolean(d.profitLockClosing);

      const existing = trackedWebhookPositions.get(d.tradeId);
      if (existing) {
        let updated = false;
        if (fsPeak > existing.peakProfit) {
          existing.peakProfit = fsPeak;
          updated = true;
        }
        if (fsFloor !== null && (existing.floorProfit === null || fsFloor > existing.floorProfit)) {
          existing.floorProfit = fsFloor;
          existing.profitLockActive = true;
          updated = true;
        } else if (fsActive && existing.floorProfit !== null && !existing.profitLockActive) {
          existing.profitLockActive = true;
          updated = true;
        }
        if (fsClosing && !existing.profitLockClosing) {
          existing.profitLockClosing = true;
          updated = true;
        }
        if (updated) {
          persistPositionToSqlite(existing, 'OPEN');
          restored += 1;
        }
        continue;
      }

      // If SQLite was ephemeral (e.g. fresh Cloud Run container) and this trade belongs to the webhook watcher, rehydrate it
      if (
        d.engine === 'TRADINGVIEW_WEBHOOK' &&
        d.entryPrice > 0 &&
        d.quantity > 0 &&
        d.tradingsymbol &&
        d.symboltoken
      ) {
        const createdMs = Date.parse(d.createdAtIso || '') || Date.now();
        if (Date.now() - createdMs > MAX_POSITION_WATCH_AGE_MS) continue;
        const pos: TrackedWebhookAtrPosition = {
          tradeId: d.tradeId,
          subscriberId: d.subscriberId || 'ADMIN',
          subscriberEmail: d.subscriberEmail || '',
          clientCode: d.clientCode || null,
          exchange: d.exchange === 'MCX' ? 'MCX' : d.exchange === 'BFO' ? 'BFO' : 'NFO',
          tradingsymbol: d.tradingsymbol,
          symboltoken: d.symboltoken,
          underlyingSymbol: d.tradingsymbol,
          side: d.side === 'SELL' ? 'SELL' : 'BUY',
          quantity: Math.max(1, d.quantity),
          lots: Math.max(1, d.lots || 1),
          lotSize: Math.max(1, Math.round(d.quantity / Math.max(1, d.lots || 1))),
          producttype: d.producttype === 'CARRYFORWARD' ? 'CARRYFORWARD' : 'INTRADAY',
          executionMode: d.executionMode === 'PAPER_TRADING' ? 'PAPER_TRADING' : 'BROKER_LIVE',
          entryOrderId: d.entryOrderId || d.tradeId,
          slOrderId: d.slOrderId || null,
          entryPrice: d.entryPrice,
          riskDistance: Math.max(0.05, Math.abs(d.entryPrice - d.initialSL) || 0.05),
          atr: 0,
          ema9: null,
          atrMultiplier: 1.5,
          slSource: 'default',
          initialSL: d.initialSL,
          currentSL: d.activeSL || d.initialSL,
          highestLTP: d.entryPrice,
          lowestLTP: d.entryPrice,
          highestFavorablePrice: d.entryPrice,
          lowestFavorablePrice: d.entryPrice,
          initialSlDistance: Math.max(0.05, Math.abs(d.entryPrice - d.initialSL) || 0.05),
          currentProfitPoints: 0,
          entryTimestamp: createdMs,
          tslStage: fsActive ? 1 : 0,
          breakevenApplied: fsActive,
          partialExitApplied: false,
          partialExitOrderId: null,
          tslStep: 0,
          peakProfit: fsPeak,
          floorProfit: fsFloor,
          profitLockActive: fsActive,
          profitLockClosing: fsClosing,
          tickSize: 0.05,
          lastModifyAtMs: Date.now(),
          registeredAtMs: createdMs,
          ctx: buildBrokerCtx(d.subscriberId || 'ADMIN', d.subscriberEmail || ''),
        };
        trackedWebhookPositions.set(pos.tradeId, pos);
        persistPositionToSqlite(pos, 'OPEN');
        restored += 1;
      }
    }

    if (restored > 0) {
      ensureWatcherLoopRunning();
      console.log(`[PROFIT_LOCK_REHYDRATED] count=${restored}`);
    }
  } catch (err: any) {
    console.warn(`[PROFIT_LOCK_REHYDRATE_WARN] reason=${err?.message || String(err)}`);
  }
  return restored;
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
      pruneWatcherCaches(nowMs);
      if (indicatorCache.has(cacheKey)) {
        indicatorCache.delete(cacheKey);
      }
      while (indicatorCache.size >= MAX_INDICATOR_CACHE_SIZE) {
        const oldestKey = indicatorCache.keys().next().value;
        if (oldestKey === undefined) break;
        indicatorCache.delete(oldestKey);
      }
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
    highestFavorablePrice: number;
    lowestFavorablePrice: number;
    initialSlDistance: number;
    currentProfitPoints: number;
    entryTimestamp: number;
    tslStage: number;
    breakevenApplied: boolean;
    partialExitApplied: boolean;
    tslStep: number;
    peakProfit: number;
    floorProfit: number | null;
    profitLockActive: boolean;
    profitLockClosing: boolean;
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
      highestFavorablePrice: p.highestFavorablePrice,
      lowestFavorablePrice: p.lowestFavorablePrice,
      initialSlDistance: p.initialSlDistance,
      currentProfitPoints: p.currentProfitPoints,
      entryTimestamp: p.entryTimestamp,
      tslStage: p.tslStage,
      breakevenApplied: p.breakevenApplied,
      partialExitApplied: p.partialExitApplied,
      tslStep: p.tslStep,
      peakProfit: p.peakProfit,
      floorProfit: p.floorProfit,
      profitLockActive: p.profitLockActive,
      profitLockClosing: p.profitLockClosing,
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
  if (isExitRetryCoolingDown(pos.tradeId) || activeExitInFlight.has(pos.tradeId)) {
    return;
  }
  activeExitInFlight.add(pos.tradeId);
  try {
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
      exitRetryBlockedUntilMs.delete(pos.tradeId);
      trackedWebhookPositions.delete(pos.tradeId);
      stopWatcherLoopIfIdle();
      return;
    }

    if (!lockRes.acquired) {
      return;
    }

    let exitOrderId: string | null = null;
    let exitErr: string | null = null;
    if (pos.executionMode !== 'BROKER_LIVE') {
      exitOrderId = `PAPER-TSL-EXIT-${Date.now()}`;
    } else {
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
      exitRetryBlockedUntilMs.delete(pos.tradeId);
      trackedWebhookPositions.delete(pos.tradeId);
      stopWatcherLoopIfIdle();
    } else {
      maybeBackoffStaticIpExit(pos.tradeId, exitErr);
      console.error(
        `[TSL_MONITOR][TRIGGERED] symbol=${pos.tradingsymbol} ltp=${liveLtp.toFixed(2)} slPrice=${pos.currentSL.toFixed(2)} exitOrderId=FAILED reason=${exitErr || 'UNKNOWN'}`
      );
      await releaseExitLockAndFinalizeTrade(pos.tradeId, {
        status: 'OPEN',
        lastSlError: exitErr || 'TSL breach exit failed; will retry on next poll',
      });
    }
  } finally {
    activeExitInFlight.delete(pos.tradeId);
  }
}

export interface TslLadderDecision {
  stage: number;
  candidateSL: number;
  beBuffer: number;
  peakFavorableMovePoints: number;
  currentProfitPoints: number;
  rMultiple: number;
  isStrictlyBetter: boolean;
  reason: string;
}

/**
 * Pure monotonic Profit-Lock Ladder evaluator (uncapped upside):
 * - Stage 1 (>= 0.5R, or fixed points if no 1R): Break-Even Lock (entry ± brokerage/charges buffer)
 * - Stage 2 (>= 1.0R): Lock +0.35R profit
 * - Stage 3 (>= 1.5R): Lock +0.8R profit
 * - Stage 4 (>= 2.0R): Dynamic trail 45% behind peak favorable move (never loosens SL)
 */
export function evaluateTslLadderCandidate(params: {
  side: 'BUY' | 'SELL';
  entryPrice: number;
  initialSlDistance: number;
  currentSL: number;
  liveLtp: number;
  highestFavorablePrice: number;
  lowestFavorablePrice: number;
  currentStage: number;
  tickSize: number;
}): TslLadderDecision {
  const tick = Number.isFinite(params.tickSize) && params.tickSize >= 0.01 ? params.tickSize : 0.05;
  const oneR =
    Number.isFinite(params.initialSlDistance) && params.initialSlDistance > 0
      ? params.initialSlDistance
      : 0;
  const beBuffer = roundToOptionTick(
    Math.max(tick * 2, params.entryPrice * TSL_BREAKEVEN_BUFFER_PCT),
    tick
  );

  const peakFavorablePrice =
    params.side === 'BUY'
      ? Math.max(params.highestFavorablePrice || params.entryPrice, params.liveLtp, params.entryPrice)
      : Math.min(
          params.lowestFavorablePrice > 0 ? params.lowestFavorablePrice : params.entryPrice,
          params.liveLtp,
          params.entryPrice
        );
  const peakFavorableMovePoints =
    params.side === 'BUY'
      ? Math.max(0, Number((peakFavorablePrice - params.entryPrice).toFixed(4)))
      : Math.max(0, Number((params.entryPrice - peakFavorablePrice).toFixed(4)));
  const currentProfitPoints =
    params.side === 'BUY'
      ? Number((params.liveLtp - params.entryPrice).toFixed(2))
      : Number((params.entryPrice - params.liveLtp).toFixed(2));
  const rMultiple = oneR > 0 ? Number((peakFavorableMovePoints / oneR).toFixed(4)) : 0;

  const isStage1Met =
    oneR > 0
      ? peakFavorableMovePoints >= oneR * TSL_BREAKEVEN_TRIGGER_R
      : peakFavorableMovePoints >= TSL_FALLBACK_FIXED_BE_POINTS;

  let desiredStage = Math.max(0, Math.min(4, Math.floor(params.currentStage || 0)));
  let rawTargetSL = params.currentSL;
  let reason = 'HOLD';

  const applyMonotonic = (target: number, stageNum: number, label: string) => {
    const rounded = roundToOptionTick(target, tick);
    if (params.side === 'BUY') {
      if (rounded > rawTargetSL) {
        rawTargetSL = rounded;
        reason = label;
      }
    } else if (rounded < rawTargetSL) {
      rawTargetSL = rounded;
      reason = label;
    }
    if (stageNum > desiredStage) desiredStage = stageNum;
  };

  if (isStage1Met) {
    const beSL =
      params.side === 'BUY'
        ? params.entryPrice + beBuffer
        : Math.max(tick, params.entryPrice - beBuffer);
    applyMonotonic(beSL, 1, 'STAGE_1_BREAKEVEN_LOCK');
  }

  if (oneR > 0 && peakFavorableMovePoints >= oneR * TSL_LOCK_STAGE2_TRIGGER_R) {
    const lock2 =
      params.side === 'BUY'
        ? params.entryPrice + oneR * TSL_LOCK_STAGE2_LOCK_R
        : Math.max(tick, params.entryPrice - oneR * TSL_LOCK_STAGE2_LOCK_R);
    applyMonotonic(lock2, 2, 'STAGE_2_LOCK_0.35R');
  }

  if (oneR > 0 && peakFavorableMovePoints >= oneR * TSL_LOCK_STAGE3_TRIGGER_R) {
    const lock3 =
      params.side === 'BUY'
        ? params.entryPrice + oneR * TSL_LOCK_STAGE3_LOCK_R
        : Math.max(tick, params.entryPrice - oneR * TSL_LOCK_STAGE3_LOCK_R);
    applyMonotonic(lock3, 3, 'STAGE_3_LOCK_0.80R');
  }

  if (oneR > 0 && peakFavorableMovePoints >= oneR * TSL_DYNAMIC_STAGE4_TRIGGER_R) {
    const trail4 =
      params.side === 'BUY'
        ? peakFavorablePrice - peakFavorableMovePoints * TSL_DYNAMIC_STAGE4_TRAIL_PCT
        : peakFavorablePrice + peakFavorableMovePoints * TSL_DYNAMIC_STAGE4_TRAIL_PCT;
    applyMonotonic(Math.max(tick, trail4), 4, 'STAGE_4_DYNAMIC_TRAIL_45PCT');
  }

  // Clamp strictly inside live LTP so Angel One modifyOrder never rejects trigger price
  let candidateSL = rawTargetSL;
  let isStrictlyBetter = false;
  if (params.side === 'BUY') {
    const maxSafeTrigger = roundToOptionTick(params.liveLtp - tick, tick);
    if (candidateSL > maxSafeTrigger) {
      candidateSL = maxSafeTrigger;
    }
    candidateSL = Math.max(params.currentSL, candidateSL);
    isStrictlyBetter = candidateSL > params.currentSL + 0.009 && candidateSL <= maxSafeTrigger;
  } else {
    const minSafeTrigger = roundToOptionTick(params.liveLtp + tick, tick);
    if (candidateSL < minSafeTrigger) {
      candidateSL = minSafeTrigger;
    }
    candidateSL = Math.min(params.currentSL, candidateSL);
    isStrictlyBetter = candidateSL < params.currentSL - 0.009 && candidateSL >= minSafeTrigger;
  }

  // Only promote stage when the resulting SL actually meets the stage threshold (never widen/fake lock)
  const effectiveSL = isStrictlyBetter ? candidateSL : params.currentSL;
  let confirmedStage = Math.max(0, Math.min(4, Math.floor(params.currentStage || 0)));
  if (desiredStage >= 1) {
    const lockedAtBe =
      params.side === 'BUY'
        ? effectiveSL >= params.entryPrice - 0.009
        : effectiveSL <= params.entryPrice + 0.009;
    if (lockedAtBe) {
      confirmedStage = Math.max(confirmedStage, desiredStage);
    }
  }

  return {
    stage: confirmedStage,
    candidateSL,
    beBuffer,
    peakFavorableMovePoints,
    currentProfitPoints,
    rMultiple,
    isStrictlyBetter,
    reason,
  };
}

/**
 * Time-Based Stagnation Exit (Anti-Theta Decay):
 * Closes an open position cleanly if open > MAX_STAGNATION_MINUTES and still at tslStage === 0.
 * Always verifies/cancels the pending broker SL first via atomic exit lock to avoid double exits.
 */
async function triggerStagnationExit(
  pos: TrackedWebhookAtrPosition,
  liveLtp: number,
  openMinutes: number,
  istDateStr: string
): Promise<void> {
  if (isExitRetryCoolingDown(pos.tradeId) || activeExitInFlight.has(pos.tradeId)) {
    return;
  }
  activeExitInFlight.add(pos.tradeId);
  try {
    const exitSide: 'BUY' | 'SELL' = pos.side === 'BUY' ? 'SELL' : 'BUY';
    const pnl =
      pos.side === 'BUY'
        ? (liveLtp - pos.entryPrice) * pos.quantity
        : (pos.entryPrice - liveLtp) * pos.quantity;

    let lockRes: Awaited<ReturnType<typeof acquireExitLockAndCancelBrokerSl>>;
    try {
      lockRes = await acquireExitLockAndCancelBrokerSl(
        {
          tradeId: pos.tradeId,
          engine: 'TRADINGVIEW_WEBHOOK',
          tradingsymbol: pos.tradingsymbol,
          slOrderId: pos.slOrderId,
          reason: `TIME_STAGNATION_${openMinutes.toFixed(1)}M_STAGE_0`,
          executionMode: pos.executionMode,
        },
        pos.ctx
      );
    } catch (cancelErr: any) {
      const cancelMsg = cancelErr?.message || String(cancelErr);
      maybeBackoffStaticIpExit(pos.tradeId, cancelMsg);
      console.error(
        `[TSL_UPDATE_FAIL] symbol=${pos.tradingsymbol} stage=${pos.tslStage} action=CANCEL_SL reason=${cancelMsg}`
      );
      return;
    }

    if (lockRes.alreadyExecutedByBrokerSl) {
      const exitId = lockRes.slOrderId || pos.slOrderId || 'BROKER_SL_FILLED';
      console.log(
        `[TIME_STAGNATION_EXIT] symbol=${pos.tradingsymbol} openMinutes=${openMinutes.toFixed(1)} pnl=${pnl.toFixed(2)} exitOrderId=${exitId} note=BROKER_SL_ALREADY_FILLED`
      );
      await releaseExitLockAndFinalizeTrade(pos.tradeId, {
        status: 'SL_HIT',
        brokerSLStatus: 'SL_HIT',
        exitOrderId: exitId,
        exitPrice: lockRes.averagePrice || liveLtp,
        exitReason: 'BROKER_SL_FILLED',
      });
      persistPositionToSqlite(pos, 'CLOSED', exitId, 'BROKER_SL_FILLED');
      adminTradingStrategyStore.recordTradeOutcome(istDateStr, pnl > 0 ? 'WIN' : 'SL');
      exitRetryBlockedUntilMs.delete(pos.tradeId);
      trackedWebhookPositions.delete(pos.tradeId);
      stopWatcherLoopIfIdle();
      return;
    }

    if (!lockRes.acquired) {
      return;
    }

    let exitOrderId: string | null = null;
    let exitErr: string | null = null;
    if (pos.executionMode !== 'BROKER_LIVE') {
      exitOrderId = `PAPER-STAG-EXIT-${Date.now()}`;
    } else {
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
            orderPurpose: 'SQUARE_OFF',
            idempotencyKey: `STAG-EXIT-${pos.tradeId}`,
          },
          pos.ctx
        );
        if (exitRes.success && exitRes.orderId) {
          exitOrderId = exitRes.orderId;
        } else {
          exitErr = exitRes.message || exitRes.errorCode || 'Stagnation exit rejected by broker';
        }
      } catch (err: any) {
        exitErr = err?.message || String(err);
      }
    }

    if (exitOrderId) {
      console.log(
        `[TIME_STAGNATION_EXIT] symbol=${pos.tradingsymbol} openMinutes=${openMinutes.toFixed(1)} pnl=${pnl.toFixed(2)} exitOrderId=${exitOrderId}`
      );
      await releaseExitLockAndFinalizeTrade(pos.tradeId, {
        status: 'CLOSED',
        brokerSLStatus: 'CLOSED',
        exitOrderId,
        exitPrice: liveLtp,
        exitReason: `Time stagnation exit after ${openMinutes.toFixed(1)}m (tslStage=0, pnl=₹${pnl.toFixed(2)})`,
      });
      persistPositionToSqlite(pos, 'CLOSED', exitOrderId, 'TIME_STAGNATION_EXIT');
      adminTradingStrategyStore.recordTradeOutcome(
        istDateStr,
        Math.abs(liveLtp - pos.entryPrice) <= pos.tickSize * 2 ? 'BREAKEVEN' : pnl > 0 ? 'WIN' : 'SL'
      );
      exitRetryBlockedUntilMs.delete(pos.tradeId);
      trackedWebhookPositions.delete(pos.tradeId);
      stopWatcherLoopIfIdle();
    } else {
      maybeBackoffStaticIpExit(pos.tradeId, exitErr);
      console.error(
        `[TSL_UPDATE_FAIL] symbol=${pos.tradingsymbol} stage=${pos.tslStage} action=STAGNATION_EXIT openMinutes=${openMinutes.toFixed(1)} reason=${exitErr || 'UNKNOWN'}`
      );
      await releaseExitLockAndFinalizeTrade(pos.tradeId, {
        status: 'OPEN',
        lastSlError: exitErr || 'Time stagnation exit failed; will retry on next poll',
      });
    }
  } finally {
    activeExitInFlight.delete(pos.tradeId);
  }
}

/**
 * Hard ₹ Profit-Floor Exit:
 * Triggered immediately when live MTM profit drops to or below the locked-in one-way floorProfit.
 * Cancels any pending broker SL order first via atomic exit lock, exits at market, and marks "PROFIT_FLOOR_HIT".
 */
async function triggerProfitFloorExit(
  pos: TrackedWebhookAtrPosition,
  liveLtp: number,
  currentProfitInr: number,
  istDateStr: string
): Promise<void> {
  if (isExitRetryCoolingDown(pos.tradeId) || activeExitInFlight.has(pos.tradeId)) {
    pos.profitLockClosing = false;
    return;
  }
  activeExitInFlight.add(pos.tradeId);
  try {
    const exitSide: 'BUY' | 'SELL' = pos.side === 'BUY' ? 'SELL' : 'BUY';

    let lockRes: Awaited<ReturnType<typeof acquireExitLockAndCancelBrokerSl>>;
    try {
      lockRes = await acquireExitLockAndCancelBrokerSl(
        {
          tradeId: pos.tradeId,
          engine: 'TRADINGVIEW_WEBHOOK',
          tradingsymbol: pos.tradingsymbol,
          slOrderId: pos.slOrderId,
          reason: 'PROFIT_FLOOR_HIT',
          executionMode: pos.executionMode,
        },
        pos.ctx
      );
    } catch (cancelErr: any) {
      const cancelMsg = cancelErr?.message || String(cancelErr);
      maybeBackoffStaticIpExit(pos.tradeId, cancelMsg);
      pos.profitLockClosing = false;
      persistPositionToSqlite(pos, 'OPEN');
      await updateTradeProfitLockFields(pos.tradeId, { profitLockClosing: false });
      console.error(
        `[PROFIT_LOCK_EXIT_FAIL] symbol=${pos.tradingsymbol} reason=${cancelMsg}`
      );
      return;
    }

    if (lockRes.alreadyExecutedByBrokerSl) {
      const exitId = lockRes.slOrderId || pos.slOrderId || 'BROKER_SL_FILLED';
      await releaseExitLockAndFinalizeTrade(pos.tradeId, {
        status: 'SL_HIT',
        brokerSLStatus: 'SL_HIT',
        exitOrderId: exitId,
        exitPrice: lockRes.averagePrice || liveLtp,
        exitReason: 'PROFIT_FLOOR_HIT',
      });
      persistPositionToSqlite(pos, 'CLOSED', exitId, 'PROFIT_FLOOR_HIT');
      adminTradingStrategyStore.recordTradeOutcome(
        istDateStr,
        currentProfitInr > 0 ? 'WIN' : currentProfitInr === 0 ? 'BREAKEVEN' : 'SL'
      );
      exitRetryBlockedUntilMs.delete(pos.tradeId);
      trackedWebhookPositions.delete(pos.tradeId);
      stopWatcherLoopIfIdle();
      return;
    }

    if (!lockRes.acquired) {
      pos.profitLockClosing = false;
      persistPositionToSqlite(pos, 'OPEN');
      return;
    }

    let exitOrderId: string | null = null;
    let exitErr: string | null = null;
    if (pos.executionMode !== 'BROKER_LIVE') {
      exitOrderId = `PAPER-PFLOOR-EXIT-${Date.now()}`;
    } else {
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
            orderPurpose: 'SQUARE_OFF',
            idempotencyKey: `PFLOOR-EXIT-${pos.tradeId}`,
          },
          pos.ctx
        );
        if (exitRes.success && exitRes.orderId) {
          exitOrderId = exitRes.orderId;
        } else {
          exitErr = exitRes.message || exitRes.errorCode || 'Profit-floor exit rejected by broker';
        }
      } catch (err: any) {
        exitErr = err?.message || String(err);
      }
    }

    if (exitOrderId) {
      await releaseExitLockAndFinalizeTrade(pos.tradeId, {
        status: 'CLOSED',
        brokerSLStatus: 'CLOSED',
        exitOrderId,
        exitPrice: liveLtp,
        exitReason: 'PROFIT_FLOOR_HIT',
      });
      await updateTradeProfitLockFields(pos.tradeId, {
        peakProfit: pos.peakProfit,
        floorProfit: pos.floorProfit,
        profitLockActive: true,
        profitLockClosing: false,
      });
      pos.profitLockClosing = false;
      persistPositionToSqlite(pos, 'CLOSED', exitOrderId, 'PROFIT_FLOOR_HIT');
      adminTradingStrategyStore.recordTradeOutcome(
        istDateStr,
        currentProfitInr > 0 ? 'WIN' : currentProfitInr === 0 ? 'BREAKEVEN' : 'SL'
      );
      exitRetryBlockedUntilMs.delete(pos.tradeId);
      trackedWebhookPositions.delete(pos.tradeId);
      stopWatcherLoopIfIdle();
    } else {
      maybeBackoffStaticIpExit(pos.tradeId, exitErr);
      pos.profitLockClosing = false;
      persistPositionToSqlite(pos, 'OPEN');
      await updateTradeProfitLockFields(pos.tradeId, { profitLockClosing: false });
      console.error(
        `[PROFIT_LOCK_EXIT_FAIL] symbol=${pos.tradingsymbol} floorProfit=${pos.floorProfit} currentProfit=${currentProfitInr.toFixed(2)} reason=${exitErr || 'UNKNOWN'}`
      );
      await releaseExitLockAndFinalizeTrade(pos.tradeId, {
        status: 'OPEN',
        lastSlError: exitErr || 'Profit-floor exit failed; will retry on next poll',
      });
    }
  } finally {
    activeExitInFlight.delete(pos.tradeId);
  }
}

/**
 * Periodic rate-limited trade management & profit-lock trailing loop:
 * 0. Immediate SL / TSL breach detection & protective exit across NSE, NFO, BFO, MCX.
 * 1. Time-Based Stagnation Exit (anti-theta decay): closes if open > MAX_STAGNATION_MINUTES at tslStage === 0.
 * 2. Optional Partial Profit Exit (default 50% qty at 1:2 R:R for lots >= 2), runner trails uncapped.
 * 3. Step-Based Profit Lock Ladder (Stage 1 BE @ 0.5R, Stage 2 +0.35R @ 1.0R, Stage 3 +0.8R @ 1.5R,
 *    Stage 4 dynamic 45% trail behind peak favorable move @ >= 2.0R — uncapped upside, monotonic).
 * 4. Debounced, Order-Book-verified, retry-safe Angel One modifyOrder persisted to SQLite on every ratchet.
 */
async function tickWebhookAtrTsl(): Promise<void> {
  if (watcherTickInFlight || trackedWebhookPositions.size === 0) return;
  watcherTickInFlight = true;
  try {
    const nowMs = Date.now();
    pruneWatcherCaches(nowMs);
    const globalCfg = adminTradingStrategyStore.getGlobalStrategy();
    const istDateStr = getIstClockParts(new Date(nowMs)).dateStr;
    const perUserOpenMtm = new Map<
      string,
      {
        rawUid: string;
        items: Array<{ pos: TrackedWebhookAtrPosition; liveLtp: number; unrealizedInr: number }>;
      }
    >();

    for (const [tradeId, pos] of Array.from(trackedWebhookPositions.entries())) {
      if (nowMs - pos.registeredAtMs > MAX_POSITION_WATCH_AGE_MS) {
        persistPositionToSqlite(pos, 'CLOSED', null, 'EXPIRED_MAX_AGE');
        exitRetryBlockedUntilMs.delete(tradeId);
        trackedWebhookPositions.delete(tradeId);
        stopWatcherLoopIfIdle();
        continue;
      }

      if (pos.profitLockClosing || activeExitInFlight.has(tradeId)) {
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

        const currentProfitPoints =
          pos.side === 'BUY'
            ? Number((liveLtp - pos.entryPrice).toFixed(2))
            : Number((pos.entryPrice - liveLtp).toFixed(2));
        const currentProfitInr =
          pos.side === 'BUY'
            ? Number(((liveLtp - pos.entryPrice) * pos.quantity).toFixed(2))
            : Number(((pos.entryPrice - liveLtp) * pos.quantity).toFixed(2));
        let stateChanged = Math.abs(currentProfitPoints - pos.currentProfitPoints) >= 0.05;
        pos.currentProfitPoints = currentProfitPoints;

        const posRawUid = pos.subscriberEmail || pos.subscriberId || 'admin';
        const posUidKey = normalizeDailyProfitLockUid(posRawUid);
        const bucket = perUserOpenMtm.get(posUidKey) || { rawUid: posRawUid, items: [] };
        bucket.items.push({ pos, liveLtp, unrealizedInr: currentProfitInr });
        perUserOpenMtm.set(posUidKey, bucket);

        if (currentProfitInr > pos.peakProfit) {
          pos.peakProfit = currentProfitInr;
          stateChanged = true;
        }
        if (liveLtp > pos.highestLTP) {
          pos.highestLTP = Number(liveLtp.toFixed(2));
          stateChanged = true;
        }
        if (pos.lowestLTP <= 0 || liveLtp < pos.lowestLTP) {
          pos.lowestLTP = Number(liveLtp.toFixed(2));
          stateChanged = true;
        }
        if (liveLtp > pos.highestFavorablePrice) {
          pos.highestFavorablePrice = Number(liveLtp.toFixed(2));
          stateChanged = true;
        }
        if (pos.lowestFavorablePrice <= 0 || liveLtp < pos.lowestFavorablePrice) {
          pos.lowestFavorablePrice = Number(liveLtp.toFixed(2));
          stateChanged = true;
        }

        // ₹ Profit-Floor Ratchet (One-Way Trailing Profit Lock)
        const nextFloor = calculateProfitFloor(pos.peakProfit);
        if (nextFloor !== null && (pos.floorProfit === null || nextFloor > pos.floorProfit)) {
          pos.floorProfit = nextFloor;
          pos.profitLockActive = true;
          stateChanged = true;
          console.log(
            `[PROFIT_LOCK_UPDATE] symbol=${pos.tradingsymbol} currentProfit=${currentProfitInr.toFixed(2)} peakProfit=${pos.peakProfit.toFixed(2)} newFloorProfit=${pos.floorProfit}`
          );
          await updateTradeProfitLockFields(pos.tradeId, {
            peakProfit: pos.peakProfit,
            floorProfit: pos.floorProfit,
            profitLockActive: true,
          });
        }

        if (stateChanged) {
          persistPositionToSqlite(pos, 'OPEN');
        }

        // 0A. HARD ₹ PROFIT-FLOOR EXIT TRIGGER
        if (
          pos.profitLockActive &&
          pos.floorProfit !== null &&
          currentProfitInr <= pos.floorProfit &&
          !isExitRetryCoolingDown(pos.tradeId)
        ) {
          pos.profitLockClosing = true;
          persistPositionToSqlite(pos, 'OPEN');
          await updateTradeProfitLockFields(pos.tradeId, {
            peakProfit: pos.peakProfit,
            floorProfit: pos.floorProfit,
            profitLockActive: true,
            profitLockClosing: true,
          });
          console.log(
            `[PROFIT_LOCK_EXIT] symbol=${pos.tradingsymbol} currentProfit=${currentProfitInr.toFixed(2)} floorProfit=${pos.floorProfit} peakProfit=${pos.peakProfit.toFixed(2)}`
          );
          await triggerProfitFloorExit(pos, liveLtp, currentProfitInr, istDateStr);
          notifyDailyProfitLockAfterTradeClose(pos, istDateStr);
          continue;
        }

        // 0B. IMMEDIATE SL / TSL BREACH CHECK (handles gaps, fast moves, or rejected/local SL)
        const isBreached =
          pos.side === 'BUY' ? liveLtp <= pos.currentSL : liveLtp >= pos.currentSL;
        if (isBreached && !isExitRetryCoolingDown(pos.tradeId)) {
          await triggerBreachExit(pos, liveLtp, istDateStr);
          notifyDailyProfitLockAfterTradeClose(pos, istDateStr);
          continue;
        }

        // 1. TIME-BASED STAGNATION EXIT (Anti-Theta Decay: open > 20m AND still at tslStage === 0)
        const openMinutes = Math.max(0, (nowMs - (pos.entryTimestamp || pos.registeredAtMs)) / 60_000);
        if (openMinutes > MAX_STAGNATION_MINUTES && pos.tslStage === 0 && !isExitRetryCoolingDown(pos.tradeId)) {
          await triggerStagnationExit(pos, liveLtp, openMinutes, istDateStr);
          notifyDailyProfitLockAfterTradeClose(pos, istDateStr);
          continue;
        }

        // 2. OPTIONAL PARTIAL PROFIT EXIT (default: book 50% qty at 1:2 R:R; runner trails uncapped)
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
          hitPartialTrigger &&
          !isExitRetryCoolingDown(pos.tradeId)
        ) {
          const exitLots = Math.max(
            1,
            Math.min(pos.lots - 1, Math.floor((pos.lots * globalCfg.partialExitPct) / 100))
          );
          const exitQty = Math.max(1, exitLots * pos.lotSize);
          if (exitQty > 0 && exitQty < pos.quantity) {
            let partialOrderId: string | null = null;
            if (pos.executionMode !== 'BROKER_LIVE') {
              partialOrderId = `PAPER-PARTIAL-EXIT-${Date.now()}`;
            } else {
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
                partialOrderId = partialRes.orderId;
              } else {
                maybeBackoffStaticIpExit(
                  pos.tradeId,
                  partialRes.message || partialRes.errorCode
                );
              }
            }
            if (partialOrderId) {
              pos.partialExitApplied = true;
              pos.partialExitOrderId = partialOrderId;
              pos.lots = Math.max(1, pos.lots - exitLots);
              pos.quantity = Math.max(pos.lotSize, pos.quantity - exitQty);
              persistPositionToSqlite(pos, 'OPEN');
              adminTradingStrategyStore.recordTradeOutcome(istDateStr, 'WIN');
              console.log(
                `[WEBHOOK_PARTIAL_EXIT][BOOKED] symbol=${pos.tradingsymbol} exitLots=${exitLots} exitQty=${exitQty} runnerQty=${pos.quantity} ltp=${liveLtp.toFixed(2)} orderId=${partialOrderId} rr=1:${globalCfg.partialExitTriggerRr}`
              );
            }
          }
        }

        // 3. STEP-BASED PROFIT LOCK LADDER (Stage 1 BE -> Stage 2 +0.35R -> Stage 3 +0.8R -> Stage 4 45% trail)
        const prevStage = Math.max(0, Math.min(4, Math.floor(pos.tslStage || 0)));
        const ladder = evaluateTslLadderCandidate({
          side: pos.side,
          entryPrice: pos.entryPrice,
          initialSlDistance: pos.initialSlDistance || pos.riskDistance,
          currentSL: pos.currentSL,
          liveLtp,
          highestFavorablePrice: pos.highestFavorablePrice || pos.highestLTP,
          lowestFavorablePrice: pos.lowestFavorablePrice || pos.lowestLTP,
          currentStage: prevStage,
          tickSize: pos.tickSize,
        });

        if (!ladder.isStrictlyBetter) {
          continue;
        }

        const priceDelta = Math.abs(ladder.candidateSL - pos.currentSL);
        const isStageUpgrade = ladder.stage > prevStage;
        const minDelta = Math.max(pos.tickSize, TSL_MIN_MODIFY_DELTA_POINTS);

        // Rate-limit debounce & minimum price-change threshold (never delay a stage lock upgrade)
        if (!isStageUpgrade) {
          if (priceDelta < minDelta) {
            continue;
          }
          if (nowMs - pos.lastModifyAtMs < TSL_MODIFY_COOLDOWN_MS) {
            continue;
          }
        }

        const oldSL = pos.currentSL;
        pos.lastModifyAtMs = nowMs;
        let brokerModifyOk = true;

        // 4. VERIFY BROKER SL ORDER IS STILL OPEN & MODIFY WITH RETRY-SAFE TRY/CATCH
        if (pos.slOrderId && pos.executionMode === 'BROKER_LIVE') {
          let skipModifyDueToClosedOrder = false;
          try {
            const obCheck = await angelBrokerService.verifyOrderInOrderBook(pos.slOrderId, pos.ctx);
            if (obCheck.status === 'COMPLETE') {
              console.log(
                `[TSL_MONITOR][TRIGGERED] symbol=${pos.tradingsymbol} ltp=${liveLtp.toFixed(2)} slPrice=${pos.currentSL.toFixed(2)} exitOrderId=${pos.slOrderId}`
              );
              await releaseExitLockAndFinalizeTrade(pos.tradeId, {
                status: 'SL_HIT',
                brokerSLStatus: 'SL_HIT',
                exitOrderId: pos.slOrderId,
                exitPrice: obCheck.averagePrice || liveLtp,
                exitReason: 'BROKER_SL_FILLED',
              });
              persistPositionToSqlite(pos, 'CLOSED', pos.slOrderId, 'BROKER_SL_FILLED');
              const isWin =
                pos.side === 'BUY'
                  ? pos.currentSL > pos.entryPrice + pos.tickSize * 2
                  : pos.currentSL < pos.entryPrice - pos.tickSize * 2;
              const isBe = Math.abs(pos.currentSL - pos.entryPrice) <= pos.tickSize * 2;
              adminTradingStrategyStore.recordTradeOutcome(
                istDateStr,
                isWin ? 'WIN' : isBe ? 'BREAKEVEN' : 'SL'
              );
              exitRetryBlockedUntilMs.delete(tradeId);
              trackedWebhookPositions.delete(tradeId);
              stopWatcherLoopIfIdle();
              continue;
            }
            if (obCheck.status === 'CANCELLED' || obCheck.status === 'REJECTED') {
              console.warn(
                `[TSL_UPDATE_FAIL] symbol=${pos.tradingsymbol} stage=${ladder.stage} oldSl=${oldSL.toFixed(2)} targetSl=${ladder.candidateSL.toFixed(2)} slOrderId=${pos.slOrderId} reason=BROKER_ORDER_${obCheck.status}_SWITCHING_LOCAL`
              );
              pos.slOrderId = null;
              skipModifyDueToClosedOrder = true;
            }
          } catch (obErr: any) {
            console.warn(
              `[TSL_UPDATE_FAIL] symbol=${pos.tradingsymbol} stage=${ladder.stage} oldSl=${oldSL.toFixed(2)} targetSl=${ladder.candidateSL.toFixed(2)} slOrderId=${pos.slOrderId} reason=ORDERBOOK_CHECK_ERROR:${obErr?.message || String(obErr)}`
            );
          }

          if (!skipModifyDueToClosedOrder && pos.slOrderId) {
            let appliedOnBroker = false;
            for (let attempt = 1; attempt <= TSL_MODIFY_MAX_RETRIES; attempt++) {
              try {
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
                    newSL: ladder.candidateSL,
                    targetPrice: 0,
                    entryPrice: pos.entryPrice,
                  },
                  pos.ctx
                );

                if (trailRes.alreadyExecutedOnBroker) {
                  console.log(
                    `[TSL_MONITOR][TRIGGERED] symbol=${pos.tradingsymbol} ltp=${liveLtp.toFixed(2)} slPrice=${pos.currentSL.toFixed(2)} exitOrderId=${trailRes.slOrderId || pos.slOrderId}`
                  );
                  await releaseExitLockAndFinalizeTrade(pos.tradeId, {
                    status: 'SL_HIT',
                    brokerSLStatus: 'SL_HIT',
                    exitOrderId: trailRes.slOrderId || pos.slOrderId,
                    exitPrice: liveLtp,
                    exitReason: 'BROKER_SL_FILLED',
                    fallbackMeta: {
                      subscriberId: pos.subscriberId,
                      subscriberEmail: pos.subscriberEmail,
                      clientCode: pos.clientCode,
                      exchange: pos.exchange,
                      symbol: pos.tradingsymbol,
                      engine: 'TRADINGVIEW_WEBHOOK',
                      side: pos.side,
                      quantity: pos.quantity,
                      lots: pos.lots,
                      entryPrice: pos.entryPrice,
                      entryOrderId: pos.entryOrderId,
                      executionMode: pos.executionMode,
                      openedAt: pos.entryTimestamp || pos.registeredAtMs,
                    },
                  });
                  persistPositionToSqlite(
                    pos,
                    'CLOSED',
                    trailRes.slOrderId || pos.slOrderId,
                    'BROKER_SL_FILLED'
                  );
                  const isWin =
                    pos.side === 'BUY'
                      ? pos.currentSL > pos.entryPrice + pos.tickSize * 2
                      : pos.currentSL < pos.entryPrice - pos.tickSize * 2;
                  const isBe = Math.abs(pos.currentSL - pos.entryPrice) <= pos.tickSize * 2;
                  adminTradingStrategyStore.recordTradeOutcome(
                    istDateStr,
                    isWin ? 'WIN' : isBe ? 'BREAKEVEN' : 'SL'
                  );
                  exitRetryBlockedUntilMs.delete(tradeId);
                  trackedWebhookPositions.delete(tradeId);
                  stopWatcherLoopIfIdle();
                  appliedOnBroker = true;
                  skipModifyDueToClosedOrder = true;
                  break;
                }

                if (trailRes.applied) {
                  pos.currentSL = trailRes.activeSL;
                  if (trailRes.slOrderId) {
                    pos.slOrderId = trailRes.slOrderId;
                  }
                  appliedOnBroker = true;
                  console.log(
                    `[TSL_UPDATE_OK] symbol=${pos.tradingsymbol} stage=${ladder.stage} oldSl=${oldSL.toFixed(2)} newSl=${pos.currentSL.toFixed(2)} slOrderId=${pos.slOrderId || 'LOCAL'} ltp=${liveLtp.toFixed(2)} rMultiple=${ladder.rMultiple.toFixed(2)} reason=${ladder.reason} attempt=${attempt}`
                  );
                  break;
                }

                console.warn(
                  `[TSL_UPDATE_FAIL] symbol=${pos.tradingsymbol} stage=${ladder.stage} oldSl=${oldSL.toFixed(2)} targetSl=${ladder.candidateSL.toFixed(2)} slOrderId=${pos.slOrderId} attempt=${attempt}/${TSL_MODIFY_MAX_RETRIES} reason=${trailRes.message}`
                );
              } catch (modErr: any) {
                console.error(
                  `[TSL_UPDATE_FAIL] symbol=${pos.tradingsymbol} stage=${ladder.stage} oldSl=${oldSL.toFixed(2)} targetSl=${ladder.candidateSL.toFixed(2)} slOrderId=${pos.slOrderId} attempt=${attempt}/${TSL_MODIFY_MAX_RETRIES} reason=${modErr?.message || String(modErr)}`
                );
              }
              if (attempt < TSL_MODIFY_MAX_RETRIES) {
                await new Promise((r) => setTimeout(r, 500));
              }
            }

            if (skipModifyDueToClosedOrder && !trackedWebhookPositions.has(tradeId)) {
              continue;
            }
            if (!appliedOnBroker) {
              brokerModifyOk = false;
              // Keep monotonic local SL active so immediate breach exit still protects capital
              pos.currentSL = ladder.candidateSL;
            }
          } else {
            pos.currentSL = ladder.candidateSL;
          }
        } else {
          pos.currentSL = ladder.candidateSL;
          console.log(
            `[TSL_UPDATE_OK] symbol=${pos.tradingsymbol} stage=${ladder.stage} oldSl=${oldSL.toFixed(2)} newSl=${pos.currentSL.toFixed(2)} slOrderId=LOCAL ltp=${liveLtp.toFixed(2)} rMultiple=${ladder.rMultiple.toFixed(2)} reason=${ladder.reason}`
          );
        }

        // Strict monotonic stage & breakeven tracking
        pos.tslStage = Math.max(prevStage, ladder.stage);
        if (
          (pos.side === 'BUY' && pos.currentSL >= pos.entryPrice - 0.009) ||
          (pos.side === 'SELL' && pos.currentSL <= pos.entryPrice + 0.009)
        ) {
          pos.breakevenApplied = true;
        }
        if (prevStage === 0 && pos.tslStage >= 1) {
          console.log(
            `[TSL_BREAKEVEN_LOCK] symbol=${pos.tradingsymbol} newSl=${pos.currentSL.toFixed(2)} entry=${pos.entryPrice.toFixed(2)} buffer=${ladder.beBuffer.toFixed(2)} rMultiple=${ladder.rMultiple.toFixed(2)}`
          );
        }

        pos.tslStep = Math.max(0, Math.floor(pos.tslStep || 0)) + 1;
        persistPositionToSqlite(pos, 'OPEN');
        console.log(
          `[TV_WEBHOOK][TSL_UPDATE] symbol=${pos.tradingsymbol} ltp=${liveLtp.toFixed(2)} oldSl=${oldSL.toFixed(2)} newSl=${pos.currentSL.toFixed(2)} tslStep=${pos.tslStep} tslStage=${pos.tslStage} slOrderId=${pos.slOrderId || 'LOCAL'} brokerSynced=${brokerModifyOk}`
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

    // Evaluate Combined Daily MTM Profit Lock per user on every tick
    for (const [, userBucket] of perUserOpenMtm.entries()) {
      const stillOpen = userBucket.items.filter((it) => trackedWebhookPositions.has(it.pos.tradeId));
      try {
        await evaluateDailyMtmProfitLockForUser({
          rawUid: userBucket.rawUid,
          userPositions: stillOpen,
          istDateStr,
          nowMs,
        });
      } catch (dplErr: any) {
        console.error(
          `[DAILY_PROFIT_LOCK][EVAL_ERROR] uid=${normalizeDailyProfitLockUid(userBucket.rawUid)} reason=${dplErr?.message || String(dplErr)}`
        );
      }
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
    const entryTimestamp = Date.now();
    const initialSlDistance = Math.max(
      tickSize,
      Number(Math.abs(entryPrice - activeSL).toFixed(2)) || riskDistance
    );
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
      highestFavorablePrice: entryPrice,
      lowestFavorablePrice: entryPrice,
      initialSlDistance,
      currentProfitPoints: 0,
      entryTimestamp,
      tslStage: 0,
      breakevenApplied: false,
      partialExitApplied: false,
      partialExitOrderId: null,
      tslStep: 0,
      peakProfit: 0,
      floorProfit: null,
      profitLockActive: false,
      profitLockClosing: false,
      tickSize,
      lastModifyAtMs: entryTimestamp,
      registeredAtMs: entryTimestamp,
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
