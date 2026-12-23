import crypto from 'crypto';
import { FieldValue } from 'firebase-admin/firestore';
import { getDb } from './db';
import { APP_CONFIG_COLLECTION, getAdminFirestore } from './firebaseAdminFirestore';
import { sensexOptionsEngine, type SensexActorContext } from './sensexOptionsEngine';
import { foTradingEngine } from './foTradingEngine';
import { angelBrokerService, type AngelBrokerSessionContext } from './angelBrokerService';
import { adminTradingStrategyStore } from './adminTradingStrategyStore';
import {
  isTradingViewJayGaneshRuleEnabled,
  setTradingViewJayGaneshRuleEnabled,
} from './strategyModuleGate';
import { calculateATMStrike, getOptionLotSize } from '../src/utils/optionUtils';

export const TRADINGVIEW_CHART_URL =
  'https://in.tradingview.com/chart/WbRppSW0/?symbol=BSE%3ASENSEX#order';
export const TRADINGVIEW_CONFIG_DOC_ID = 'tradingview_webhook';
export const WEBHOOK_LOGS_COLLECTION = 'webhook_logs';

export type MappedWebhookDirection = 'CE' | 'PE';
export type WebhookExecutionStatus =
  | 'RECEIVED'
  | 'REJECTED_SECRET'
  | 'SKIPPED_RULE'
  | 'ORDER_PLACED'
  | 'ORDER_FAILED'
  | 'TEST_OK'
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
  timestamp: string; // Human-readable IST timestamp: YYYY-MM-DD HH:mm:ss IST
  timestampIso: string; // ISO-8601 UTC string
  createdAtMs: number;
  rawBody: string; // Redacted raw payload string (secret always masked)
  signal: string; // e.g. "BUY_CE · SENSEX (BFO)" or "BUY_PE · NATURALGAS (MCX)"
  rawMessage: string;
  message: string;
  action: string;
  mappedAction: MappedWebhookDirection | null;
  symbol: string;
  exchange: string;
  strategy: string;
  status: WebhookExecutionStatus;
  executionStatus: WebhookExecutionStatus; // Back-compat alias for status
  errorReason: string | null;
  rejectionReason: string | null; // Back-compat alias for errorReason
  tradingsymbol: string | null;
  orderId: string | null;
  lots: number | null;
  executionMode: 'LIVE' | 'PAPER' | 'DRY_RUN' | null;
  isTest: boolean;
  contentType: string;
  liveExecutionEnabled: boolean;
  candleBucket: string;
  firestoreWritten?: boolean;
  firestoreError?: string | null;
}

export interface TradingViewWebhookConfigState {
  liveExecutionEnabled: boolean;
  updatedBy: string;
  updatedAt: string | null;
  firestoreSynced: boolean;
  lastFirestoreError?: string | null;
}

export interface TradingViewWebhookPayload {
  secret?: unknown;
  symbol?: unknown;
  exchange?: unknown;
  action?: unknown;
  strategy?: unknown;
  message?: unknown;
  test?: unknown;
}

export interface ParsedWebhookRequest {
  rawBody: string;
  redactedRawBody: string;
  payload: TradingViewWebhookPayload;
  parseMode: 'json' | 'lenient_json' | 'plain_text' | 'empty';
  parseWarning: string | null;
}

// In-memory duplicate candle guard + recent log cache (never stores secret plaintext)
const recentCandleSignals = new Map<string, number>();
const inMemoryLogs: TradingViewWebhookLogRecord[] = [];
let sqliteTableReady = false;
let lastFirestoreWriteError: string | null = null;
let cachedConfig: TradingViewWebhookConfigState = {
  liveExecutionEnabled: false, // Default OFF (Log-Only Mode) for safe testing
  updatedBy: 'system',
  updatedAt: null,
  firestoreSynced: false,
  lastFirestoreError: null,
};

function ensureWebhookLogsTable(): void {
  if (sqliteTableReady) return;
  try {
    const db = getDb();
    db.exec(`
      CREATE TABLE IF NOT EXISTS TradingView_Webhook_Logs (
        id TEXT PRIMARY KEY,
        created_at_ms INTEGER NOT NULL,
        timestamp_ist TEXT NOT NULL,
        timestamp_iso TEXT NOT NULL,
        raw_body TEXT NOT NULL,
        signal TEXT NOT NULL,
        message TEXT NOT NULL,
        action TEXT NOT NULL,
        mapped_action TEXT,
        symbol TEXT NOT NULL,
        exchange TEXT NOT NULL,
        strategy TEXT NOT NULL,
        status TEXT NOT NULL,
        error_reason TEXT,
        tradingsymbol TEXT,
        order_id TEXT,
        lots INTEGER,
        execution_mode TEXT,
        is_test INTEGER NOT NULL DEFAULT 0,
        content_type TEXT NOT NULL DEFAULT '',
        live_execution_enabled INTEGER NOT NULL DEFAULT 0,
        candle_bucket TEXT NOT NULL DEFAULT '',
        firestore_written INTEGER NOT NULL DEFAULT 0,
        firestore_error TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_tv_webhook_logs_created
        ON TradingView_Webhook_Logs (created_at_ms DESC);
    `);
    sqliteTableReady = true;
  } catch (err: any) {
    console.error(`[TV_WEBHOOK][SQLITE_INIT_ERROR] ${err?.message || err}`);
  }
}

