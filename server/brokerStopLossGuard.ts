import { FieldValue } from 'firebase-admin/firestore';
import { getAdminFirestore } from './firebaseAdminFirestore';
import {
  angelBrokerService,
  type AngelBrokerSessionContext,
} from './angelBrokerService';
import {
  TRADE_HISTORY_COLLECTION,
  writeClosedTradeToFirestore,
} from './tradeHistoryFirestoreStore';

export { TRADE_HISTORY_COLLECTION };

// ============================================================================
// CENTRALIZED BROKER-SIDE STOP-LOSS, MONOTONIC TRAILING & EXIT LOCK GUARD
// ============================================================================
// Enforces across ALL Profitbull engines & subscribers:
//   1. Instant broker-side initial STOPLOSS_LIMIT placement on confirmed entry fill
//      with 2 quick retries + FAIL-CLOSED emergency MARKET exit if SL fails.
//   2. Atomic Firestore persistence (`active_trades` + `broker_sl_alerts`) with
//      in-memory mirror so concurrent ticks on the same Cloud Run instance stay safe
//      even under transient Firestore latency.
//   3. Strict upward-only (BUY) / downward-only (SELL) trailing SL via modifyOrder.
//      Updates where newSL <= activeSL (BUY) are strictly ignored.
//   4. Atomic exit lock (`exitInProgress: true`) + live Order Book verification
//      before/after SL cancel to eliminate duplicate opposite orders.
// ============================================================================

export const ACTIVE_TRADES_COLLECTION = 'active_trades';
export const BROKER_SL_ALERTS_COLLECTION = 'broker_sl_alerts';

export type BrokerSlStatus =
  | 'ACTIVE_ON_BROKER'
  | 'MODIFIED'
  | 'MISSING_ALERT'
  | 'EMERGENCY_EXITED'
  | 'SL_HIT'
  | 'CLOSED'
  | 'PAPER_LOCAL'
  | 'PENDING_ENTRY';

export interface ActiveTradeSlRecord {
  tradeId: string;
  engine: string;
  subscriberId: string;
  subscriberEmail: string;
  clientCode: string | null;
  exchange: 'NFO' | 'BFO' | 'MCX';
  tradingsymbol: string;
  symboltoken: string | null;
  side: 'BUY' | 'SELL';
  quantity: number;
  lots: number;
  producttype: 'INTRADAY' | 'CARRYFORWARD' | 'DELIVERY';
  executionMode: 'BROKER_LIVE' | 'PAPER_TRADING';
  entryOrderId: string | null;
  entryPrice: number;
  initialSL: number;
  activeSL: number;
  targetPrice: number;
  slOrderId: string | null;
  brokerSLStatus: BrokerSlStatus;
  slRetryCount: number;
  lastSlError: string | null;
  exitInProgress: boolean;
  exitOrderId: string | null;
  exitPrice: number | null;
  exitReason: string | null;
  status: 'OPEN' | 'CLOSED' | 'EMERGENCY_EXITED' | 'SL_HIT';
  peakProfit?: number;
  floorProfit?: number | null;
  profitLockActive?: boolean;
  profitLockClosing?: boolean;
  createdAtIso: string;
  updatedAtIso: string;
}

export interface BrokerSlAlertRecord {
  alertId: string;
  severity: 'CRITICAL' | 'WARNING' | 'INFO';
  eventType:
    | 'SL_PLACEMENT_FAILED_EMERGENCY_EXIT_OK'
    | 'SL_PLACEMENT_FAILED_EMERGENCY_EXIT_FAILED'
    | 'SL_MODIFY_FAILED'
    | 'SL_FILLED_ON_BROKER'
    | 'DUPLICATE_EXIT_BLOCKED'
    | 'SL_RESTORED_ON_BROKER';
  tradeId: string;
  engine: string;
  subscriberEmail: string;
  clientCode: string | null;
  exchange: 'NFO' | 'BFO' | 'MCX';
  tradingsymbol: string;
  entryPrice: number;
  attemptedSL: number;
  slOrderId: string | null;
  emergencyExitOrderId: string | null;
  message: string;
  createdAtIso: string;
}

export interface PlaceInitialBrokerSlParams {
  tradeId: string;
  engine: string;
  subscriberId: string;
  subscriberEmail: string;
  clientCode?: string | null;
  exchange: 'NFO' | 'BFO' | 'MCX';
  tradingsymbol: string;
  symboltoken?: string | null;
  side: 'BUY' | 'SELL';
  quantity: number;
  lots?: number;
  producttype?: 'INTRADAY' | 'CARRYFORWARD' | 'DELIVERY';
  executionMode: 'BROKER_LIVE' | 'PAPER_TRADING';
  entryOrderId?: string | null;
  entryPrice: number;
  initialStopLoss: number;
  targetPrice: number;
  /** Skip Order Book fill polling if caller already verified fill status/qty */
  entryFillAlreadyVerified?: boolean;
  /** Retry delay override (used for fast deterministic tests) */
  retryDelayMs?: number;
}

export interface PlaceInitialBrokerSlResult {
  protected: boolean;
  isBrokerOrder: boolean;
  slOrderId: string | null;
  activeSL: number;
  brokerSLStatus: BrokerSlStatus;
  retryCount: number;
  emergencyExitTriggered: boolean;
  emergencyExitSucceeded: boolean;
  emergencyExitOrderId: string | null;
  errorMessage: string | null;
}

export interface TrailBrokerSlParams {
  tradeId: string;
  engine?: string;
  subscriberId?: string;
  subscriberEmail?: string;
  clientCode?: string | null;
  exchange: 'NFO' | 'BFO' | 'MCX';
  tradingsymbol: string;
  symboltoken?: string | null;
  side: 'BUY' | 'SELL';
  quantity: number;
  lots?: number;
  producttype?: 'INTRADAY' | 'CARRYFORWARD' | 'DELIVERY';
  executionMode: 'BROKER_LIVE' | 'PAPER_TRADING';
  existingOrderId?: string | null;
  currentActiveSL: number;
  newSL: number;
  targetPrice: number;
  entryPrice?: number;
}

export interface TrailBrokerSlResult {
  applied: boolean;
  ignoredNonMonotonic: boolean;
  skippedExitInProgress: boolean;
  alreadyExecutedOnBroker: boolean;
  averagePrice: number;
  slOrderId: string | null;
  activeSL: number;
  brokerSLStatus: BrokerSlStatus;
  message: string;
}

