import crypto from 'crypto';
import { FieldValue } from 'firebase-admin/firestore';
import { getDb } from './db';
import {
  APP_CONFIG_COLLECTION,
  SUBSCRIBER_EXECUTION_STATE_COLLECTION,
  getAdminFirestore,
} from './firebaseAdminFirestore';
import { getPinnedProxyExpectedIp } from './subscriberProxyService';
import { sensexOptionsEngine } from './sensexOptionsEngine';
import { angelBrokerService, type AngelBrokerSessionContext } from './angelBrokerService';
import { angelAutoSessionManager } from './angelAutoSessionManager';
import { adminTradingStrategyStore } from './adminTradingStrategyStore';
import {
  resolveEffectiveDailyLossLimitInr,
  resolveSymbolEffectiveLotsAndSlippage,
  sanitizeGlobalStrategyConfig,
  type GlobalStrategyConfig,
} from '../src/types/adminTradingStrategy';
import {
  isTradingViewJayGaneshRuleEnabled,
  setTradingViewJayGaneshRuleEnabled,
} from './strategyModuleGate';
import { calculateATMStrike, getOptionLotSize } from '../src/utils/optionUtils';
// PART A, PART B, PART C & PART D: Risk Protection, Auto-Pause, NFO Symbols & Anti-Loss Filters
import {
  checkWebhookNoTradeZoneAndTrend,
  getEngineCooldownStatus,
  getIstClockParts,
} from './globalRiskProtectionService';
import { isEnginePausedToPaper } from './enginePerformanceService';
import {
  attachWebhookAtrSlAndRegisterTsl,
  checkDailyProfitLockBlocked,
} from './webhookAtrSlWatcher';

export const TRADINGVIEW_CHART_URL =
  'https://in.tradingview.com/chart/WbRppSW0/?symbol=BSE%3ASENSEX#order';
export const TRADINGVIEW_CONFIG_DOC_ID = 'tradingview_webhook';
export const GLOBAL_ADMIN_SETTINGS_DOC_ID = 'global_admin_settings';
export const ADMIN_CONFIG_COLLECTION = 'admin_config';
export const ADMIN_TRADING_STRATEGY_DOC_ID = 'trading_strategy';
export const WEBHOOK_LOGS_COLLECTION = 'webhook_logs';
export const WEBHOOK_LOCKS_COLLECTION = 'webhook_locks';

export type MappedWebhookDirection = 'CE' | 'PE';
export type WebhookExecutionStatus =
  | 'RECEIVED'
  | 'PROCESSING'
  | 'ENTRY_PLACED'
  | 'SL_PLACED'
  | 'TSL_ACTIVE'
  | 'FAILED'
  | 'REJECTED_AUTH'
  | 'TEST_OK'
  | 'ORDER_PLACED'
  | 'ORDER_FAILED'
  | 'BLOCKED_ADMIN_OFF'
  | 'BLOCKED_MARKET_CLOSED'
  | 'BLOCKED_DUPLICATE'
  | 'BLOCKED_AFTER_HARD_SQUAREOFF'
  | 'BLOCKED_NO_TRADE_ZONE'
  | 'BLOCKED_TREND_FILTER'
  | 'BLOCKED_DAILY_KILL_SWITCH'
  | 'BLOCKED_ENGINE_COOLDOWN'
  | 'SKIPPED_HIGH_SLIPPAGE'
  | `BLOCKED_RULE_${string}`
  // Legacy statuses kept for backward compatibility with existing logs
  | 'REJECTED_SECRET'
  | 'SKIPPED_RULE'
  | 'LOG_ONLY'
  | 'EXECUTED'
  | 'PAPER_FILLED'
  | 'BLOCKED_DUPLICATE_CANDLE'
  | 'BLOCKED_POSITION_OPEN'
  | 'BLOCKED_RISK'
  | 'IGNORED_UNMAPPED'
  | 'ERROR';

export interface WebhookAccountExecutionResult {
  account: string;
  role: 'ADMIN' | 'SUBSCRIBER';
  clientId?: string | null;
  proxyIpUsed?: string | null;
  orderStatus?: string | null;
  status: 'ORDER_PLACED' | 'ORDER_FAILED';
  orderId: string | null;
  tradingsymbol: string | null;
  quantity: number | null;
  errorCode: string | null;
  message: string | null;
}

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
  quantity: string | null; // e.g. "6 Lots (120 qty)"
  executionMode: 'LIVE' | 'PAPER' | 'DRY_RUN' | null;
  isTest: boolean;
  dryRun: boolean;
  contentType: string;
  liveExecutionEnabled: boolean;
  candleBucket: string;
  accountResults?: WebhookAccountExecutionResult[];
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
  dryRun?: unknown;
  dryrun?: unknown;
  dry_run?: unknown;
  // PART D.9 & D.11: Optional signal price & trend confirmation metadata
  price?: unknown;
  signalPrice?: unknown;
  signal_price?: unknown;
  entryPrice?: unknown;
  close?: unknown;
  adx?: unknown;
  vwap?: unknown;
  trend?: unknown;
}

export interface ParsedWebhookRequest {
  rawBody: string;
  redactedRawBody: string;
  payload: TradingViewWebhookPayload;
  parseMode: 'json' | 'lenient_json' | 'plain_text' | 'empty';
  parseWarning: string | null;
}

interface FreshWebhookGateState {
  source: 'firestore' | 'sqlite_fallback';
  configAvailable: boolean;
  configUnavailableReason: string | null;
  firestoreError: string | null;
  masterAutoTrading: boolean;
  globalTradingMode: 'LIVE' | 'PAPER';
  tradingViewRuleEnabled: boolean;
  lockedLots: number;
  maxAllowedLotsCap: number;
  dailyMaxLossInr: number;
  dailyProfitTargetInr: number;
  pauseAfterTarget: boolean;
  pauseAfterMaxLoss: boolean;
  disableDailyTargetCap: boolean;
  enforceDailyLossLimit: boolean;
  globalStrategy: GlobalStrategyConfig;
  maxOpenPositions: number;
  trailingSlEnabled: boolean;
  monotonicTslEnforced: boolean;
  limitBufferPct: number; // Clamped strictly to 0.005 .. 0.01 (0.5% .. 1.0%)
}

