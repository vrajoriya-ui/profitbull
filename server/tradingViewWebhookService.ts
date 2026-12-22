import crypto from 'crypto';
import { FieldValue } from 'firebase-admin/firestore';
import { APP_CONFIG_COLLECTION, getAdminFirestore } from './firebaseAdminFirestore';
import { sensexOptionsEngine, type SensexActorContext } from './sensexOptionsEngine';
import {
  isTradingViewJayGaneshRuleEnabled,
  setTradingViewJayGaneshRuleEnabled,
} from './strategyModuleGate';

export const TRADINGVIEW_CHART_URL =
  'https://in.tradingview.com/chart/WbRppSW0/?symbol=BSE%3ASENSEX#order';
export const TRADINGVIEW_CONFIG_DOC_ID = 'tradingview_webhook';
export const WEBHOOK_LOGS_COLLECTION = 'webhook_logs';

export type MappedWebhookDirection = 'CE' | 'PE';
export type WebhookExecutionStatus =
  | 'LOG_ONLY'
  | 'EXECUTED'
  | 'PAPER_FILLED'
  | 'BLOCKED_DUPLICATE_CANDLE'
  | 'BLOCKED_POSITION_OPEN'
  | 'BLOCKED_RISK'
  | 'IGNORED_UNMAPPED'
  | 'ERROR';

export interface TradingViewWebhookLogRecord {
  id: string;
  timestamp: string;
  createdAtMs: number;
  rawMessage: string;
  action: string;
  mappedAction: MappedWebhookDirection | null;
  symbol: string;
  exchange: string;
  strategy: string;
  executionStatus: WebhookExecutionStatus;
  rejectionReason: string | null;
  tradingsymbol: string | null;
  orderId: string | null;
  liveExecutionEnabled: boolean;
  candleBucket: string;
}

export interface TradingViewWebhookConfigState {
  liveExecutionEnabled: boolean;
  updatedBy: string;
  updatedAt: string | null;
  firestoreSynced: boolean;
}

export interface TradingViewWebhookPayload {
  secret?: unknown;
  symbol?: unknown;
  exchange?: unknown;
  action?: unknown;
  strategy?: unknown;
  message?: unknown;
}

// In-memory duplicate candle guard + fallback cache (never logs or stores webhook secret)
const recentCandleSignals = new Map<string, number>();
const inMemoryLogs: TradingViewWebhookLogRecord[] = [];
let cachedConfig: TradingViewWebhookConfigState = {
  liveExecutionEnabled: false, // Default OFF (Log-Only Mode) for safe testing
  updatedBy: 'system',
  updatedAt: null,
  firestoreSynced: false,
};