export interface AcquireExitLockParams {
  tradeId: string;
  engine?: string;
  tradingsymbol?: string;
  slOrderId?: string | null;
  executionMode: 'BROKER_LIVE' | 'PAPER_TRADING';
  reason: string;
}

export interface AcquireExitLockResult {
  acquired: boolean;
  alreadyExecutedByBrokerSl: boolean;
  slOrderId: string | null;
  averagePrice: number;
  reason?: string;
}

// ============================================================================
// Pure helpers (exported for unit verification)
// ============================================================================

export function sanitizeFirestoreTradeId(raw: string): string {
  const cleaned = String(raw || '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '_');
  return cleaned.slice(0, 120) || `TRD_${Date.now()}`;
}

export function isStrictlyMoreProtectiveSl(
  side: 'BUY' | 'SELL',
  currentActiveSL: number,
  candidateNewSL: number
): boolean {
  if (!Number.isFinite(candidateNewSL) || candidateNewSL <= 0) return false;
  if (!Number.isFinite(currentActiveSL) || currentActiveSL <= 0) return true;
  // Minimum 1 paisa epsilon avoids floating point jitter triggering useless modifyOrder calls
  const EPS = 0.009;
  if (side === 'BUY') {
    return candidateNewSL > currentActiveSL + EPS;
  }
  return candidateNewSL < currentActiveSL - EPS;
}

function roundToTick(val: number, tick = 0.05): number {
  if (!Number.isFinite(val) || val <= 0) return tick;
  return Number(Math.max(tick, Math.round(val / tick) * tick).toFixed(2));
}

function safeGetDb() {
  try {
    return getAdminFirestore();
  } catch {
    return null;
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// ============================================================================
// In-process mirror + mutex maps (guard concurrent ticks on same container)
// ============================================================================

const activeTradesMirror = new Map<string, ActiveTradeSlRecord>();
const recentAlertsMirror: BrokerSlAlertRecord[] = [];
const inProcessExitLocks = new Set<string>();
const inProcessTrailLocks = new Set<string>();

const MAX_MIRROR_TRADES = 500;
const MAX_MIRROR_ALERTS = 150;

function mirrorUpsertTrade(rec: ActiveTradeSlRecord): void {
  activeTradesMirror.set(rec.tradeId, { ...rec });
  if (activeTradesMirror.size > MAX_MIRROR_TRADES) {
    // Evict oldest closed entries first
    for (const [k, v] of activeTradesMirror) {
      if (v.status !== 'OPEN') {
        activeTradesMirror.delete(k);
        if (activeTradesMirror.size <= MAX_MIRROR_TRADES) break;
      }
    }
  }
}

function mirrorPushAlert(alert: BrokerSlAlertRecord): void {
  recentAlertsMirror.unshift(alert);
  if (recentAlertsMirror.length > MAX_MIRROR_ALERTS) {
    recentAlertsMirror.length = MAX_MIRROR_ALERTS;
  }
}

async function persistTradeDoc(rec: ActiveTradeSlRecord): Promise<void> {
  mirrorUpsertTrade(rec);
  const db = safeGetDb();
  if (!db) return;
  try {
    const docId = sanitizeFirestoreTradeId(rec.tradeId);
    await db
      .collection(ACTIVE_TRADES_COLLECTION)
      .doc(docId)
      .set(
        {
          ...rec,
          updatedAt: FieldValue.serverTimestamp(),
        },
        { merge: true }
      );
  } catch (err: any) {
    console.warn(
      `[BROKER_SL_GUARD] Firestore persist skipped for ${rec.tradeId}: ${err?.message || err}`
    );
  }
}

async function readTradeDoc(tradeId: string): Promise<ActiveTradeSlRecord | null> {
  const mirrored = activeTradesMirror.get(tradeId) || null;
  const db = safeGetDb();
  if (!db) return mirrored;
  try {
    const docId = sanitizeFirestoreTradeId(tradeId);
    const snap = await db.collection(ACTIVE_TRADES_COLLECTION).doc(docId).get();
    if (snap.exists) {
      const data = snap.data() as ActiveTradeSlRecord;
      if (data && typeof data.tradeId === 'string') {
        mirrorUpsertTrade(data);
        return data;
      }
    }
  } catch {
    // Fall back to in-process mirror if Firestore is temporarily unreachable
  }
  return mirrored;
}

async function recordBrokerSlAlert(
  alert: Omit<BrokerSlAlertRecord, 'alertId' | 'createdAtIso'>
): Promise<BrokerSlAlertRecord> {
  const nowIso = new Date().toISOString();
  const alertId = `SLALERT_${Date.now()}_${Math.random().toString(36).slice(2, 7).toUpperCase()}`;
  const full: BrokerSlAlertRecord = {
    alertId,
    createdAtIso: nowIso,
    ...alert,
  };
  mirrorPushAlert(full);

  const prefix = alert.severity === 'CRITICAL' ? '[BROKER_SL_CRITICAL]' : '[BROKER_SL_ALERT]';
  console.warn(
    `${prefix} ${alert.eventType} | ${alert.engine} | ${alert.tradingsymbol} | trade=${alert.tradeId} | ${alert.message}`
  );

  const db = safeGetDb();
  if (db) {
    try {
      await db
        .collection(BROKER_SL_ALERTS_COLLECTION)
        .doc(alertId)
        .set({
          ...full,
          createdAt: FieldValue.serverTimestamp(),
        });
    } catch (err: any) {
      console.warn(`[BROKER_SL_GUARD] Alert persist skipped (${alertId}): ${err?.message || err}`);
    }
  }
  return full;
}

// ============================================================================
// Optional adapter hooks (primarily for unit testing without live broker calls)
// ============================================================================

export interface BrokerSlBrokerAdapter {
  verifyOrderInOrderBook: typeof angelBrokerService.verifyOrderInOrderBook;
  placeProtectiveStopLossOrderLive: typeof angelBrokerService.placeProtectiveStopLossOrderLive;
  syncProtectiveStopLossOrderLive: typeof angelBrokerService.syncProtectiveStopLossOrderLive;
  cancelProtectiveStopLossOrderLive: typeof angelBrokerService.cancelProtectiveStopLossOrderLive;
  placeOrderLive: typeof angelBrokerService.placeOrderLive;
}

function getDefaultAdapter(): BrokerSlBrokerAdapter {
  return {
    verifyOrderInOrderBook: (id, ctx) => angelBrokerService.verifyOrderInOrderBook(id, ctx),
    placeProtectiveStopLossOrderLive: (p, ctx) =>
      angelBrokerService.placeProtectiveStopLossOrderLive(p, ctx),
    syncProtectiveStopLossOrderLive: (p, ctx) =>
      angelBrokerService.syncProtectiveStopLossOrderLive(p, ctx),
    cancelProtectiveStopLossOrderLive: (tId, explicitId, ctx) =>
      angelBrokerService.cancelProtectiveStopLossOrderLive(tId, explicitId, ctx),
    placeOrderLive: (p, ctx) => angelBrokerService.placeOrderLive(p, ctx),
  };
}

// ============================================================================
// RULE 1: Instant Broker-Side Initial Stop-Loss on Entry (2 Retries + Fail-Closed)
// ============================================================================

export async function placeInitialBrokerSlWithFailClosed(
  params: PlaceInitialBrokerSlParams,
  ctx?: AngelBrokerSessionContext,
  adapterOverride?: BrokerSlBrokerAdapter
): Promise<PlaceInitialBrokerSlResult> {
  const adapter = adapterOverride || getDefaultAdapter();
  const nowIso = new Date().toISOString();
  const normalizedSL = roundToTick(params.initialStopLoss);
  const normalizedEntry = Number(params.entryPrice.toFixed(2));
  const normalizedTarget = Number(params.targetPrice.toFixed(2));
  const producttype = params.producttype || 'INTRADAY';
  const retryDelay = Math.max(0, params.retryDelayMs ?? 450);

  const baseRecord: ActiveTradeSlRecord = {
    tradeId: params.tradeId,
    engine: params.engine,
    subscriberId: params.subscriberId,
    subscriberEmail: params.subscriberEmail,
    clientCode: params.clientCode || null,
    exchange: params.exchange,
    tradingsymbol: params.tradingsymbol,
    symboltoken: params.symboltoken || null,
    side: params.side,
    quantity: Math.max(1, params.quantity),
    lots: Math.max(1, params.lots || 1),
    producttype,
    executionMode: params.executionMode,
    entryOrderId: params.entryOrderId || null,
    entryPrice: normalizedEntry,
    initialSL: normalizedSL,
    activeSL: normalizedSL,
    targetPrice: normalizedTarget,
    slOrderId: null,
    brokerSLStatus: params.executionMode === 'BROKER_LIVE' ? 'PENDING_ENTRY' : 'PAPER_LOCAL',
    slRetryCount: 0,
    lastSlError: null,
    exitInProgress: false,
    exitOrderId: null,
    exitPrice: null,
    exitReason: null,
    status: 'OPEN',
    peakProfit: 0,
    floorProfit: null,
    profitLockActive: false,
    profitLockClosing: false,
    createdAtIso: nowIso,
    updatedAtIso: nowIso,
  };

  // Paper mode: record locally so Admin panel tracks all active trades honestly
  if (params.executionMode !== 'BROKER_LIVE') {
    const psl = await adapter
      .placeProtectiveStopLossOrderLive(
        {
          tradeId: params.tradeId,
          tradingsymbol: params.tradingsymbol,
          symboltoken: params.symboltoken || undefined,
          positionSide: params.side,
          quantity: baseRecord.quantity,
          lots: baseRecord.lots,
          exchange: params.exchange,
          stopLossPrice: normalizedSL,
          targetPrice: normalizedTarget,
          producttype,
          executionMode: 'PAPER_TRADING',
        },
        ctx
      )
      .catch(() => null);

    baseRecord.slOrderId = psl?.orderId || `PAPER-PSL-${Date.now().toString().slice(-6)}`;
    baseRecord.brokerSLStatus = 'PAPER_LOCAL';
    await persistTradeDoc(baseRecord);

    return {
      protected: true,
      isBrokerOrder: false,
      slOrderId: baseRecord.slOrderId,
      activeSL: normalizedSL,
      brokerSLStatus: 'PAPER_LOCAL',
      retryCount: 0,
      emergencyExitTriggered: false,
      emergencyExitSucceeded: false,
      emergencyExitOrderId: null,
      errorMessage: null,
    };
  }

  // Verify live entry fill before placing SL when entryOrderId is provided and unverified
  if (params.entryOrderId && !params.entryFillAlreadyVerified) {
    let ob = await adapter.verifyOrderInOrderBook(params.entryOrderId, ctx).catch(() => null);
    if (ob && ob.status !== 'COMPLETE' && ob.status !== 'PARTIALLY FILLED' && ob.status !== 'REJECTED' && ob.status !== 'CANCELLED') {
      await sleep(retryDelay);
      ob = await adapter.verifyOrderInOrderBook(params.entryOrderId, ctx).catch(() => null);
    }
    if (ob && (ob.status === 'REJECTED' || ob.status === 'CANCELLED')) {
      baseRecord.status = 'CLOSED';
      baseRecord.brokerSLStatus = 'CLOSED';
      baseRecord.lastSlError = `Entry order ${params.entryOrderId} was ${ob.status}; SL not needed.`;
      baseRecord.updatedAtIso = new Date().toISOString();
      await persistTradeDoc(baseRecord);
      return {
        protected: false,
        isBrokerOrder: false,
        slOrderId: null,
        activeSL: normalizedSL,
        brokerSLStatus: 'CLOSED',
        retryCount: 0,
        emergencyExitTriggered: false,
        emergencyExitSucceeded: false,
        emergencyExitOrderId: null,
        errorMessage: baseRecord.lastSlError,
      };
    }
    if (ob && ob.filledShares > 0 && ob.filledShares < baseRecord.quantity) {
      baseRecord.quantity = ob.filledShares;
    }
    if (ob && ob.averagePrice > 0) {
      baseRecord.entryPrice = Number(ob.averagePrice.toFixed(2));
    }
  }

  // Attempt initial broker-side STOPLOSS_LIMIT placement: 1 initial + 2 quick retries = 3 total
  let lastError: string | null = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt > 0) {
      await sleep(retryDelay * attempt);
    }
    baseRecord.slRetryCount = attempt;
    try {
      const psl = await adapter.placeProtectiveStopLossOrderLive(
        {
          tradeId: params.tradeId,
          tradingsymbol: params.tradingsymbol,
          symboltoken: params.symboltoken || undefined,
          positionSide: params.side,
          quantity: baseRecord.quantity,
          lots: baseRecord.lots,
          exchange: params.exchange,
          stopLossPrice: normalizedSL,
          targetPrice: normalizedTarget,
          producttype,
          executionMode: 'BROKER_LIVE',
        },
        ctx
      );
      if (psl.isBrokerOrder && psl.orderId) {
        baseRecord.slOrderId = psl.orderId;
        baseRecord.activeSL = psl.triggerStopLoss || normalizedSL;
        baseRecord.brokerSLStatus = 'ACTIVE_ON_BROKER';
        baseRecord.lastSlError = null;
        baseRecord.updatedAtIso = new Date().toISOString();
        await persistTradeDoc(baseRecord);

        return {
          protected: true,
          isBrokerOrder: true,
          slOrderId: psl.orderId,
          activeSL: baseRecord.activeSL,
          brokerSLStatus: 'ACTIVE_ON_BROKER',
          retryCount: attempt,
          emergencyExitTriggered: false,
          emergencyExitSucceeded: false,
          emergencyExitOrderId: null,
          errorMessage: null,
        };
      }
      lastError = psl.message || 'Angel One returned no broker SL orderId.';
    } catch (err: any) {
      lastError = err?.message || 'Unexpected error placing broker-side STOPLOSS_LIMIT.';
    }
  }

  // FAIL-CLOSED SAFEGUARD: All 3 attempts failed -> immediately trigger emergency MARKET exit
  baseRecord.brokerSLStatus = 'MISSING_ALERT';
  baseRecord.lastSlError = lastError || 'Broker-side SL failed after 2 retries.';
  baseRecord.exitInProgress = true;
  baseRecord.updatedAtIso = new Date().toISOString();
  await persistTradeDoc(baseRecord);

  const exitSide: 'BUY' | 'SELL' = params.side === 'BUY' ? 'SELL' : 'BUY';
  let emergencyExitSucceeded = false;
  let emergencyExitOrderId: string | null = null;
  let emergencyExitErr: string | null = null;

  try {
    const exitRes = await adapter.placeOrderLive(
      {
        symbol: params.tradingsymbol,
        symboltoken: params.symboltoken || undefined,
        exchange: params.exchange,
        side: exitSide,
        quantity: baseRecord.quantity,
        lots: baseRecord.lots,
        ordertype: 'MARKET',
        producttype,
        variety: 'NORMAL',
        duration: 'DAY',
        orderPurpose: 'SL_EXIT',
        idempotencyKey: `FAILCLOSED-SL-EXIT-${params.tradeId}`,
      },
      ctx
    );
    if (exitRes.success && exitRes.orderId) {
      emergencyExitSucceeded = true;
      emergencyExitOrderId = exitRes.orderId;
    } else {
      emergencyExitErr = exitRes.message || exitRes.errorCode || 'Emergency MARKET exit rejected.';
    }
  } catch (err: any) {
    emergencyExitErr = err?.message || 'Emergency MARKET exit threw exception.';
  }

  baseRecord.exitInProgress = false;
  baseRecord.updatedAtIso = new Date().toISOString();
  if (emergencyExitSucceeded) {
    baseRecord.status = 'EMERGENCY_EXITED';
    baseRecord.brokerSLStatus = 'EMERGENCY_EXITED';
    baseRecord.exitOrderId = emergencyExitOrderId;
    baseRecord.exitReason = `FAIL-CLOSED: Broker SL failed after 2 retries (${lastError}); emergency MARKET exit placed (${emergencyExitOrderId}).`;
  } else {
    baseRecord.status = 'OPEN';
    baseRecord.brokerSLStatus = 'MISSING_ALERT';
    baseRecord.lastSlError = `SL FAILED: ${lastError} | EMERGENCY EXIT FAILED: ${emergencyExitErr}`;
  }
  await persistTradeDoc(baseRecord);

  await recordBrokerSlAlert({
    severity: 'CRITICAL',
    eventType: emergencyExitSucceeded
      ? 'SL_PLACEMENT_FAILED_EMERGENCY_EXIT_OK'
      : 'SL_PLACEMENT_FAILED_EMERGENCY_EXIT_FAILED',
    tradeId: params.tradeId,
    engine: params.engine,
    subscriberEmail: params.subscriberEmail,
    clientCode: params.clientCode || null,
    exchange: params.exchange,
    tradingsymbol: params.tradingsymbol,
    entryPrice: baseRecord.entryPrice,
    attemptedSL: normalizedSL,
    slOrderId: null,
    emergencyExitOrderId,
    message: emergencyExitSucceeded
      ? `Initial broker SL failed after 2 retries (${lastError}). Fail-closed emergency MARKET exit placed: ${emergencyExitOrderId}.`
      : `CRITICAL: Initial broker SL failed after 2 retries (${lastError}) AND emergency MARKET exit failed (${emergencyExitErr}). Immediate manual intervention required!`,
  });

  return {
    protected: false,
    isBrokerOrder: false,
    slOrderId: null,
    activeSL: normalizedSL,
    brokerSLStatus: emergencyExitSucceeded ? 'EMERGENCY_EXITED' : 'MISSING_ALERT',
    retryCount: 2,
    emergencyExitTriggered: true,
    emergencyExitSucceeded,
    emergencyExitOrderId,
    errorMessage: baseRecord.lastSlError,
  };
}

// ============================================================================
// RULE 2: Universal Upward-Only Trailing Stop-Loss (modifyOrder on Broker)
// ============================================================================

export async function trailBrokerSlUpwardOnly(
  params: TrailBrokerSlParams,
  ctx?: AngelBrokerSessionContext,
  adapterOverride?: BrokerSlBrokerAdapter
): Promise<TrailBrokerSlResult> {
  const adapter = adapterOverride || getDefaultAdapter();
  const tradeId = params.tradeId;
  const candidateSL = roundToTick(params.newSL);

  // Never allow overlapping trail modifications or trailing while an exit is running
  if (inProcessExitLocks.has(tradeId) || inProcessTrailLocks.has(tradeId)) {
    return {
      applied: false,
      ignoredNonMonotonic: false,
      skippedExitInProgress: inProcessExitLocks.has(tradeId),
      alreadyExecutedOnBroker: false,
      averagePrice: 0,
      slOrderId: params.existingOrderId || null,
      activeSL: params.currentActiveSL,
      brokerSLStatus: 'ACTIVE_ON_BROKER',
      message: 'Exit or SL modification already in progress.',
    };
  }

  inProcessTrailLocks.add(tradeId);
  try {
    const stored = await readTradeDoc(tradeId);
    if (stored?.exitInProgress || stored?.status === 'CLOSED' || stored?.status === 'EMERGENCY_EXITED' || stored?.status === 'SL_HIT') {
      return {
        applied: false,
        ignoredNonMonotonic: false,
        skippedExitInProgress: true,
        alreadyExecutedOnBroker: stored.status === 'SL_HIT',
        averagePrice: stored.exitPrice || 0,
        slOrderId: stored.slOrderId || params.existingOrderId || null,
        activeSL: stored.activeSL || params.currentActiveSL,
        brokerSLStatus: stored.brokerSLStatus,
        message: 'Trade exit already in progress or finalized.',
      };
    }

    // Strict source-of-truth activeSL = most protective of Firestore stored & caller supplied
    const baselineSL = stored
      ? params.side === 'BUY'
        ? Math.max(stored.activeSL || 0, params.currentActiveSL || 0)
        : Math.min(
            stored.activeSL > 0 ? stored.activeSL : Infinity,
            params.currentActiveSL > 0 ? params.currentActiveSL : Infinity
          )
      : params.currentActiveSL;
    const effectiveBaselineSL = Number.isFinite(baselineSL) ? baselineSL : params.currentActiveSL;

    // STRICT UPWARD-ONLY (BUY) / DOWNWARD-ONLY (SELL) RULE: ignore any non-improving SL!
    if (!isStrictlyMoreProtectiveSl(params.side, effectiveBaselineSL, candidateSL)) {
      return {
        applied: false,
        ignoredNonMonotonic: true,
        skippedExitInProgress: false,
        alreadyExecutedOnBroker: false,
        averagePrice: 0,
        slOrderId: stored?.slOrderId || params.existingOrderId || null,
        activeSL: effectiveBaselineSL,
        brokerSLStatus: stored?.brokerSLStatus || (params.executionMode === 'BROKER_LIVE' ? 'ACTIVE_ON_BROKER' : 'PAPER_LOCAL'),
        message: `Ignored non-monotonic SL update (candidate ₹${candidateSL.toFixed(2)} vs active ₹${effectiveBaselineSL.toFixed(2)}).`,
      };
    }

    const effectiveSlOrderId = stored?.slOrderId || params.existingOrderId || null;

    const syncRes = await adapter.syncProtectiveStopLossOrderLive(
      {
        tradeId,
        existingOrderId: effectiveSlOrderId,
        tradingsymbol: params.tradingsymbol,
        symboltoken: params.symboltoken || undefined,
        positionSide: params.side,
        quantity: Math.max(1, params.quantity),
        lots: Math.max(1, params.lots || 1),
        exchange: params.exchange,
        stopLossPrice: candidateSL,
        currentActiveSl: effectiveBaselineSL,
        targetPrice: params.targetPrice,
        producttype: params.producttype || 'INTRADAY',
        executionMode: params.executionMode,
      },
      ctx
    );

    const nowIso = new Date().toISOString();
    const record: ActiveTradeSlRecord = stored
      ? { ...stored }
      : {
          tradeId,
          engine: params.engine || 'UNKNOWN',
          subscriberId: params.subscriberId || 'UNKNOWN',
          subscriberEmail: params.subscriberEmail || '',
          clientCode: params.clientCode || null,
          exchange: params.exchange,
          tradingsymbol: params.tradingsymbol,
          symboltoken: params.symboltoken || null,
          side: params.side,
          quantity: Math.max(1, params.quantity),
          lots: Math.max(1, params.lots || 1),
          producttype: params.producttype || 'INTRADAY',
          executionMode: params.executionMode,
          entryOrderId: null,
          entryPrice: params.entryPrice || 0,
          initialSL: effectiveBaselineSL,
          activeSL: effectiveBaselineSL,
          targetPrice: params.targetPrice,
          slOrderId: effectiveSlOrderId,
          brokerSLStatus: params.executionMode === 'BROKER_LIVE' ? 'ACTIVE_ON_BROKER' : 'PAPER_LOCAL',
          slRetryCount: 0,
          lastSlError: null,
          exitInProgress: false,
          exitOrderId: null,
          exitPrice: null,
          exitReason: null,
          status: 'OPEN',
          createdAtIso: nowIso,
          updatedAtIso: nowIso,
        };

    record.updatedAtIso = nowIso;

    if (syncRes.alreadyExecuted) {
      record.status = 'SL_HIT';
      record.brokerSLStatus = 'SL_HIT';
      record.slOrderId = syncRes.orderId || record.slOrderId;
      record.exitOrderId = syncRes.orderId || record.slOrderId;
      record.exitPrice = syncRes.averagePrice || effectiveBaselineSL;
      record.exitReason = syncRes.message;
      await persistTradeDoc(record);

      await recordBrokerSlAlert({
        severity: 'INFO',
        eventType: 'SL_FILLED_ON_BROKER',
        tradeId,
        engine: record.engine,
        subscriberEmail: record.subscriberEmail,
        clientCode: record.clientCode,
        exchange: record.exchange,
        tradingsymbol: record.tradingsymbol,
        entryPrice: record.entryPrice,
        attemptedSL: candidateSL,
        slOrderId: record.slOrderId,
        emergencyExitOrderId: null,
        message: syncRes.message,
      });

      return {
        applied: false,
        ignoredNonMonotonic: false,
        skippedExitInProgress: false,
        alreadyExecutedOnBroker: true,
        averagePrice: syncRes.averagePrice || effectiveBaselineSL,
        slOrderId: record.slOrderId,
        activeSL: record.activeSL,
        brokerSLStatus: 'SL_HIT',
        message: syncRes.message,
      };
    }

    if (syncRes.success && (syncRes.syncedWithBroker || params.executionMode !== 'BROKER_LIVE')) {
      record.activeSL = candidateSL;
      record.slOrderId = syncRes.orderId || record.slOrderId;
      record.brokerSLStatus = params.executionMode === 'BROKER_LIVE' ? 'MODIFIED' : 'PAPER_LOCAL';
      record.lastSlError = null;
      await persistTradeDoc(record);
      return {
        applied: true,
        ignoredNonMonotonic: false,
        skippedExitInProgress: false,
        alreadyExecutedOnBroker: false,
        averagePrice: 0,
        slOrderId: record.slOrderId,
        activeSL: record.activeSL,
        brokerSLStatus: record.brokerSLStatus,
        message: syncRes.message,
      };
    }

    // Broker modifyOrder failed — keep activeSL unchanged in Firestore and surface alert
    record.lastSlError = syncRes.message;
    if (params.executionMode === 'BROKER_LIVE' && !record.slOrderId) {
      record.brokerSLStatus = 'MISSING_ALERT';
    }
    await persistTradeDoc(record);

    if (params.executionMode === 'BROKER_LIVE') {
      await recordBrokerSlAlert({
        severity: 'WARNING',
        eventType: 'SL_MODIFY_FAILED',
        tradeId,
        engine: record.engine,
        subscriberEmail: record.subscriberEmail,
        clientCode: record.clientCode,
        exchange: record.exchange,
        tradingsymbol: record.tradingsymbol,
        entryPrice: record.entryPrice,
        attemptedSL: candidateSL,
        slOrderId: record.slOrderId,
        emergencyExitOrderId: null,
        message: syncRes.message,
      });
    }

    return {
      applied: false,
      ignoredNonMonotonic: false,
      skippedExitInProgress: false,
      alreadyExecutedOnBroker: false,
      averagePrice: 0,
      slOrderId: record.slOrderId,
      activeSL: record.activeSL,
      brokerSLStatus: record.brokerSLStatus,
      message: syncRes.message,
    };
  } finally {
    inProcessTrailLocks.delete(tradeId);
  }
}

// ============================================================================
// RULE 3: Atomic Exit Lock (`exitInProgress`) + Verify & Cancel Pending SL
// ============================================================================

export async function acquireExitLockAndCancelBrokerSl(
  params: AcquireExitLockParams,
  ctx?: AngelBrokerSessionContext,
  adapterOverride?: BrokerSlBrokerAdapter
): Promise<AcquireExitLockResult> {
  const adapter = adapterOverride || getDefaultAdapter();
  const tradeId = params.tradeId;

  // Fast in-process mutex prevents duplicate exits inside the same container
  if (inProcessExitLocks.has(tradeId)) {
    return {
      acquired: false,
      alreadyExecutedByBrokerSl: false,
      slOrderId: params.slOrderId || null,
      averagePrice: 0,
      reason: 'Exit already in progress in this container.',
    };
  }
  inProcessExitLocks.add(tradeId);

  let acquiredFirestoreLock = false;
  let storedSlOrderId: string | null = params.slOrderId || null;

  try {
    const db = safeGetDb();
    if (db) {
      const docRef = db.collection(ACTIVE_TRADES_COLLECTION).doc(sanitizeFirestoreTradeId(tradeId));
      try {
        const txResult = await db.runTransaction(async (tx) => {
          const snap = await tx.get(docRef);
          if (snap.exists) {
            const data = snap.data() as ActiveTradeSlRecord;
            if (data.exitInProgress) {
              return { ok: false, reason: 'Firestore exitInProgress lock already held.', slId: data.slOrderId || null };
            }
            if (data.status === 'CLOSED' || data.status === 'SL_HIT' || data.status === 'EMERGENCY_EXITED') {
              return {
                ok: false,
                reason: `Trade already finalized (${data.status}).`,
                slId: data.slOrderId || null,
              };
            }
            tx.update(docRef, {
              exitInProgress: true,
              exitReason: params.reason,
              updatedAtIso: new Date().toISOString(),
              updatedAt: FieldValue.serverTimestamp(),
            });
            return { ok: true, slId: data.slOrderId || null };
          }
          // Trade doc doesn't exist yet in Firestore — create lock sentinel so concurrent Cloud Run instances block
          tx.set(
            docRef,
            {
              tradeId,
              engine: params.engine || 'UNKNOWN',
              tradingsymbol: params.tradingsymbol || '',
              slOrderId: params.slOrderId || null,
              exitInProgress: true,
              exitReason: params.reason,
              status: 'OPEN',
              executionMode: params.executionMode,
              updatedAtIso: new Date().toISOString(),
              updatedAt: FieldValue.serverTimestamp(),
            },
            { merge: true }
          );
          return { ok: true, slId: params.slOrderId || null };
        });

        if (!txResult.ok) {
          inProcessExitLocks.delete(tradeId);
          return {
            acquired: false,
            alreadyExecutedByBrokerSl: false,
            slOrderId: txResult.slId || params.slOrderId || null,
            averagePrice: 0,
            reason: txResult.reason,
          };
        }
        acquiredFirestoreLock = true;
        if (txResult.slId) storedSlOrderId = txResult.slId;
      } catch {
        // Firestore transient/permission error — fall back safely to in-process mirror lock
      }
    }

    const mirrored = activeTradesMirror.get(tradeId);
    if (!acquiredFirestoreLock && mirrored?.exitInProgress) {
      inProcessExitLocks.delete(tradeId);
      return {
        acquired: false,
        alreadyExecutedByBrokerSl: false,
        slOrderId: mirrored.slOrderId || params.slOrderId || null,
        averagePrice: 0,
        reason: 'Mirror exitInProgress lock already held.',
      };
    }

    if (mirrored) {
      if (!storedSlOrderId && mirrored.slOrderId) storedSlOrderId = mirrored.slOrderId;
      mirrorUpsertTrade({
        ...mirrored,
        exitInProgress: true,
        exitReason: params.reason,
        updatedAtIso: new Date().toISOString(),
      });
    }

    if (params.executionMode !== 'BROKER_LIVE') {
      return {
        acquired: true,
        alreadyExecutedByBrokerSl: false,
        slOrderId: storedSlOrderId,
        averagePrice: 0,
      };
    }

    // Verify live SL order status & cancel cleanly before placing manual/target/square-off exit
    const cancelRes = await adapter.cancelProtectiveStopLossOrderLive(
      tradeId,
      storedSlOrderId,
      ctx
    );

    if (cancelRes.alreadyExecuted) {
      return {
        acquired: true,
        alreadyExecutedByBrokerSl: true,
        slOrderId: cancelRes.orderId || storedSlOrderId,
        averagePrice: cancelRes.averagePrice || 0,
      };
    }

    return {
      acquired: true,
      alreadyExecutedByBrokerSl: false,
      slOrderId: cancelRes.orderId || storedSlOrderId,
      averagePrice: 0,
    };
  } catch (err: any) {
    // Release lock on unexpected failure before exit order is sent so position can retry closing
    inProcessExitLocks.delete(tradeId);
    await releaseExitLockAndFinalizeTrade(tradeId, {
      status: 'OPEN',
      lastSlError: err?.message || 'Error acquiring exit lock / cancelling SL.',
    });
    throw err;
  }
}

export async function releaseExitLockAndFinalizeTrade(
  tradeId: string,
  patch: {
    status: 'OPEN' | 'CLOSED' | 'SL_HIT' | 'EMERGENCY_EXITED';
    brokerSLStatus?: BrokerSlStatus;
    exitOrderId?: string | null;
    exitPrice?: number | null;
    exitReason?: string | null;
    lastSlError?: string | null;
    realizedPnl?: number | null;
    fallbackMeta?: Partial<{
      subscriberId: string;
      subscriberEmail: string;
      clientCode: string | null;
      exchange: string;
      symbol: string;
      engine: string;
      side: 'BUY' | 'SELL';
      quantity: number;
      lots: number;
      entryPrice: number;
      entryOrderId: string | null;
      executionMode: 'BROKER_LIVE' | 'PAPER_TRADING';
      openedAt: string | number;
    }>;
  }
): Promise<void> {
  inProcessExitLocks.delete(tradeId);
  const nowIso = new Date().toISOString();
  const existing = activeTradesMirror.get(tradeId);

  const updates: Partial<ActiveTradeSlRecord> = {
    exitInProgress: false,
    status: patch.status,
    updatedAtIso: nowIso,
  };
  if (patch.brokerSLStatus !== undefined) {
    updates.brokerSLStatus = patch.brokerSLStatus;
  } else if (patch.status === 'SL_HIT') {
    updates.brokerSLStatus = 'SL_HIT';
  } else if (patch.status === 'CLOSED') {
    updates.brokerSLStatus = 'CLOSED';
  } else if (patch.status === 'EMERGENCY_EXITED') {
    updates.brokerSLStatus = 'EMERGENCY_EXITED';
  }
  if (patch.exitOrderId !== undefined) updates.exitOrderId = patch.exitOrderId;
  if (patch.exitPrice !== undefined) updates.exitPrice = patch.exitPrice;
  if (patch.exitReason !== undefined) updates.exitReason = patch.exitReason;
  if (patch.lastSlError !== undefined) updates.lastSlError = patch.lastSlError;

  if (existing) {
    mirrorUpsertTrade({ ...existing, ...updates });
  }

  const db = safeGetDb();
  let remoteDoc: Partial<ActiveTradeSlRecord> | null = null;
  if (db) {
    try {
      const docRef = db
        .collection(ACTIVE_TRADES_COLLECTION)
        .doc(sanitizeFirestoreTradeId(tradeId));
      // Fetch existing doc on close if in-memory mirror is missing (e.g. after container restart)
      if (patch.status !== 'OPEN' && (!existing || !existing.entryPrice || !existing.quantity)) {
        const snap = await docRef.get().catch(() => null);
        if (snap?.exists) {
          remoteDoc = (snap.data() || {}) as Partial<ActiveTradeSlRecord>;
        }
      }
      await docRef.set(
        {
          tradeId,
          ...updates,
          updatedAt: FieldValue.serverTimestamp(),
        },
        { merge: true }
      );
    } catch (err: any) {
      if (patch.status !== 'OPEN') {
        console.error(
          `[TRADE_HISTORY_WRITE_FAILED] tradeId=${tradeId} error=active_trades_finalize_failed:${err?.message || String(err)}`
        );
      }
    }
  }

  // Persist every closed trade atomically to canonical Firestore `trade_history`
  if (patch.status === 'CLOSED' || patch.status === 'SL_HIT' || patch.status === 'EMERGENCY_EXITED') {
    const base: Partial<ActiveTradeSlRecord> = {
      ...(remoteDoc || {}),
      ...(existing || {}),
      ...updates,
    };
    const fb = patch.fallbackMeta;
    await writeClosedTradeToFirestore({
      tradeId,
      subscriberId: base.subscriberId || fb?.subscriberId || 'ADMIN',
      accountId: base.subscriberId || fb?.subscriberId || 'ADMIN',
      subscriberEmail: base.subscriberEmail || fb?.subscriberEmail || '',
      clientCode: base.clientCode ?? fb?.clientCode ?? null,
      symbol: base.tradingsymbol || fb?.symbol || 'UNKNOWN',
      exchange: base.exchange || fb?.exchange || null,
      engine: base.engine || fb?.engine || 'ALGO_ENGINE',
      strategy: base.engine || fb?.engine || 'ALGO_ENGINE',
      side: base.side || fb?.side || 'BUY',
      quantity: base.quantity ?? fb?.quantity ?? 0,
      lots: base.lots ?? fb?.lots ?? 1,
      entryPrice: base.entryPrice ?? fb?.entryPrice ?? 0,
      exitPrice: patch.exitPrice ?? base.exitPrice ?? base.entryPrice ?? fb?.entryPrice ?? 0,
      realizedPnl: patch.realizedPnl ?? null,
      exitReason: patch.exitReason ?? base.exitReason ?? patch.status,
      exitOrderId: patch.exitOrderId ?? base.exitOrderId ?? null,
      entryOrderId: base.entryOrderId ?? fb?.entryOrderId ?? null,
      executionMode: base.executionMode || fb?.executionMode || 'BROKER_LIVE',
      originalStatus: patch.status,
      openedAt: base.createdAtIso || fb?.openedAt || nowIso,
      closedAt: nowIso,
    });
  }
}

export async function updateTradeProfitLockFields(
  tradeId: string,
  patch: {
    peakProfit?: number;
    floorProfit?: number | null;
    profitLockActive?: boolean;
    profitLockClosing?: boolean;
  }
): Promise<void> {
  const nowIso = new Date().toISOString();
  const existing = activeTradesMirror.get(tradeId);
  if (existing) {
    mirrorUpsertTrade({
      ...existing,
      ...(patch.peakProfit !== undefined ? { peakProfit: patch.peakProfit } : {}),
      ...(patch.floorProfit !== undefined ? { floorProfit: patch.floorProfit } : {}),
      ...(patch.profitLockActive !== undefined ? { profitLockActive: patch.profitLockActive } : {}),
      ...(patch.profitLockClosing !== undefined ? { profitLockClosing: patch.profitLockClosing } : {}),
      updatedAtIso: nowIso,
    });
  }

  const db = safeGetDb();
  if (!db) return;
  try {
    await db
      .collection(ACTIVE_TRADES_COLLECTION)
      .doc(sanitizeFirestoreTradeId(tradeId))
      .set(
        {
          tradeId,
          ...(patch.peakProfit !== undefined ? { peakProfit: patch.peakProfit } : {}),
          ...(patch.floorProfit !== undefined ? { floorProfit: patch.floorProfit } : {}),
          ...(patch.profitLockActive !== undefined ? { profitLockActive: patch.profitLockActive } : {}),
          ...(patch.profitLockClosing !== undefined ? { profitLockClosing: patch.profitLockClosing } : {}),
          updatedAtIso: nowIso,
          updatedAt: FieldValue.serverTimestamp(),
        },
        { merge: true }
      );
  } catch (err: any) {
    console.warn(
      `[PROFIT_LOCK_DB_WARN] tradeId=${tradeId} reason=${err?.message || String(err)}`
    );
  }
}

// ============================================================================
// RULE 4: Admin Visibility & Audit Summary
// ============================================================================

export interface ActiveTradeSlStatusView {
  tradeId: string;
  engine: string;
  tradingsymbol: string;
  exchange: 'NFO' | 'BFO' | 'MCX';
  clientCode: string | null;
  subscriberEmail: string;
  side: 'BUY' | 'SELL';
  quantity: number;
  lots: number;
  executionMode: 'BROKER_LIVE' | 'PAPER_TRADING';
  entryPrice: number;
  currentSL: number;
  slOrderId: string | null;
  brokerSLStatus: BrokerSlStatus;
  exitInProgress: boolean;
  lastSlError: string | null;
  status: 'OPEN' | 'CLOSED' | 'EMERGENCY_EXITED' | 'SL_HIT';
  updatedAtIso: string;
}

export async function getAllActiveTradesSlSummary(): Promise<{
  activeTrades: ActiveTradeSlStatusView[];
  recentClosedAlerts: ActiveTradeSlStatusView[];
  alerts: BrokerSlAlertRecord[];
  counts: {
    totalOpen: number;
    activeOnBroker: number;
    modified: number;
    missingAlert: number;
    emergencyExited: number;
    paperLocal: number;
  };
  generatedAtIso: string;
}> {
  const merged = new Map<string, ActiveTradeSlRecord>();
  for (const [id, rec] of activeTradesMirror) {
    merged.set(id, rec);
  }

  const alertsMap = new Map<string, BrokerSlAlertRecord>();
  for (const a of recentAlertsMirror) {
    alertsMap.set(a.alertId, a);
  }

  const db = safeGetDb();
  if (db) {
    try {
      const snap = await db
        .collection(ACTIVE_TRADES_COLLECTION)
        .orderBy('updatedAtIso', 'desc')
        .limit(100)
        .get();
      for (const doc of snap.docs) {
        const d = doc.data() as ActiveTradeSlRecord;
        if (d && d.tradeId) {
          merged.set(d.tradeId, d);
        }
      }
    } catch {
      // fall back to in-memory mirror
    }
    try {
      const alertSnap = await db
        .collection(BROKER_SL_ALERTS_COLLECTION)
        .orderBy('createdAtIso', 'desc')
        .limit(50)
        .get();
      for (const doc of alertSnap.docs) {
        const a = doc.data() as BrokerSlAlertRecord;
        if (a && a.alertId) {
          alertsMap.set(a.alertId, a);
        }
      }
    } catch {
      // fall back to in-memory mirror
    }
  }

  const toView = (r: ActiveTradeSlRecord): ActiveTradeSlStatusView => ({
    tradeId: r.tradeId,
    engine: r.engine || 'UNKNOWN',
    tradingsymbol: r.tradingsymbol || '',
    exchange: r.exchange || 'NFO',
    clientCode: r.clientCode || null,
    subscriberEmail: r.subscriberEmail || '',
    side: r.side || 'BUY',
    quantity: Number(r.quantity || 0),
    lots: Number(r.lots || 0),
    executionMode: r.executionMode || 'PAPER_TRADING',
    entryPrice: Number(r.entryPrice || 0),
    currentSL: Number(r.activeSL || 0),
    slOrderId: r.slOrderId || null,
    brokerSLStatus: r.brokerSLStatus || 'PAPER_LOCAL',
    exitInProgress: Boolean(r.exitInProgress),
    lastSlError: r.lastSlError || null,
    status: r.status || 'OPEN',
    updatedAtIso: r.updatedAtIso || new Date().toISOString(),
  });

  const all = Array.from(merged.values()).sort((a, b) =>
    String(b.updatedAtIso || '').localeCompare(String(a.updatedAtIso || ''))
  );

  const activeTrades = all.filter((r) => r.status === 'OPEN').map(toView);
  const recentClosedAlerts = all
    .filter((r) => r.status === 'EMERGENCY_EXITED' || r.brokerSLStatus === 'MISSING_ALERT')
    .slice(0, 20)
    .map(toView);

  const alerts = Array.from(alertsMap.values())
    .sort((a, b) => String(b.createdAtIso || '').localeCompare(String(a.createdAtIso || '')))
    .slice(0, 50);

  return {
    activeTrades,
    recentClosedAlerts,
    alerts,
    counts: {
      totalOpen: activeTrades.length,
      activeOnBroker: activeTrades.filter((t) => t.brokerSLStatus === 'ACTIVE_ON_BROKER').length,
      modified: activeTrades.filter((t) => t.brokerSLStatus === 'MODIFIED').length,
      missingAlert: all.filter((t) => t.brokerSLStatus === 'MISSING_ALERT').length,
      emergencyExited: all.filter((t) => t.brokerSLStatus === 'EMERGENCY_EXITED').length,
      paperLocal: activeTrades.filter((t) => t.brokerSLStatus === 'PAPER_LOCAL').length,
    },
    generatedAtIso: new Date().toISOString(),
  };
}

/** Test-only helper to clear in-memory mirrors between unit assertions */
export function _resetBrokerSlGuardMemoryForTest(): void {
  activeTradesMirror.clear();
  recentAlertsMirror.length = 0;
  inProcessExitLocks.clear();
  inProcessTrailLocks.clear();
}