// In-memory recent log cache (never stores secret plaintext)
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
        quantity_label TEXT,
        execution_mode TEXT,
        is_test INTEGER NOT NULL DEFAULT 0,
        dry_run INTEGER NOT NULL DEFAULT 0,
        content_type TEXT NOT NULL DEFAULT '',
        live_execution_enabled INTEGER NOT NULL DEFAULT 0,
        candle_bucket TEXT NOT NULL DEFAULT '',
        account_results_json TEXT,
        firestore_written INTEGER NOT NULL DEFAULT 0,
        firestore_error TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_tv_webhook_logs_created
        ON TradingView_Webhook_Logs (created_at_ms DESC);

      CREATE TABLE IF NOT EXISTS TradingView_Webhook_Locks (
        lock_key TEXT PRIMARY KEY,
        symbol TEXT NOT NULL,
        exchange TEXT NOT NULL,
        action TEXT NOT NULL,
        minute_bucket INTEGER NOT NULL,
        log_id TEXT NOT NULL,
        created_at_ms INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_tv_webhook_locks_created
        ON TradingView_Webhook_Locks (created_at_ms DESC);
    `);

    // Backfill newer columns on pre-existing SQLite DBs without dropping history
    const migrations = [
      'ALTER TABLE TradingView_Webhook_Logs ADD COLUMN quantity_label TEXT;',
      'ALTER TABLE TradingView_Webhook_Logs ADD COLUMN dry_run INTEGER NOT NULL DEFAULT 0;',
      'ALTER TABLE TradingView_Webhook_Logs ADD COLUMN account_results_json TEXT;',
    ];
    for (const stmt of migrations) {
      try {
        db.exec(stmt);
      } catch {
        // Column already exists
      }
    }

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

function getISTParts(date = new Date()): {
  dateStr: string;
  dayOfWeek: number; // 0 = Sun, 1 = Mon .. 5 = Fri, 6 = Sat
  minutesOfDay: number;
  candleBucket5m: string;
} {
  const istMs = date.getTime() + 5.5 * 60 * 60 * 1000;
  const ist = new Date(istMs);
  const yyyy = ist.getUTCFullYear();
  const mm = String(ist.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(ist.getUTCDate()).padStart(2, '0');
  const hh = ist.getUTCHours();
  const min = ist.getUTCMinutes();
  const hhStr = String(hh).padStart(2, '0');
  const minFloored = String(Math.floor(min / 5) * 5).padStart(2, '0');
  return {
    dateStr: `${yyyy}-${mm}-${dd}`,
    dayOfWeek: ist.getUTCDay(),
    minutesOfDay: hh * 60 + min,
    candleBucket5m: `${yyyy}-${mm}-${dd}|${hhStr}:${minFloored}`,
  };
}

function sanitizeText(raw: unknown, maxLen: number): string {
  return String(raw ?? '')
    .replace(/[\r\n\x00-\x1f\x7f]+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function sanitizeDocId(raw: string): string {
  return raw
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_|_$/g, '')
    .slice(0, 120);
}

function roundToTick(price: number, tick = 0.05): number {
  const safeTick = tick >= 0.01 ? tick : 0.05;
  return Number(Math.max(safeTick, Math.round(price / safeTick) * safeTick).toFixed(2));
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

  const kvAction = trimmed.match(
    /\baction\s*[:=]\s*["']?(BUY_CE|BUY_PE|SELL_CE|SELL_PE|BUY|SELL|TEST)["']?/i
  );
  if (kvAction?.[1]) extracted.action = kvAction[1].trim().toUpperCase();

  const kvTest = trimmed.match(/\b(test|dryRun|dry_run)\s*[:=]\s*(true|1)/i);
  if (kvTest) {
    if (kvTest[1].toLowerCase() === 'test') extracted.test = true;
    else extracted.dryRun = true;
  }

  if (!extracted.action) {
    if (/\bBUY_CE\b/i.test(trimmed)) extracted.action = 'BUY_CE';
    else if (/\bBUY_PE\b/i.test(trimmed)) extracted.action = 'BUY_PE';
  }
  if (!extracted.symbol) {
    if (/NATURALGAS1!|NATURALGAS|NATGASMINI/i.test(trimmed)) {
      extracted.symbol = /NATGASMINI/i.test(trimmed) ? 'NATGASMINI' : 'NATURALGAS1!';
      extracted.exchange = extracted.exchange || 'MCX';
    } else if (/CRUDEOIL1!|CRUDEOIL/i.test(trimmed)) {
      extracted.symbol = 'CRUDEOIL1!';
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

let cachedConfiguredWebhookSecret: string | null = null;

/**
 * Resolves TV_WEBHOOK_SECRET from environment variables first, with an optional
 * trimmed fallback from Firestore `app_config/tradingview_webhook` if configured there.
 */
export async function resolveConfiguredTradingViewSecret(): Promise<string> {
  const envSecret = String(process.env.TV_WEBHOOK_SECRET || '').trim();
  if (envSecret) {
    cachedConfiguredWebhookSecret = envSecret;
    return envSecret;
  }

  try {
    const db = getAdminFirestore();
    const snap = await db
      .collection(APP_CONFIG_COLLECTION)
      .doc(TRADINGVIEW_CONFIG_DOC_ID)
      .get();
    if (snap.exists) {
      const data = snap.data() || {};
      const fsSecret = String(data.webhookSecret || data.tvWebhookSecret || '').trim();
      if (fsSecret) {
        cachedConfiguredWebhookSecret = fsSecret;
        return fsSecret;
      }
    }
  } catch {
    // Non-fatal fallback
  }

  return '';
}

export async function warmTradingViewSecretCache(): Promise<void> {
  try {
    await resolveConfiguredTradingViewSecret();
  } catch {
    // Non-fatal warm failure; background handler performs strict async check
  }
}

function constantTimeSecretEqual(expected: string, provided: string): boolean {
  const expectedBuf = Buffer.from(expected, 'utf8');
  const providedBuf = Buffer.from(provided, 'utf8');
  return (
    expectedBuf.length === providedBuf.length &&
    crypto.timingSafeEqual(expectedBuf, providedBuf)
  );
}

/**
 * Synchronous secret validation for the fast-ACK webhook path.
 * Uses process.env.TV_WEBHOOK_SECRET or the boot-warmed in-memory Firestore cache.
 * If neither is populated yet (rare cold-boot window), returns deferredAuth=true so
 * the HTTP 200 ACK stays <100ms while the background handler enforces strict async auth.
 */
export function verifyTradingViewSecretSync(providedSecretRaw: unknown): {
  ok: boolean;
  statusCode: number;
  errorCode?: string;
  error?: string;
  deferredAuth?: boolean;
} {
  const configuredSecret =
    String(process.env.TV_WEBHOOK_SECRET || '').trim() ||
    cachedConfiguredWebhookSecret ||
    '';

  if (!configuredSecret) {
    return { ok: true, statusCode: 200, deferredAuth: true };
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

  if (!constantTimeSecretEqual(configuredSecret, providedSecret)) {
    return {
      ok: false,
      statusCode: 401,
      errorCode: 'UNAUTHORIZED_WEBHOOK',
      error: 'Unauthorized: Incoming webhook secret does not match TV_WEBHOOK_SECRET.',
    };
  }

  return { ok: true, statusCode: 200 };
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

  if (!constantTimeSecretEqual(configuredSecret, providedSecret)) {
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
  route: 'SENSEX_BFO' | 'NFO_INDEX' | 'MCX_FO' | 'UNSUPPORTED';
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
    if (
      exchPart &&
      exchPart !== 'MCX' &&
      exchPart !== 'AUTO' &&
      exchPart !== 'COMEX' &&
      exchPart !== 'NYMEX'
    ) {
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

  // 2b. MCX CRUDEOIL1! / CRUDEOIL / MCX:CRUDEOIL1!
  if (strippedContinuous === 'CRUDEOIL') {
    if (
      exchPart &&
      exchPart !== 'MCX' &&
      exchPart !== 'AUTO' &&
      exchPart !== 'COMEX' &&
      exchPart !== 'NYMEX'
    ) {
      return {
        supported: false,
        route: 'UNSUPPORTED',
        rawSymbol: cleanedSym || 'CRUDEOIL1!',
        symbol: 'CRUDEOIL',
        exchange: exchPart,
        reason: `Unsupported exchange "${exchPart}" for CRUDEOIL. Use MCX.`,
      };
    }
    return {
      supported: true,
      route: 'MCX_FO',
      rawSymbol: cleanedSym || 'CRUDEOIL1!',
      symbol: 'CRUDEOIL',
      exchange: 'MCX',
    };
  }

  // PART C.6: NSE:BANKNIFTY / NFO:BANKNIFTY / BANKNIFTY1! & NSE:NIFTY / NFO:NIFTY / NIFTY50 / NIFTY1! -> NFO CE/PE option chain
  const isBankNiftyAlias =
    strippedContinuous === 'BANKNIFTY' ||
    strippedContinuous === 'BANK_NIFTY' ||
    strippedContinuous === 'NIFTYBANK' ||
    strippedContinuous === 'BANK NIFTY' ||
    (exchPart === 'NFO' && /^BANKNIFTY[\w\d]*$/.test(strippedContinuous));
  if (isBankNiftyAlias) {
    if (exchPart && exchPart !== 'NFO' && exchPart !== 'NSE' && exchPart !== 'AUTO') {
      return {
        supported: false,
        route: 'UNSUPPORTED',
        rawSymbol: cleanedSym || 'BANKNIFTY',
        symbol: 'BANKNIFTY',
        exchange: exchPart,
        reason: `Unsupported exchange "${exchPart}" for received symbol "${cleanedSym || 'BANKNIFTY'}". Use NFO or NSE.`,
      };
    }
    return {
      supported: true,
      route: 'NFO_INDEX',
      rawSymbol: cleanedSym || 'BANKNIFTY',
      symbol: 'BANKNIFTY',
      exchange: 'NFO',
    };
  }

  const isNiftyAlias =
    strippedContinuous === 'NIFTY' ||
    strippedContinuous === 'NIFTY50' ||
    strippedContinuous === 'NIFTY_50' ||
    strippedContinuous === 'NIFTY 50' ||
    (exchPart === 'NFO' && /^NIFTY(?!BANK|FIN|MID|NEXT)[\w\d]*$/.test(strippedContinuous));
  if (isNiftyAlias) {
    if (exchPart && exchPart !== 'NFO' && exchPart !== 'NSE' && exchPart !== 'AUTO') {
      return {
        supported: false,
        route: 'UNSUPPORTED',
        rawSymbol: cleanedSym || 'NIFTY',
        symbol: 'NIFTY',
        exchange: exchPart,
        reason: `Unsupported exchange "${exchPart}" for received symbol "${cleanedSym || 'NIFTY'}". Use NFO or NSE.`,
      };
    }
    return {
      supported: true,
      route: 'NFO_INDEX',
      rawSymbol: cleanedSym || 'NIFTY',
      symbol: 'NIFTY',
      exchange: 'NFO',
    };
  }

  return {
    supported: false,
    route: 'UNSUPPORTED',
    rawSymbol: cleanedSym || 'UNKNOWN',
    symbol: strippedContinuous || 'UNKNOWN',
    exchange: exchPart || 'UNKNOWN',
    reason: `Unsupported webhook symbol "${cleanedSym || 'UNKNOWN'}" (exchange: "${exchPart || 'UNKNOWN'}"). Supported targets: SENSEX (BFO), BANKNIFTY (NFO), NIFTY / NIFTY50 (NFO), NATURALGAS1! (MCX), and CRUDEOIL1! (MCX).`,
  };
}

function isExchangeMarketOpenIST(
  exchange: string,
  now: Date
): { open: boolean; reason: string } {
  const { dayOfWeek, minutesOfDay } = getISTParts(now);
  const exch = exchange.toUpperCase();
  const isWeekday = dayOfWeek >= 1 && dayOfWeek <= 5;
  const hh = String(Math.floor(minutesOfDay / 60)).padStart(2, '0');
  const mm = String(minutesOfDay % 60).padStart(2, '0');
  const currentLabel = `${hh}:${mm} IST`;

  if (!isWeekday) {
    return {
      open: false,
      reason: `Market closed (weekend) for ${exch}. Current time: ${currentLabel}.`,
    };
  }

  if (exch === 'BFO' || exch === 'BSE' || exch === 'NSE' || exch === 'NFO') {
    const start = 9 * 60 + 15; // 09:15 IST
    const end = 15 * 60 + 30; // 15:30 IST
    if (minutesOfDay >= start && minutesOfDay < end) {
      return { open: true, reason: '' };
    }
    return {
      open: false,
      reason: `${exch} session closed (${currentLabel}). Live window: Mon–Fri 09:15–15:30 IST.`,
    };
  }

  if (exch === 'MCX') {
    const start = 9 * 60; // 09:00 IST
    const end = 23 * 60 + 30; // 23:30 IST
    if (minutesOfDay >= start && minutesOfDay < end) {
      return { open: true, reason: '' };
    }
    return {
      open: false,
      reason: `MCX session closed (${currentLabel}). Live window: Mon–Fri 09:00–23:30 IST.`,
    };
  }

  return {
    open: false,
    reason: `Unknown exchange session for ${exch} (${currentLabel}). Blocked fail-closed.`,
  };
}

/**
 * Fetches FRESH, UNCACHED admin rules & strategy configuration directly from Firestore
 * (`app_config/global_admin_settings` and `admin_config/trading_strategy`).
 * Falls back cleanly to SQLite mirrors only if server-side Firestore read fails (e.g. preview IAM).
 */
async function fetchFreshWebhookGateState(): Promise<FreshWebhookGateState> {
  let globalData: Record<string, any> | null = null;
  let strategyData: Record<string, any> | null = null;
  const fsErrors: string[] = [];

  try {
    const fsDb = getAdminFirestore();
    const [globalSnap, stratSnap] = await Promise.all([
      fsDb.collection(APP_CONFIG_COLLECTION).doc(GLOBAL_ADMIN_SETTINGS_DOC_ID).get(),
      fsDb.collection(ADMIN_CONFIG_COLLECTION).doc(ADMIN_TRADING_STRATEGY_DOC_ID).get(),
    ]);
    if (globalSnap.exists) {
      globalData = (globalSnap.data() || {}) as Record<string, any>;
    }
    if (stratSnap.exists) {
      strategyData = (stratSnap.data() || {}) as Record<string, any>;
    }
  } catch (err: any) {
    fsErrors.push(sanitizeText(err?.message || String(err), 240));
  }

  const usedFirestore = Boolean(globalData);

  // Lazy fallback import avoids circular import with systemTradingConfigService
  let sqliteCfg: Record<string, any> | null = null;
  if (!globalData) {
    try {
      const mod = await import('./systemTradingConfigService');
      sqliteCfg = mod.systemTradingConfigService.getConfig() as unknown as Record<string, any>;
    } catch {
      sqliteCfg = null;
    }
  }

  const cfgSource = globalData || sqliteCfg || {};

  // Check Global_Trading_Mode in SQLite as authoritative execution safety mode fallback
  let sqliteMode: 'LIVE' | 'PAPER' = 'PAPER';
  try {
    const modeRow = getDb()
      .prepare(`SELECT trading_mode FROM Global_Trading_Mode WHERE id = 'global' LIMIT 1`)
      .get() as { trading_mode?: string } | undefined;
    if (modeRow?.trading_mode === 'LIVE') sqliteMode = 'LIVE';
  } catch {
    sqliteMode = 'PAPER';
  }

  const masterAutoTrading =
    typeof cfgSource.auto_trading_enabled === 'boolean'
      ? cfgSource.auto_trading_enabled
      : typeof cfgSource.masterAutoTrading === 'boolean'
      ? cfgSource.masterAutoTrading
      : false;

  const globalTradingMode: 'LIVE' | 'PAPER' =
    cfgSource.global_trading_mode === 'LIVE'
      ? 'LIVE'
      : cfgSource.global_trading_mode === 'PAPER'
      ? 'PAPER'
      : sqliteMode;

  const tvItem = cfgSource?.rule_sets?.new_rules_items?.tradingview_jay_ganesh_v3;
  const tradingViewRuleEnabled =
    typeof tvItem === 'boolean' ? tvItem : isTradingViewJayGaneshRuleEnabled();

  const stratResult = await adminTradingStrategyStore.getConfigForWebhookExecution();
  const stratDoc = stratResult.strategy;
  const globalStrategy = sanitizeGlobalStrategyConfig(
    strategyData?.global_strategy && typeof strategyData.global_strategy === 'object'
      ? (strategyData.global_strategy as Partial<GlobalStrategyConfig>)
      : stratResult.globalStrategy
  );
  const configAvailable = Boolean(strategyData) || stratResult.ok;
  const configUnavailableReason = configAvailable
    ? null
    : stratResult.error ||
      'Unable to read admin_config/trading_strategy from Firestore and no cached config exists.';

  const maxAllowedLotsCap = Math.max(
    1,
    Math.floor(
      Number(
        strategyData?.admin_inputs?.max_allowed_lots ??
          stratDoc.admin_inputs?.max_allowed_lots ??
          10
      )
    )
  );

  const rawCalcLots =
    globalStrategy.applyToAllEngines && globalStrategy.lotSizingMode === 'FIXED_LOTS'
      ? Number(globalStrategy.baseLots)
      : Number(
          strategyData?.auto_computed?.calculated_lots ??
            stratDoc.auto_computed?.calculated_lots ??
            globalStrategy.baseLots
        );
  const lockedLots =
    Number.isFinite(rawCalcLots) && rawCalcLots >= 1 ? Math.floor(rawCalcLots) : 1;

  const dailyMaxLossInr = globalStrategy.applyToAllEngines
    ? resolveEffectiveDailyLossLimitInr(globalStrategy)
    : (() => {
        const rawMaxLoss = Number(
          cfgSource.daily_max_loss_inr ??
            strategyData?.auto_computed?.max_daily_loss ??
            stratDoc.auto_computed?.max_daily_loss ??
            1500
        );
        return Number.isFinite(rawMaxLoss) && rawMaxLoss > 0 ? rawMaxLoss : 1500;
      })();

  const rawProfitTarget = Number(
    cfgSource.daily_profit_target_inr ??
      strategyData?.admin_inputs?.daily_profit_target ??
      stratDoc.admin_inputs?.daily_profit_target ??
      2000
  );
  const dailyProfitTargetInr =
    Number.isFinite(rawProfitTarget) && rawProfitTarget > 0 ? rawProfitTarget : 2000;

  const disableDailyTargetCap = Boolean(globalStrategy.disableDailyTargetCap);
  const enforceDailyLossLimit = Boolean(globalStrategy.enforceDailyLossLimit);
  const pauseAfterTarget = disableDailyTargetCap
    ? false
    : Boolean(
        strategyData?.admin_inputs?.pause_after_target ??
          stratDoc.admin_inputs?.pause_after_target ??
          false
      );
  const pauseAfterMaxLoss = enforceDailyLossLimit;

  const rawMaxOpen = Number(
    cfgSource.max_open_positions ?? cfgSource.max_concurrent_trades ?? 2
  );
  const maxOpenPositions =
    Number.isFinite(rawMaxOpen) && rawMaxOpen >= 1 ? Math.floor(rawMaxOpen) : 2;

  const trailingSlEnabled = Boolean(cfgSource.trailing_sl_enabled ?? true);
  const monotonicTslEnforced = Boolean(
    strategyData?.admin_inputs?.monotonic_tsl_enforced ??
      stratDoc.admin_inputs?.monotonic_tsl_enforced ??
      true
  );

  // Clamp LIMIT order buffer offset strictly between 0.5% and 1.0% for live BUY entries
  const cfgChasePct = Number(cfgSource.limit_chase_max_pct);
  const normalizedBuffer =
    Number.isFinite(cfgChasePct) && cfgChasePct > 0 ? cfgChasePct / 100 : 0.0075;
  const limitBufferPct = Math.min(0.01, Math.max(0.005, normalizedBuffer));

  return {
    source: usedFirestore || Boolean(strategyData) ? 'firestore' : 'sqlite_fallback',
    configAvailable,
    configUnavailableReason,
    firestoreError: fsErrors.length > 0 ? fsErrors.join(' | ') : null,
    masterAutoTrading,
    globalTradingMode,
    tradingViewRuleEnabled,
    lockedLots,
    maxAllowedLotsCap,
    dailyMaxLossInr,
    dailyProfitTargetInr,
    pauseAfterTarget,
    pauseAfterMaxLoss,
    disableDailyTargetCap,
    enforceDailyLossLimit,
    globalStrategy,
    maxOpenPositions,
    trailingSlEnabled,
    monotonicTslEnforced,
    limitBufferPct,
  };
}

/**
 * Atomic idempotency guard (`symbol + exchange + action + Math.floor(ts/60000)`).
 * Claims both Firestore `webhook_locks/{key}` (using `.create()`, rejecting ALREADY_EXISTS)
 * and SQLite `TradingView_Webhook_Locks` (`INSERT OR IGNORE`).
 */
async function acquireWebhookIdempotencyLock(params: {
  symbol: string;
  exchange: string;
  action: string;
  createdAtMs: number;
  logId: string;
}): Promise<{ acquired: boolean; lockKey: string; duplicateReason?: string }> {
  const minuteBucket = Math.floor(params.createdAtMs / 60000);
  const lockKey = sanitizeDocId(
    `${params.symbol}_${params.exchange}_${params.action}_${minuteBucket}`
  );

  ensureWebhookLogsTable();

  // 1. Atomic SQLite claim (always works locally, protects concurrency inside the same instance)
  let sqliteClaimed = false;
  try {
    const db = getDb();
    const res = db
      .prepare(
        `INSERT OR IGNORE INTO TradingView_Webhook_Locks
           (lock_key, symbol, exchange, action, minute_bucket, log_id, created_at_ms)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        lockKey,
        params.symbol,
        params.exchange,
        params.action,
        minuteBucket,
        params.logId,
        params.createdAtMs
      );
    sqliteClaimed = res.changes > 0;
    if (!sqliteClaimed) {
      return {
        acquired: false,
        lockKey,
        duplicateReason: `Duplicate signal blocked by 1-minute idempotency lock (${lockKey}).`,
      };
    }

    // Periodically prune locks older than 24h
    const cutoff = params.createdAtMs - 24 * 60 * 60 * 1000;
    db.prepare(`DELETE FROM TradingView_Webhook_Locks WHERE created_at_ms < ?`).run(cutoff);
  } catch {
    // Proceed to Firestore lock check if SQLite write had an issue
  }

  // 2. Atomic Firestore claim (`create()` fails strictly with code 6 / ALREADY_EXISTS across instances)
  try {
    const fsDb = getAdminFirestore();
    await fsDb.collection(WEBHOOK_LOCKS_COLLECTION).doc(lockKey).create({
      lockKey,
      symbol: params.symbol,
      exchange: params.exchange,
      action: params.action,
      minuteBucket,
      logId: params.logId,
      createdAtMs: params.createdAtMs,
      createdAt: FieldValue.serverTimestamp(),
    });
  } catch (err: any) {
    const code = err?.code;
    const msg = String(err?.message || '');
    const alreadyExists =
      code === 6 ||
      code === 'already-exists' ||
      code === 'ALREADY_EXISTS' ||
      /already exists/i.test(msg);
    if (alreadyExists) {
      return {
        acquired: false,
        lockKey,
        duplicateReason: `Duplicate signal blocked by Firestore idempotency lock (${lockKey}).`,
      };
    }
    // Non-duplicate Firestore errors (e.g. PERMISSION_DENIED in preview) fall back cleanly to SQLite lock
    if (!sqliteClaimed) {
      return {
        acquired: false,
        lockKey,
        duplicateReason: `Unable to verify idempotency lock fail-closed: ${sanitizeText(msg, 160)}`,
      };
    }
  }

  return { acquired: true, lockKey };
}