function getISTCandleBucket5m(date = new Date()): string {
  const istMs = date.getTime() + 5.5 * 60 * 60 * 1000;
  const ist = new Date(istMs);
  const yyyy = ist.getUTCFullYear();
  const mm = String(ist.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(ist.getUTCDate()).padStart(2, '0');
  const hh = String(ist.getUTCHours()).padStart(2, '0');
  const minFloored = String(Math.floor(ist.getUTCMinutes() / 5) * 5).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}|${hh}:${minFloored}`;
}

export function verifyTradingViewSecret(providedSecretRaw: unknown): {
  ok: boolean;
  statusCode: number;
  errorCode?: string;
  error?: string;
} {
  const configuredSecret = String(process.env.TV_WEBHOOK_SECRET || '').trim();
  if (!configuredSecret) {
    return {
      ok: false,
      statusCode: 503,
      errorCode: 'TV_WEBHOOK_SECRET_UNCONFIGURED',
      error:
        'TV_WEBHOOK_SECRET is not configured on the server. Set TV_WEBHOOK_SECRET in your environment secrets to enable webhook verification.',
    };
  }

  const providedSecret = String(providedSecretRaw ?? '').trim();
  if (!providedSecret) {
    return {
      ok: false,
      statusCode: 401,
      errorCode: 'UNAUTHORIZED_WEBHOOK',
      error: 'Unauthorized: Missing webhook secret.',
    };
  }

  const expectedBuf = Buffer.from(configuredSecret, 'utf8');
  const providedBuf = Buffer.from(providedSecret, 'utf8');
  if (
    expectedBuf.length !== providedBuf.length ||
    !crypto.timingSafeEqual(expectedBuf, providedBuf)
  ) {
    return {
      ok: false,
      statusCode: 401,
      errorCode: 'UNAUTHORIZED_WEBHOOK',
      error: 'Unauthorized: Invalid webhook secret.',
    };
  }

  return { ok: true, statusCode: 200 };
}

export function mapTradingViewSignalDirection(
  actionRaw: string,
  messageRaw: string
): MappedWebhookDirection | null {
  const action = actionRaw.trim().toUpperCase();
  const message = messageRaw.trim();
  const lowerMsg = message.toLowerCase();

  if (
    action === 'BUY_CE' ||
    message.includes('खरीद लो') ||
    lowerMsg.includes('buy alert')
  ) {
    return 'CE';
  }
  if (
    action === 'BUY_PE' ||
    message.includes('बेच दो') ||
    lowerMsg.includes('sell alert')
  ) {
    return 'PE';
  }
  return null;
}

function sanitizeText(raw: unknown, maxLen: number): string {
  return String(raw ?? '')
    .replace(/[\r\n\x00-\x1f\x7f]/g, ' ')
    .trim()
    .slice(0, maxLen);
}

export async function getTradingViewWebhookConfig(): Promise<TradingViewWebhookConfigState> {
  try {
    const db = getAdminFirestore();
    const globalSnap = await db
      .collection(APP_CONFIG_COLLECTION)
      .doc('global_admin_settings')
      .get();
    if (globalSnap.exists) {
      const data = globalSnap.data() || {};
      const tvField = data?.rule_sets?.new_rules_items?.tradingview_jay_ganesh_v3;
      if (typeof tvField === 'boolean') {
        cachedConfig = {
          liveExecutionEnabled: tvField,
          updatedBy: typeof data.updatedByUid === 'string' ? data.updatedByUid : cachedConfig.updatedBy,
          updatedAt:
            typeof data.updatedAt === 'string'
              ? data.updatedAt
              : typeof data.updatedAt?.toDate === 'function'
              ? data.updatedAt.toDate().toISOString()
              : cachedConfig.updatedAt,
          firestoreSynced: true,
        };
        setTradingViewJayGaneshRuleEnabled(tvField);
        return cachedConfig;
      }
    }
    const snap = await db
      .collection(APP_CONFIG_COLLECTION)
      .doc(TRADINGVIEW_CONFIG_DOC_ID)
      .get();
    if (snap.exists) {
      const data = snap.data() || {};
      cachedConfig = {
        liveExecutionEnabled: Boolean(data.liveExecutionEnabled === true),
        updatedBy: typeof data.updatedBy === 'string' ? data.updatedBy : 'system',
        updatedAt:
          typeof data.updatedAt === 'string'
            ? data.updatedAt
            : typeof data.updatedAt?.toDate === 'function'
            ? data.updatedAt.toDate().toISOString()
            : null,
        firestoreSynced: true,
      };
      setTradingViewJayGaneshRuleEnabled(cachedConfig.liveExecutionEnabled);
      return cachedConfig;
    }
    const gateVal = isTradingViewJayGaneshRuleEnabled();
    cachedConfig = {
      ...cachedConfig,
      liveExecutionEnabled: gateVal,
      firestoreSynced: true,
    };
    return cachedConfig;
  } catch {
    const gateVal = isTradingViewJayGaneshRuleEnabled();
    return {
      ...cachedConfig,
      liveExecutionEnabled: gateVal,
      firestoreSynced: false,
    };
  }
}

export function syncTradingViewRuleToggleFromGlobalConfig(
  enabled: boolean,
  adminEmail = 'system'
): void {
  const cleanEnabled = Boolean(enabled);
  setTradingViewJayGaneshRuleEnabled(cleanEnabled);
  cachedConfig = {
    ...cachedConfig,
    liveExecutionEnabled: cleanEnabled,
    updatedBy: adminEmail,
    updatedAt: new Date().toISOString(),
  };
}

export async function setTradingViewLiveExecution(
  enabled: boolean,
  adminEmail: string
): Promise<TradingViewWebhookConfigState> {
  const nowIso = new Date().toISOString();
  const cleanEnabled = Boolean(enabled);
  let firestoreSynced = false;

  try {
    const db = getAdminFirestore();
    await db
      .collection(APP_CONFIG_COLLECTION)
      .doc(TRADINGVIEW_CONFIG_DOC_ID)
      .set(
        {
          liveExecutionEnabled: cleanEnabled,
          updatedBy: adminEmail,
          updatedAt: FieldValue.serverTimestamp(),
        },
        { merge: true }
      );
    firestoreSynced = true;
  } catch (err: any) {
    console.error(
      `[TV_WEBHOOK][CONFIG_WRITE_ERROR] Failed to persist toggle to Firestore: ${err?.message || err}`
    );
  }

  setTradingViewJayGaneshRuleEnabled(cleanEnabled);
  cachedConfig = {
    liveExecutionEnabled: cleanEnabled,
    updatedBy: adminEmail,
    updatedAt: nowIso,
    firestoreSynced,
  };
  return cachedConfig;
}

async function persistWebhookLog(
  entry: Omit<TradingViewWebhookLogRecord, 'id'>
): Promise<TradingViewWebhookLogRecord> {
  const fallbackId = `tv_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
  let id = fallbackId;

  try {
    const db = getAdminFirestore();
    const docRef = db.collection(WEBHOOK_LOGS_COLLECTION).doc(fallbackId);
    await docRef.set({
      ...entry,
      createdAt: FieldValue.serverTimestamp(),
    });
    id = docRef.id;
  } catch (err: any) {
    console.error(
      `[TV_WEBHOOK][LOG_WRITE_ERROR] Unable to persist webhook_logs doc: ${err?.message || err}`
    );
  }

  const record: TradingViewWebhookLogRecord = { id, ...entry };
  inMemoryLogs.unshift(record);
  if (inMemoryLogs.length > 50) inMemoryLogs.length = 50;
  return record;
}