export function formatISTTimestamp(date = new Date()): string {
  const istMs = date.getTime() + 5.5 * 60 * 60 * 1000;
  const ist = new Date(istMs);
  const yyyy = ist.getUTCFullYear();
  const mm = String(ist.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(ist.getUTCDate()).padStart(2, '0');
  const hh = String(ist.getUTCHours()).padStart(2, '0');
  const min = String(ist.getUTCMinutes()).padStart(2, '0');
  const sec = String(ist.getUTCSeconds()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd} ${hh}:${min}:${sec} IST`;
}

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

function sanitizeText(raw: unknown, maxLen: number): string {
  return String(raw ?? '')
    .replace(/[\r\n\x00-\x1f\x7f]+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

/**
 * Redacts webhook secrets from raw payloads before storing in Firestore/SQLite logs.
 */
export function redactSecretFromRawBody(rawText: string, maxLen = 1200): string {
  const cleaned = String(rawText || '')
    .replace(/\uFEFF/g, '')
    .replace(/"secret"\s*:\s*"[^"]*"/gi, '"secret":"[REDACTED]"')
    .replace(/'secret'\s*:\s*'[^']*'/gi, "'secret':'[REDACTED]'")
    .replace(/\bsecret\s*[:=]\s*[^\s,&}\]]+/gi, 'secret=[REDACTED]')
    .trim();
  return cleaned.slice(0, maxLen);
}

/**
 * Safely parses incoming TradingView webhook payloads whether sent as
 * `application/json`, `text/plain`, containing BOM, smart quotes, minor
 * whitespace, unescaped newlines, trailing commas, or Unicode (Hindi/English).
 */
export function parseTradingViewWebhookRawBody(rawInput: unknown): ParsedWebhookRequest {
  if (rawInput && typeof rawInput === 'object' && !Buffer.isBuffer(rawInput)) {
    const obj = rawInput as Record<string, unknown>;
    const serialized = (() => {
      try {
        return JSON.stringify(obj);
      } catch {
        return String(rawInput);
      }
    })();
    return {
      rawBody: serialized,
      redactedRawBody: redactSecretFromRawBody(serialized),
      payload: obj as TradingViewWebhookPayload,
      parseMode: 'json',
      parseWarning: null,
    };
  }

  const rawText = Buffer.isBuffer(rawInput)
    ? rawInput.toString('utf8')
    : typeof rawInput === 'string'
    ? rawInput
    : '';

  const trimmed = rawText.replace(/^\uFEFF/, '').trim();
  const redactedRawBody = redactSecretFromRawBody(trimmed);

  if (!trimmed) {
    return {
      rawBody: '',
      redactedRawBody: '',
      payload: {},
      parseMode: 'empty',
      parseWarning: 'Empty HTTP POST body received.',
    };
  }

  // 1. Standard strict JSON parse
  try {
    const parsed = JSON.parse(trimmed);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return {
        rawBody: trimmed,
        redactedRawBody,
        payload: parsed as TradingViewWebhookPayload,
        parseMode: 'json',
        parseWarning: null,
      };
    }
  } catch {
    // Proceed to lenient JSON repair
  }

  // 2. Lenient JSON parse (handles smart quotes, accidental newlines, trailing commas, or extra text around {...})
  const firstBrace = trimmed.indexOf('{');
  const lastBrace = trimmed.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    const candidate = trimmed
      .slice(firstBrace, lastBrace + 1)
      .replace(/[\u201C\u201D]/g, '"')
      .replace(/[\u2018\u2019]/g, "'")
      .replace(/\r?\n/g, ' ')
      .replace(/,\s*([}\]])/g, '$1');
    try {
      const parsed = JSON.parse(candidate);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return {
          rawBody: trimmed,
          redactedRawBody,
          payload: parsed as TradingViewWebhookPayload,
          parseMode: 'lenient_json',
          parseWarning: 'Parsed after normalizing whitespace/quotes in TradingView payload.',
        };
      }
    } catch {
      // Fall through to key/value + plain text extraction
    }
  }

  // 3. Plain-text fallback extraction (supports text/plain alerts with Unicode text)
  const extracted: TradingViewWebhookPayload = {
    message: trimmed.slice(0, 500),
  };

  const kvSecret = trimmed.match(/\bsecret\s*[:=]\s*["']?([^"'\s,}]+)["']?/i);
  if (kvSecret?.[1]) extracted.secret = kvSecret[1].trim();

  const kvSymbol = trimmed.match(/\bsymbol\s*[:=]\s*["']?([A-Za-z0-9:._!\-]+)["']?/i);
  if (kvSymbol?.[1]) extracted.symbol = kvSymbol[1].trim();

  const kvExchange = trimmed.match(/\bexchange\s*[:=]\s*["']?([A-Za-z0-9_\-]+)["']?/i);
  if (kvExchange?.[1]) extracted.exchange = kvExchange[1].trim();

  const kvAction = trimmed.match(/\baction\s*[:=]\s*["']?(BUY_CE|BUY_PE|SELL_CE|SELL_PE|BUY|SELL)["']?/i);
  if (kvAction?.[1]) extracted.action = kvAction[1].trim().toUpperCase();

  const kvTest = trimmed.match(/\btest\s*[:=]\s*(true|1)/i);
  if (kvTest) extracted.test = true;

  if (!extracted.action) {
    if (/\bBUY_CE\b/i.test(trimmed)) extracted.action = 'BUY_CE';
    else if (/\bBUY_PE\b/i.test(trimmed)) extracted.action = 'BUY_PE';
  }
  if (!extracted.symbol) {
    if (/NATURALGAS1!|NATURALGAS|NATGASMINI/i.test(trimmed)) {
      extracted.symbol = /NATGASMINI/i.test(trimmed) ? 'NATGASMINI' : 'NATURALGAS1!';
      extracted.exchange = extracted.exchange || 'MCX';
    } else if (/SENSEX/i.test(trimmed)) {
      extracted.symbol = 'SENSEX';
      extracted.exchange = extracted.exchange || 'BFO';
    }
  }

  return {
    rawBody: trimmed,
    redactedRawBody,
    payload: extracted,
    parseMode: 'plain_text',
    parseWarning: 'Payload was not strict JSON; parsed as text/plain fallback.',
  };
}

/**
 * Resolves TV_WEBHOOK_SECRET from environment variables first, with an optional
 * trimmed fallback from Firestore `app_config/tradingview_webhook` if configured there.
 */
export async function resolveConfiguredTradingViewSecret(): Promise<string> {
  const envSecret = String(process.env.TV_WEBHOOK_SECRET || '').trim();
  if (envSecret) return envSecret;

  try {
    const db = getAdminFirestore();
    const snap = await db
      .collection(APP_CONFIG_COLLECTION)
      .doc(TRADINGVIEW_CONFIG_DOC_ID)
      .get();
    if (snap.exists) {
      const data = snap.data() || {};
      const fsSecret = String(data.webhookSecret || data.tvWebhookSecret || '').trim();
      if (fsSecret) return fsSecret;
    }
  } catch {
    // Non-fatal fallback
  }

  return '';
}

export async function verifyTradingViewSecret(providedSecretRaw: unknown): Promise<{
  ok: boolean;
  statusCode: number;
  errorCode?: string;
  error?: string;
}> {
  const configuredSecret = await resolveConfiguredTradingViewSecret();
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
      error: 'Unauthorized: Missing webhook secret in JSON payload or x-webhook-secret header.',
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
      error: 'Unauthorized: Incoming webhook secret does not match TV_WEBHOOK_SECRET.',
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
    action === 'CE' ||
    action === 'BUY_CALL' ||
    message.includes('खरीद लो') ||
    lowerMsg.includes('buy alert') ||
    lowerMsg.includes('buy_ce')
  ) {
    return 'CE';
  }
  if (
    action === 'BUY_PE' ||
    action === 'PE' ||
    action === 'BUY_PUT' ||
    message.includes('बेच दो') ||
    lowerMsg.includes('sell alert') ||
    lowerMsg.includes('buy_pe')
  ) {
    return 'PE';
  }
  return null;
}

export interface NormalizedWebhookTarget {
  supported: boolean;
  route: 'SENSEX_BFO' | 'MCX_FO' | 'UNSUPPORTED';
  rawSymbol: string;
  symbol: string;
  exchange: string;
  reason?: string;
}

export function normalizeWebhookInstrument(
  symbolRaw: string,
  exchangeRaw: string
): NormalizedWebhookTarget {
  const cleanedSym = sanitizeText(symbolRaw, 48).toUpperCase();
  const cleanedExch = sanitizeText(exchangeRaw, 24).toUpperCase();

  // Handle "BSE:SENSEX" or "MCX:NATURALGAS1!" combined TradingView ticker format
  let exchPart = cleanedExch;
  let symPart = cleanedSym;
  if (cleanedSym.includes(':')) {
    const [prefix, rest] = cleanedSym.split(':', 2);
    if (!exchPart || exchPart === 'AUTO') exchPart = prefix.trim();
    symPart = (rest || '').trim();
  }

  const strippedContinuous = symPart.replace(/1!$|2!$/, '').trim();

  // 1. BSE SENSEX (BFO options)
  if (
    strippedContinuous === 'SENSEX' ||
    strippedContinuous === 'BSESENSEX' ||
    strippedContinuous === 'BSE_SENSEX' ||
    strippedContinuous === 'SENSEX50'
  ) {
    if (exchPart && exchPart !== 'BFO' && exchPart !== 'BSE' && exchPart !== 'AUTO') {
      return {
        supported: false,
        route: 'UNSUPPORTED',
        rawSymbol: cleanedSym || 'SENSEX',
        symbol: 'SENSEX',
        exchange: exchPart,
        reason: `Unsupported exchange "${exchPart}" for SENSEX. Use BFO or BSE.`,
      };
    }
    return {
      supported: true,
      route: 'SENSEX_BFO',
      rawSymbol: cleanedSym || 'SENSEX',
      symbol: 'SENSEX',
      exchange: 'BFO',
    };
  }

  // 2. MCX NATURALGAS1! / NATURALGAS / NATGASMINI1!
  if (
    strippedContinuous === 'NATURALGAS' ||
    strippedContinuous === 'NATGASMINI' ||
    strippedContinuous === 'NG'
  ) {
    const normalizedSymbol = strippedContinuous === 'NATGASMINI' ? 'NATGASMINI' : 'NATURALGAS';
    if (exchPart && exchPart !== 'MCX' && exchPart !== 'AUTO' && exchPart !== 'COMEX' && exchPart !== 'NYMEX') {
      return {
        supported: false,
        route: 'UNSUPPORTED',
        rawSymbol: cleanedSym || normalizedSymbol,
        symbol: normalizedSymbol,
        exchange: exchPart,
        reason: `Unsupported exchange "${exchPart}" for ${normalizedSymbol}. Use MCX.`,
      };
    }
    return {
      supported: true,
      route: 'MCX_FO',
      rawSymbol: cleanedSym || 'NATURALGAS1!',
      symbol: normalizedSymbol,
      exchange: 'MCX',
    };
  }

  return {
    supported: false,
    route: 'UNSUPPORTED',
    rawSymbol: cleanedSym || 'UNKNOWN',
    symbol: strippedContinuous || 'UNKNOWN',
    exchange: exchPart || 'UNKNOWN',
    reason: `Unsupported webhook target (${exchPart || 'UNKNOWN'}:${cleanedSym || 'UNKNOWN'}). Supported targets: SENSEX (BFO) and NATURALGAS1! (MCX).`,
  };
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
          lastFirestoreError: lastFirestoreWriteError,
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
        lastFirestoreError: lastFirestoreWriteError,
      };
      setTradingViewJayGaneshRuleEnabled(cachedConfig.liveExecutionEnabled);
      return cachedConfig;
    }
    const gateVal = isTradingViewJayGaneshRuleEnabled();
    cachedConfig = {
      ...cachedConfig,
      liveExecutionEnabled: gateVal,
      firestoreSynced: true,
      lastFirestoreError: lastFirestoreWriteError,
    };
    return cachedConfig;
  } catch (err: any) {
    const gateVal = isTradingViewJayGaneshRuleEnabled();
    return {
      ...cachedConfig,
      liveExecutionEnabled: gateVal,
      firestoreSynced: false,
      lastFirestoreError: lastFirestoreWriteError || sanitizeText(err?.message || err, 240),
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
    lastFirestoreError: lastFirestoreWriteError,
  };
  return cachedConfig;
}

function upsertSqliteWebhookLog(record: TradingViewWebhookLogRecord): void {
  try {
    ensureWebhookLogsTable();
    const db = getDb();
    db.prepare(
      `INSERT INTO TradingView_Webhook_Logs (
         id, created_at_ms, timestamp_ist, timestamp_iso, raw_body, signal, message,
         action, mapped_action, symbol, exchange, strategy, status, error_reason,
         tradingsymbol, order_id, lots, execution_mode, is_test, content_type,
         live_execution_enabled, candle_bucket, firestore_written, firestore_error
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         signal = excluded.signal,
         message = excluded.message,
         action = excluded.action,
         mapped_action = excluded.mapped_action,
         symbol = excluded.symbol,
         exchange = excluded.exchange,
         strategy = excluded.strategy,
         status = excluded.status,
         error_reason = excluded.error_reason,
         tradingsymbol = excluded.tradingsymbol,
         order_id = excluded.order_id,
         lots = excluded.lots,
         execution_mode = excluded.execution_mode,
         is_test = excluded.is_test,
         live_execution_enabled = excluded.live_execution_enabled,
         firestore_written = excluded.firestore_written,
         firestore_error = excluded.firestore_error`
    ).run(
      record.id,
      record.createdAtMs,
      record.timestamp,
      record.timestampIso,
      record.rawBody,
      record.signal,
      record.message,
      record.action,
      record.mappedAction,
      record.symbol,
      record.exchange,
      record.strategy,
      record.status,
      record.errorReason,
      record.tradingsymbol,
      record.orderId,
      record.lots,
      record.executionMode,
      record.isTest ? 1 : 0,
      record.contentType,
      record.liveExecutionEnabled ? 1 : 0,
      record.candleBucket,
      record.firestoreWritten ? 1 : 0,
      record.firestoreError || null
    );
  } catch (err: any) {
    console.error(`[TV_WEBHOOK][SQLITE_WRITE_ERROR] ${err?.message || err}`);
  }
}

function updateInMemoryLog(record: TradingViewWebhookLogRecord): void {
  const idx = inMemoryLogs.findIndex((item) => item.id === record.id);
  if (idx >= 0) {
    inMemoryLogs[idx] = record;
  } else {
    inMemoryLogs.unshift(record);
    if (inMemoryLogs.length > 50) inMemoryLogs.length = 50;
  }
}

/**
 * Writes/updates a `webhook_logs` document in Firestore AND durable SQLite mirror.
 * Never silently hides Firestore errors: surfaces exact error text via `firestoreError`.
 */
async function upsertWebhookLog(
  record: TradingViewWebhookLogRecord,
  isInitialWrite: boolean
): Promise<TradingViewWebhookLogRecord> {
  let firestoreWritten = false;
  let firestoreError: string | null = null;

  try {
    const db = getAdminFirestore();
    const docRef = db.collection(WEBHOOK_LOGS_COLLECTION).doc(record.id);
    const payloadToStore: Record<string, unknown> = {
      id: record.id,
      timestamp: record.timestamp,
      timestampIso: record.timestampIso,
      createdAtMs: record.createdAtMs,
      rawBody: record.rawBody,
      signal: record.signal,
      message: record.message,
      rawMessage: record.rawMessage,
      action: record.action,
      mappedAction: record.mappedAction,
      symbol: record.symbol,
      exchange: record.exchange,
      strategy: record.strategy,
      status: record.status,
      executionStatus: record.executionStatus,
      errorReason: record.errorReason,
      rejectionReason: record.rejectionReason,
      tradingsymbol: record.tradingsymbol,
      orderId: record.orderId,
      lots: record.lots,
      executionMode: record.executionMode,
      isTest: record.isTest,
      contentType: record.contentType,
      liveExecutionEnabled: record.liveExecutionEnabled,
      candleBucket: record.candleBucket,
      updatedAt: FieldValue.serverTimestamp(),
    };
    if (isInitialWrite) {
      payloadToStore.createdAt = FieldValue.serverTimestamp();
    }
    await docRef.set(payloadToStore, { merge: true });
    firestoreWritten = true;
    lastFirestoreWriteError = null;
  } catch (err: any) {
    firestoreError = sanitizeText(err?.message || String(err), 320);
    lastFirestoreWriteError = firestoreError;
    console.error(
      `[TV_WEBHOOK][LOG_WRITE_ERROR] Failed to write webhook_logs/${record.id} to Firestore: ${firestoreError}`
    );
  }

  const finalRecord: TradingViewWebhookLogRecord = {
    ...record,
    firestoreWritten,
    firestoreError,
  };
  upsertSqliteWebhookLog(finalRecord);
  updateInMemoryLog(finalRecord);
  return finalRecord;
}

function mapDocToWebhookLog(id: string, d: Record<string, any>): TradingViewWebhookLogRecord {
  const status = (d.status || d.executionStatus || 'RECEIVED') as WebhookExecutionStatus;
  const errorReason = d.errorReason ?? d.rejectionReason ?? null;
  const message = String(d.message || d.rawMessage || '');
  const action = String(d.action || '');
  const symbol = String(d.symbol || 'SENSEX');
  const exchange = String(d.exchange || (symbol.includes('NATURALGAS') ? 'MCX' : 'BFO'));
  const mappedAction =
    d.mappedAction === 'CE' || d.mappedAction === 'PE' ? d.mappedAction : null;
  const createdAtMs = Number(d.createdAtMs || 0);
  const timestampIso = String(
    d.timestampIso ||
      (createdAtMs > 0 ? new Date(createdAtMs).toISOString() : String(d.timestamp || ''))
  );
  const timestamp = String(
    d.timestamp && String(d.timestamp).includes('IST')
      ? d.timestamp
      : createdAtMs > 0
      ? formatISTTimestamp(new Date(createdAtMs))
      : d.timestamp || ''
  );
  const signal =
    String(d.signal || '').trim() ||
    `${action || (mappedAction ? `BUY_${mappedAction}` : 'ALERT')} · ${symbol} (${exchange})`;

  return {
    id,
    timestamp,
    timestampIso,
    createdAtMs,
    rawBody: String(d.rawBody || message),
    signal,
    rawMessage: message,
    message,
    action,
    mappedAction,
    symbol,
    exchange,
    strategy: String(d.strategy || 'Jay-Ganesh V3'),
    status,
    executionStatus: status,
    errorReason: errorReason ? String(errorReason) : null,
    rejectionReason: errorReason ? String(errorReason) : null,
    tradingsymbol: d.tradingsymbol ? String(d.tradingsymbol) : null,
    orderId: d.orderId ? String(d.orderId) : null,
    lots: typeof d.lots === 'number' && Number.isFinite(d.lots) ? d.lots : null,
    executionMode:
      d.executionMode === 'LIVE' || d.executionMode === 'PAPER' || d.executionMode === 'DRY_RUN'
        ? d.executionMode
        : null,
    isTest: Boolean(d.isTest),
    contentType: String(d.contentType || ''),
    liveExecutionEnabled: Boolean(d.liveExecutionEnabled),
    candleBucket: String(d.candleBucket || ''),
    firestoreWritten: d.firestoreWritten !== undefined ? Boolean(d.firestoreWritten) : true,
    firestoreError: d.firestoreError ? String(d.firestoreError) : null,
  };
}

function readRecentSqliteLogs(limit: number): TradingViewWebhookLogRecord[] {
  try {
    ensureWebhookLogsTable();
    const db = getDb();
    const rows = db
      .prepare(
        `SELECT * FROM TradingView_Webhook_Logs
         ORDER BY created_at_ms DESC
         LIMIT ?`
      )
      .all(limit) as any[];
    return rows.map((r) => ({
      id: String(r.id),
      timestamp: String(r.timestamp_ist || ''),
      timestampIso: String(r.timestamp_iso || ''),
      createdAtMs: Number(r.created_at_ms || 0),
      rawBody: String(r.raw_body || ''),
      signal: String(r.signal || ''),
      rawMessage: String(r.message || ''),
      message: String(r.message || ''),
      action: String(r.action || ''),
      mappedAction: r.mapped_action === 'CE' || r.mapped_action === 'PE' ? r.mapped_action : null,
      symbol: String(r.symbol || ''),
      exchange: String(r.exchange || ''),
      strategy: String(r.strategy || 'Jay-Ganesh V3'),
      status: (r.status || 'RECEIVED') as WebhookExecutionStatus,
      executionStatus: (r.status || 'RECEIVED') as WebhookExecutionStatus,
      errorReason: r.error_reason ? String(r.error_reason) : null,
      rejectionReason: r.error_reason ? String(r.error_reason) : null,
      tradingsymbol: r.tradingsymbol ? String(r.tradingsymbol) : null,
      orderId: r.order_id ? String(r.order_id) : null,
      lots: typeof r.lots === 'number' ? r.lots : null,
      executionMode:
        r.execution_mode === 'LIVE' ||
        r.execution_mode === 'PAPER' ||
        r.execution_mode === 'DRY_RUN'
          ? r.execution_mode
          : null,
      isTest: Boolean(r.is_test),
      contentType: String(r.content_type || ''),
      liveExecutionEnabled: Boolean(r.live_execution_enabled),
      candleBucket: String(r.candle_bucket || ''),
      firestoreWritten: Boolean(r.firestore_written),
      firestoreError: r.firestore_error ? String(r.firestore_error) : null,
    }));
  } catch {
    return [];
  }
}

export async function getRecentWebhookLogs(limit = 15): Promise<TradingViewWebhookLogRecord[]> {
  const safeLimit = Math.max(1, Math.min(50, Math.floor(limit)));
  const byId = new Map<string, TradingViewWebhookLogRecord>();

  try {
    const db = getAdminFirestore();
    const snap = await db
      .collection(WEBHOOK_LOGS_COLLECTION)
      .orderBy('createdAtMs', 'desc')
      .limit(safeLimit)
      .get();
    for (const docSnap of snap.docs) {
      byId.set(docSnap.id, mapDocToWebhookLog(docSnap.id, docSnap.data() || {}));
    }
  } catch (err: any) {
    console.error(
      `[TV_WEBHOOK][LOG_READ_ERROR] Unable to fetch webhook_logs from Firestore: ${err?.message || err}`
    );
  }

  for (const row of readRecentSqliteLogs(safeLimit)) {
    if (!byId.has(row.id)) byId.set(row.id, row);
  }
  for (const row of inMemoryLogs.slice(0, safeLimit)) {
    if (!byId.has(row.id)) byId.set(row.id, row);
  }

  return Array.from(byId.values())
    .sort((a, b) => b.createdAtMs - a.createdAtMs)
    .slice(0, safeLimit);
}

function getDefaultAdminActor(): SensexActorContext {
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

function isRuleOrSessionSkipError(err: any): boolean {
  const code = String(err?.errorCode || '').toUpperCase();
  const msg = String(err?.message || '').toUpperCase();
  return (
    code.includes('WINDOW_CLOSED') ||
    code.includes('SQUARE_OFF') ||
    code.includes('DUPLICATE') ||
    code.includes('COOLDOWN') ||
    code.includes('LOCKED') ||
    code.includes('DISABLED') ||
    code.includes('MAX_ACTIVE_TRADES') ||
    code.includes('DRAWDOWN_TRADE_LIMIT') ||
    code.includes('PROFIT_TARGET_ACHIEVED') ||
    msg.includes('SKIPPED_') ||
    msg.includes('OUTSIDE SENSEX') ||
    msg.includes('MARKET IS CLOSED') ||
    msg.includes('WINDOW IS 5:00 PM') ||
    msg.includes('DUPLICATE') ||
    msg.includes('COOLDOWN') ||
    msg.includes('DISABLED IN SETTINGS')
  );
}

/**
 * Full TradingView Webhook Pipeline:
 * 1. Parse raw body safely (text/plain or application/json, Unicode/Hindi supported).
 * 2. Log EVERY incoming hit to Firestore `webhook_logs` BEFORE secret validation, rules, or broker calls.
 * 3. Validate trimmed `secret` against `TV_WEBHOOK_SECRET` (log `REJECTED_SECRET` on failure).
 * 4. Support harmless `test: true` dry-run verification (`TEST_OK`).
 * 5. Route valid `BUY_CE` / `BUY_PE` for `SENSEX` (BFO) and `NATURALGAS1!` (MCX) with locked strategy lots (e.g. 6 lots)
 *    and save exact `ORDER_PLACED` / `SKIPPED_RULE` / `ORDER_FAILED` + `errorReason` to `webhook_logs`.
 */
export async function handleIncomingTradingViewWebhook(params: {
  rawInput: unknown;
  headerSecret?: unknown;
  querySecret?: unknown;
  contentType?: string;
}): Promise<{
  httpStatus: number;
  response: {
    success: boolean;
    errorCode?: string;
    error?: string;
    mappedAction: MappedWebhookDirection | null;
    status: WebhookExecutionStatus;
    executionStatus: WebhookExecutionStatus;
    errorReason: string | null;
    rejectionReason: string | null;
    firestoreWritten: boolean;
    firestoreError: string | null;
    log: TradingViewWebhookLogRecord;
  };
}> {
  const now = new Date();
  const createdAtMs = now.getTime();
  const timestamp = formatISTTimestamp(now);
  const timestampIso = now.toISOString();
  const candleBucket = getISTCandleBucket5m(now);
  const logId = `tv_${createdAtMs}_${crypto.randomBytes(4).toString('hex')}`;
  const contentType = sanitizeText(params.contentType || 'unknown', 80);

  const parsed = parseTradingViewWebhookRawBody(params.rawInput);
  const payload = parsed.payload;

  const isTest =
    payload?.test === true ||
    String(payload?.test ?? '')
      .trim()
      .toLowerCase() === 'true';
  const rawMessage = sanitizeText(payload?.message, 280);
  const action = sanitizeText(payload?.action, 40).toUpperCase();
  const rawSymbolInput = sanitizeText(payload?.symbol || '', 48).toUpperCase();
  const rawExchangeInput = sanitizeText(payload?.exchange || '', 24).toUpperCase();
  const strategy = sanitizeText(payload?.strategy || 'Jay-Ganesh V3', 64) || 'Jay-Ganesh V3';

  const normalizedTarget = normalizeWebhookInstrument(
    rawSymbolInput || 'SENSEX',
    rawExchangeInput || (rawSymbolInput.includes('NATURALGAS') ? 'MCX' : 'BFO')
  );
  const mappedAction = mapTradingViewSignalDirection(action, rawMessage || parsed.redactedRawBody);
  const signalLabel = `${action || (mappedAction ? `BUY_${mappedAction}` : 'ALERT')} · ${normalizedTarget.symbol} (${normalizedTarget.exchange})`;

  // STEP 0: Log EVERY incoming POST hit to Firestore `webhook_logs` BEFORE secret validation, rules, or broker calls
  let currentLog = await upsertWebhookLog(
    {
      id: logId,
      timestamp,
      timestampIso,
      createdAtMs,
      rawBody: parsed.redactedRawBody || '(empty body)',
      signal: signalLabel,
      rawMessage,
      message: rawMessage || parsed.redactedRawBody.slice(0, 220),
      action: action || (mappedAction ? `BUY_${mappedAction}` : 'UNKNOWN'),
      mappedAction,
      symbol: normalizedTarget.symbol,
      exchange: normalizedTarget.exchange,
      strategy,
      status: 'RECEIVED',
      executionStatus: 'RECEIVED',
      errorReason: parsed.parseWarning,
      rejectionReason: parsed.parseWarning,
      tradingsymbol: null,
      orderId: null,
      lots: null,
      executionMode: isTest ? 'DRY_RUN' : null,
      isTest,
      contentType,
      liveExecutionEnabled: isTradingViewJayGaneshRuleEnabled(),
      candleBucket,
    },
    true
  );

  const finalize = async (
    httpStatus: number,
    success: boolean,
    patch: Partial<TradingViewWebhookLogRecord>,
    errorCode?: string
  ) => {
    const nextStatus = patch.status || patch.executionStatus || currentLog.status;
    const nextReason =
      patch.errorReason !== undefined
        ? patch.errorReason
        : patch.rejectionReason !== undefined
        ? patch.rejectionReason
        : currentLog.errorReason;

    currentLog = await upsertWebhookLog(
      {
        ...currentLog,
        ...patch,
        status: nextStatus,
        executionStatus: nextStatus,
        errorReason: nextReason,
        rejectionReason: nextReason,
      },
      false
    );

    return {
      httpStatus,
      response: {
        success,
        ...(errorCode ? { errorCode } : {}),
        ...(nextReason && !success ? { error: nextReason } : {}),
        mappedAction: currentLog.mappedAction,
        status: currentLog.status,
        executionStatus: currentLog.executionStatus,
        errorReason: currentLog.errorReason,
        rejectionReason: currentLog.rejectionReason,
        firestoreWritten: Boolean(currentLog.firestoreWritten),
        firestoreError: currentLog.firestoreError || null,
        log: currentLog,
      },
    };
  };

  // STEP 1: Secret Validation (still logged as REJECTED_SECRET on failure!)
  const providedSecret =
    (payload?.secret !== undefined && String(payload.secret).trim() !== ''
      ? payload.secret
      : undefined) ??
    params.headerSecret ??
    params.querySecret ??
    '';

  const authCheck = await verifyTradingViewSecret(providedSecret);
  if (!authCheck.ok) {
    return finalize(
      authCheck.statusCode,
      false,
      {
        status: 'REJECTED_SECRET',
        errorReason: authCheck.error || 'Webhook secret validation failed.',
      },
      authCheck.errorCode
    );
  }

  // STEP 2: Harmless Dry-Run Test Webhook (`test: true`)
  const config = await getTradingViewWebhookConfig();
  const lockedLots = adminTradingStrategyStore.getCalculatedLots();
  if (isTest) {
    return finalize(200, true, {
      status: 'TEST_OK',
      executionMode: 'DRY_RUN',
      lots: lockedLots,
      liveExecutionEnabled: config.liveExecutionEnabled,
      errorReason: `Dry-run test webhook verified (${normalizedTarget.symbol} ${normalizedTarget.exchange} · locked ${lockedLots} lots · no broker order placed).`,
    });
  }

  // STEP 3: Unmapped signal check
  if (!mappedAction) {
    return finalize(202, true, {
      status: 'SKIPPED_RULE',
      liveExecutionEnabled: config.liveExecutionEnabled,
      errorReason:
        'Alert did not match BUY_CE / "खरीद लो" / "Buy Alert" or BUY_PE / "बेच दो" / "Sell Alert".',
    });
  }

  // STEP 4: Supported instrument check — SENSEX (BFO) and NATURALGAS1! (MCX)
  if (!normalizedTarget.supported) {
    return finalize(200, false, {
      status: 'SKIPPED_RULE',
      liveExecutionEnabled: config.liveExecutionEnabled,
      errorReason:
        normalizedTarget.reason ||
        `Unsupported webhook target (${normalizedTarget.exchange}:${normalizedTarget.rawSymbol}).`,
    });
  }

  // STEP 5: Duplicate-Signal Guard (same 5-minute IST candle OR open directional position)
  const adminActor = getDefaultAdminActor();
  const candleKey = `${normalizedTarget.symbol}|${mappedAction}|${candleBucket}`;
  if (recentCandleSignals.has(candleKey)) {
    return finalize(200, true, {
      status: 'SKIPPED_RULE',
      liveExecutionEnabled: config.liveExecutionEnabled,
      errorReason: `Duplicate ${mappedAction} signal for ${normalizedTarget.symbol} ignored within the same 5-minute candle (${candleBucket} IST).`,
    });
  }

  if (
    normalizedTarget.route === 'SENSEX_BFO' &&
    sensexOptionsEngine.hasOpenDirectionalPosition(mappedAction, adminActor.subscriberId)
  ) {
    return finalize(200, true, {
      status: 'SKIPPED_RULE',
      liveExecutionEnabled: config.liveExecutionEnabled,
      errorReason: `Open ${mappedAction} SENSEX position already active. Duplicate directional entry blocked.`,
    });
  }

  // Record candle bucket guard before executing to prevent concurrent duplicate fires
  recentCandleSignals.set(candleKey, createdAtMs);
  if (recentCandleSignals.size > 100) {
    const cutoff = createdAtMs - 30 * 60 * 1000;
    for (const [k, ts] of recentCandleSignals.entries()) {
      if (ts < cutoff) recentCandleSignals.delete(k);
    }
  }

  // STEP 6: Independent Rule Toggle / Safe Log-Only Mode
  const webhookRuleActive =
    Boolean(config.liveExecutionEnabled) || isTradingViewJayGaneshRuleEnabled();
  if (!webhookRuleActive) {
    const candidate =
      normalizedTarget.route === 'SENSEX_BFO'
        ? await sensexOptionsEngine.getBestWebhookCandidate(mappedAction).catch(() => null)
        : null;
    return finalize(200, true, {
      status: 'SKIPPED_RULE',
      liveExecutionEnabled: false,
      lots: lockedLots,
      tradingsymbol: candidate?.tradingsymbol || null,
      errorReason:
        'Live Webhook Execution is OFF (Log-Only Mode). Enable the toggle in Settings Console to execute orders.',
    });
  }

  // STEP 7A: Execute BSE SENSEX (BFO) via existing Angel One SmartAPI SENSEX pipeline
  if (normalizedTarget.route === 'SENSEX_BFO') {
    try {
      const candidate = await sensexOptionsEngine.getBestWebhookCandidate(mappedAction);
      if (!candidate) {
        return finalize(200, false, {
          status: 'ORDER_FAILED',
          liveExecutionEnabled: true,
          lots: lockedLots,
          errorReason: `Symbol token lookup failed: No qualified BFO SENSEX ${mappedAction} option contract available from live chain / Angel One Scrip Master.`,
        });
      }

      const trade = await sensexOptionsEngine.executeSignal(adminActor, {
        signalId: candidate.signalId,
        tradingsymbol: candidate.tradingsymbol,
        lots: lockedLots,
        source: 'TRADINGVIEW_WEBHOOK',
      });

      const isPaper = trade.orderStatus === 'PAPER_FILLED';
      const isRejected = trade.status === 'REJECTED';

      return finalize(200, !isRejected, {
        status: isRejected ? 'ORDER_FAILED' : 'ORDER_PLACED',
        executionMode: isPaper ? 'PAPER' : 'LIVE',
        liveExecutionEnabled: true,
        lots: trade.lots || lockedLots,
        tradingsymbol: trade.tradingsymbol,
        orderId: trade.brokerOrderId || trade.id || null,
        errorReason: isRejected
          ? sanitizeText(trade.notes || 'Angel One SmartAPI rejected BFO SENSEX order.', 320)
          : isPaper
          ? `PAPER_FILLED · ${trade.lots || lockedLots} lot(s) · ${trade.tradingsymbol}`
          : null,
      });
    } catch (err: any) {
      const reason = sanitizeText(
        err?.message || 'Blocked by SENSEX risk or Angel One broker safeguard.',
        320
      );
      return finalize(200, false, {
        status: isRuleOrSessionSkipError(err) ? 'SKIPPED_RULE' : 'ORDER_FAILED',
        liveExecutionEnabled: true,
        lots: lockedLots,
        errorReason: reason,
      });
    }
  }

  // STEP 7B: Execute MCX NATURALGAS1! / NATURALGAS via Angel One SmartAPI F&O Commodity pipeline
  try {
    const brokerCtx: AngelBrokerSessionContext = {
      subscriberEmail: null,
      role: 'ADMIN',
    };

    // Resolve live MCX futures LTP for accurate ATM strike selection
    let underlyingSpot = 0;
    try {
      const futContract = await angelBrokerService.resolveContractToken(
        `${normalizedTarget.symbol} FUT`,
        'MCX',
        undefined,
        brokerCtx
      );
      if (futContract.resolved && futContract.symboltoken) {
        const liveFutLtp = await angelBrokerService.fetchLiveLtp(
          futContract.exchange,
          futContract.tradingsymbol,
          futContract.symboltoken,
          brokerCtx
        );
        if (liveFutLtp && Number.isFinite(liveFutLtp) && liveFutLtp > 0) {
          underlyingSpot = liveFutLtp;
        }
      }
    } catch {
      // Fallback handled below
    }

    const atmStrike =
      underlyingSpot > 0 ? calculateATMStrike(underlyingSpot, normalizedTarget.symbol) : undefined;
    const targetOptionSymbol = atmStrike
      ? `${normalizedTarget.symbol} ${atmStrike} ${mappedAction}`
      : undefined;

    const foExec = await foTradingEngine.executeSignalForAccount({
      subscriberId: adminActor.subscriberId,
      subscriberEmail: adminActor.email,
      subscriberName: adminActor.fullName,
      signal: {
        symbol: normalizedTarget.symbol,
        optionType: mappedAction,
        exchange: 'MCX',
        optionSymbol: targetOptionSymbol,
        strikePrice: atmStrike,
        underlyingSpot: underlyingSpot > 0 ? underlyingSpot : undefined,
        lotSize: getOptionLotSize(normalizedTarget.symbol, underlyingSpot || 250),
        isValidSignal: true,
        signalId: `tv-mcx-${normalizedTarget.symbol}-${mappedAction}-${candleBucket}`,
      },
      requestedLots: lockedLots,
      bypassValidSignalCheck: true,
      source: 'TRADINGVIEW_WEBHOOK',
    });

    const isPaper = foExec.trade.executionMode === 'PAPER_TRADING';
    const executedLots = Number((foExec.trade.metadata as any)?.lots) || lockedLots;
    const executedSymbol =
      String((foExec.trade.metadata as any)?.brokerTradingSymbol || '').trim() ||
      foExec.trade.optionSymbol ||
      targetOptionSymbol ||
      normalizedTarget.symbol;
    return finalize(200, true, {
      status: 'ORDER_PLACED',
      executionMode: isPaper ? 'PAPER' : 'LIVE',
      liveExecutionEnabled: true,
      lots: executedLots,
      tradingsymbol: executedSymbol,
      orderId: foExec.trade.brokerOrderId || foExec.trade.id || null,
      errorReason: isPaper
        ? `PAPER_FILLED · ${executedLots} lot(s) · ${executedSymbol}`
        : null,
    });
  } catch (err: any) {
    const reason = sanitizeText(
      err?.message || 'Blocked by MCX risk or Angel One SmartAPI safeguard.',
      320
    );
    return finalize(200, false, {
      status: isRuleOrSessionSkipError(err) ? 'SKIPPED_RULE' : 'ORDER_FAILED',
      liveExecutionEnabled: true,
      lots: lockedLots,
      errorReason: reason,
    });
  }
}

/**
 * Legacy wrapper preserved for any internal callers expecting parsed payload input.
 */
export async function processTradingViewWebhookAlert(payload: TradingViewWebhookPayload) {
  return handleIncomingTradingViewWebhook({
    rawInput: payload,
    headerSecret: payload?.secret,
    contentType: 'application/json',
  });
}