function getTodayAdminRiskMetrics(
  dateStr: string,
  chargesBufferPct = 0
): {
  realizedDailyPnl: number;
  openMtmPnl: number;
  estimatedChargesInr: number;
  netDayMtmInr: number;
  openPositionsCount: number;
  totalTradesCount: number;
} {
  let realizedDailyPnl = 0;
  let openMtmPnl = 0;
  let openPositionsCount = 0;
  let totalTradesCount = 0;

  try {
    const db = getDb();
    try {
      const sensexRow = db
        .prepare(
          `SELECT
             COALESCE(SUM(CASE WHEN status = 'CLOSED' THEN net_pnl ELSE 0 END), 0) AS closed_pnl,
             COALESCE(SUM(CASE WHEN status IN ('OPEN', 'PENDING', 'PENDING_BROKER') THEN COALESCE(unrealized_pnl, 0) ELSE 0 END), 0) AS open_pnl,
             COALESCE(SUM(CASE WHEN status IN ('OPEN', 'PENDING', 'PENDING_BROKER') THEN 1 ELSE 0 END), 0) AS open_cnt,
             COUNT(*) AS total_cnt
           FROM Sensex_Options_Trades
           WHERE subscriber_id = 'admin' AND trade_date = ?`
        )
        .get(dateStr) as
        | { closed_pnl?: number; open_pnl?: number; open_cnt?: number; total_cnt?: number }
        | undefined;
      realizedDailyPnl += Number(sensexRow?.closed_pnl || 0);
      openMtmPnl += Number(sensexRow?.open_pnl || 0);
      openPositionsCount += Number(sensexRow?.open_cnt || 0);
      totalTradesCount += Number(sensexRow?.total_cnt || 0);
    } catch {
      // Table may not exist yet or column missing on older DB
    }

    try {
      const foRow = db
        .prepare(
          `SELECT
             COALESCE(SUM(CASE WHEN trade_status = 'CLOSED' THEN pnl ELSE 0 END), 0) AS closed_pnl,
             COALESCE(SUM(CASE WHEN trade_status IN ('OPEN', 'PENDING_BROKER') THEN COALESCE(pnl, 0) ELSE 0 END), 0) AS open_pnl,
             COALESCE(SUM(CASE WHEN trade_status IN ('OPEN', 'PENDING_BROKER') THEN 1 ELSE 0 END), 0) AS open_cnt,
             COUNT(*) AS total_cnt
           FROM Subscriber_Trade_History
           WHERE (subscriber_id = 'admin' OR LOWER(subscriber_id) IN (SELECT LOWER(id) FROM Admin_Users WHERE is_active = 1))
             AND trade_date = ?
             AND is_archived_pre_reset = 0`
        )
        .get(dateStr) as
        | { closed_pnl?: number; open_pnl?: number; open_cnt?: number; total_cnt?: number }
        | undefined;
      realizedDailyPnl += Number(foRow?.closed_pnl || 0);
      openMtmPnl += Number(foRow?.open_pnl || 0);
      openPositionsCount += Number(foRow?.open_cnt || 0);
      totalTradesCount += Number(foRow?.total_cnt || 0);
    } catch {
      // Table may not exist yet
    }
  } catch {
    // Fail-safe defaults
  }

  const grossDayMtm = realizedDailyPnl + openMtmPnl;
  // Estimate brokerage + statutory charges buffer per trade (~₹65 flat baseline scaled by buffer %)
  const flatPerTradeCharges = totalTradesCount * 65;
  const pctBuffer = grossDayMtm > 0 ? (grossDayMtm * Math.max(0, chargesBufferPct)) / 100 : 0;
  const estimatedChargesInr = Number(Math.max(flatPerTradeCharges, pctBuffer).toFixed(2));
  const netDayMtmInr = Number((grossDayMtm - estimatedChargesInr).toFixed(2));

  return {
    realizedDailyPnl: Number(realizedDailyPnl.toFixed(2)),
    openMtmPnl: Number(openMtmPnl.toFixed(2)),
    estimatedChargesInr,
    netDayMtmInr,
    openPositionsCount,
    totalTradesCount,
  };
}

interface EligibleWebhookAccount {
  account: string; // Masked/short identifier for logs (email or "admin")
  subscriberId: string | null;
  subscriberEmail: string | null;
  clientCode: string | null;
  role: 'ADMIN' | 'SUBSCRIBER';
  ctx: AngelBrokerSessionContext;
}

async function getEligibleExecutionAccountsFresh(
  globalAutoTradingEnabled: boolean,
  globalTradingMode: 'LIVE' | 'PAPER'
): Promise<EligibleWebhookAccount[]> {
  const adminEmail = String(process.env.ADMIN_EMAIL || 'vrajoriya@gmail.com')
    .trim()
    .toLowerCase();

  const accounts: EligibleWebhookAccount[] = [
    {
      account: adminEmail || 'admin',
      subscriberId: null,
      subscriberEmail: null,
      clientCode: null,
      role: 'ADMIN',
      ctx: {
        subscriberEmail: null,
        role: 'ADMIN',
      },
    },
  ];

  // Read live subscriber execution states from BOTH `subscriber_execution_state` and `subscriber_execution_status`
  // keeping the freshest document per ID so webhook execution & mobile UI always agree across appr_/usr_/clientId.
  type ParsedExecDoc = {
    source: string;
    autoTradingEnabled: boolean;
    globalAutoTradingEnabled: boolean;
    executionMode: string;
    updatedAtMs: number;
  };
  const firestoreStateById = new Map<string, ParsedExecDoc>();
  const toExecMillis = (d: Record<string, any>): number => {
    if (d.firestoreUpdatedAt && typeof d.firestoreUpdatedAt.toMillis === 'function') {
      try {
        return d.firestoreUpdatedAt.toMillis();
      } catch {
        // fallback below
      }
    }
    if (typeof d.updatedAt === 'string' && d.updatedAt) {
      const ms = Date.parse(d.updatedAt);
      if (Number.isFinite(ms)) return ms;
    }
    return 0;
  };
  const recordExecDoc = (colName: string, docId: string, d: Record<string, any>) => {
    const cleanId = String(docId || '').trim();
    if (!cleanId) return;
    const ms = toExecMillis(d);
    const existing = firestoreStateById.get(cleanId);
    if (!existing || ms >= existing.updatedAtMs) {
      firestoreStateById.set(cleanId, {
        source: `${colName}/${cleanId}`,
        autoTradingEnabled: d.autoTradingEnabled === true,
        globalAutoTradingEnabled:
          typeof d.globalAutoTradingEnabled === 'boolean'
            ? d.globalAutoTradingEnabled
            : globalAutoTradingEnabled,
        executionMode: String(d.executionMode || globalTradingMode).toUpperCase(),
        updatedAtMs: ms,
      });
    }
  };
  try {
    const firestore = getAdminFirestore();
    for (const colName of [SUBSCRIBER_EXECUTION_STATE_COLLECTION, 'subscriber_execution_status']) {
      const snap = await firestore.collection(colName).get().catch(() => null);
      if (!snap || snap.empty) continue;
      for (const docSnap of snap.docs) {
        const d = (docSnap.data() || {}) as Record<string, any>;
        recordExecDoc(colName, docSnap.id, d);
        // Also index by explicit fields if present inside the document (subscriberId / clientId / clientCode)
        const embeddedSubId = String(d.subscriberId || '').trim();
        const embeddedClientId = String(d.clientId || d.clientCode || d.angelClientId || '')
          .trim()
          .toUpperCase();
        if (embeddedSubId && embeddedSubId !== docSnap.id) {
          recordExecDoc(colName, embeddedSubId, d);
        }
        if (embeddedClientId && embeddedClientId !== docSnap.id) {
          recordExecDoc(colName, embeddedClientId, d);
        }
      }
    }
  } catch (err: any) {
    console.warn(
      `[TV_WEBHOOK][FIRESTORE_EXEC_STATE_WARN] Could not read subscriber execution state: ${
        err?.message || err
      }`
    );
  }

  try {
    const db = getDb();
    const rows = db
      .prepare(
        `SELECT DISTINCT a.id, a.email, a.status, a.is_active, a.auto_trading_enabled,
                u.id AS user_id, b.connection_status, b.client_code
         FROM Approved_Emails a
         INNER JOIN Subscriber_Broker_APIs b ON LOWER(b.email) = LOWER(a.email)
         LEFT JOIN Users u ON (
           LOWER(u.email) = LOWER(a.email)
           OR (a.mobile_number IS NOT NULL AND a.mobile_number != '' AND u.phone = a.mobile_number)
         )
         LEFT JOIN Admin_Users adm ON LOWER(adm.email) = LOWER(a.email) AND adm.is_active = 1
         WHERE adm.id IS NULL
           AND LOWER(a.email) != LOWER(?)
           AND a.status = 'APPROVED'
           AND COALESCE(a.is_active, 1) = 1
           AND b.connection_status = 'CONNECTED'`
      )
      .all(adminEmail) as Array<{
      id: string;
      email: string;
      user_id: string | null;
      auto_trading_enabled: number | null;
      client_code: string | null;
    }>;

    const seen = new Set<string>([adminEmail]);
    for (const r of rows) {
      const cleanEmail = String(r.email || '').trim().toLowerCase();
      if (!cleanEmail || seen.has(cleanEmail)) continue;
      seen.add(cleanEmail);

      const cleanCc = r.client_code ? String(r.client_code).trim().toUpperCase() : null;
      // Match across ALL canonical subscriber identifiers: appr_..., usr_..., and Angel One clientCode (e.g. AABP960143)
      const candidates = [r.id, r.user_id, cleanCc].filter(
        (v): v is string => Boolean(v && v.trim())
      );
      let fsState: ParsedExecDoc | undefined;
      for (const cid of candidates) {
        const hit = firestoreStateById.get(cid);
        if (hit && (!fsState || hit.updatedAtMs >= fsState.updatedAtMs)) {
          fsState = hit;
        }
      }

      const subAutoEnabled = fsState
        ? fsState.autoTradingEnabled
        : r.auto_trading_enabled !== 0;
      const effectiveGlobalAuto = fsState
        ? fsState.globalAutoTradingEnabled
        : globalAutoTradingEnabled;
      const effectiveMode = fsState ? fsState.executionMode : globalTradingMode;

      if (!subAutoEnabled || !effectiveGlobalAuto || effectiveMode !== 'LIVE') {
        console.log(
          `[TV_WEBHOOK][SUBSCRIBER_SKIPPED] ${cleanCc || cleanEmail} matchedDoc=${
            fsState?.source || 'SQLITE_FALLBACK'
          } (autoTradingEnabled=${subAutoEnabled}, globalAutoTradingEnabled=${effectiveGlobalAuto}, executionMode=${effectiveMode})`
        );
        continue;
      }

      console.log(
        `[TV_WEBHOOK][SUBSCRIBER_ELIGIBLE] ${cleanCc || cleanEmail} matchedDoc=${
          fsState?.source || 'SQLITE_FALLBACK'
        } (autoTradingEnabled=true, globalAutoTradingEnabled=true, executionMode=LIVE)`
      );

      accounts.push({
        account: cleanEmail,
        subscriberId: r.user_id || r.id,
        subscriberEmail: cleanEmail,
        clientCode: cleanCc,
        role: 'SUBSCRIBER',
        ctx: {
          subscriberEmail: cleanEmail,
          role: 'SUBSCRIBER',
        },
      });
    }
  } catch (err: any) {
    console.error(`[TV_WEBHOOK][SUBSCRIBER_QUERY_ERROR] ${err?.message || err}`);
  }

  return accounts;
}

interface ResolvedWebhookContract {
  exchange: 'BFO' | 'NFO' | 'MCX';
  tradingsymbol: string;
  symboltoken: string;
  lotSize: number;
  tickSize: number;
  orderQuantityForApi: number; // Exact quantity passed to SmartAPI
  totalUnitsDisplay: number; // e.g. 6 * 20 = 120 units or 6 * 1250 = 7500 mmBtu
  quantityLabel: string; // e.g. "6 Lots (120 qty)"
  limitPrice: number;
  ltp: number | null;
}