export async function getRecentWebhookLogs(limit = 5): Promise<TradingViewWebhookLogRecord[]> {
  const safeLimit = Math.max(1, Math.min(25, Math.floor(limit)));
  try {
    const db = getAdminFirestore();
    const snap = await db
      .collection(WEBHOOK_LOGS_COLLECTION)
      .orderBy('createdAtMs', 'desc')
      .limit(safeLimit)
      .get();
    if (!snap.empty) {
      return snap.docs.map((doc) => {
        const d = doc.data() || {};
        return {
          id: doc.id,
          timestamp: String(d.timestamp || ''),
          createdAtMs: Number(d.createdAtMs || 0),
          rawMessage: String(d.rawMessage || ''),
          action: String(d.action || ''),
          mappedAction:
            d.mappedAction === 'CE' || d.mappedAction === 'PE' ? d.mappedAction : null,
          symbol: String(d.symbol || 'SENSEX'),
          exchange: String(d.exchange || 'BFO'),
          strategy: String(d.strategy || 'Jay-Ganesh V3'),
          executionStatus: (d.executionStatus || 'LOG_ONLY') as WebhookExecutionStatus,
          rejectionReason: d.rejectionReason ? String(d.rejectionReason) : null,
          tradingsymbol: d.tradingsymbol ? String(d.tradingsymbol) : null,
          orderId: d.orderId ? String(d.orderId) : null,
          liveExecutionEnabled: Boolean(d.liveExecutionEnabled),
          candleBucket: String(d.candleBucket || ''),
        };
      });
    }
  } catch (err: any) {
    console.error(
      `[TV_WEBHOOK][LOG_READ_ERROR] Unable to fetch webhook_logs from Firestore: ${err?.message || err}`
    );
  }
  return inMemoryLogs.slice(0, safeLimit);
}

function getDefaultAdminSensexActor(): SensexActorContext {
  const adminEmail = String(process.env.ADMIN_EMAIL || 'vrajoriya@gmail.com')
    .trim()
    .toLowerCase();
  return {
    subscriberId: 'admin',
    email: adminEmail,
    fullName: 'Administrator',
    role: 'ADMIN',
  };
}