async function resolveWebhookSmartApiContract(params: {
  target: NormalizedWebhookTarget;
  mappedAction: MappedWebhookDirection;
  lockedLots: number;
  limitBufferPct: number;
}): Promise<{ ok: true; contract: ResolvedWebhookContract } | { ok: false; error: string }> {
  const adminCtx: AngelBrokerSessionContext = {
    subscriberEmail: null,
    role: 'ADMIN',
  };

  if (params.target.route === 'SENSEX_BFO') {
    await angelBrokerService.ensureScripMasterLoaded().catch(() => {});

    // Determine target strike from live BSE SENSEX spot (token 99919000) or fallback chain candidate
    let targetStrike: number | null = null;
    const spotRes = await angelBrokerService.fetchLiveLtpWithDetails(
      'BSE',
      'SENSEX',
      '99919000',
      adminCtx,
      { preferGetLtpDataFirst: true, maxRetries: 2 }
    );
    if (spotRes.ltp && Number.isFinite(spotRes.ltp) && spotRes.ltp > 0) {
      targetStrike = calculateATMStrike(Number(spotRes.ltp), 'SENSEX');
    } else {
      const candidate = await sensexOptionsEngine
        .getBestWebhookCandidate(params.mappedAction)
        .catch(() => null);
      const strikeMatch = candidate?.tradingsymbol?.match(/(\d{5,6})(?:CE|PE)$/i);
      const parsedStrike = strikeMatch ? Number(strikeMatch[1]) : 0;
      if (Number.isFinite(parsedStrike) && parsedStrike > 0) {
        targetStrike = parsedStrike;
      }
    }

    // Filter cached Scrip Master directly by exch_seg=BFO, name=SENSEX, instrumenttype=OPTIDX, expiry>=now, CE/PE, nearest strike
    const bfoLookup = angelBrokerService.findNearestBfoSensexOptionContract(
      params.mappedAction,
      targetStrike
    );
    if (!bfoLookup.contract) {
      const counts = angelBrokerService.getScripMasterCounts();
      const errDetail = counts.lastError ? ` | lastLoadError=${counts.lastError}` : '';
      return {
        ok: false,
        error: `BFO Scrip Master lookup failed for SENSEX (${params.mappedAction}): No active unexpired BFO SENSEX OPTIDX ${params.mappedAction} contract found [totalMatching=${bfoLookup.totalMatching}, unexpired=${bfoLookup.unexpiredMatching}, BFO=${counts.bfoSensexCount}, NFO_OPT=${counts.nfoOptKeys}, MCX_OPT=${counts.mcxOptKeys}]${errDetail}`,
      };
    }

    const picked = bfoLookup.contract;
    const lotSize = picked.lotsize > 0 ? picked.lotsize : 20;
    const tickSize = picked.tickSize >= 0.01 ? picked.tickSize : 0.05;
    const totalUnits = lotSize * params.lockedLots;
    const optLtpRes = await angelBrokerService.fetchLiveLtpWithDetails(
      'BFO',
      picked.symbol,
      picked.token,
      adminCtx,
      { maxRetries: 2 }
    );
    const ltp =
      optLtpRes.ltp && Number.isFinite(optLtpRes.ltp) && optLtpRes.ltp > 0
        ? Number(optLtpRes.ltp)
        : null;
    const limitPrice = ltp ? roundToTick(ltp * (1 + params.limitBufferPct), tickSize) : 0;

    return {
      ok: true,
      contract: {
        exchange: 'BFO',
        tradingsymbol: picked.symbol,
        symboltoken: picked.token,
        lotSize,
        tickSize,
        orderQuantityForApi: totalUnits,
        totalUnitsDisplay: totalUnits,
        quantityLabel: `${params.lockedLots} Lots (${totalUnits} qty)`,
        limitPrice,
        ltp,
      },
    };
  }

  // PART C.6: NFO Index Option Chain Resolution (BANKNIFTY & NIFTY / NIFTY50)
  // Fallback chain:
  //   1) Angel One SmartAPI getLtpData on NSE index spot token (BANKNIFTY 99926009 / "Nifty Bank", NIFTY 99926000 / "NIFTY")
  //   2) Nearest active monthly FUTIDX futures token from cached Scrip Master
  //   3) Retry HTTP 429 / timeouts (500ms, max 2 retries) and use <2m cached LTP before failing
  if (params.target.route === 'NFO_INDEX') {
    const ltpErrors: string[] = [];
    let underlyingSpot = 0;

    const spotCandidates =
      params.target.symbol === 'BANKNIFTY'
        ? [
            { exchange: 'NSE', tradingsymbol: 'Nifty Bank', symboltoken: '99926009' },
            { exchange: 'NSE', tradingsymbol: 'BANKNIFTY', symboltoken: '99926009' },
          ]
        : [
            { exchange: 'NSE', tradingsymbol: 'NIFTY', symboltoken: '99926000' },
            { exchange: 'NSE', tradingsymbol: 'Nifty 50', symboltoken: '99926000' },
          ];

    // Step 1: Index spot LTP via getLtpData first
    for (const spot of spotCandidates) {
      const spotRes = await angelBrokerService.fetchLiveLtpWithDetails(
        spot.exchange,
        spot.tradingsymbol,
        spot.symboltoken,
        adminCtx,
        { preferGetLtpDataFirst: true, maxRetries: 2 }
      );
      if (spotRes.ltp && Number.isFinite(spotRes.ltp) && spotRes.ltp > 0) {
        underlyingSpot = Number(spotRes.ltp);
        break;
      }
      if (spotRes.error) {
        ltpErrors.push(`SPOT(${spot.exchange}:${spot.tradingsymbol}/${spot.symboltoken}): ${spotRes.error}`);
      }
    }

    // Step 2: Nearest active monthly FUTIDX from cached Scrip Master (or resolveContractToken fallback)
    if (underlyingSpot <= 0) {
      await angelBrokerService.ensureScripMasterLoaded().catch(() => {});
      const cachedFut = angelBrokerService.getNearestActiveNfoFuture(params.target.symbol);
      const futContract = cachedFut
        ? {
            resolved: true as const,
            exchange: 'NFO',
            tradingsymbol: cachedFut.symbol,
            symboltoken: cachedFut.token,
          }
        : await angelBrokerService.resolveContractToken(
            `${params.target.symbol} FUT`,
            'NFO',
            undefined,
            adminCtx
          );

      if (futContract.resolved && futContract.symboltoken) {
        const futRes = await angelBrokerService.fetchLiveLtpWithDetails(
          'NFO',
          futContract.tradingsymbol,
          futContract.symboltoken,
          adminCtx,
          { preferGetLtpDataFirst: false, maxRetries: 2 }
        );
        if (futRes.ltp && Number.isFinite(futRes.ltp) && futRes.ltp > 0) {
          underlyingSpot = Number(futRes.ltp);
        } else if (futRes.error) {
          ltpErrors.push(`FUTIDX(NFO:${futContract.tradingsymbol}/${futContract.symboltoken}): ${futRes.error}`);
        }
      } else {
        const futErr = !futContract.resolved ? futContract.error : 'No active FUTIDX contract found';
        ltpErrors.push(`FUTIDX_LOOKUP(${params.target.symbol}): ${futErr}`);
      }
    }

    if (underlyingSpot <= 0) {
      const fullErr = ltpErrors.length > 0 ? ltpErrors.join(' || ') : 'All spot/futures LTP attempts returned empty.';
      return {
        ok: false,
        error: `NFO spot/futures LTP lookup failed for ${params.target.symbol}. Cannot compute ATM ${params.mappedAction} strike. Details: ${fullErr}`,
      };
    }

    const atmStrike = calculateATMStrike(underlyingSpot, params.target.symbol);
    const optQuery = `${params.target.symbol} ${atmStrike} ${params.mappedAction}`;
    const optContract = await angelBrokerService
      .resolveContractToken(optQuery, 'NFO', undefined, adminCtx)
      .catch(() => null);
    if (!optContract || !optContract.resolved || !optContract.symboltoken) {
      return {
        ok: false,
        error: `NFO Scrip Master lookup failed for ${optQuery}: ${
          optContract && !optContract.resolved ? optContract.error : 'No active option contract found.'
        }`,
      };
    }

    const fallbackLot = getOptionLotSize(params.target.symbol, underlyingSpot);
    const lotSize = optContract.lotsize && optContract.lotsize > 0 ? optContract.lotsize : fallbackLot;
    const tickSize = optContract.tickSize && optContract.tickSize >= 0.01 ? optContract.tickSize : 0.05;
    const totalUnits = lotSize * params.lockedLots;
    const optLtpRes = await angelBrokerService.fetchLiveLtpWithDetails(
      'NFO',
      optContract.tradingsymbol,
      optContract.symboltoken,
      adminCtx,
      { maxRetries: 2 }
    );
    const ltp =
      optLtpRes.ltp && Number.isFinite(optLtpRes.ltp) && optLtpRes.ltp > 0
        ? Number(optLtpRes.ltp)
        : null;
    const limitPrice = ltp ? roundToTick(ltp * (1 + params.limitBufferPct), tickSize) : 0;

    return {
      ok: true,
      contract: {
        exchange: 'NFO',
        tradingsymbol: optContract.tradingsymbol,
        symboltoken: optContract.symboltoken,
        lotSize,
        tickSize,
        orderQuantityForApi: totalUnits,
        totalUnitsDisplay: totalUnits,
        quantityLabel: `${params.lockedLots} Lots (${totalUnits} qty)`,
        limitPrice,
        ltp,
      },
    };
  }

  // MCX NATURALGAS / NATGASMINI dynamic resolution (strip TradingView suffixes like 1!, trim, uppercase)
  const normalizedMcxSymbol = angelBrokerService.normalizeMcxSymbol(params.target.symbol);
  await angelBrokerService.ensureScripMasterLoaded().catch(() => {});

  const futContract = await angelBrokerService.resolveContractToken(
    `${normalizedMcxSymbol} FUT`,
    'MCX',
    undefined,
    adminCtx
  );

  let underlyingSpot = 0;
  if (futContract.resolved && futContract.symboltoken) {
    const futLtpRes = await angelBrokerService.fetchLiveLtpWithDetails(
      futContract.exchange,
      futContract.tradingsymbol,
      futContract.symboltoken,
      adminCtx,
      { maxRetries: 2 }
    );
    if (futLtpRes.ltp && Number.isFinite(futLtpRes.ltp) && futLtpRes.ltp > 0) {
      underlyingSpot = Number(futLtpRes.ltp);
    }
  }

  // 1) Try ATM option contract first (MCX OPTFUT/OPTCOM)
  let chosen = null as typeof futContract | null;
  if (underlyingSpot > 0) {
    const atmStrike = calculateATMStrike(underlyingSpot, normalizedMcxSymbol);
    const optQuery = `${normalizedMcxSymbol} ${atmStrike} ${params.mappedAction}`;
    const optContract = await angelBrokerService
      .resolveContractToken(optQuery, 'MCX', undefined, adminCtx)
      .catch(() => null);
    if (optContract && optContract.resolved && optContract.symboltoken) {
      chosen = optContract;
    }
  }

  // 2) Direct scan of cached MCX OPTFUT/OPTCOM contracts matching symbol + CE/PE + nearest unexpired expiry
  if (!chosen) {
    const directOpt = angelBrokerService.findNearestMcxOptionContract(
      normalizedMcxSymbol,
      params.mappedAction
    );
    if (directOpt.contract) {
      chosen = {
        resolved: true,
        exchange: 'MCX',
        tradingsymbol: directOpt.contract.symbol,
        symboltoken: directOpt.contract.token,
        lotsize: directOpt.contract.lotsize,
        expiry: directOpt.contract.expiryRaw,
        instrumenttype: directOpt.contract.instrumenttype,
        tickSize: directOpt.contract.tickSize,
        freezeQty: directOpt.contract.freezeQty,
      };
    }
  }

  // 3) Gracefully fall back to nearest active futures contract if no matching option was found
  if (!chosen && futContract.resolved && futContract.symboltoken) {
    chosen = futContract;
  }

  if (!chosen || !chosen.resolved || !chosen.symboltoken) {
    const directStats = angelBrokerService.findNearestMcxOptionContract(
      normalizedMcxSymbol,
      params.mappedAction
    ).stats;
    const diagReason = angelBrokerService.getMcxScripMasterDiagnostic(
      normalizedMcxSymbol,
      params.mappedAction
    );
    const futErr = !futContract.resolved ? futContract.error : undefined;
    const detailParts = [
      diagReason,
      `matchedContracts=${directStats.totalMatchingName}, ${params.mappedAction}Contracts=${directStats.matchingOptType}, unexpired${params.mappedAction}=${directStats.unexpiredMatching}`,
    ];
    if (futErr && !diagReason.includes(futErr)) {
      detailParts.push(`futLookupError=${futErr}`);
    }
    return {
      ok: false,
      error: `MCX Scrip Master lookup failed for ${normalizedMcxSymbol} (${params.mappedAction}): ${detailParts.join(' | ')}`,
    };
  }

  const scripLotSize =
    chosen.lotsize && chosen.lotsize > 0 ? chosen.lotsize : 0;
  const fallbackUnitsPerLot = getOptionLotSize(params.target.symbol, underlyingSpot || 250);
  const displayLotSize = scripLotSize > 1 ? scripLotSize : fallbackUnitsPerLot || 1;
  const totalUnitsDisplay = displayLotSize * params.lockedLots;
  // Matches angelBrokerService.placeOrderLive MCX rule strictly:
  // when Scrip Master lotsize > 1 use lotsize * lots, otherwise pass lots directly
  const orderQuantityForApi =
    scripLotSize > 1 ? scripLotSize * params.lockedLots : params.lockedLots;
  const tickSize =
    chosen.tickSize && chosen.tickSize >= 0.01 ? chosen.tickSize : 0.05;

  const liveLtp = await angelBrokerService
    .fetchLiveLtp('MCX', chosen.tradingsymbol, chosen.symboltoken, adminCtx)
    .catch(() => null);
  const ltp =
    liveLtp && Number.isFinite(liveLtp) && liveLtp > 0
      ? Number(liveLtp)
      : underlyingSpot > 0 && chosen.tradingsymbol === futContract.tradingsymbol
      ? underlyingSpot
      : null;
  const limitPrice = ltp ? roundToTick(ltp * (1 + params.limitBufferPct), tickSize) : 0;

  return {
    ok: true,
    contract: {
      exchange: 'MCX',
      tradingsymbol: chosen.tradingsymbol,
      symboltoken: chosen.symboltoken,
      lotSize: displayLotSize,
      tickSize,
      orderQuantityForApi,
      totalUnitsDisplay,
      quantityLabel: `${params.lockedLots} Lots (${totalUnitsDisplay} qty)`,
      limitPrice,
      ltp,
    },
  };
}