export async function processTradingViewWebhookAlert(
  payload: TradingViewWebhookPayload
): Promise<{
  httpStatus: number;
  response: {
    success: boolean;
    mappedAction: MappedWebhookDirection | null;
    executionStatus: WebhookExecutionStatus;
    rejectionReason: string | null;
    log: TradingViewWebhookLogRecord;
  };
}> {
  const now = new Date();
  const createdAtMs = now.getTime();
  const timestamp = now.toISOString();
  const candleBucket = getISTCandleBucket5m(now);

  // Never include secret in stored message/logs
  const rawMessage = sanitizeText(payload?.message, 280);
  const action = sanitizeText(payload?.action, 40).toUpperCase();
  const symbol = sanitizeText(payload?.symbol || 'SENSEX', 32).toUpperCase() || 'SENSEX';
  const exchange = sanitizeText(payload?.exchange || 'BFO', 16).toUpperCase() || 'BFO';
  const strategy = sanitizeText(payload?.strategy || 'Jay-Ganesh V3', 64) || 'Jay-Ganesh V3';

  const config = await getTradingViewWebhookConfig();
  const mappedAction = mapTradingViewSignalDirection(action, rawMessage);

  // 1. Unmapped signal check
  if (!mappedAction) {
    const log = await persistWebhookLog({
      timestamp,
      createdAtMs,
      rawMessage,
      action,
      mappedAction: null,
      symbol,
      exchange,
      strategy,
      executionStatus: 'IGNORED_UNMAPPED',
      rejectionReason: 'Alert did not match BUY_CE / "खरीद लो" / "Buy Alert" or BUY_PE / "बेच दो" / "Sell Alert".',
      tradingsymbol: null,
      orderId: null,
      liveExecutionEnabled: config.liveExecutionEnabled,
      candleBucket,
    });
    return {
      httpStatus: 202,
      response: {
        success: true,
        mappedAction: null,
        executionStatus: log.executionStatus,
        rejectionReason: log.rejectionReason,
        log,
      },
    };
  }

  // 2. Enforce BSE:SENSEX / BFO scope
  if (symbol !== 'SENSEX' || (exchange !== 'BFO' && exchange !== 'BSE')) {
    const reason = `Unsupported webhook target (${exchange}:${symbol}). This rule routes BSE:SENSEX options on BFO only.`;
    const log = await persistWebhookLog({
      timestamp,
      createdAtMs,
      rawMessage,
      action,
      mappedAction,
      symbol,
      exchange,
      strategy,
      executionStatus: 'BLOCKED_RISK',
      rejectionReason: reason,
      tradingsymbol: null,
      orderId: null,
      liveExecutionEnabled: config.liveExecutionEnabled,
      candleBucket,
    });
    return {
      httpStatus: 200,
      response: {
        success: false,
        mappedAction,
        executionStatus: log.executionStatus,
        rejectionReason: reason,
        log,
      },
    };
  }

  // 3. Duplicate-Signal Guard (same 5-minute IST candle OR identical directional position open)
  const adminActor = getDefaultAdminSensexActor();
  const candleKey = `${symbol}|${mappedAction}|${candleBucket}`;
  if (recentCandleSignals.has(candleKey)) {
    const reason = `Duplicate ${mappedAction} signal ignored within the same 5-minute candle (${candleBucket} IST).`;
    const log = await persistWebhookLog({
      timestamp,
      createdAtMs,
      rawMessage,
      action,
      mappedAction,
      symbol,
      exchange: 'BFO',
      strategy,
      executionStatus: 'BLOCKED_DUPLICATE_CANDLE',
      rejectionReason: reason,
      tradingsymbol: null,
      orderId: null,
      liveExecutionEnabled: config.liveExecutionEnabled,
      candleBucket,
    });
    return {
      httpStatus: 200,
      response: {
        success: true,
        mappedAction,
        executionStatus: log.executionStatus,
        rejectionReason: reason,
        log,
      },
    };
  }

  if (sensexOptionsEngine.hasOpenDirectionalPosition(mappedAction, adminActor.subscriberId)) {
    const reason = `Open ${mappedAction} SENSEX position already active. Duplicate directional entry blocked.`;
    const log = await persistWebhookLog({
      timestamp,
      createdAtMs,
      rawMessage,
      action,
      mappedAction,
      symbol,
      exchange: 'BFO',
      strategy,
      executionStatus: 'BLOCKED_POSITION_OPEN',
      rejectionReason: reason,
      tradingsymbol: null,
      orderId: null,
      liveExecutionEnabled: config.liveExecutionEnabled,
      candleBucket,
    });
    return {
      httpStatus: 200,
      response: {
        success: true,
        mappedAction,
        executionStatus: log.executionStatus,
        rejectionReason: reason,
        log,
      },
    };
  }

  // Record candle bucket guard before executing to prevent concurrent races
  recentCandleSignals.set(candleKey, createdAtMs);
  // Prune old buckets (> 30 min)
  if (recentCandleSignals.size > 100) {
    const cutoff = createdAtMs - 30 * 60 * 1000;
    for (const [k, ts] of recentCandleSignals.entries()) {
      if (ts < cutoff) recentCandleSignals.delete(k);
    }
  }

  // 4. Independent Rule Toggle / Safe Log-Only Mode (default OFF)
  const webhookRuleActive =
    Boolean(config.liveExecutionEnabled) || isTradingViewJayGaneshRuleEnabled();
  if (!webhookRuleActive) {
    const candidate = await sensexOptionsEngine
      .getBestWebhookCandidate(mappedAction)
      .catch(() => null);
    const log = await persistWebhookLog({
      timestamp,
      createdAtMs,
      rawMessage,
      action,
      mappedAction,
      symbol,
      exchange: 'BFO',
      strategy,
      executionStatus: 'LOG_ONLY',
      rejectionReason:
        'Live Webhook Execution is OFF (Log-Only Mode). Enable the toggle in Settings Console to execute orders.',
      tradingsymbol: candidate?.tradingsymbol || null,
      orderId: null,
      liveExecutionEnabled: false,
      candleBucket,
    });
    return {
      httpStatus: 200,
      response: {
        success: true,
        mappedAction,
        executionStatus: log.executionStatus,
        rejectionReason: log.rejectionReason,
        log,
      },
    };
  }

  // 5. Route through existing Profitbull SENSEX BFO Angel One SmartAPI pipeline
  //    (inherits strike/delta selection, lot-size cap, static IP routing, daily loss breaker,
  //     fail-closed safeguards, and active trailing stop-loss untouched)
  try {
    const candidate = await sensexOptionsEngine.getBestWebhookCandidate(mappedAction);
    if (!candidate) {
      const reason = `No qualified BFO SENSEX ${mappedAction} option contract is currently available from the live chain.`;
      const log = await persistWebhookLog({
        timestamp,
        createdAtMs,
        rawMessage,
        action,
        mappedAction,
        symbol,
        exchange: 'BFO',
        strategy,
        executionStatus: 'BLOCKED_RISK',
        rejectionReason: reason,
        tradingsymbol: null,
        orderId: null,
        liveExecutionEnabled: true,
        candleBucket,
      });
      return {
        httpStatus: 200,
        response: {
          success: false,
          mappedAction,
          executionStatus: log.executionStatus,
          rejectionReason: reason,
          log,
        },
      };
    }

    const trade = await sensexOptionsEngine.executeSignal(adminActor, {
      signalId: candidate.signalId,
      tradingsymbol: candidate.tradingsymbol,
      source: 'TRADINGVIEW_WEBHOOK',
    });

    const isPaper = trade.orderStatus === 'PAPER_FILLED';
    const isRejected = trade.status === 'REJECTED';
    const status: WebhookExecutionStatus = isRejected
      ? 'BLOCKED_RISK'
      : isPaper
      ? 'PAPER_FILLED'
      : 'EXECUTED';

    const log = await persistWebhookLog({
      timestamp,
      createdAtMs,
      rawMessage,
      action,
      mappedAction,
      symbol,
      exchange: 'BFO',
      strategy,
      executionStatus: status,
      rejectionReason: isRejected ? trade.notes || 'Broker rejected order.' : null,
      tradingsymbol: trade.tradingsymbol,
      orderId: trade.brokerOrderId || trade.id || null,
      liveExecutionEnabled: true,
      candleBucket,
    });

    return {
      httpStatus: 200,
      response: {
        success: !isRejected,
        mappedAction,
        executionStatus: status,
        rejectionReason: log.rejectionReason,
        log,
      },
    };
  } catch (err: any) {
    const reason = sanitizeText(err?.message || 'Blocked by risk or broker safeguard.', 320);
    const log = await persistWebhookLog({
      timestamp,
      createdAtMs,
      rawMessage,
      action,
      mappedAction,
      symbol,
      exchange: 'BFO',
      strategy,
      executionStatus: 'BLOCKED_RISK',
      rejectionReason: reason,
      tradingsymbol: null,
      orderId: null,
      liveExecutionEnabled: true,
      candleBucket,
    });
    return {
      httpStatus: 200,
      response: {
        success: false,
        mappedAction,
        executionStatus: 'BLOCKED_RISK',
        rejectionReason: reason,
        log,
      },
    };
  }
}