export async function getTradingViewWebhookConfig(): Promise<TradingViewWebhookConfigState> {
  try {
    const db = getAdminFirestore();
    const globalSnap = await db
      .collection(APP_CONFIG_COLLECTION)
      .doc(GLOBAL_ADMIN_SETTINGS_DOC_ID)
      .get();
    if (globalSnap.exists) {
      const data = globalSnap.data() || {};
      const tvField = data?.rule_sets?.new_rules_items?.tradingview_jay_ganesh_v3;
      if (typeof tvField === 'boolean') {
        cachedConfig = {
          liveExecutionEnabled: tvField,
          updatedBy:
            typeof data.updatedByUid === 'string'
              ? data.updatedByUid
              : cachedConfig.updatedBy,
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
      lastFirestoreError:
        lastFirestoreWriteError || sanitizeText(err?.message || err, 240),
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
  } catch (err) {
    const { errorMessage, errorCode } = extractFirestoreErrorDetails(err);
    console.error('[Webhook Firestore Write Error]', {
      path: `${APP_CONFIG_COLLECTION}/${TRADINGVIEW_CONFIG_DOC_ID}`,
      errorCode,
      errorMessage,
      rawError: err,
    });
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
         tradingsymbol, order_id, lots, quantity_label, execution_mode, is_test, dry_run,
         content_type, live_execution_enabled, candle_bucket, account_results_json,
         firestore_written, firestore_error
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
         quantity_label = excluded.quantity_label,
         execution_mode = excluded.execution_mode,
         is_test = excluded.is_test,
         dry_run = excluded.dry_run,
         live_execution_enabled = excluded.live_execution_enabled,
         account_results_json = excluded.account_results_json,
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
      record.quantity,
      record.executionMode,
      record.isTest ? 1 : 0,
      record.dryRun ? 1 : 0,
      record.contentType,
      record.liveExecutionEnabled ? 1 : 0,
      record.candleBucket,
      record.accountResults ? JSON.stringify(record.accountResults) : null,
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

function extractFirestoreErrorDetails(err: unknown): {
  errorMessage: string;
  errorCode: string | null;
} {
  const errorMessage =
    err instanceof Error
      ? err.message
      : typeof err === 'object' && err !== null && 'code' in err
        ? String((err as any).code)
        : String(err);
  const errorCode =
    typeof err === 'object' && err !== null && 'code' in err && (err as any).code != null
      ? String((err as any).code)
      : null;
  const normalizedMessage =
    errorMessage && errorMessage.trim() && errorMessage !== 'undefined'
      ? errorMessage.trim()
      : errorCode || 'Unknown Firestore error';
  return { errorMessage: normalizedMessage, errorCode };
}

function sanitizeForFirestore<T>(value: T): T {
  if (value === undefined) return null as unknown as T;
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    return value
      .filter((item) => item !== undefined)
      .map((item) => sanitizeForFirestore(item)) as unknown as T;
  }
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) {
    // Preserve Firestore sentinels (FieldValue.serverTimestamp(), Timestamp, Date, etc.)
    return value;
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (v !== undefined) {
      out[k] = sanitizeForFirestore(v);
    }
  }
  return out as T;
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
    const rawPayloadToStore: Record<string, unknown> = {
      id: record.id ?? '',
      timestamp: record.timestamp ?? '',
      timestampIso: record.timestampIso ?? new Date().toISOString(),
      createdAtMs: Number.isFinite(record.createdAtMs) ? record.createdAtMs : Date.now(),
      rawBody: record.rawBody ?? '',
      signal: record.signal ?? '',
      message: record.message ?? '',
      rawMessage: record.rawMessage ?? '',
      action: record.action ?? 'UNKNOWN',
      mappedAction: record.mappedAction ?? null,
      symbol: record.symbol ?? 'SENSEX',
      exchange: record.exchange ?? 'BFO',
      strategy: record.strategy ?? 'Jay-Ganesh V3',
      status: record.status ?? 'RECEIVED',
      executionStatus: record.executionStatus ?? record.status ?? 'RECEIVED',
      errorReason: record.errorReason ?? null,
      rejectionReason: record.rejectionReason ?? null,
      tradingsymbol: record.tradingsymbol ?? null,
      orderId: record.orderId ?? null,
      lots: typeof record.lots === 'number' && Number.isFinite(record.lots) ? record.lots : null,
      quantity: record.quantity ?? null,
      executionMode: record.executionMode ?? null,
      isTest: Boolean(record.isTest),
      dryRun: Boolean(record.dryRun),
      contentType: record.contentType ?? 'unknown',
      liveExecutionEnabled: Boolean(record.liveExecutionEnabled),
      candleBucket: record.candleBucket ?? '',
      ...(Array.isArray(record.accountResults) && record.accountResults.length > 0
        ? { accountResults: record.accountResults.slice(0, 25) }
        : {}),
      updatedAt: FieldValue.serverTimestamp(),
    };
    if (isInitialWrite) {
      rawPayloadToStore.createdAt = FieldValue.serverTimestamp();
    }
    const payloadToStore = sanitizeForFirestore(rawPayloadToStore);
    await docRef.set(payloadToStore, { merge: true });
    firestoreWritten = true;
    lastFirestoreWriteError = null;
  } catch (err) {
    const { errorMessage, errorCode } = extractFirestoreErrorDetails(err);
    console.error('[Webhook Firestore Write Error]', {
      path: `${WEBHOOK_LOGS_COLLECTION}/${record.id}`,
      errorCode,
      errorMessage,
      rawError: err,
    });
    const formatted =
      errorCode && !errorMessage.includes(errorCode)
        ? `${errorCode}: ${errorMessage}`
        : errorMessage;
    firestoreError = sanitizeText(formatted, 320) || 'Unknown Firestore write error';
    lastFirestoreWriteError = firestoreError;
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

function mapDocToWebhookLog(
  id: string,
  d: Record<string, any>
): TradingViewWebhookLogRecord {
  const status = (d.status || d.executionStatus || 'RECEIVED') as WebhookExecutionStatus;
  const errorReason = d.errorReason ?? d.rejectionReason ?? null;
  const message = String(d.message || d.rawMessage || '');
  const action = String(d.action || '');
  const symbol = String(d.symbol || 'SENSEX');
  const exchange = String(
    d.exchange ||
      (symbol.includes('NATURALGAS') || symbol.includes('CRUDEOIL') ? 'MCX' : 'BFO')
  );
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
    quantity: d.quantity ? String(d.quantity) : null,
    executionMode:
      d.executionMode === 'LIVE' ||
      d.executionMode === 'PAPER' ||
      d.executionMode === 'DRY_RUN'
        ? d.executionMode
        : null,
    isTest: Boolean(d.isTest),
    dryRun: Boolean(d.dryRun ?? d.isTest),
    contentType: String(d.contentType || ''),
    liveExecutionEnabled: Boolean(d.liveExecutionEnabled),
    candleBucket: String(d.candleBucket || ''),
    accountResults: Array.isArray(d.accountResults) ? d.accountResults : undefined,
    firestoreWritten:
      d.firestoreWritten !== undefined ? Boolean(d.firestoreWritten) : true,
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
    return rows.map((r) => {
      let accountResults: WebhookAccountExecutionResult[] | undefined;
      if (r.account_results_json) {
        try {
          const parsed = JSON.parse(r.account_results_json);
          if (Array.isArray(parsed)) accountResults = parsed;
        } catch {
          accountResults = undefined;
        }
      }
      return {
        id: String(r.id),
        timestamp: String(r.timestamp_ist || ''),
        timestampIso: String(r.timestamp_iso || ''),
        createdAtMs: Number(r.created_at_ms || 0),
        rawBody: String(r.raw_body || ''),
        signal: String(r.signal || ''),
        rawMessage: String(r.message || ''),
        message: String(r.message || ''),
        action: String(r.action || ''),
        mappedAction:
          r.mapped_action === 'CE' || r.mapped_action === 'PE' ? r.mapped_action : null,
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
        quantity: r.quantity_label ? String(r.quantity_label) : null,
        executionMode:
          r.execution_mode === 'LIVE' ||
          r.execution_mode === 'PAPER' ||
          r.execution_mode === 'DRY_RUN'
            ? r.execution_mode
            : null,
        isTest: Boolean(r.is_test),
        dryRun: Boolean(r.dry_run || r.is_test),
        contentType: String(r.content_type || ''),
        liveExecutionEnabled: Boolean(r.live_execution_enabled),
        candleBucket: String(r.candle_bucket || ''),
        accountResults,
        firestoreWritten: Boolean(r.firestore_written),
        firestoreError: r.firestore_error ? String(r.firestore_error) : null,
      };
    });
  } catch {
    return [];
  }
}

export async function getRecentWebhookLogs(
  limit = 15
): Promise<TradingViewWebhookLogRecord[]> {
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
  } catch (err) {
    const { errorMessage, errorCode } = extractFirestoreErrorDetails(err);
    console.error('[Webhook Firestore Read Error]', {
      path: WEBHOOK_LOGS_COLLECTION,
      errorCode,
      errorMessage,
      rawError: err,
    });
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

/**
 * Full Live TradingView Webhook Pipeline:
 * 1. Parse raw body safely (text/plain or application/json, Unicode/Hindi supported).
 * 2. Log incoming POST hit immediately to Firestore `webhook_logs` (before auth/rules).
 * 3. Authenticate `secret` against `TV_WEBHOOK_SECRET` (timing-safe; 401 + `REJECTED_AUTH` on fail).
 * 4. Separate Dry-Run (`dryRun: true`, `test: true`, or `action: "TEST"`) → `TEST_OK` (no order).
 * 5. Sequential Fail-Closed Gate Checks on FRESH uncached Firestore state:
 *    - Gate 1: Master Switch (`BLOCKED_ADMIN_OFF`)
 *    - Gate 2: Market Hours (`BLOCKED_MARKET_CLOSED` — BFO 09:15–15:30 IST, MCX 09:00–23:30 IST)
 *    - Gate 3: 1-Minute Atomic Idempotency Lock (`BLOCKED_DUPLICATE`)
 *    - Gate 4: Active Independent Rules & Risk Limits (`BLOCKED_RULE_<NAME>`)
 * 6. Dynamic Scrip Master Contract & Lot Resolution (`BFO` / `MCX`, `LIMIT` with 0.5–1% buffer).
 * 7. Multi-Account Subscriber Fan-Out with per-account `try/catch` isolation & static IP routing.
 * 8. Write final result (`ORDER_PLACED` / `ORDER_FAILED` / `BLOCKED_*`) back to `webhook_logs`.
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
    orderId: string | null;
    quantity: string | null;
    errorReason: string | null;
    rejectionReason: string | null;
    accountResults?: WebhookAccountExecutionResult[];
    firestoreWritten: boolean;
    firestoreError: string | null;
    log: TradingViewWebhookLogRecord;
  };
}> {
  const now = new Date();
  const createdAtMs = now.getTime();
  const timestamp = formatISTTimestamp(now);
  const timestampIso = now.toISOString();
  const istParts = getISTParts(now);
  const candleBucket = istParts.candleBucket5m;
  const logId = `tv_${createdAtMs}_${crypto.randomBytes(4).toString('hex')}`;
  const contentType = sanitizeText(params.contentType || 'unknown', 80);

  const parsed = parseTradingViewWebhookRawBody(params.rawInput);
  const payload = parsed.payload;

  const action = sanitizeText(payload?.action, 40).toUpperCase();
  const isTruthyFlag = (val: unknown): boolean => {
    if (val === true || val === 1) return true;
    const s = String(val ?? '').trim().toLowerCase();
    return s === 'true' || s === '1';
  };
  const isDryRunFlag =
    isTruthyFlag(payload?.dryRun) ||
    isTruthyFlag(payload?.dryrun) ||
    isTruthyFlag(payload?.dry_run);
  const isTestFlag = isTruthyFlag(payload?.test);
  const isDryRun = isDryRunFlag || isTestFlag || action === 'TEST';

  const rawMessage = sanitizeText(payload?.message, 280);
  const rawSymbolInput = sanitizeText(payload?.symbol || '', 48).toUpperCase();
  const rawExchangeInput = sanitizeText(payload?.exchange || '', 24).toUpperCase();
  const strategy =
    sanitizeText(payload?.strategy || 'Jay-Ganesh V3', 64) || 'Jay-Ganesh V3';

  const inferredDefaultExchange =
    rawSymbolInput.includes('NATURALGAS') || rawSymbolInput.includes('CRUDEOIL')
      ? 'MCX'
      : /BANKNIFTY|NIFTY/.test(rawSymbolInput)
      ? 'NFO'
      : 'BFO';
  const normalizedTarget = normalizeWebhookInstrument(
    rawSymbolInput || 'SENSEX',
    rawExchangeInput || inferredDefaultExchange
  );
  const mappedAction = mapTradingViewSignalDirection(
    action,
    rawMessage || parsed.redactedRawBody
  );
  const signalLabel = `${
    action || (mappedAction ? `BUY_${mappedAction}` : 'ALERT')
  } · ${normalizedTarget.symbol} (${normalizedTarget.exchange})`;

  // STEP 0: Log EVERY incoming POST hit to `webhook_logs` BEFORE auth, rules, or broker calls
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
      quantity: null,
      executionMode: isDryRun ? 'DRY_RUN' : null,
      isTest: isDryRun,
      dryRun: isDryRun,
      contentType,
      liveExecutionEnabled: isTradingViewJayGaneshRuleEnabled(),
      candleBucket,
    },
    true
  );

  console.log(
    `[TV_WEBHOOK][STEP=RECEIVED] logId=${logId} symbol=${normalizedTarget.symbol} exchange=${normalizedTarget.exchange} action=${action || 'UNKNOWN'} mappedAction=${mappedAction || 'NONE'} dryRun=${isDryRun} firestoreWritten=${Boolean(currentLog.firestoreWritten)}`
  );

  let hasFinalized = false;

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
    hasFinalized = true;

    console.log(
      `[TV_WEBHOOK][STEP=ORDER_RESULT] logId=${logId} httpStatus=${httpStatus} status=${currentLog.status} symbol=${currentLog.symbol} exchange=${currentLog.exchange} tradingsymbol=${currentLog.tradingsymbol || 'NONE'} orderId=${currentLog.orderId || 'NONE'} firestoreWritten=${Boolean(currentLog.firestoreWritten)} reason=${nextReason || 'NONE'}`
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
        orderId: currentLog.orderId,
        quantity: currentLog.quantity,
        errorReason: currentLog.errorReason,
        rejectionReason: currentLog.rejectionReason,
        ...(currentLog.accountResults ? { accountResults: currentLog.accountResults } : {}),
        firestoreWritten: Boolean(currentLog.firestoreWritten),
        firestoreError: currentLog.firestoreError || null,
        log: currentLog,
      },
    };
  };

  try {
  // STEP 1: Secret Authentication (`REJECTED_AUTH`, HTTP 401 / 503 if unset)
  const providedSecret =
    (payload?.secret !== undefined && String(payload.secret).trim() !== ''
      ? payload.secret
      : undefined) ??
    params.headerSecret ??
    params.querySecret ??
    '';

  const authCheck = await verifyTradingViewSecret(providedSecret);
  if (!authCheck.ok) {
    return await finalize(
      authCheck.statusCode,
      false,
      {
        status: 'REJECTED_AUTH',
        errorReason: authCheck.error || 'Unauthorized: Webhook secret validation failed.',
      },
      authCheck.errorCode
    );
  }

  // Transition durable status: RECEIVED -> PROCESSING
  currentLog = await upsertWebhookLog(
    {
      ...currentLog,
      status: 'PROCESSING',
      executionStatus: 'PROCESSING',
    },
    false
  );

  // STEP 2: Dry-Run Separation (`dryRun: true`, `test: true`, or `action: "TEST"`)
  const gateState = await fetchFreshWebhookGateState();
  if (isDryRun) {
    return await finalize(200, true, {
      status: 'TEST_OK',
      executionMode: 'DRY_RUN',
      lots: gateState.lockedLots,
      quantity: `${gateState.lockedLots} Lots (dry-run)`,
      liveExecutionEnabled: gateState.tradingViewRuleEnabled,
      errorReason: `Dry-run verified (${normalizedTarget.symbol} ${normalizedTarget.exchange} · locked ${gateState.lockedLots} lots · no broker order placed).`,
    });
  }

  // Validate action mapping & target instrument before claiming idempotency lock
  if (!mappedAction) {
    return await finalize(202, false, {
      status: 'BLOCKED_RULE_UNMAPPED_SIGNAL',
      liveExecutionEnabled: gateState.tradingViewRuleEnabled,
      errorReason:
        'Alert did not match BUY_CE / "खरीद लो" / "Buy Alert" or BUY_PE / "बेच दो" / "Sell Alert".',
    });
  }

  if (!normalizedTarget.supported) {
    return await finalize(200, false, {
      status: 'BLOCKED_RULE_UNSUPPORTED_SYMBOL',
      liveExecutionEnabled: gateState.tradingViewRuleEnabled,
      errorReason:
        normalizedTarget.reason ||
        `Unsupported webhook symbol "${normalizedTarget.rawSymbol}" (exchange: "${normalizedTarget.exchange}").`,
    });
  }

  // PART D.9: Extract optional signalPrice, ADX, VWAP, trend metadata for anti-loss filters
  const toOptNum = (v: unknown): number | null => {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? n : null;
  };
  const incomingSignalPrice =
    toOptNum(payload?.signalPrice) ??
    toOptNum(payload?.signal_price) ??
    toOptNum(payload?.entryPrice) ??
    toOptNum(payload?.price) ??
    toOptNum(payload?.close);
  const incomingAdx = toOptNum(payload?.adx);
  const incomingVwap = toOptNum(payload?.vwap);
  const incomingTrend = sanitizeText(payload?.trend, 24) || null;
  const incomingStopLoss =
    toOptNum((payload as any)?.sl) ??
    toOptNum((payload as any)?.stopLoss) ??
    toOptNum((payload as any)?.stop_loss) ??
    toOptNum((payload as any)?.slPrice);

  // Fail-closed if Firestore config cannot be read AND no last known valid config exists
  if (!gateState.configAvailable) {
    return await finalize(200, false, {
      status: 'BLOCKED_RULE_CONFIG_UNAVAILABLE',
      liveExecutionEnabled: gateState.tradingViewRuleEnabled,
      errorReason:
        gateState.configUnavailableReason ||
        'Unified strategy configuration (admin_config/trading_strategy) is unavailable. Execution halted fail-closed.',
    });
  }

  // Per-symbol override resolution (lot multiplier & max allowed slippage %)
  const symbolOverride = resolveSymbolEffectiveLotsAndSlippage(
    gateState.globalStrategy,
    normalizedTarget.symbol,
    gateState.maxAllowedLotsCap
  );
  const effectiveSignalLots = gateState.globalStrategy.applyToAllEngines
    ? symbolOverride.effectiveLots
    : gateState.lockedLots;

  // STEP 3 — GATE 1: Master Switch (`masterAutoTrading === true`)
  if (!gateState.masterAutoTrading) {
    return await finalize(200, false, {
      status: 'BLOCKED_ADMIN_OFF',
      liveExecutionEnabled: gateState.tradingViewRuleEnabled,
      lots: effectiveSignalLots,
      errorReason:
        'Master Auto-Trading switch is OFF in Admin Settings (`masterAutoTrading !== true`). Order aborted fail-closed.',
    });
  }

  // STEP 4 — GATE 2: Market Hours (IST Mon–Fri: BFO/NFO 09:15–15:30, MCX 09:00–23:30)
  const marketStatus = isExchangeMarketOpenIST(normalizedTarget.exchange, now);
  if (!marketStatus.open) {
    return await finalize(200, false, {
      status: 'BLOCKED_MARKET_CLOSED',
      liveExecutionEnabled: gateState.tradingViewRuleEnabled,
      lots: effectiveSignalLots,
      errorReason: marketStatus.reason,
    });
  }

  // Mandatory Hard Square-Off Cutoff (15:15 IST NSE/BSE index options, 23:15 IST MCX Natural Gas)
  const clockIst = getIstClockParts(now);
  const cutoffHhmm =
    normalizedTarget.exchange === 'MCX'
      ? gateState.globalStrategy.hardSquareOffMcxIst || '23:15'
      : gateState.globalStrategy.hardSquareOffIndexIst || '15:15';
  const [cutH, cutM] = cutoffHhmm.split(':').map((v) => Number(v));
  const cutoffMin = (Number.isFinite(cutH) ? cutH : 15) * 60 + (Number.isFinite(cutM) ? cutM : 15);
  if (clockIst.minutesOfDay >= cutoffMin) {
    return await finalize(200, false, {
      status: 'BLOCKED_AFTER_HARD_SQUAREOFF',
      liveExecutionEnabled: gateState.tradingViewRuleEnabled,
      lots: effectiveSignalLots,
      errorReason: `New ${normalizedTarget.exchange} entry blocked after mandatory ${cutoffHhmm} IST daily hard square-off (now ${clockIst.hhmm} IST).`,
    });
  }

  // PART D.9: No-Trade Zones (09:15–09:25 IST, optional 12:00–13:15 IST) & Trend Confirmation (ADX > 20 / VWAP)
  const zoneAndTrend = checkWebhookNoTradeZoneAndTrend({
    now,
    exchange: normalizedTarget.exchange,
    mappedAction,
    adx: incomingAdx,
    vwap: incomingVwap,
    signalPrice: incomingSignalPrice,
    trend: incomingTrend,
  });
  if (!zoneAndTrend.allowed) {
    return await finalize(200, false, {
      status: zoneAndTrend.status || 'BLOCKED_NO_TRADE_ZONE',
      liveExecutionEnabled: gateState.tradingViewRuleEnabled,
      lots: effectiveSignalLots,
      errorReason: zoneAndTrend.reason || 'Blocked by time-of-day / sideways market filter.',
    });
  }

  // STEP 5 — GATE 3: Atomic 1-Minute Idempotency / Duplicate Guard (`webhook_locks/{key}`)
  const lockCheck = await acquireWebhookIdempotencyLock({
    symbol: normalizedTarget.symbol,
    exchange: normalizedTarget.exchange,
    action: `BUY_${mappedAction}`,
    createdAtMs,
    logId,
  });
  if (!lockCheck.acquired) {
    return await finalize(200, false, {
      status: 'BLOCKED_DUPLICATE',
      liveExecutionEnabled: gateState.tradingViewRuleEnabled,
      lots: effectiveSignalLots,
      errorReason:
        lockCheck.duplicateReason ||
        `Duplicate signal ignored within 1-minute window (${lockCheck.lockKey}).`,
    });
  }

  // STEP 6 — GATE 4: Independent Active Rules & Risk Limits (from unified admin_config/trading_strategy)
  if (!gateState.tradingViewRuleEnabled) {
    return await finalize(200, false, {
      status: 'BLOCKED_RULE_TRADINGVIEW_OFF',
      liveExecutionEnabled: false,
      lots: effectiveSignalLots,
      errorReason:
        'TradingView Webhook rule (`tradingview_jay_ganesh_v3`) is OFF (Log-Only Mode). Enable it in Settings Console to place live orders.',
    });
  }

  if (gateState.globalTradingMode !== 'LIVE') {
    return await finalize(200, false, {
      status: 'BLOCKED_RULE_PAPER_MODE',
      executionMode: 'PAPER',
      liveExecutionEnabled: true,
      lots: effectiveSignalLots,
      errorReason:
        'Master Trading Mode is set to PAPER. Real Angel One SmartAPI orders are strictly blocked until switched to LIVE.',
    });
  }

  const riskMetrics = getTodayAdminRiskMetrics(
    istParts.dateStr,
    gateState.globalStrategy.estimatedChargesBufferPct
  );

  // Daily Loss Limit check: skipped ONLY when enforceDailyLossLimit === false.
  // Counts realized + open MTM P&L minus estimated brokerage/charges buffer.
  if (
    gateState.enforceDailyLossLimit &&
    riskMetrics.netDayMtmInr <= -Math.abs(gateState.dailyMaxLossInr)
  ) {
    return await finalize(200, false, {
      status: 'BLOCKED_RULE_DAILY_LOSS_LIMIT',
      liveExecutionEnabled: true,
      lots: effectiveSignalLots,
      errorReason: `Daily loss limit breached (net MTM ₹${riskMetrics.netDayMtmInr} [realized ₹${riskMetrics.realizedDailyPnl} + open ₹${riskMetrics.openMtmPnl} - charges ₹${riskMetrics.estimatedChargesInr}] <= -₹${gateState.dailyMaxLossInr}).`,
    });
  }

  // Profit-target check: skipped whenever disableDailyTargetCap === true (Uncapped Upside)
  if (
    !gateState.disableDailyTargetCap &&
    gateState.pauseAfterTarget &&
    riskMetrics.netDayMtmInr >= gateState.dailyProfitTargetInr
  ) {
    return await finalize(200, false, {
      status: 'BLOCKED_RULE_PROFIT_TARGET_LOCKED',
      liveExecutionEnabled: true,
      lots: effectiveSignalLots,
      errorReason: `Daily profit target achieved (net MTM ₹${riskMetrics.netDayMtmInr} >= ₹${gateState.dailyProfitTargetInr}). New entries locked.`,
    });
  }

  // Global Trailing Profit-Lock: once net day MTM exceeds +2R (configurable), trail & lock 50% of peak intraday profit
  const profitLockCheck = adminTradingStrategyStore.evaluateGlobalProfitLock(
    istParts.dateStr,
    riskMetrics.netDayMtmInr,
    gateState.globalStrategy
  );
  if (profitLockCheck.breached) {
    return await finalize(200, false, {
      status: 'BLOCKED_RULE_TRAILING_PROFIT_LOCK',
      liveExecutionEnabled: true,
      lots: effectiveSignalLots,
      errorReason: `Global Trailing Profit-Lock triggered (net MTM ₹${riskMetrics.netDayMtmInr} <= locked floor ₹${profitLockCheck.lockedFloorInr}, ${gateState.globalStrategy.profitLockPct}% of peak ₹${profitLockCheck.peakNetMtmInr}).`,
    });
  }

  // Persistent Daily Combined MTM Profit Lock check (Firestore `daily_profit_lock/{uid}_{YYYY-MM-DD}`)
  const adminLockUid = String(process.env.ADMIN_EMAIL || 'vrajoriya@gmail.com')
    .trim()
    .toLowerCase();
  const dailyProfitLockGate = await checkDailyProfitLockBlocked(adminLockUid, istParts.dateStr);
  if (dailyProfitLockGate.blocked) {
    console.warn(
      `[TV_WEBHOOK][DAILY_PROFIT_LOCK_BLOCKED] logId=${logId} docId=${dailyProfitLockGate.state.docId} msg="Blocked: Daily profit lock already triggered for today" peakDailyMtm=${dailyProfitLockGate.state.peakDailyMtm.toFixed(2)} floorDailyMtm=${dailyProfitLockGate.state.floorDailyMtm}`
    );
    return await finalize(200, false, {
      status: 'BLOCKED_RULE_DAILY_PROFIT_LOCK',
      liveExecutionEnabled: true,
      lots: effectiveSignalLots,
      errorReason: 'Blocked: Daily profit lock already triggered for today',
    });
  }

  if (riskMetrics.openPositionsCount >= gateState.maxOpenPositions) {
    return await finalize(200, false, {
      status: 'BLOCKED_RULE_MAX_OPEN_POSITIONS',
      liveExecutionEnabled: true,
      lots: effectiveSignalLots,
      errorReason: `Max open positions limit reached (${riskMetrics.openPositionsCount}/${gateState.maxOpenPositions}).`,
    });
  }

  if (gateState.monotonicTslEnforced && !gateState.trailingSlEnabled) {
    return await finalize(200, false, {
      status: 'BLOCKED_RULE_TSL_CONFIG',
      liveExecutionEnabled: true,
      lots: effectiveSignalLots,
      errorReason:
        'Monotonic Trailing Stop-Loss is required by strategy rules, but Trailing SL is disabled in Global Settings.',
    });
  }

  // PART B.5: Respect Admin / Auto-Pause weak-engine PAPER mode
  const explicitTargetEngine = String(
    (payload as any)?.engine_id || (payload as any)?.engine || (payload as any)?.strategy || ''
  )
    .toUpperCase()
    .trim();
  const isGammaWebhookTarget =
    explicitTargetEngine === 'GAMMA_BLAST_ENGINE' || explicitTargetEngine.includes('GAMMA_BLAST');
  if (isGammaWebhookTarget && isEnginePausedToPaper('gamma_blast_engine')) {
    return await finalize(200, false, {
      status: 'BLOCKED_RULE_PAPER_MODE',
      executionMode: 'PAPER',
      liveExecutionEnabled: true,
      lots: effectiveSignalLots,
      errorReason:
        'Gamma Blast Engine is currently in PAPER mode (auto-paused or manually paused in Engine Performance panel).',
    });
  }
  if (isEnginePausedToPaper('tradingview_jay_ganesh_v3')) {
    return await finalize(200, false, {
      status: 'BLOCKED_RULE_PAPER_MODE',
      executionMode: 'PAPER',
      liveExecutionEnabled: true,
      lots: effectiveSignalLots,
      errorReason:
        'TradingView Jay-Ganesh V3 engine is currently in PAPER mode (auto-paused or manually paused in Engine Performance panel).',
    });
  }

  // Anti-whipsaw protection from unified Global Strategy & Risk Console (plus legacy cooldown check)
  const globalAntiWhipsaw = adminTradingStrategyStore.getAntiWhipsawStatus(istParts.dateStr);
  if (globalAntiWhipsaw.isCoolingDown) {
    return await finalize(200, false, {
      status: 'BLOCKED_ENGINE_COOLDOWN',
      liveExecutionEnabled: true,
      lots: effectiveSignalLots,
      errorReason: `Anti-whipsaw cooldown active (${globalAntiWhipsaw.remainingMinutes} min remaining after ${globalAntiWhipsaw.consecutiveSls}/${globalAntiWhipsaw.maxConsecutiveSls} consecutive SLs).`,
    });
  }
  const engineCooldown = getEngineCooldownStatus('tradingview_jay_ganesh_v3');
  if (engineCooldown.isCoolingDown) {
    return await finalize(200, false, {
      status: 'BLOCKED_ENGINE_COOLDOWN',
      liveExecutionEnabled: true,
      lots: effectiveSignalLots,
      errorReason: `TradingView engine is in ${engineCooldown.remainingMinutes}-min cooldown after ${engineCooldown.consecutiveLosses} consecutive stop-losses.`,
    });
  }

  // STEP 7: Resolve Dynamic Angel One SmartAPI Contract, Quantity & Protective LIMIT Price
  let resolvedContract: ResolvedWebhookContract;
  try {
    const resolution = await resolveWebhookSmartApiContract({
      target: normalizedTarget,
      mappedAction,
      lockedLots: effectiveSignalLots,
      limitBufferPct: gateState.limitBufferPct,
    });
    if (!resolution.ok) {
      console.log(
        `[TV_WEBHOOK][STEP=SCRIP_RESOLVED] logId=${logId} ok=false symbol=${normalizedTarget.symbol} exchange=${normalizedTarget.exchange} reason=${resolution.error}`
      );
      console.error(
        `[TV_WEBHOOK][ERROR] logId=${logId} stage=SCRIP_RESOLVE symbol=${normalizedTarget.symbol} exchange=${normalizedTarget.exchange} reason=${resolution.error}`
      );
      return await finalize(200, false, {
        status: 'FAILED',
        executionMode: 'LIVE',
        liveExecutionEnabled: true,
        lots: effectiveSignalLots,
        errorReason: resolution.error,
      });
    }
    resolvedContract = resolution.contract;
    console.log(
      `[TV_WEBHOOK][STEP=SCRIP_RESOLVED] logId=${logId} ok=true symbol=${normalizedTarget.symbol} exchange=${resolvedContract.exchange} tradingsymbol=${resolvedContract.tradingsymbol} token=${resolvedContract.symboltoken} qty=${resolvedContract.totalUnitsDisplay}`
    );
    console.log(
      `[TV_WEBHOOK][STEP=LTP_FETCHED] logId=${logId} ok=${resolvedContract.ltp !== null && resolvedContract.ltp > 0} tradingsymbol=${resolvedContract.tradingsymbol} ltp=${resolvedContract.ltp ?? 'NULL'} limitPrice=${resolvedContract.limitPrice}`
    );
  } catch (err: any) {
    const errReason = sanitizeText(
      err?.message || 'Failed to resolve Angel One SmartAPI contract token.',
      10000
    );
    console.log(
      `[TV_WEBHOOK][STEP=SCRIP_RESOLVED] logId=${logId} ok=false symbol=${normalizedTarget.symbol} exchange=${normalizedTarget.exchange} reason=${errReason}`
    );
    console.error(
      `[TV_WEBHOOK][ERROR] logId=${logId} stage=SCRIP_RESOLVE symbol=${normalizedTarget.symbol} exchange=${normalizedTarget.exchange} reason=${errReason}`
    );
    return await finalize(200, false, {
      status: 'FAILED',
      executionMode: 'LIVE',
      liveExecutionEnabled: true,
      lots: effectiveSignalLots,
      errorReason: errReason,
    });
  }

  // Per-symbol max allowed slippage guard (NIFTY, BANKNIFTY, SENSEX, NATURALGAS1!)
  if (incomingSignalPrice !== null && resolvedContract.ltp !== null && resolvedContract.ltp > 0) {
    const slippagePct =
      Math.abs(resolvedContract.ltp - incomingSignalPrice) / incomingSignalPrice * 100;
    if (slippagePct > symbolOverride.maxSlippagePct) {
      return await finalize(200, false, {
        status: 'SKIPPED_HIGH_SLIPPAGE',
        executionMode: 'LIVE',
        liveExecutionEnabled: true,
        lots: effectiveSignalLots,
        tradingsymbol: resolvedContract.tradingsymbol,
        errorReason: `SKIPPED_HIGH_SLIPPAGE (${slippagePct.toFixed(2)}% > max ${symbolOverride.maxSlippagePct}% for ${symbolOverride.managedSymbol}; signal ₹${incomingSignalPrice}, live ₹${resolvedContract.ltp})`,
      });
    }
  }

  // STEP 8: Multi-Account Subscriber Fan-Out (isolated per-account try/catch; strict proxy/static IP routing)
  const eligibleAccounts = await getEligibleExecutionAccountsFresh(
    gateState.masterAutoTrading,
    gateState.globalTradingMode
  );
  const accountResults: WebhookAccountExecutionResult[] = [];
  const placedOrderIds: string[] = [];

  const isTransientEntryError = (errCode?: string | null, msg?: string | null): boolean => {
    const combined = `${String(errCode || '')} ${String(msg || '')}`;
    return /ECONNRESET|ETIMEDOUT|EPIPE|EAI_AGAIN|socket hang up|timeout|SMARTAPI_NETWORK_ERROR|\b429\b|\b50[0234]\b|rate.?limit/i.test(
      combined
    );
  };

  let adminAutoHealAttempted = false;
  let anySlProtected = false;
  let anyTslActive = false;

  for (const acct of eligibleAccounts) {
    const pinnedIp =
      acct.role === 'SUBSCRIBER'
        ? getPinnedProxyExpectedIp(acct.clientCode, acct.subscriberEmail)
        : null;
    try {
      // Fail-closed per-account Daily Profit Lock check immediately before placing any entry order
      const acctLockUid = acct.subscriberEmail || acct.subscriberId || acct.account;
      const acctLockCheck = await checkDailyProfitLockBlocked(acctLockUid, istParts.dateStr);
      if (acctLockCheck.blocked) {
        console.warn(
          `[TV_WEBHOOK][DAILY_PROFIT_LOCK_BLOCKED] logId=${logId} account=${acct.account} docId=${acctLockCheck.state.docId} msg="Blocked: Daily profit lock already triggered for today"`
        );
        accountResults.push({
          account: acct.account,
          role: acct.role,
          clientId: acct.clientCode || (acct.role === 'ADMIN' ? 'ADMIN' : null),
          proxyIpUsed: pinnedIp,
          orderStatus: 'ORDER_FAILED',
          status: 'ORDER_FAILED',
          orderId: null,
          tradingsymbol: resolvedContract.tradingsymbol,
          quantity: resolvedContract.totalUnitsDisplay,
          errorCode: 'DAILY_PROFIT_LOCK_HALTED',
          message: 'Blocked: Daily profit lock already triggered for today',
        });
        continue;
      }

      // Auto-heal expired/missing ADMIN SmartAPI session once via Vault (preserves syncVerifiedAdminSession)
      if (acct.role === 'ADMIN' && !angelBrokerService.hasVerifiedLiveSession()) {
        if (!adminAutoHealAttempted) {
          adminAutoHealAttempted = true;
          console.log(
            `[TV_WEBHOOK][SESSION_AUTO_HEAL] clientCode=${acct.clientCode || 'ADMIN'} reason=Admin SmartAPI session missing/expired`
          );
          await angelAutoSessionManager
            .autoLoginFromVault('WEBHOOK_AUTO_HEAL')
            .catch((healErr) => {
              console.error(
                `[TV_WEBHOOK][ERROR] stage=SESSION_AUTO_HEAL symbol=${resolvedContract.tradingsymbol} reason=${
                  healErr?.message || String(healErr)
                }`
              );
              return null;
            });
        }
      }

      // Ensure subscriber SmartAPI JWT session is live before ordering (strict proxy / static IP enforced)
      if (
        acct.role === 'SUBSCRIBER' &&
        acct.subscriberEmail &&
        !angelBrokerService.hasVerifiedSubscriberSession(acct.subscriberEmail)
      ) {
        await angelBrokerService.ensureSubscriberSessionLive(acct.subscriberEmail).catch((err) => {
          console.error(
            `[TV_WEBHOOK][SUBSCRIBER_SESSION_ERROR] ${acct.clientCode || acct.account}: ${
              err?.message || err
            }`
          );
          return false;
        });
      }

      // ENTRY EXECUTION GUARDS (BUY entries only; SELL/exit/SL orders remain immediate & untouched)
      const entryGuards = angelBrokerService.getEntryExecutionGuards();
      const depthQuote = await angelBrokerService.fetchEntryDepthQuote(
        resolvedContract.exchange,
        resolvedContract.symboltoken,
        acct.ctx
      );
      if (!depthQuote.ok || depthQuote.ltp <= 0) {
        const quoteErrMsg = 'SKIPPED: Failed to fetch live option quote';
        console.warn(
          `${quoteErrMsg} | logId=${logId} | symbol=${resolvedContract.tradingsymbol} | token=${resolvedContract.symboltoken} | reason=${depthQuote.reason || 'invalid quote'}`
        );
        accountResults.push({
          account: acct.account,
          role: acct.role,
          clientId: acct.clientCode || (acct.role === 'ADMIN' ? 'ADMIN' : null),
          proxyIpUsed: pinnedIp,
          orderStatus: 'ORDER_FAILED',
          status: 'ORDER_FAILED',
          orderId: null,
          tradingsymbol: resolvedContract.tradingsymbol,
          quantity: resolvedContract.totalUnitsDisplay,
          errorCode: 'ENTRY_GUARD_QUOTE_FAILED',
          message: quoteErrMsg,
        });
        continue;
      }

      const liveSpread = Number((depthQuote.bestAsk - depthQuote.bestBid).toFixed(2));
      if (entryGuards.enableSpreadGuard) {
        const maxAllowedSpread =
          resolvedContract.exchange === 'MCX'
            ? entryGuards.maxSpreadMcx
            : entryGuards.maxSpreadIndex;
        if (liveSpread > maxAllowedSpread) {
          const spreadErrMsg = `SKIPPED: High bid-ask spread (spread=₹${liveSpread.toFixed(2)}, max=₹${maxAllowedSpread.toFixed(2)}, bid=₹${depthQuote.bestBid.toFixed(2)}, ask=₹${depthQuote.bestAsk.toFixed(2)})`;
          console.warn(
            `${spreadErrMsg} | logId=${logId} | symbol=${resolvedContract.tradingsymbol} | token=${resolvedContract.symboltoken}`
          );
          accountResults.push({
            account: acct.account,
            role: acct.role,
            clientId: acct.clientCode || (acct.role === 'ADMIN' ? 'ADMIN' : null),
            proxyIpUsed: pinnedIp,
            orderStatus: 'ORDER_FAILED',
            status: 'ORDER_FAILED',
            orderId: null,
            tradingsymbol: resolvedContract.tradingsymbol,
            quantity: resolvedContract.totalUnitsDisplay,
            errorCode: 'ENTRY_GUARD_HIGH_SPREAD',
            message: spreadErrMsg,
          });
          continue;
        }
      }

      const entryOrderType: 'LIMIT' | 'MARKET' = entryGuards.useLimitEntry
        ? 'LIMIT'
        : resolvedContract.limitPrice > 0
        ? 'LIMIT'
        : 'MARKET';
      const entryLimitPrice = entryGuards.useLimitEntry
        ? roundToTick(depthQuote.ltp + entryGuards.limitEntryBuffer, resolvedContract.tickSize || 0.05)
        : resolvedContract.limitPrice;

      if (entryGuards.useLimitEntry) {
        console.log(
          `[ENTRY_GUARD] Placing LIMIT BUY | token=${resolvedContract.symboltoken} | ltp=${depthQuote.ltp.toFixed(2)} | bid=${depthQuote.bestBid.toFixed(2)} | ask=${depthQuote.bestAsk.toFixed(2)} | spread=${liveSpread.toFixed(2)} | limitPrice=${entryLimitPrice.toFixed(2)}`
        );
      }

      const ENTRY_MAX_RETRIES = 2;
      let orderRes: Awaited<ReturnType<typeof angelBrokerService.placeOrderLive>> | null = null;
      for (let attempt = 0; attempt <= ENTRY_MAX_RETRIES; attempt++) {
        try {
          orderRes = await angelBrokerService.placeOrderLive(
            {
              symbol: resolvedContract.tradingsymbol,
              symboltoken: resolvedContract.symboltoken,
              side: 'BUY',
              quantity: resolvedContract.orderQuantityForApi,
              lots: effectiveSignalLots,
              exchange: resolvedContract.exchange,
              variety: 'NORMAL',
              producttype: 'INTRADAY',
              duration: 'DAY',
              ordertype: entryOrderType,
              price: entryOrderType === 'LIMIT' && entryLimitPrice > 0 ? entryLimitPrice : undefined,
              orderPurpose: 'ENTRY',
              entryGuardApplied: true,
            },
            acct.ctx
          );
          if (orderRes.success && orderRes.orderId) {
            break;
          }
          if (
            attempt < ENTRY_MAX_RETRIES &&
            isTransientEntryError(orderRes.errorCode, orderRes.message)
          ) {
            console.warn(
              `[TV_WEBHOOK][ENTRY_RETRY] symbol=${resolvedContract.tradingsymbol} attempt=${attempt + 1}/${ENTRY_MAX_RETRIES} errorCode=${orderRes.errorCode || 'TRANSIENT'} reason=${orderRes.message || 'transient error'}`
            );
            await new Promise((r) => setTimeout(r, 1000));
            continue;
          }
          break;
        } catch (attemptErr: any) {
          const errMsg = attemptErr?.message || String(attemptErr);
          const errCode = attemptErr?.code || attemptErr?.errorCode || 'EXECUTION_EXCEPTION';
          if (attempt < ENTRY_MAX_RETRIES && isTransientEntryError(errCode, errMsg)) {
            console.warn(
              `[TV_WEBHOOK][ENTRY_RETRY] symbol=${resolvedContract.tradingsymbol} attempt=${attempt + 1}/${ENTRY_MAX_RETRIES} errorCode=${errCode} reason=${errMsg}`
            );
            await new Promise((r) => setTimeout(r, 1000));
            continue;
          }
          throw attemptErr;
        }
      }

      if (!orderRes) {
        throw new Error('Entry order placement returned empty result after retries.');
      }

      const resolvedClientId =
        orderRes.clientCode || acct.clientCode || (acct.role === 'ADMIN' ? 'ADMIN' : null);
      const resolvedProxyIpUsed =
        orderRes.proxyIpUsed || (acct.role === 'SUBSCRIBER' && !orderRes.success ? null : pinnedIp);

      if (orderRes.success && orderRes.orderId) {
        let confirmedFillPrice = 0;
        let confirmedFilledQty = 0;
        let slippageTag = '';

        // Auto-Cancel Stale Unfilled LIMIT Entry: poll up to limitCancelTimeoutSec before placing SL
        if (entryOrderType === 'LIMIT') {
          const fillCheck = await angelBrokerService.pollAndAutoCancelLimitEntry(
            orderRes.orderId,
            entryGuards.limitCancelTimeoutSec,
            'NORMAL',
            acct.ctx,
            {
              symbol: orderRes.tradingsymbol || resolvedContract.tradingsymbol,
              expectedLtp: depthQuote.ltp,
              limitPrice: entryLimitPrice,
            }
          );
          if (!fillCheck.filled) {
            const failCode = fillCheck.cancelledByTimeout
              ? 'LIMIT_CANCELLED_TIMEOUT'
              : 'ENTRY_ORDER_UNFILLED';
            const failMsg = sanitizeText(
              fillCheck.reason ||
                `CANCELLED: Unfilled LIMIT entry timed out after ${entryGuards.limitCancelTimeoutSec}s`,
              10000
            );
            accountResults.push({
              account: acct.account,
              role: acct.role,
              clientId: resolvedClientId,
              proxyIpUsed: resolvedProxyIpUsed,
              orderStatus: 'ORDER_FAILED',
              status: 'ORDER_FAILED',
              orderId: orderRes.orderId,
              tradingsymbol: orderRes.tradingsymbol || resolvedContract.tradingsymbol,
              quantity: orderRes.quantity || resolvedContract.totalUnitsDisplay,
              errorCode: failCode,
              message: failMsg,
            });
            console.warn(
              `[TV_WEBHOOK][ENTRY_CANCELLED] logId=${logId} symbol=${resolvedContract.tradingsymbol} orderId=${orderRes.orderId} code=${failCode} msg=${failMsg}`
            );
            continue;
          }
          confirmedFillPrice = fillCheck.averagePrice;
          confirmedFilledQty = fillCheck.filledShares;
          if (fillCheck.slippageInr !== null) {
            slippageTag = ` | slippage ₹${fillCheck.slippageInr >= 0 ? '+' : ''}${fillCheck.slippageInr.toFixed(2)}`;
          }
        }

        placedOrderIds.push(orderRes.orderId);
        const fallbackEntryPrice =
          confirmedFillPrice > 0
            ? confirmedFillPrice
            : orderRes.executionPrice && orderRes.executionPrice > 0
            ? orderRes.executionPrice
            : entryLimitPrice > 0
            ? entryLimitPrice
            : depthQuote.ltp || 0;
        const tvTradeId = `TVW-${orderRes.orderId}-${(resolvedClientId || acct.role).replace(/[^a-zA-Z0-9_-]/g, '')}`.slice(0, 100);
        const slCtx = acct.ctx;
        const slParams = {
          tradeId: tvTradeId,
          subscriberId: acct.account,
          subscriberEmail: acct.subscriberEmail || acct.account,
          clientCode: resolvedClientId,
          exchange: resolvedContract.exchange,
          tradingsymbol: orderRes.tradingsymbol || resolvedContract.tradingsymbol,
          symboltoken: resolvedContract.symboltoken,
          underlyingSymbol: normalizedTarget.symbol,
          mappedAction,
          quantity:
            confirmedFilledQty > 0
              ? confirmedFilledQty
              : orderRes.quantity || resolvedContract.orderQuantityForApi,
          lots: effectiveSignalLots,
          producttype: 'INTRADAY' as const,
          executionMode: 'BROKER_LIVE' as const,
          side: 'BUY' as const,
          entryOrderId: orderRes.orderId,
          fallbackEntryPrice,
          payloadStopLoss: incomingStopLoss,
          tickSize: resolvedContract.tickSize,
        };

        console.log(
          `[TV_WEBHOOK][ENTRY_OK] logId=${logId} symbol=${slParams.tradingsymbol} orderId=${orderRes.orderId} clientId=${resolvedClientId || 'N/A'} qty=${slParams.quantity} fillPrice=${fallbackEntryPrice.toFixed(2)}${slippageTag}`
        );

        // Transition durable status: PROCESSING -> ENTRY_PLACED
        currentLog = await upsertWebhookLog(
          {
            ...currentLog,
            status: 'ENTRY_PLACED',
            executionStatus: 'ENTRY_PLACED',
            executionMode: 'LIVE',
            liveExecutionEnabled: true,
            lots: effectiveSignalLots,
            quantity: resolvedContract.quantityLabel,
            tradingsymbol: slParams.tradingsymbol,
            orderId: placedOrderIds.slice(0, 3).join(', '),
          },
          false
        );

        // Await initial SL placement (with 3x 1s retry) & SQLite TSL registration immediately AFTER fill confirmation
        let slOutcomeMsg = 'SL registration pending';
        try {
          const slAttachRes = await attachWebhookAtrSlAndRegisterTsl(slParams, slCtx);
          if (slAttachRes.protected && slAttachRes.initialSl !== null) {
            anySlProtected = true;
            anyTslActive = true;
            slOutcomeMsg = `SL ₹${slAttachRes.initialSl.toFixed(2)} placed (${slAttachRes.source || 'atr'}, orderId=${slAttachRes.slOrderId || 'LOCAL'})`;
            // Transition durable status: ENTRY_PLACED -> SL_PLACED
            currentLog = await upsertWebhookLog(
              {
                ...currentLog,
                status: 'SL_PLACED',
                executionStatus: 'SL_PLACED',
                errorReason: sanitizeText(slOutcomeMsg, 10000),
                rejectionReason: sanitizeText(slOutcomeMsg, 10000),
              },
              false
            );
          } else if (slAttachRes.attached && slAttachRes.initialSl !== null) {
            anyTslActive = true;
            slOutcomeMsg = `Local TSL ₹${slAttachRes.initialSl.toFixed(2)} active (broker SL failed: ${slAttachRes.reason || 'unknown'})`;
          } else {
            slOutcomeMsg = `SL failed: ${slAttachRes.reason || 'unknown'}`;
          }
        } catch (slErr: any) {
          const errMsg = slErr?.message || String(slErr);
          slOutcomeMsg = `SL failed: ${errMsg}`;
          console.error(
            `[TV_WEBHOOK][SL_FAIL] symbol=${slParams.tradingsymbol} reason=${errMsg}`
          );
          console.error(
            `[TV_WEBHOOK][SL_FAILED] symbol=${slParams.tradingsymbol} reason=${errMsg} brokerResponse=${JSON.stringify({ orderId: slParams.entryOrderId, error: errMsg })}`
          );
        }

        accountResults.push({
          account: acct.account,
          role: acct.role,
          clientId: resolvedClientId,
          proxyIpUsed: resolvedProxyIpUsed,
          orderStatus: 'ORDER_PLACED',
          status: 'ORDER_PLACED',
          orderId: orderRes.orderId,
          tradingsymbol: slParams.tradingsymbol,
          quantity: slParams.quantity,
          errorCode: null,
          message: `Entry placed · ${slOutcomeMsg}`,
        });
        console.log(
          `[TV_WEBHOOK][ORDER_PLACED] clientId=${resolvedClientId || 'N/A'} proxyIpUsed=${
            resolvedProxyIpUsed || 'DEFAULT'
          } orderStatus=ORDER_PLACED orderid=${orderRes.orderId} symbol=${slParams.tradingsymbol} sl=${slOutcomeMsg}`
        );
      } else {
        const errCode = orderRes.errorCode || 'BROKER_REJECTED';
        const errMsg = sanitizeText(
          orderRes.message || 'Angel One SmartAPI rejected the order.',
          10000
        );
        accountResults.push({
          account: acct.account,
          role: acct.role,
          clientId: resolvedClientId,
          proxyIpUsed: resolvedProxyIpUsed,
          orderStatus: 'ORDER_FAILED',
          status: 'ORDER_FAILED',
          orderId: null,
          tradingsymbol: orderRes.tradingsymbol || resolvedContract.tradingsymbol,
          quantity: orderRes.quantity || resolvedContract.totalUnitsDisplay,
          errorCode: errCode,
          message: errMsg,
        });
        console.error(
          `[TV_WEBHOOK][ERROR] logId=${logId} stage=ENTRY_ORDER clientId=${resolvedClientId || 'N/A'} errorCode=${errCode} reason=${errMsg}`
        );
        console.error(
          `[TV_WEBHOOK][ORDER_FAILED] clientId=${resolvedClientId || 'N/A'} proxyIpUsed=${
            resolvedProxyIpUsed || 'BLOCKED'
          } orderStatus=ORDER_FAILED errorCode=${errCode} msg=${errMsg}`
        );
      }
    } catch (err: any) {
      const errCode = err?.errorCode || 'EXECUTION_EXCEPTION';
      const errMsg = sanitizeText(err?.message || 'Unexpected SmartAPI execution error.', 10000);
      accountResults.push({
        account: acct.account,
        role: acct.role,
        clientId: acct.clientCode || (acct.role === 'ADMIN' ? 'ADMIN' : null),
        proxyIpUsed: null,
        orderStatus: 'ORDER_FAILED',
        status: 'ORDER_FAILED',
        orderId: null,
        tradingsymbol: resolvedContract.tradingsymbol,
        quantity: resolvedContract.totalUnitsDisplay,
        errorCode: errCode,
        message: errMsg,
      });
      console.error(
        `[TV_WEBHOOK][ERROR] logId=${logId} stage=ORDER_EXCEPTION clientId=${acct.clientCode || acct.account} errorCode=${errCode} reason=${errMsg}`
      );
      console.error(
        `[TV_WEBHOOK][ORDER_EXCEPTION] clientId=${acct.clientCode || acct.account} proxyIpUsed=BLOCKED errorCode=${errCode} msg=${errMsg}`
      );
    }
  }

  const formatAccountTag = (r: WebhookAccountExecutionResult) => {
    const idLabel = r.clientId || (r.role === 'ADMIN' ? 'ADMIN' : r.account);
    const ipLabel = r.proxyIpUsed ? `ip=${r.proxyIpUsed}` : 'ip=blocked';
    const outcome = r.orderId ? `orderid=${r.orderId}` : `[${r.errorCode || 'ERR'}] ${r.message || 'Rejected'}`;
    return `${idLabel} (${ipLabel}, ${r.orderStatus || r.status}): ${outcome}`.trim();
  };

  const successCount = placedOrderIds.length;
  const failedResults = accountResults.filter((r) => r.status === 'ORDER_FAILED');
  const combinedOrderId =
    placedOrderIds.length > 0 ? placedOrderIds.slice(0, 3).join(', ') : null;

  const limitNote =
    resolvedContract.limitPrice > 0
      ? `LIMIT ₹${resolvedContract.limitPrice.toFixed(2)}`
      : 'MARKET fallback';

  if (successCount > 0) {
    const dispatchSummary = accountResults.map(formatAccountTag).join(' | ');
    const summaryText =
      failedResults.length > 0
        ? `Partial: ${successCount}/${accountResults.length} placed (${limitNote}) · ${dispatchSummary}`
        : `${successCount}/${accountResults.length} placed · ${limitNote} · ${resolvedContract.quantityLabel} · ${dispatchSummary}`;
    const finalStatus: WebhookExecutionStatus = anyTslActive
      ? 'TSL_ACTIVE'
      : anySlProtected
      ? 'SL_PLACED'
      : 'ENTRY_PLACED';

    return await finalize(200, true, {
      status: finalStatus,
      executionMode: 'LIVE',
      liveExecutionEnabled: true,
      lots: effectiveSignalLots,
      quantity: resolvedContract.quantityLabel,
      tradingsymbol: resolvedContract.tradingsymbol,
      orderId: combinedOrderId,
      accountResults,
      errorReason: sanitizeText(summaryText, 10000),
    });
  }

  const combinedErr =
    failedResults.length > 0
      ? failedResults.map(formatAccountTag).join(' | ')
      : 'No eligible Angel One SmartAPI accounts available for live execution.';

  console.error(
    `[TV_WEBHOOK][ERROR] logId=${logId} stage=FINALIZE symbol=${resolvedContract.tradingsymbol} reason=${sanitizeText(combinedErr, 400)}`
  );

  return await finalize(200, false, {
    status: 'FAILED',
    executionMode: 'LIVE',
    liveExecutionEnabled: true,
    lots: effectiveSignalLots,
    quantity: resolvedContract.quantityLabel,
    tradingsymbol: resolvedContract.tradingsymbol,
    orderId: null,
    accountResults,
    errorReason: sanitizeText(combinedErr, 10000),
  });
  } catch (unexpectedErr: unknown) {
    const errorMessage =
      unexpectedErr instanceof Error
        ? unexpectedErr.message
        : typeof unexpectedErr === 'object' && unexpectedErr !== null && 'code' in unexpectedErr
          ? String((unexpectedErr as any).code)
          : String(unexpectedErr);
    const fullReason = sanitizeText(
      `Unhandled webhook processing error: ${errorMessage}`,
      10000
    );
    console.error(`[TV_WEBHOOK][ERROR] logId=${logId} stage=UNHANDLED reason=${fullReason}`, unexpectedErr);
    return await finalize(
      200,
      false,
      {
        status: 'FAILED',
        executionMode: isDryRun ? 'DRY_RUN' : 'LIVE',
        errorReason: fullReason,
      },
      'UNHANDLED_WEBHOOK_ERROR'
    );
  } finally {
    if (!hasFinalized) {
      const fallbackReason =
        'Webhook execution exited before final status write; marked FAILED fail-safe.';
      try {
        currentLog = await upsertWebhookLog(
          {
            ...currentLog,
            status: 'FAILED',
            executionStatus: 'FAILED',
            errorReason: fallbackReason,
            rejectionReason: fallbackReason,
          },
          false
        );
        console.log(
          `[TV_WEBHOOK][STEP=ORDER_RESULT] logId=${logId} status=FAILED symbol=${currentLog.symbol} exchange=${currentLog.exchange} firestoreWritten=${Boolean(currentLog.firestoreWritten)} reason=${fallbackReason}`
        );
      } catch (finallyErr) {
        console.error(`[TV_WEBHOOK][FINALLY_WRITE_ERROR] logId=${logId}`, finallyErr);
      }
    }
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

const QUEUE_DEDUP_BUCKET_MS = 10_000;
const QUEUE_DEDUP_RETENTION_MS = 5 * 60_000;
const recentQueueDedupKeys = new Map<string, number>();
let queueDedupTableReady = false;
let webhookQueueChain: Promise<void> = Promise.resolve();
let webhookQueueDepth = 0;

function ensureWebhookQueueDedupTable(): void {
  if (queueDedupTableReady) return;
  try {
    const db = getDb();
    db.exec(`
      CREATE TABLE IF NOT EXISTS webhook_queue_dedup (
        dedup_key TEXT PRIMARY KEY,
        symbol TEXT NOT NULL,
        side TEXT NOT NULL,
        bucket INTEGER NOT NULL,
        created_at_ms INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_webhook_queue_dedup_created ON webhook_queue_dedup(created_at_ms);
    `);
    queueDedupTableReady = true;
  } catch (err: any) {
    console.warn(`[TV_WEBHOOK][DEDUP_SCHEMA_WARN] reason=${err?.message || String(err)}`);
  }
}

export function buildWebhookQueueDedupKey(symbol: string, side: string, nowMs = Date.now()): {
  dedupKey: string;
  bucket: number;
} {
  const cleanSymbol = String(symbol || 'UNKNOWN').trim().toUpperCase().slice(0, 48) || 'UNKNOWN';
  const cleanSide = String(side || 'UNKNOWN').trim().toUpperCase().slice(0, 24) || 'UNKNOWN';
  const bucket = Math.floor(nowMs / QUEUE_DEDUP_BUCKET_MS);
  return { dedupKey: `${cleanSymbol}:${cleanSide}:${bucket}`, bucket };
}

function claimWebhookQueueDedupKey(symbol: string, side: string, nowMs = Date.now()): {
  claimed: boolean;
  dedupKey: string;
} {
  const { dedupKey, bucket } = buildWebhookQueueDedupKey(symbol, side, nowMs);

  // Prune stale in-memory keys periodically
  const cutoffMs = nowMs - QUEUE_DEDUP_RETENTION_MS;
  for (const [k, ts] of recentQueueDedupKeys.entries()) {
    if (ts < cutoffMs) recentQueueDedupKeys.delete(k);
  }

  if (recentQueueDedupKeys.has(dedupKey)) {
    return { claimed: false, dedupKey };
  }

  try {
    ensureWebhookQueueDedupTable();
    const db = getDb();
    db.prepare(`DELETE FROM webhook_queue_dedup WHERE created_at_ms < ?`).run(cutoffMs);
    const info = db
      .prepare(
        `INSERT OR IGNORE INTO webhook_queue_dedup (dedup_key, symbol, side, bucket, created_at_ms) VALUES (?, ?, ?, ?, ?)`
      )
      .run(dedupKey, String(symbol || 'UNKNOWN').toUpperCase(), String(side || 'UNKNOWN').toUpperCase(), bucket, nowMs);
    if (Number(info.changes || 0) === 0) {
      recentQueueDedupKeys.set(dedupKey, nowMs);
      return { claimed: false, dedupKey };
    }
  } catch (err: any) {
    console.warn(`[TV_WEBHOOK][DEDUP_DB_WARN] dedupKey=${dedupKey} reason=${err?.message || String(err)}`);
  }

  if (recentQueueDedupKeys.size >= 500 && !recentQueueDedupKeys.has(dedupKey)) {
    const excess = recentQueueDedupKeys.size - 499;
    let removed = 0;
    for (const k of recentQueueDedupKeys.keys()) {
      recentQueueDedupKeys.delete(k);
      removed += 1;
      if (removed >= excess) break;
    }
  }
  recentQueueDedupKeys.set(dedupKey, nowMs);
  return { claimed: true, dedupKey };
}

/**
 * Durable background execution queue with 10-second deduplication (`symbol + side + alert_time_bucket`).
 * Executes queued TradingView alerts sequentially so concurrent bursts never collide on SmartAPI rate limits.
 */
export async function enqueueWebhookTrade(params: {
  rawInput: unknown;
  headerSecret?: unknown;
  querySecret?: unknown;
  contentType?: string;
}): Promise<{ queued: boolean; duplicate: boolean; dedupKey: string }> {
  const parsed = parseTradingViewWebhookRawBody(params.rawInput);
  const payload = parsed.payload || {};
  const symbol = String(payload.symbol || 'UNKNOWN').trim().toUpperCase().slice(0, 48) || 'UNKNOWN';
  const side =
    String((payload as any).side || payload.action || 'UNKNOWN').trim().toUpperCase().slice(0, 24) ||
    'UNKNOWN';
  const exchange = String(payload.exchange || 'AUTO').trim().toUpperCase().slice(0, 24) || 'AUTO';

  const claim = claimWebhookQueueDedupKey(symbol, side);
  if (!claim.claimed) {
    console.log(
      `[TV_WEBHOOK][QUEUE_SKIP_DUP] dedupKey=${claim.dedupKey} symbol=${symbol} side=${side} exchange=${exchange}`
    );
    return { queued: false, duplicate: true, dedupKey: claim.dedupKey };
  }

  webhookQueueDepth += 1;
  const scheduledDepth = webhookQueueDepth;
  console.log(
    `[TV_WEBHOOK][QUEUE_START] dedupKey=${claim.dedupKey} symbol=${symbol} side=${side} exchange=${exchange} queueDepth=${scheduledDepth}`
  );

  const runTask = async () => {
    const bgStartedAt = Date.now();
    try {
      const result = await handleIncomingTradingViewWebhook(params);
      console.log(
        `[TV_WEBHOOK][BG_OK] logId=${result.response.log.id} dedupKey=${claim.dedupKey} symbol=${result.response.log.symbol} exchange=${result.response.log.exchange} side=${side} httpStatus=${result.httpStatus} status=${result.response.status} orderId=${result.response.orderId || 'NONE'} firestoreWritten=${result.response.firestoreWritten} elapsedMs=${Date.now() - bgStartedAt}`
      );
    } catch (err: unknown) {
      const errMsg =
        err instanceof Error
          ? err.message
          : typeof err === 'object' && err !== null && 'code' in err
            ? String((err as any).code)
            : String(err);
      console.error(
        `[TV_WEBHOOK][ERROR] dedupKey=${claim.dedupKey} symbol=${symbol} side=${side} exchange=${exchange} elapsedMs=${Date.now() - bgStartedAt} reason=${errMsg}`,
        err
      );
    } finally {
      webhookQueueDepth = Math.max(0, webhookQueueDepth - 1);
    }
  };

  webhookQueueChain = webhookQueueChain.then(runTask, runTask);
  await webhookQueueChain;
  return { queued: true, duplicate: false, dedupKey: claim.dedupKey };
}

/**
 * Backward-compatible alias that delegates to the durable deduplicated background queue.
 */
export async function processWebhookTradeAsync(params: {
  rawInput: unknown;
  headerSecret?: unknown;
  querySecret?: unknown;
  contentType?: string;
}): Promise<void> {
  await enqueueWebhookTrade(params);
}
