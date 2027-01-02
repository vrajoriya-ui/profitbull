import crypto from 'crypto';
import dns from 'dns';
import fs from 'fs';
import http from 'http';
import https from 'https';
import net from 'net';
import os from 'os';
import path from 'path';
import tls from 'tls';
import zlib from 'zlib';
import axios from 'axios';
import { HttpsProxyAgent } from 'https-proxy-agent';
import {
  dispatchSmartApiThroughSubscriberProxyIfEnabled,
  isPinnedProxyClientCode,
} from './subscriberProxyService';

if (typeof dns.setDefaultResultOrder === 'function') {
  dns.setDefaultResultOrder('ipv4first');
}

const ipv4DnsLookup: typeof dns.lookup = ((
  hostname: string,
  options: any,
  callback: any
) => {
  const cb = typeof options === 'function' ? options : callback;
  const opts =
    typeof options === 'object' && options !== null
      ? { ...options, family: 4, all: Boolean(options.all) }
      : { family: 4 };
  return dns.lookup(hostname, opts, cb);
}) as typeof dns.lookup;

function createFreshAngelHttpsAgent(): https.Agent {
  return new https.Agent({
    keepAlive: false,
    maxSockets: 1,
    lookup: ipv4DnsLookup,
    family: 4,
  } as https.AgentOptions);
}

const RETIRED_EAST1_STATIC_IP = '35.221.206.159';
const MUMBAI_CLOUD_NAT_STATIC_IP = '34.93.207.42';

function isPreviewSandboxProxyActive(): boolean {
  if (process.env.NODE_USE_ENV_PROXY !== '1') return false;
  const proxy = String(process.env.HTTPS_PROXY || process.env.https_proxy || '').trim();
  return /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/i.test(proxy);
}

function maskSecretsInText(raw: string, secrets: Array<string | null | undefined>): string {
  let out = String(raw || '');
  for (const s of secrets) {
    const val = String(s || '').trim();
    if (!val) continue;
    out = out.split(val).join('***');
    const encoded = encodeURIComponent(val);
    if (encoded !== val) {
      out = out.split(encoded).join('***');
    }
  }
  // Also redact any user:pass@ embedded inside proxy URLs
  out = out.replace(/((?:https?:)\/\/)[^/\s:@]+:[^/\s@]+@/gi, '$1***:***@');
  return out;
}

type SmartApiNetworkStage = 'DNS' | 'PROXY' | 'TLS' | 'TIMEOUT' | 'HTTP' | 'SOCKET' | 'UNKNOWN';

function classifySmartApiNetworkStage(err: any, viaProxy: boolean): SmartApiNetworkStage {
  const existingStage = String(err?.stage || '').toUpperCase();
  if (
    existingStage === 'DNS' ||
    existingStage === 'PROXY' ||
    existingStage === 'TLS' ||
    existingStage === 'TIMEOUT' ||
    existingStage === 'HTTP' ||
    existingStage === 'SOCKET'
  ) {
    return existingStage as SmartApiNetworkStage;
  }
  const name = String(err?.name || '');
  const httpStatus = Number(err?.response?.status || err?.httpStatus || 0);
  const code = String(err?.cause?.code || err?.code || '').toUpperCase();
  const msg = String(err?.cause?.message || err?.message || '').trim();

  if (
    code === 'ERR_PROXY_TUNNEL' ||
    httpStatus === 407 ||
    /HTTP\s*407|proxy auth|proxy tunnel|CONNECT rejected/i.test(msg)
  ) {
    return 'PROXY';
  }
  if (
    /^(ENOTFOUND|EAI_AGAIN|EAI_NONAME|SERVFAIL)$/.test(code) ||
    /getaddrinfo|could not be resolved|DNS /i.test(msg)
  ) {
    return 'DNS';
  }
  if (
    /^(CERT_|ERR_TLS_|UNABLE_TO_VERIFY|DEPTH_ZERO_SELF_SIGNED|SELF_SIGNED|HOSTNAME_MISMATCH|ERR_SSL_)/.test(
      code
    ) ||
    /certificate|TLS|SSL/i.test(msg)
  ) {
    return 'TLS';
  }
  if (
    name === 'AbortError' ||
    name === 'TimeoutError' ||
    code === '20' ||
    code === 'ETIMEDOUT' ||
    code === 'ECONNABORTED' ||
    /timeout|timed out|aborted/i.test(msg)
  ) {
    return 'TIMEOUT';
  }
  if (viaProxy && /^(ECONNREFUSED|EHOSTUNREACH|ENETUNREACH)$/.test(code)) {
    return 'PROXY';
  }
  if (httpStatus >= 400) {
    return 'HTTP';
  }
  if (/^(ECONNRESET|EPIPE|ERR_SOCKET_CLOSED|UND_ERR_SOCKET|ECONNREFUSED)$/.test(code)) {
    return 'SOCKET';
  }
  return viaProxy ? 'PROXY' : 'UNKNOWN';
}

function describeOutboundNetworkError(err: any, timeoutMs: number): string {
  if (!err) return 'unknown network error';
  const name = String(err?.name || '');
  const code = err?.cause?.code || err?.code;
  const httpStatus = Number(err?.response?.status || err?.httpStatus || 0);
  const msg = String(err?.cause?.message || err?.message || '').trim();
  if (httpStatus === 407) {
    return 'PROXY authentication failed (HTTP 407)';
  }
  if (code === 'ERR_PROXY_TUNNEL' || /proxy tunnel/i.test(msg)) {
    return `ERR_PROXY_TUNNEL (${msg || `runtime proxy tunnel timed out after ${timeoutMs}ms`})`;
  }
  if (name === 'AbortError' || name === 'TimeoutError' || code === 20 || code === 'ETIMEDOUT' || code === 'ECONNABORTED' || /timed out|aborted/i.test(msg)) {
    return `TIMEOUT after ${timeoutMs}ms`;
  }
  if (typeof code === 'string' && code.length > 0) {
    if (/^(ENOTFOUND|EAI_AGAIN|EAI_NONAME|SERVFAIL)$/.test(code)) {
      return `DNS ${code}${msg ? ` (${msg})` : ''}`;
    }
    if (/^(CERT_|ERR_TLS_|UNABLE_TO_VERIFY|DEPTH_ZERO_SELF_SIGNED|SELF_SIGNED|HOSTNAME_MISMATCH|ERR_SSL_)/.test(code)) {
      return `TLS ${code}${msg ? ` (${msg})` : ''}`;
    }
    return `${code}${msg && !msg.includes(code) ? ` (${msg})` : ''}`;
  }
  return msg || 'network request failed';
}
import {
  AngelApiConnectivityStatus,
  AngelApiErrorLogEntry,
  AngelBookSnapshot,
  AngelBrokerStatus,
  AngelIpVerificationAuditEntry,
  AngelOrderBookStatus,
  AngelOutboundIpHistoryEntry,
  AutoReconnectStatus,
  BrokerLivePositionItem,
  CloudStaticIpCheckItem,
  CloudStaticIpDeploymentReport,
  IpChangeDetectionStatus,
  SmartApiRoutingContract,
  StaticIpVerificationStatus,
} from '../src/types/scanner';
import { getDb } from './db';
import { decryptSensitivePayload, encryptSensitivePayload } from './security';
import { isMcxCommoditySymbol, updateLiveOptionLotSizes } from '../src/utils/optionUtils';

/**
 * Optional fixed approved outbound IP addresses for Angel One SmartAPI.
 * Empty by default (unfixed / dynamic outbound IP routing enabled).
 */
export const PERMANENT_APPROVED_OUTBOUND_IPS: readonly string[] = Object.freeze([]);

// Official Angel One (Angel Broking) SmartAPI NSE Cash & Index Spot Tokens
export const ANGEL_SYMBOL_TOKENS: Record<string, { symboltoken: string; tradingsymbol: string }> = {
  NIFTY: { symboltoken: '99926000', tradingsymbol: 'NIFTY' },
  'NIFTY 50': { symboltoken: '99926000', tradingsymbol: 'NIFTY' },
  BANKNIFTY: { symboltoken: '99926009', tradingsymbol: 'BANKNIFTY' },
  'BANK NIFTY': { symboltoken: '99926009', tradingsymbol: 'BANKNIFTY' },
  SENSEX: { symboltoken: '99919000', tradingsymbol: 'SENSEX' },
  'BSE SENSEX': { symboltoken: '99919000', tradingsymbol: 'SENSEX' },
  RELIANCE: { symboltoken: '2885', tradingsymbol: 'RELIANCE-EQ' },
  HDFCBANK: { symboltoken: '1333', tradingsymbol: 'HDFCBANK-EQ' },
  ICICIBANK: { symboltoken: '4963', tradingsymbol: 'ICICIBANK-EQ' },
  INFY: { symboltoken: '1594', tradingsymbol: 'INFY-EQ' },
  TCS: { symboltoken: '11536', tradingsymbol: 'TCS-EQ' },
  TATAMOTORS: { symboltoken: '3456', tradingsymbol: 'TMPV-EQ' },
  TMPV: { symboltoken: '3456', tradingsymbol: 'TMPV-EQ' },
  SBIN: { symboltoken: '3045', tradingsymbol: 'SBIN-EQ' },
  BAJFINANCE: { symboltoken: '317', tradingsymbol: 'BAJFINANCE-EQ' },
  BHARTIARTL: { symboltoken: '10604', tradingsymbol: 'BHARTIARTL-EQ' },
  LT: { symboltoken: '11483', tradingsymbol: 'LT-EQ' },
  AXISBANK: { symboltoken: '5900', tradingsymbol: 'AXISBANK-EQ' },
  MARUTI: { symboltoken: '10999', tradingsymbol: 'MARUTI-EQ' },
  TATASTEEL: { symboltoken: '3499', tradingsymbol: 'TATASTEEL-EQ' },
  SUNPHARMA: { symboltoken: '3351', tradingsymbol: 'SUNPHARMA-EQ' },
  ITC: { symboltoken: '1660', tradingsymbol: 'ITC-EQ' },
  TITAN: { symboltoken: '3506', tradingsymbol: 'TITAN-EQ' },
  ADANIENT: { symboltoken: '25', tradingsymbol: 'ADANIENT-EQ' },
  NTPC: { symboltoken: '11630', tradingsymbol: 'NTPC-EQ' },
  KOTAKBANK: { symboltoken: '1922', tradingsymbol: 'KOTAKBANK-EQ' },
  HINDUNILVR: { symboltoken: '1394', tradingsymbol: 'HINDUNILVR-EQ' },
  COALINDIA: { symboltoken: '20374', tradingsymbol: 'COALINDIA-EQ' },
  POWERGRID: { symboltoken: '14977', tradingsymbol: 'POWERGRID-EQ' },
  ONGC: { symboltoken: '2475', tradingsymbol: 'ONGC-EQ' },
  'M&M': { symboltoken: '2031', tradingsymbol: 'M&M-EQ' },
  TECHM: { symboltoken: '13538', tradingsymbol: 'TECHM-EQ' },
  HCLTECH: { symboltoken: '7229', tradingsymbol: 'HCLTECH-EQ' },
  BAJAJFINSV: { symboltoken: '16675', tradingsymbol: 'BAJAJFINSV-EQ' },
  JSWSTEEL: { symboltoken: '11723', tradingsymbol: 'JSWSTEEL-EQ' },
  WIPRO: { symboltoken: '3787', tradingsymbol: 'WIPRO-EQ' },
  BEL: { symboltoken: '383', tradingsymbol: 'BEL-EQ' },
  BHEL: { symboltoken: '438', tradingsymbol: 'BHEL-EQ' },
  TRENT: { symboltoken: '1964', tradingsymbol: 'TRENT-EQ' },
  HAL: { symboltoken: '2303', tradingsymbol: 'HAL-EQ' },
  DIXON: { symboltoken: '21690', tradingsymbol: 'DIXON-EQ' },
  INDUSINDBK: { symboltoken: '5258', tradingsymbol: 'INDUSINDBK-EQ' },
  FEDERALBNK: { symboltoken: '1023', tradingsymbol: 'FEDERALBNK-EQ' },
  CANBK: { symboltoken: '10794', tradingsymbol: 'CANBK-EQ' },
  BANKBARODA: { symboltoken: '4668', tradingsymbol: 'BANKBARODA-EQ' },
  PNB: { symboltoken: '10666', tradingsymbol: 'PNB-EQ' },
  RECLTD: { symboltoken: '15355', tradingsymbol: 'RECLTD-EQ' },
  PFC: { symboltoken: '14299', tradingsymbol: 'PFC-EQ' },
  DLF: { symboltoken: '14732', tradingsymbol: 'DLF-EQ' },
  VBL: { symboltoken: '17963', tradingsymbol: 'VBL-EQ' },
  CHOLAFIN: { symboltoken: '685', tradingsymbol: 'CHOLAFIN-EQ' },
  POLYCAB: { symboltoken: '9590', tradingsymbol: 'POLYCAB-EQ' },
  PERSISTENT: { symboltoken: '18365', tradingsymbol: 'PERSISTENT-EQ' },
};

// Official Angel One SmartAPI Endpoints
const SMARTAPI_LOGIN_URL =
  'https://apiconnect.angelone.in/rest/auth/angelbroking/user/v1/loginByPassword';
const SMARTAPI_REFRESH_TOKEN_URL =
  'https://apiconnect.angelone.in/rest/auth/angelbroking/jwt/v1/generateTokens';
const SMARTAPI_RMS_URL =
  'https://apiconnect.angelone.in/rest/secure/angelbroking/user/v1/getRMS';
const SMARTAPI_PLACE_ORDER_URL =
  'https://apiconnect.angelone.in/rest/secure/angelbroking/order/v1/placeOrder';
const SMARTAPI_MODIFY_ORDER_URL =
  'https://apiconnect.angelone.in/rest/secure/angelbroking/order/v1/modifyOrder';
const SMARTAPI_CANCEL_ORDER_URL =
  'https://apiconnect.angelone.in/rest/secure/angelbroking/order/v1/cancelOrder';
const SMARTAPI_ORDER_BOOK_URL =
  'https://apiconnect.angelone.in/rest/secure/angelbroking/order/v1/getOrderBook';
const SMARTAPI_TRADE_BOOK_URL =
  'https://apiconnect.angelone.in/rest/secure/angelbroking/order/v1/getTradeBook';
const SMARTAPI_POSITION_URL =
  'https://apiconnect.angelone.in/rest/secure/angelbroking/order/v1/getPosition';
const SMARTAPI_LTP_DATA_URL =
  'https://apiconnect.angelone.in/rest/secure/angelbroking/order/v1/getLtpData';
const SMARTAPI_MARKET_QUOTE_URL =
  'https://apiconnect.angelone.in/rest/secure/angelbroking/market/v1/quote/';
const SMARTAPI_HISTORICAL_CANDLE_URL =
  'https://apiconnect.angelone.in/rest/secure/angelbroking/historical/v1/getCandleData';
const SMARTAPI_SEARCH_SCRIP_URL =
  'https://apiconnect.angelone.in/rest/secure/angelbroking/order/v1/searchScrip';
const SMARTAPI_SCRIP_MASTER_URL =
  'https://margincalculator.angelbroking.com/OpenAPI_File/files/OpenAPIScripMaster.json';
const SMARTAPI_SCRIP_MASTER_URLS = [
  SMARTAPI_SCRIP_MASTER_URL,
  'https://margincalculator.angelone.in/OpenAPI_File/files/OpenAPIScripMaster.json',
];
const SCRIP_MASTER_BROWSER_HEADERS: Record<string, string> = {
  'User-Agent':
    'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  Accept: 'application/json,text/plain,*/*',
  'Accept-Language': 'en-IN,en-US;q=0.9,en;q=0.8',
  'Accept-Encoding': 'gzip, deflate',
  Referer: 'https://www.angelone.in/',
  Connection: 'close',
};
const SCRIP_MASTER_BACKOFF_STEPS_MS = [
  5 * 60 * 1000, // 5 min
  7.5 * 60 * 1000, // 7.5 min
  10 * 60 * 1000, // 10 min max
];
const SCRIP_MASTER_CACHE_FILE = path.join(os.tmpdir(), 'profitbull_angel_scrip_master_cache.json');
const SCRIP_MASTER_ALLOWED_HOSTS = new Set([
  'margincalculator.angelbroking.com',
  'margincalculator.angelone.in',
]);

/**
 * Base32 decode for RFC 6238 TOTP generation
 */
function base32Decode(base32: string): Buffer {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = '';
  const clean = base32.toUpperCase().replace(/[^A-Z2-7]/g, '');
  for (let i = 0; i < clean.length; i++) {
    const val = alphabet.indexOf(clean[i]);
    if (val === -1) continue;
    bits += val.toString(2).padStart(5, '0');
  }
  const bytes: number[] = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) {
    bytes.push(parseInt(bits.substring(i, i + 8), 2));
  }
  return Buffer.from(bytes);
}

/**
 * Calculate dynamic 6-digit TOTP from secret
 */
export function generateTOTPFromSecret(secret: string): string {
  try {
    const key = base32Decode(secret.trim());
    if (key.length === 0) return '';
    const epoch = Math.floor(Date.now() / 1000);
    const timeStep = Math.floor(epoch / 30);
    const timeBuffer = Buffer.alloc(8);
    timeBuffer.writeBigInt64BE(BigInt(timeStep));

    const hmac = crypto.createHmac('sha1', key).update(timeBuffer).digest();
    const offset = hmac[hmac.length - 1] & 0xf;
    const code =
      ((hmac[offset] & 0x7f) << 24) |
      ((hmac[offset + 1] & 0xff) << 16) |
      ((hmac[offset + 2] & 0xff) << 8) |
      (hmac[offset + 3] & 0xff);
    return (code % 1000000).toString().padStart(6, '0');
  } catch {
    return '';
  }
}

interface ScripMasterOptionEntry {
  token: string;
  symbol: string; // e.g. NIFTY26NOV2625700CE or CRUDEOIL19DEC266100CE
  name: string; // e.g. NIFTY or CRUDEOIL
  expiryMs: number;
  expiryRaw: string;
  strike: number; // actual strike in INR (scrip master stores strike * 100)
  lotsize: number;
  optionType: 'CE' | 'PE' | 'FUT';
  instrumenttype: 'OPTIDX' | 'OPTSTK' | 'FUTIDX' | 'FUTSTK' | 'OPTFUT' | 'OPTCOM' | 'FUTCOM';
  tickSize: number; // in INR (scrip master stores paise, e.g. 5.0 -> 0.05)
  freezeQty: number;
  exch_seg: string;
}

export interface AngelBrokerSessionContext {
  subscriberEmail?: string | null;
  role?: 'ADMIN' | 'SUBSCRIBER';
}

export interface SubscriberLiveBrokerSession {
  email: string;
  brokerName: string;
  apiKey: string;
  apiKeyMasked: string;
  clientCode: string;
  accountName: string;
  jwtToken: string;
  refreshToken: string | null;
  feedToken: string | null;
  lastLoginTime: string;
  availableMargin: number;
  availableCash: number;
  collateral: number;
  marginUsed: number;
  lastFundsSyncTime: string;
}

export interface AngelOrderPayload {
  symbol: string;
  symboltoken?: string;
  side: 'BUY' | 'SELL';
  quantity: number;
  lots?: number;
  price?: number;
  limitBufferPoints?: number;
  triggerprice?: number;
  variety?: 'NORMAL' | 'STOPLOSS' | 'AMO' | 'ROBO';
  exchange?: 'AUTO' | 'NFO' | 'NSE' | 'BSE' | 'BFO' | 'MCX';
  ordertype?: 'MARKET' | 'LIMIT' | 'STOPLOSS_LIMIT' | 'STOPLOSS_MARKET';
  producttype?: 'INTRADAY' | 'DELIVERY' | 'CARRYFORWARD';
  duration?: 'DAY' | 'IOC';
  source?: 'FO_ENGINE' | 'LEGACY';
  orderPurpose?: 'ENTRY' | 'TARGET_EXIT' | 'SL_EXIT' | 'PROTECTIVE_SL' | 'SQUARE_OFF' | 'MANUAL_EXIT';
  idempotencyKey?: string;
  entryGuardApplied?: boolean;
}

export interface AngelOrderResult {
  success: boolean;
  isRealBrokerOrder: boolean;
  orderId: string;
  uniqueOrderId?: string;
  symbol: string;
  tradingsymbol: string;
  symboltoken: string;
  side: 'BUY' | 'SELL';
  quantity: number;
  variety: string;
  exchange: string;
  producttype: string;
  ordertype: string;
  duration: string;
  executionPrice: number;
  timestamp: string;
  errorCode?: string;
  reasonTag?: string;
  message: string;
  httpStatus?: number;
  proxyIpUsed?: string | null;
  clientCode?: string | null;
  requestPayload?: Record<string, string>;
  rawResponse?: any;
}

export function isBfoSensexSymbol(rawSymbol: string): boolean {
  const s = String(rawSymbol || '').trim().toUpperCase();
  if (!s) return false;
  return (
    s === 'SENSEX' ||
    s === 'BSE SENSEX' ||
    s === 'BANKEX' ||
    s.startsWith('SENSEX ') ||
    s.startsWith('BSE SENSEX ') ||
    s.startsWith('BANKEX ') ||
    (/^SENSEX\d/.test(s) && !s.startsWith('SENSEX50')) ||
    /^BANKEX\d/.test(s)
  );
}

export function roundToTick(price: number, tickSize = 0.05): number {
  const safeTick = Number.isFinite(tickSize) && tickSize > 0 ? tickSize : 0.05;
  const rounded = Math.round(price / safeTick) * safeTick;
  return Number(Math.max(safeTick, rounded).toFixed(2));
}

export interface EntryExecutionGuardsConfig {
  enableSpreadGuard: boolean;
  maxSpreadIndex: number;
  maxSpreadMcx: number;
  useLimitEntry: boolean;
  limitEntryBuffer: number;
  limitCancelTimeoutSec: number;
}

export function readEntryExecutionGuardsFromSqlite(): EntryExecutionGuardsConfig {
  const defaults: EntryExecutionGuardsConfig = {
    enableSpreadGuard: true,
    maxSpreadIndex: 1.5,
    maxSpreadMcx: 3.0,
    useLimitEntry: true,
    limitEntryBuffer: 1.0,
    limitCancelTimeoutSec: 4,
  };
  try {
    const db = getDb();
    const row = db
      .prepare(`SELECT config_json FROM system_trading_config WHERE id = 'global' LIMIT 1`)
      .get() as { config_json?: string } | undefined;
    if (!row?.config_json) return defaults;
    const parsed = JSON.parse(row.config_json) as Record<string, any>;
    const clamp = (val: unknown, min: number, max: number, fallback: number, roundInt = false) => {
      const n = Number(val);
      if (!Number.isFinite(n)) return fallback;
      const c = Math.min(max, Math.max(min, n));
      return roundInt ? Math.round(c) : Number(c.toFixed(2));
    };
    return {
      enableSpreadGuard:
        typeof parsed.enableSpreadGuard === 'boolean'
          ? parsed.enableSpreadGuard
          : defaults.enableSpreadGuard,
      maxSpreadIndex: clamp(parsed.maxSpreadIndex, 0.05, 100, defaults.maxSpreadIndex),
      maxSpreadMcx: clamp(parsed.maxSpreadMcx, 0.05, 100, defaults.maxSpreadMcx),
      useLimitEntry:
        typeof parsed.useLimitEntry === 'boolean' ? parsed.useLimitEntry : defaults.useLimitEntry,
      limitEntryBuffer: clamp(parsed.limitEntryBuffer, 0, 50, defaults.limitEntryBuffer),
      limitCancelTimeoutSec: clamp(
        parsed.limitCancelTimeoutSec,
        1,
        60,
        defaults.limitCancelTimeoutSec,
        true
      ),
    };
  } catch {
    return defaults;
  }
}

export function roundToBfoTick(price: number, tick = 0.05): number {
  const safeTick = Number.isFinite(tick) && tick >= 0.05 ? tick : 0.05;
  const rounded = Math.round(price / safeTick) * safeTick;
  return Number(Math.max(safeTick, rounded).toFixed(2));
}

export function computeSensexProtectiveLimitPrice(
  ltp: number,
  side: 'BUY' | 'SELL',
  customBufferPoints?: number,
  tick = 0.05
): { limitPrice: number; bufferPoints: number } {
  const safeLtp = Math.max(tick, Number(ltp || 0));
  const defaultDynamicBuffer = Math.max(1.0, Math.min(4.0, safeLtp * 0.015));
  const rawBuffer =
    typeof customBufferPoints === 'number' && Number.isFinite(customBufferPoints) && customBufferPoints > 0
      ? Math.max(0.15, Math.min(10.0, customBufferPoints))
      : defaultDynamicBuffer;
  const bufferPoints = roundToBfoTick(rawBuffer, tick);
  const limitPrice =
    side === 'BUY'
      ? roundToBfoTick(safeLtp + bufferPoints, tick)
      : roundToBfoTick(Math.max(tick, safeLtp - bufferPoints), tick);
  return { limitPrice, bufferPoints };
}

export function classifySmartApiRejectionTag(
  errorCode?: string | null,
  message?: string | null
):
  | 'API_REJECTED_MARGIN'
  | 'API_REJECTED_ORDER_TYPE'
  | 'API_REJECTED_LOT_SIZE'
  | 'TOKEN_MISSING_OR_EXPIRED'
  | 'API_REJECTED_IP'
  | 'API_REJECTED_AUTH'
  | 'API_REJECTED_OTHER' {
  const code = String(errorCode || '').toUpperCase();
  const msg = String(message || '').toLowerCase();
  if (
    code === 'IP_NOT_REGISTERED' ||
    code === 'STATIC_IP_MISMATCH' ||
    /ip.*not.*register|static.*ip|outbound ip/.test(msg)
  ) {
    return 'API_REJECTED_IP';
  }
  if (
    code === 'AG8001' ||
    code === 'AG8002' ||
    code === 'AB1010' ||
    code === 'BROKER_NOT_AUTHENTICATED' ||
    /invalid token|session expired|not authenticated/.test(msg)
  ) {
    return 'API_REJECTED_AUTH';
  }
  if (
    code === 'CONTRACT_TOKEN_UNRESOLVED' ||
    code === 'TOKEN_MISSING_OR_EXPIRED' ||
    /symboltoken|scrip master|expired|contract.*not found|token.*missing/.test(msg)
  ) {
    return 'TOKEN_MISSING_OR_EXPIRED';
  }
  if (
    code === 'AB4005' ||
    code === 'AB4009' ||
    /insufficient|margin|shortfall|fund|rms|exceeds.*limit/.test(msg)
  ) {
    return 'API_REJECTED_MARGIN';
  }
  if (
    code === 'AB4014' ||
    /lot size|multiple of|freeze|invalid quantity/.test(msg)
  ) {
    return 'API_REJECTED_LOT_SIZE';
  }
  if (
    code === 'AB1007' ||
    code === 'AB4018' ||
    code === 'AB4036' ||
    code === 'BFO_MARKET_ORDER_BLOCKED' ||
    /market order|order type|limit|illiquid|lpp|protection|tick size|price range|circuit/.test(msg)
  ) {
    return 'API_REJECTED_ORDER_TYPE';
  }
  return 'API_REJECTED_OTHER';
}

export interface SensexBfoDryRunResult {
  dryRun: true;
  validated: boolean;
  exchange: 'BFO';
  lotSize: number;
  lots: number;
  quantity: number;
  ltp: number;
  bufferPoints: number;
  protectiveLimitPrice: number;
  requestPayload: Record<string, string>;
  simulatedResponse: {
    status: boolean;
    message: string;
    errorcode: string;
    data: {
      script: string;
      orderid: string;
      uniqueorderid: string;
    };
  };
}

export function buildSensexBfoLimitOrderPayload(params: {
  tradingsymbol: string;
  symboltoken: string;
  side: 'BUY' | 'SELL';
  ltp: number;
  lotSize: number;
  lots: number;
  bufferPoints?: number;
  producttype?: 'INTRADAY' | 'CARRYFORWARD';
  duration?: 'DAY' | 'IOC';
}): {
  payload: Record<string, string>;
  quantity: number;
  limitPrice: number;
  bufferPoints: number;
} {
  const safeLotSize = Math.max(1, Math.floor(params.lotSize));
  const safeLots = Math.max(1, Math.floor(params.lots));
  const quantity = safeLotSize * safeLots;
  const { limitPrice, bufferPoints } = computeSensexProtectiveLimitPrice(
    params.ltp,
    params.side,
    params.bufferPoints,
    0.05
  );
  const payload: Record<string, string> = {
    variety: 'NORMAL',
    tradingsymbol: String(params.tradingsymbol || '').trim().toUpperCase(),
    symboltoken: String(params.symboltoken || '').trim(),
    transactiontype: params.side,
    exchange: 'BFO',
    ordertype: 'LIMIT',
    producttype: params.producttype === 'CARRYFORWARD' ? 'CARRYFORWARD' : 'INTRADAY',
    duration: params.duration === 'IOC' ? 'IOC' : 'DAY',
    price: limitPrice.toFixed(2),
    squareoff: '0',
    stoploss: '0',
    quantity: String(quantity),
    disclosedquantity: '0',
  };
  return { payload, quantity, limitPrice, bufferPoints };
}

export function simulateSensexBfoDryRunOrder(params: {
  tradingsymbol: string;
  symboltoken: string;
  side: 'BUY' | 'SELL';
  ltp: number;
  lotSize: number;
  lots: number;
  bufferPoints?: number;
  producttype?: 'INTRADAY' | 'CARRYFORWARD';
}): SensexBfoDryRunResult {
  const built = buildSensexBfoLimitOrderPayload(params);
  const validToken = Boolean(
    built.payload.symboltoken && !built.payload.symboltoken.startsWith('FALLBACK_')
  );
  const validLot = built.quantity > 0 && built.quantity % Math.max(1, Math.floor(params.lotSize)) === 0;
  const validated = Boolean(
    built.payload.exchange === 'BFO' &&
      built.payload.ordertype === 'LIMIT' &&
      validToken &&
      validLot &&
      built.limitPrice >= 0.05
  );
  const simOrderId = `DRYRUN-BFO-${Date.now().toString(36).toUpperCase()}`;
  return {
    dryRun: true,
    validated,
    exchange: 'BFO',
    lotSize: Math.max(1, Math.floor(params.lotSize)),
    lots: Math.max(1, Math.floor(params.lots)),
    quantity: built.quantity,
    ltp: Number(params.ltp.toFixed(2)),
    bufferPoints: built.bufferPoints,
    protectiveLimitPrice: built.limitPrice,
    requestPayload: built.payload,
    simulatedResponse: {
      status: validated,
      message: validated ? 'SUCCESS' : 'VALIDATION_FAILED',
      errorcode: validated ? '' : 'TOKEN_MISSING_OR_EXPIRED',
      data: {
        script: built.payload.tradingsymbol,
        orderid: validated ? simOrderId : '',
        uniqueorderid: validated ? `u-${simOrderId.toLowerCase()}` : '',
      },
    },
  };
}

export interface AngelOrderBookEntry {
  orderId: string;
  uniqueOrderId?: string;
  tradingsymbol: string;
  symboltoken: string;
  transactiontype: string;
  exchange: string;
  producttype: string;
  ordertype: string;
  variety?: string;
  quantity: number;
  filledShares: number;
  unfilledShares: number;
  averagePrice: number;
  price: number;
  triggerPrice: number;
  status: AngelOrderBookStatus;
  rawStatus: string;
  text: string;
  updateTime: string;
}

export interface AngelTradeBookEntry {
  orderId: string;
  fillId: string;
  tradingsymbol: string;
  transactiontype: string;
  exchange: string;
  producttype: string;
  fillSize: number;
  fillPrice: number;
  fillTime: string;
}

export interface AngelExecutionTelemetry {
  lastAutoTrigger: {
    triggered: boolean;
    functionName: string | null;
    signalSymbol: string | null;
    outcome: string | null;
    timestamp: string | null;
  };
  lastApiRequest: {
    sent: boolean;
    endpoint: string | null;
    method: string | null;
    tradingsymbol: string | null;
    symboltoken: string | null;
    exchange: string | null;
    side: 'BUY' | 'SELL' | null;
    quantity: number | null;
    ordertype: string | null;
    purpose: string | null;
    timestamp: string | null;
  };
  lastApiResponse: {
    received: boolean;
    httpStatus: number | null;
    status: boolean | null;
    message: string | null;
    errorCode: string | null;
    orderId: string | null;
    timestamp: string | null;
  };
  lastOrderId: string | null;
  lastOrderBookCheck: {
    checked: boolean;
    orderId: string | null;
    status: AngelOrderBookStatus;
    filledShares: number | null;
    averagePrice: number | null;
    rejectionReason: string | null;
    checkedAt: string | null;
  };
  lastTradeBookCheck: {
    checked: boolean;
    orderId: string | null;
    executedQuantity: number | null;
    averagePrice: number | null;
    fillId: string | null;
    checkedAt: string | null;
  };
  lastStopLossOrder: {
    placed: boolean;
    isBrokerOrder: boolean;
    orderId: string | null;
    tradingsymbol: string | null;
    triggerPrice: number | null;
    status: string | null;
    timestamp: string | null;
  };
  lastAutomaticExit: {
    triggered: boolean;
    triggerType: 'TARGET_HIT' | 'SL_HIT' | 'SQUARED_OFF' | 'RECOVERY_LOCK' | null;
    isBrokerOrder: boolean;
    orderId: string | null;
    tradingsymbol: string | null;
    exitPrice: number | null;
    orderBookStatus: AngelOrderBookStatus;
    timestamp: string | null;
  };
}

function normalizeAngelOrderStatus(raw: unknown): AngelOrderBookStatus {
  const s = String(raw || '')
    .trim()
    .toLowerCase();
  if (!s) return 'NOT_CHECKED';
  if (s === 'complete' || s === 'completed' || s === 'executed' || s === 'traded') return 'COMPLETE';
  if (s === 'rejected' || s === 'validation failed') return 'REJECTED';
  if (s === 'cancelled' || s === 'canceled') return 'CANCELLED';
  if (s.includes('partial')) return 'PARTIALLY FILLED';
  if (
    s === 'open' ||
    s === 'trigger pending' ||
    s === 'put order req received' ||
    s === 'validation pending' ||
    s === 'open pending' ||
    s === 'modify pending' ||
    s === 'after market order req received'
  ) {
    return 'OPEN';
  }
  return 'OPEN';
}

function parseAngelExpiryToMs(raw: string, exchange?: string): number {
  const s = String(raw || '').trim().toUpperCase();
  // Format: "26NOV2026" or "28NOV2024"
  const m = s.match(/^(\d{2})([A-Z]{3})(\d{4})$/);
  if (!m) return Number.MAX_SAFE_INTEGER;
  const months: Record<string, number> = {
    JAN: 0,
    FEB: 1,
    MAR: 2,
    APR: 3,
    MAY: 4,
    JUN: 5,
    JUL: 6,
    AUG: 7,
    SEP: 8,
    OCT: 9,
    NOV: 10,
    DEC: 11,
  };
  const monthIdx = months[m[2]];
  if (monthIdx === undefined) return Number.MAX_SAFE_INTEGER;
  // End of trading day in IST: MCX trades until 23:30 IST (18:00 UTC); NSE/NFO/BFO close at 15:30 IST (10:00 UTC)
  const utcHour = String(exchange || '').toUpperCase() === 'MCX' ? 18 : 10;
  return Date.UTC(Number(m[3]), monthIdx, Number(m[1]), utcHour, 0, 0);
}

export class AngelBrokerService {
  // Read strictly from environment variables — never fabricate active sessions with hardcoded placeholders
  private apiKey: string = (process.env.ANGEL_API_KEY || '').trim();
  private clientCode: string = (process.env.ANGEL_CLIENT_CODE || '').trim().toUpperCase();
  private mpin: string = (process.env.ANGEL_PIN || process.env.ANGEL_PASSWORD || '').trim();
  private totpSecret: string = (process.env.ANGEL_TOTP_KEY || process.env.ANGEL_TOTP_SECRET || '').trim();

  // Isolated per-subscriber live Angel One SmartAPI sessions (strictly keyed by normalized email)
  private subscriberSessions: Map<string, SubscriberLiveBrokerSession> = new Map();
  private subscriberSessionRestorer: ((email: string) => Promise<boolean>) | null = null;

  private isConnected: boolean = false;
  private isRealSessionAuthenticated: boolean = false;
  private jwtToken: string | null = null;
  private refreshToken: string | null = null;
  private feedToken: string | null = null;
  private lastLoginTime: string | null = null;
  private lastLoginAttemptAt: string | null = null;
  private lastAuthErrorCode: string | null = null;
  private lastAuthHttpStatus: number | null = null;
  private lastIpifyEgressIp: string | null = null;
  private lastIpifyCheckedAt: string | null = null;
  private lastIpifyError: string | null = null;
  private lastRoute: 'DIRECT_NAT' | 'PROXY' | null = 'DIRECT_NAT';
  private lastAuthError: string | null =
    'Angel One SmartAPI is not authenticated. Connect with valid API Key, Client Code, MPIN, and 6-digit TOTP to enable real live execution.';
  private accountName: string = 'Angel One (Not Connected)';
  private availableMargin: number = 0;
  private availableCash: number = 0;
  private collateral: number = 0;
  private marginUsed: number = 0;
  private isRealMoneyActive: boolean = false;
  private lastFundsSyncTime: string = '';

  private placedOrdersHistory: AngelOrderResult[] = [];
  private intradayNetPositions: Map<string, BrokerLivePositionItem> = new Map();
  private simulatedOpenPositions: Map<string, BrokerLivePositionItem> = new Map();
  private protectiveStopLossOrders: Map<
    string,
    {
      orderId: string;
      tradeId: string;
      tradingsymbol: string;
      side: 'BUY' | 'SELL';
      quantity: number;
      triggerStopLoss: number;
      targetPrice: number;
      isBrokerOrder: boolean;
      createdAt: string;
    }
  > = new Map();

  // Cached Angel One Scrip Master indexes
  // 1) "UNDERLYING|STRIKE|CE" -> nearest-first option contracts (NFO)
  private nfoOptionIndex: Map<string, ScripMasterOptionEntry[]> = new Map();
  // 2) Exact NFO/MCX tradingsymbol (e.g. "NIFTY29DEC2625700CE" or "CRUDEOIL19DEC26FUT") -> entry
  private nfoByTradingSymbol: Map<string, ScripMasterOptionEntry> = new Map();
  // 3) MCX Commodity options ("CRUDEOIL|6100|CE") and futures ("CRUDEOIL") -> nearest-first contracts
  private mcxOptionIndex: Map<string, ScripMasterOptionEntry[]> = new Map();
  private mcxFutureIndex: Map<string, ScripMasterOptionEntry[]> = new Map();
  // 3a) NFO Index Futures ("BANKNIFTY", "NIFTY") -> nearest-first active monthly FUTIDX contracts
  private nfoFutureIndex: Map<string, ScripMasterOptionEntry[]> = new Map();
  // 3b) BSE F&O (BFO) Index Options ("SENSEX|80500|CE") -> nearest-first official contracts
  private bfoOptionIndex: Map<string, ScripMasterOptionEntry[]> = new Map();
  private bfoSensexContracts: ScripMasterOptionEntry[] = [];
  // Short-lived LTP cache (2-minute TTL) for HTTP 429 / timeout resilience
  private ltpCache: Map<string, { ltp: number; fetchedAt: number }> = new Map();
  // 4) NSE equity symbol ("RELIANCE" or "RELIANCE-EQ") -> { token, symbol }
  private nseEqBySymbol: Map<string, { token: string; symbol: string }> = new Map();
  private scripMasterLoadedAt: number = 0;
  private scripMasterLoadedIstDate: string = '';
  private scripMasterLoadingPromise: Promise<void> | null = null;
  private scripMasterLastError: string | null = null;
  private scripMasterLastFailedAt: number = 0;
  private scripMasterFailureCount: number = 0;
  private scripMasterLastLogAt: number = 0;
  private scripMasterCacheHydrationAttempted: boolean = false;
  // Short read-only cache to respect Angel One's 1 req/sec getOrderBook limit across rapid UI polls
  private orderBookCache: Map<
    string,
    { fetchedAt: number; orders: AngelOrderBookEntry[] }
  > = new Map();

  private routingContract: SmartApiRoutingContract = {
    variety: 'NORMAL',
    exchange: 'AUTO',
    producttype: 'INTRADAY',
    ordertype: 'MARKET',
    duration: 'DAY',
  };

  private telemetry: AngelExecutionTelemetry = {
    lastAutoTrigger: {
      triggered: false,
      functionName: null,
      signalSymbol: null,
      outcome: null,
      timestamp: null,
    },
    lastApiRequest: {
      sent: false,
      endpoint: null,
      method: null,
      tradingsymbol: null,
      symboltoken: null,
      exchange: null,
      side: null,
      quantity: null,
      ordertype: null,
      purpose: null,
      timestamp: null,
    },
    lastApiResponse: {
      received: false,
      httpStatus: null,
      status: null,
      message: null,
      errorCode: null,
      orderId: null,
      timestamp: null,
    },
    lastOrderId: null,
    lastOrderBookCheck: {
      checked: false,
      orderId: null,
      status: 'NOT_CHECKED',
      filledShares: null,
      averagePrice: null,
      rejectionReason: null,
      checkedAt: null,
    },
    lastTradeBookCheck: {
      checked: false,
      orderId: null,
      executedQuantity: null,
      averagePrice: null,
      fillId: null,
      checkedAt: null,
    },
    lastStopLossOrder: {
      placed: false,
      isBrokerOrder: false,
      orderId: null,
      tradingsymbol: null,
      triggerPrice: null,
      status: null,
      timestamp: null,
    },
    lastAutomaticExit: {
      triggered: false,
      triggerType: null,
      isBrokerOrder: false,
      orderId: null,
      tradingsymbol: null,
      exitPrice: null,
      orderBookStatus: 'NOT_CHECKED',
      timestamp: null,
    },
  };

  private subscriberTelemetry: Map<string, AngelExecutionTelemetry> = new Map();

  private createFreshTelemetry(): AngelExecutionTelemetry {
    return {
      lastAutoTrigger: {
        triggered: false,
        functionName: null,
        signalSymbol: null,
        outcome: null,
        timestamp: null,
      },
      lastApiRequest: {
        sent: false,
        endpoint: null,
        method: null,
        tradingsymbol: null,
        symboltoken: null,
        exchange: null,
        side: null,
        quantity: null,
        ordertype: null,
        purpose: null,
        timestamp: null,
      },
      lastApiResponse: {
        received: false,
        httpStatus: null,
        status: null,
        message: null,
        errorCode: null,
        orderId: null,
        timestamp: null,
      },
      lastOrderId: null,
      lastOrderBookCheck: {
        checked: false,
        orderId: null,
        status: 'NOT_CHECKED',
        filledShares: null,
        averagePrice: null,
        rejectionReason: null,
        checkedAt: null,
      },
      lastTradeBookCheck: {
        checked: false,
        orderId: null,
        executedQuantity: null,
        averagePrice: null,
        fillId: null,
        checkedAt: null,
      },
      lastStopLossOrder: {
        placed: false,
        isBrokerOrder: false,
        orderId: null,
        tradingsymbol: null,
        triggerPrice: null,
        status: null,
        timestamp: null,
      },
      lastAutomaticExit: {
        triggered: false,
        triggerType: null,
        isBrokerOrder: false,
        orderId: null,
        tradingsymbol: null,
        exitPrice: null,
        orderBookStatus: 'NOT_CHECKED',
        timestamp: null,
      },
    };
  }

  private getMutableTelemetry(ctx?: AngelBrokerSessionContext): AngelExecutionTelemetry {
    if (ctx && ctx.role === 'SUBSCRIBER') {
      const email = this.normalizeSubEmail(ctx.subscriberEmail);
      if (email) {
        let existing = this.subscriberTelemetry.get(email);
        if (!existing) {
          existing = this.createFreshTelemetry();
          this.subscriberTelemetry.set(email, existing);
        }
        return existing;
      }
    }
    return this.telemetry;
  }

  private approvedOutboundIps: string[] = [];
  // Permanent single-static-IP policy is ALWAYS fail-closed: never auto-allocate or switch to Google's shared IP pool
  private ipLockEnforced: boolean = true;
  private persistedPrimaryIp: string | null = null;
  private persistedSecondaryIp: string | null = null;
  private persistedProxyUrl: string | null = null;
  private detectedPublicIp: string | null = null;
  private lastIpProbeSource: string | null = null;
  private lastEdgeReachable: boolean | null = null;
  private lastEdgeLatencyMs: number | null = null;
  private previousPublicIp: string | null = null;
  private lastKnownPersistedIp: string | null = null;
  private detectedPublicIpAt = 0;
  private lastIpChangeAt = 0;
  private lastSuccessfulIpVerificationAt = 0;
  private lastSuccessfulApiConnectionAt = 0;
  private ipChangeDetectionStatus: IpChangeDetectionStatus = 'DETECTING';
  private autoReconnectStatus: AutoReconnectStatus = 'IDLE';
  private autoReconnectAttempts = 0;
  private lastAutoReconnectAt = 0;
  private lastAutoReconnectDetail: string | null = null;
  private pendingApprovalIp: string | null = null;
  private recoveryInFlight: Promise<AngelApiConnectivityStatus> | null = null;
  private inFlightOrderIdempotencyKeys: Set<string> = new Set();
  private duplicateOrdersPreventedCount = 0;
  private lastAuditLoggedIp: string | null = null;
  private lastAuditLoggedMatched: boolean | null = null;
  private publicIpDetectInFlight: Promise<AngelApiConnectivityStatus> | null = null;
  private lastRejectedIp: string | null = null;
  private staticIpVerificationStatus: StaticIpVerificationStatus = 'PENDING';
  private ipMismatchErrorDetails: string | null = null;
  private ipCircuitBreakerTripped = false;
  private vaultStaticIpVerified = false;
  private vaultStaticIp: string | null = null;
  private vaultStaticIpVerifiedAt: string | null = null;
  private vaultAutoLoginCallback: ((reason: string) => Promise<boolean>) | null = null;
  private staticIpMonitorTimer: NodeJS.Timeout | null = null;
  private readonly STATIC_IP_MONITOR_INTERVAL_MS = 60_000; // Periodic 1-minute static outbound IP watchdog

  constructor() {
    // 0. Load any Admin-saved Primary/Secondary Registered Static IPs from SQLite
    this.loadPersistedStaticIpConfig();

    // 1. Run real outbound public IPv4 verification shortly after startup without delaying server boot
    const initialIpCheckTimer = setTimeout(() => {
      this.verifyStaticOutboundIp(true).catch(() => {});
    }, 3_000);
    initialIpCheckTimer.unref?.();

    // 2. Start periodic outbound IP health monitoring (auto-blocks orders on drift, resumes on verified match)
    this.startStaticIpHealthMonitor();

    // Only auto-connect on boot if ALL 4 real SmartAPI credentials are supplied via environment variables
    if (this.apiKey && this.clientCode && this.mpin && this.totpSecret) {
      this.connect({
        apiKey: this.apiKey,
        clientCode: this.clientCode,
        mpin: this.mpin,
        totpSecret: this.totpSecret,
      }).catch((err) => {
        console.warn('[Angel One] Auto-connect from env failed:', err?.message || err);
      });
    }
  }

  private startStaticIpHealthMonitor(): void {
    if (this.staticIpMonitorTimer) return;
    this.staticIpMonitorTimer = setInterval(() => {
      this.verifyStaticOutboundIp(true).catch(() => {});
    }, this.STATIC_IP_MONITOR_INTERVAL_MS);
    this.staticIpMonitorTimer.unref?.();
  }

  private isValidIpv4(ip?: string | null): boolean {
    if (!ip) return false;
    const trimmed = ip.trim();
    if (!/^(?:\d{1,3}\.){3}\d{1,3}$/.test(trimmed)) return false;
    return trimmed.split('.').every((octet) => {
      const n = Number(octet);
      return Number.isInteger(n) && n >= 0 && n <= 255;
    });
  }

  private parseAndValidateProxyUrl(rawInput?: string | null): URL | null {
    const raw = String(rawInput || '').trim();
    if (!raw) return null;
    try {
      const parsed = new URL(raw);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
      const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
      // Block loopback, private RFC1918, link-local, and cloud metadata endpoints (SSRF guard)
      if (
        !host ||
        host === 'localhost' ||
        host === '127.0.0.1' ||
        host === '0.0.0.0' ||
        host === '::1' ||
        host === 'metadata.google.internal' ||
        host.endsWith('.internal') ||
        host.startsWith('127.') ||
        host.startsWith('0.') ||
        host.startsWith('10.') ||
        host.startsWith('169.254.') ||
        host.startsWith('192.168.') ||
        /^172\.(1[6-9]|2\d|3[01])\./.test(host)
      ) {
        return null;
      }
      return parsed;
    } catch {
      return null;
    }
  }

  /**
   * Strict isolation guard: returns true for admin direct Cloud NAT routing (e.g. AACN805612)
   * and false for any subscriber session or pinned proxy client (e.g. Lavi AABP960143 -> 82.38.233.67).
   */
  private isAdminDirectClient(clientCode?: string | null, subscriberEmail?: string | null): boolean {
    const cleanCc = String(clientCode || '').trim().toUpperCase();
    if (isPinnedProxyClientCode(cleanCc)) return false;
    if (cleanCc === 'AACN805612') return true;
    return !subscriberEmail;
  }

  private getValidatedProxyUrl(): URL | null {
    // ANGEL_PROXY_* env vars and Firestore proxy docs are intentionally NOT used as primary admin route.
    const envStaticProxy = this.parseAndValidateProxyUrl(process.env.STATIC_IP_PROXY_URL || '');
    if (envStaticProxy) return envStaticProxy;
    if (this.persistedProxyUrl) {
      const parsedDb = this.parseAndValidateProxyUrl(this.persistedProxyUrl);
      if (parsedDb) return parsedDb;
    }
    return null;
  }

  /**
   * Optional fallback proxy URL used strictly when DIRECT_NAT exhausts socket retries
   * (ECONNRESET / ETIMEDOUT) and a static proxy is configured via env or persisted vault.
   */
  private getFallbackProxyUrl(): URL | null {
    const candidates = [
      process.env.ANGEL_PROXY_URL || '',
      process.env.STATIC_IP_PROXY_URL || '',
      this.persistedProxyUrl || '',
    ];
    for (const raw of candidates) {
      const parsed = this.parseAndValidateProxyUrl(raw);
      if (parsed) return parsed;
    }
    return null;
  }

  private getStaticProxySource(): 'ADMIN_DB' | 'ENV' | null {
    if (this.parseAndValidateProxyUrl(process.env.STATIC_IP_PROXY_URL || '')) {
      return 'ENV';
    }
    if (this.persistedProxyUrl && this.parseAndValidateProxyUrl(this.persistedProxyUrl)) {
      return 'ADMIN_DB';
    }
    return null;
  }

  private getMaskedProxyUrl(): string | null {
    const parsed = this.getValidatedProxyUrl();
    if (!parsed) return null;
    const authPart = parsed.username || parsed.password ? '***@' : '';
    const portPart = parsed.port ? `:${parsed.port}` : '';
    return `${parsed.protocol}//${authPart}${parsed.hostname}${portPart}`;
  }

  private getEffectiveLocalIp(): string {
    const envLocal = (process.env.ANGEL_LOCAL_IP || '').trim();
    if (this.isValidIpv4(envLocal)) return envLocal;
    try {
      const nets = os.networkInterfaces();
      for (const iface of Object.values(nets)) {
        if (!iface) continue;
        for (const addr of iface) {
          if (addr.family === 'IPv4' && !addr.internal && this.isValidIpv4(addr.address)) {
            return addr.address;
          }
        }
      }
    } catch {
      // Ignore interface enumeration failures
    }
    return '127.0.0.1';
  }

  private ensureStaticIpConfigTable(): void {
    const db = getDb();
    db.exec(`
      CREATE TABLE IF NOT EXISTS Angel_Static_IP_Config (
        id TEXT PRIMARY KEY,
        primary_ip TEXT NOT NULL,
        secondary_ip TEXT,
        approved_ips_json TEXT,
        ip_lock_enforced INTEGER NOT NULL DEFAULT 1,
        proxy_url_encrypted TEXT,
        updated_by TEXT,
        updated_at TEXT NOT NULL
      )
    `);
    const alterCols = [
      'ALTER TABLE Angel_Static_IP_Config ADD COLUMN proxy_url_encrypted TEXT',
      'ALTER TABLE Angel_Static_IP_Config ADD COLUMN approved_ips_json TEXT',
      'ALTER TABLE Angel_Static_IP_Config ADD COLUMN ip_lock_enforced INTEGER NOT NULL DEFAULT 1',
    ];
    for (const stmt of alterCols) {
      try {
        db.exec(stmt);
      } catch {
        // Column already exists
      }
    }
    db.exec(`
      CREATE TABLE IF NOT EXISTS Angel_IP_Verification_Audit_Log (
        id TEXT PRIMARY KEY,
        created_at TEXT NOT NULL,
        event_type TEXT NOT NULL,
        endpoint TEXT,
        active_ip TEXT,
        approved_ips_json TEXT NOT NULL,
        matched INTEGER NOT NULL,
        action_taken TEXT NOT NULL,
        detail TEXT NOT NULL,
        actor_email TEXT
      )
    `);
    db.exec(`
      CREATE TABLE IF NOT EXISTS Angel_Outbound_IP_History (
        id TEXT PRIMARY KEY,
        old_ip TEXT,
        new_ip TEXT NOT NULL,
        changed_at TEXT NOT NULL,
        connection_status TEXT NOT NULL,
        recovery_status TEXT NOT NULL,
        approval_status TEXT NOT NULL,
        detail TEXT NOT NULL,
        approved_by TEXT,
        approved_at TEXT
      )
    `);
    db.exec(`
      CREATE TABLE IF NOT EXISTS Angel_API_Error_Logs (
        id TEXT PRIMARY KEY,
        created_at TEXT NOT NULL,
        operation TEXT NOT NULL,
        endpoint TEXT,
        active_ip TEXT,
        error_code TEXT,
        message TEXT NOT NULL,
        recovery_action TEXT NOT NULL
      )
    `);
    db.exec(`
      CREATE TABLE IF NOT EXISTS Angel_Order_Idempotency (
        idempotency_key TEXT PRIMARY KEY,
        actor_email TEXT NOT NULL,
        tradingsymbol TEXT NOT NULL,
        side TEXT NOT NULL,
        quantity INTEGER NOT NULL,
        order_purpose TEXT NOT NULL,
        status TEXT NOT NULL,
        broker_order_id TEXT,
        active_ip TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )
    `);
  }

  public recordOutboundIpChange(params: {
    oldIp: string | null;
    newIp: string;
    connectionStatus: AngelOutboundIpHistoryEntry['connectionStatus'];
    recoveryStatus: AngelOutboundIpHistoryEntry['recoveryStatus'];
    approvalStatus: AngelOutboundIpHistoryEntry['approvalStatus'];
    detail: string;
    approvedBy?: string | null;
    approvedAt?: string | null;
  }): string | null {
    try {
      this.ensureStaticIpConfigTable();
      const db = getDb();
      const id = `ip_hist_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
      const nowIso = new Date().toISOString();
      db.prepare(
        `INSERT INTO Angel_Outbound_IP_History
         (id, old_ip, new_ip, changed_at, connection_status, recovery_status, approval_status, detail, approved_by, approved_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        id,
        params.oldIp || null,
        params.newIp,
        nowIso,
        params.connectionStatus,
        params.recoveryStatus,
        params.approvalStatus,
        params.detail,
        params.approvedBy || null,
        params.approvedAt || null
      );
      db.prepare(
        `DELETE FROM Angel_Outbound_IP_History
         WHERE id NOT IN (
           SELECT id FROM Angel_Outbound_IP_History ORDER BY changed_at DESC LIMIT 100
         )`
      ).run();
      return id;
    } catch {
      return null;
    }
  }

  private updateLatestIpHistoryForIp(
    ip: string,
    updates: {
      connectionStatus: AngelOutboundIpHistoryEntry['connectionStatus'];
      recoveryStatus: AngelOutboundIpHistoryEntry['recoveryStatus'];
      approvalStatus?: AngelOutboundIpHistoryEntry['approvalStatus'];
      detail: string;
      approvedBy?: string | null;
      approvedAt?: string | null;
    }
  ): void {
    try {
      this.ensureStaticIpConfigTable();
      const db = getDb();
      const latest = db
        .prepare(
          `SELECT id, new_ip FROM Angel_Outbound_IP_History ORDER BY changed_at DESC LIMIT 1`
        )
        .get() as { id?: string; new_ip?: string } | undefined;
      if (latest?.id && latest.new_ip === ip) {
        db.prepare(
          `UPDATE Angel_Outbound_IP_History
           SET connection_status = ?,
               recovery_status = ?,
               approval_status = COALESCE(?, approval_status),
               detail = ?,
               approved_by = COALESCE(?, approved_by),
               approved_at = COALESCE(?, approved_at)
           WHERE id = ?`
        ).run(
          updates.connectionStatus,
          updates.recoveryStatus,
          updates.approvalStatus || null,
          updates.detail,
          updates.approvedBy || null,
          updates.approvedAt || null,
          latest.id
        );
      } else {
        this.recordOutboundIpChange({
          oldIp: this.previousPublicIp,
          newIp: ip,
          connectionStatus: updates.connectionStatus,
          recoveryStatus: updates.recoveryStatus,
          approvalStatus: updates.approvalStatus || 'AUTO_ACTIVE',
          detail: updates.detail,
          approvedBy: updates.approvedBy || null,
          approvedAt: updates.approvedAt || null,
        });
      }
    } catch {
      // Non-fatal history update
    }
  }

  public getOutboundIpHistory(limit = 20): AngelOutboundIpHistoryEntry[] {
    try {
      this.ensureStaticIpConfigTable();
      const db = getDb();
      const safeLimit = Math.max(1, Math.min(100, Math.floor(limit)));
      const rows = db
        .prepare(
          `SELECT id, old_ip, new_ip, changed_at, connection_status, recovery_status, approval_status, detail, approved_by, approved_at
           FROM Angel_Outbound_IP_History
           ORDER BY changed_at DESC
           LIMIT ?`
        )
        .all(safeLimit) as Array<{
        id: string;
        old_ip: string | null;
        new_ip: string;
        changed_at: string;
        connection_status: AngelOutboundIpHistoryEntry['connectionStatus'];
        recovery_status: AngelOutboundIpHistoryEntry['recoveryStatus'];
        approval_status: AngelOutboundIpHistoryEntry['approvalStatus'];
        detail: string;
        approved_by: string | null;
        approved_at: string | null;
      }>;
      return rows.map((r) => ({
        id: r.id,
        oldIp: r.old_ip || null,
        newIp: r.new_ip,
        changedAt: r.changed_at,
        connectionStatus: r.connection_status,
        recoveryStatus: r.recovery_status,
        approvalStatus: r.approval_status,
        detail: r.detail,
        approvedBy: r.approved_by || null,
        approvedAt: r.approved_at || null,
      }));
    } catch {
      return [];
    }
  }

  public recordApiErrorLog(params: {
    operation: string;
    endpoint?: string | null;
    activeIp?: string | null;
    errorCode?: string | null;
    message: string;
    recoveryAction: string;
  }): void {
    try {
      this.ensureStaticIpConfigTable();
      const db = getDb();
      const id = `api_err_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
      const nowIso = new Date().toISOString();
      // Sanitize message so no JWT/API secret ever leaks into logs
      const safeMsg = String(params.message || 'Unknown SmartAPI error')
        .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]')
        .slice(0, 400);
      db.prepare(
        `INSERT INTO Angel_API_Error_Logs
         (id, created_at, operation, endpoint, active_ip, error_code, message, recovery_action)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        id,
        nowIso,
        params.operation,
        params.endpoint || null,
        params.activeIp || this.detectedPublicIp || null,
        params.errorCode || null,
        safeMsg,
        params.recoveryAction
      );
      db.prepare(
        `DELETE FROM Angel_API_Error_Logs
         WHERE id NOT IN (
           SELECT id FROM Angel_API_Error_Logs ORDER BY created_at DESC LIMIT 150
         )`
      ).run();
    } catch {
      // Non-fatal error log write
    }
  }

  public getRecentApiErrorLogs(limit = 15): AngelApiErrorLogEntry[] {
    try {
      this.ensureStaticIpConfigTable();
      const db = getDb();
      const safeLimit = Math.max(1, Math.min(100, Math.floor(limit)));
      const rows = db
        .prepare(
          `SELECT id, created_at, operation, endpoint, active_ip, error_code, message, recovery_action
           FROM Angel_API_Error_Logs
           ORDER BY created_at DESC
           LIMIT ?`
        )
        .all(safeLimit) as Array<{
        id: string;
        created_at: string;
        operation: string;
        endpoint: string | null;
        active_ip: string | null;
        error_code: string | null;
        message: string;
        recovery_action: string;
      }>;
      return rows.map((r) => ({
        id: r.id,
        timestamp: r.created_at,
        operation: r.operation,
        endpoint: r.endpoint || null,
        activeIp: r.active_ip || null,
        errorCode: r.error_code || null,
        message: r.message,
        recoveryAction: r.recovery_action,
      }));
    } catch {
      return [];
    }
  }

  private buildOrderIdempotencyKey(params: {
    explicitKey?: string;
    actorEmail: string;
    tradingsymbol: string;
    side: 'BUY' | 'SELL';
    quantity: number;
    orderPurpose: string;
  }): string {
    if (params.explicitKey && params.explicitKey.trim()) {
      return params.explicitKey.trim().slice(0, 120);
    }
    // Deterministic 90-second dedup window prevents duplicate submission during reconnect/retry storms
    const bucket = Math.floor(Date.now() / 90_000);
    const raw = `${params.actorEmail.toLowerCase()}|${params.tradingsymbol}|${params.side}|${params.quantity}|${params.orderPurpose}|${bucket}`;
    return `idem_${crypto.createHash('sha256').update(raw).digest('hex').slice(0, 24)}`;
  }

  private checkOrderIdempotency(idempotencyKey: string): {
    isDuplicate: boolean;
    status?: string;
    brokerOrderId?: string | null;
  } {
    if (this.inFlightOrderIdempotencyKeys.has(idempotencyKey)) {
      return { isDuplicate: true, status: 'IN_FLIGHT', brokerOrderId: null };
    }
    try {
      this.ensureStaticIpConfigTable();
      const db = getDb();
      const row = db
        .prepare(
          `SELECT status, broker_order_id, updated_at
           FROM Angel_Order_Idempotency
           WHERE idempotency_key = ?`
        )
        .get(idempotencyKey) as
        | { status?: string; broker_order_id?: string | null; updated_at?: string }
        | undefined;
      if (!row?.status) return { isDuplicate: false };
      const ageMs = row.updated_at ? Date.now() - Date.parse(row.updated_at) : 0;
      if ((row.status === 'IN_FLIGHT' || row.status === 'CONFIRMED') && ageMs < 150_000) {
        return {
          isDuplicate: true,
          status: row.status,
          brokerOrderId: row.broker_order_id || null,
        };
      }
      return { isDuplicate: false };
    } catch {
      return { isDuplicate: false };
    }
  }

  private upsertOrderIdempotency(params: {
    idempotencyKey: string;
    actorEmail: string;
    tradingsymbol: string;
    side: 'BUY' | 'SELL';
    quantity: number;
    orderPurpose: string;
    status: 'IN_FLIGHT' | 'CONFIRMED' | 'REJECTED' | 'UNKNOWN_NETWORK';
    brokerOrderId?: string | null;
  }): void {
    try {
      this.ensureStaticIpConfigTable();
      const db = getDb();
      const nowIso = new Date().toISOString();
      db.prepare(
        `INSERT INTO Angel_Order_Idempotency
         (idempotency_key, actor_email, tradingsymbol, side, quantity, order_purpose, status, broker_order_id, active_ip, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(idempotency_key) DO UPDATE SET
           status = excluded.status,
           broker_order_id = COALESCE(excluded.broker_order_id, Angel_Order_Idempotency.broker_order_id),
           active_ip = excluded.active_ip,
           updated_at = excluded.updated_at`
      ).run(
        params.idempotencyKey,
        params.actorEmail,
        params.tradingsymbol,
        params.side,
        params.quantity,
        params.orderPurpose,
        params.status,
        params.brokerOrderId || null,
        this.detectedPublicIp || null,
        nowIso,
        nowIso
      );
      // Retain recent 300 idempotency records
      db.prepare(
        `DELETE FROM Angel_Order_Idempotency
         WHERE idempotency_key NOT IN (
           SELECT idempotency_key FROM Angel_Order_Idempotency ORDER BY updated_at DESC LIMIT 300
         )`
      ).run();
    } catch {
      // Non-fatal idempotency record write
    }
  }

  private async findMatchingRecentBrokerOrder(
    tradingsymbol: string,
    side: 'BUY' | 'SELL',
    quantity: number,
    ctx?: AngelBrokerSessionContext
  ): Promise<{ orderId: string; status: string } | null> {
    try {
      const book = await this.fetchOrderBook(ctx, true);
      if (!book.success || !Array.isArray(book.orders) || book.orders.length === 0) {
        return null;
      }
      const match = book.orders.find((o) => {
        const symMatch = String(o.tradingsymbol || '').toUpperCase() === tradingsymbol.toUpperCase();
        const sideMatch = String(o.transactiontype || '').toUpperCase() === side;
        const qtyMatch = Number(o.quantity || 0) === quantity;
        const st = String(o.status || '').toUpperCase();
        const notRejectedOrCancelled = !/REJECT|CANCEL/.test(st);
        return symMatch && sideMatch && qtyMatch && notRejectedOrCancelled;
      });
      if (match && match.orderId) {
        return {
          orderId: String(match.orderId),
          status: String(match.status || 'OPEN'),
        };
      }
      return null;
    } catch {
      return null;
    }
  }

  public recordIpVerificationAudit(params: {
    eventType: string;
    endpoint?: string | null;
    activeIp?: string | null;
    matched: boolean;
    actionTaken: 'ALLOWED' | 'BLOCKED' | 'VERIFIED' | 'ALERT';
    detail: string;
    actorEmail?: string | null;
  }): void {
    try {
      this.ensureStaticIpConfigTable();
      const db = getDb();
      const id = `ip_aud_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
      const nowIso = new Date().toISOString();
      db.prepare(
        `INSERT INTO Angel_IP_Verification_Audit_Log
         (id, created_at, event_type, endpoint, active_ip, approved_ips_json, matched, action_taken, detail, actor_email)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        id,
        nowIso,
        params.eventType,
        params.endpoint || null,
        params.activeIp || null,
        JSON.stringify(this.approvedOutboundIps),
        params.matched ? 1 : 0,
        params.actionTaken,
        params.detail,
        params.actorEmail || null
      );
      // Keep audit table compact (latest 200 entries)
      db.prepare(
        `DELETE FROM Angel_IP_Verification_Audit_Log
         WHERE id NOT IN (
           SELECT id FROM Angel_IP_Verification_Audit_Log ORDER BY created_at DESC LIMIT 200
         )`
      ).run();
    } catch {
      // Non-fatal audit write failure
    }
  }

  public getRecentIpVerificationAuditLog(limit = 20): AngelIpVerificationAuditEntry[] {
    try {
      this.ensureStaticIpConfigTable();
      const db = getDb();
      const safeLimit = Math.max(1, Math.min(100, Math.floor(limit)));
      const rows = db
        .prepare(
          `SELECT id, created_at, event_type, endpoint, active_ip, approved_ips_json, matched, action_taken, detail, actor_email
           FROM Angel_IP_Verification_Audit_Log
           ORDER BY created_at DESC
           LIMIT ?`
        )
        .all(safeLimit) as Array<{
        id: string;
        created_at: string;
        event_type: string;
        endpoint: string | null;
        active_ip: string | null;
        approved_ips_json: string;
        matched: number;
        action_taken: string;
        detail: string;
        actor_email: string | null;
      }>;
      return rows.map((r) => {
        let parsedIps: string[] = [...this.approvedOutboundIps];
        try {
          const arr = JSON.parse(r.approved_ips_json);
          if (Array.isArray(arr) && arr.length > 0) {
            parsedIps = arr.map((x) => String(x));
          }
        } catch {
          // Use current approved list
        }
        return {
          id: r.id,
          timestamp: r.created_at,
          eventType: r.event_type,
          endpoint: r.endpoint || null,
          activeIp: r.active_ip || null,
          approvedIps: parsedIps,
          matched: Boolean(r.matched),
          actionTaken:
            r.action_taken === 'ALLOWED' ||
            r.action_taken === 'BLOCKED' ||
            r.action_taken === 'VERIFIED' ||
            r.action_taken === 'ALERT'
              ? r.action_taken
              : r.matched
              ? 'VERIFIED'
              : 'BLOCKED',
          detail: r.detail,
          actorEmail: r.actor_email || null,
        };
      });
    } catch {
      return [];
    }
  }

  private loadPersistedStaticIpConfig(): void {
    try {
      this.ensureStaticIpConfigTable();
      const db = getDb();
      const nowIso = new Date().toISOString();
      const row = db
        .prepare(
          'SELECT primary_ip, secondary_ip, approved_ips_json, ip_lock_enforced, proxy_url_encrypted, updated_by FROM Angel_Static_IP_Config WHERE id = ?'
        )
        .get('global') as
        | {
            primary_ip?: string | null;
            secondary_ip?: string | null;
            approved_ips_json?: string | null;
            ip_lock_enforced?: number | null;
            proxy_url_encrypted?: string | null;
            updated_by?: string | null;
          }
        | undefined;

      // Clear any legacy auto-detected dynamic IP or legacy 3-IP system restriction rows
      const UNFIXED_LEGACY_IPS = new Set(['34.34.244.89', '34.34.244.47', '34.34.244.155']);
      const isLegacyOrDynamicAutoRow =
        Boolean(row?.updated_by === 'SYSTEM_PERMANENT_LOCK') ||
        Boolean(row?.updated_by === 'DYNAMIC_IP_AUTO_DETECT') ||
        (Boolean(row?.primary_ip) && UNFIXED_LEGACY_IPS.has(String(row?.primary_ip).trim()));

      if (isLegacyOrDynamicAutoRow && row) {
        db.prepare(
          `UPDATE Angel_Static_IP_Config
           SET primary_ip = '',
               secondary_ip = NULL,
               approved_ips_json = '[]',
               ip_lock_enforced = 1,
               updated_by = 'PERMANENT_STATIC_IP_POLICY',
               updated_at = ?
           WHERE id = 'global'`
        ).run(nowIso);
      }

      // Priority 1: Cloud Run / Infrastructure environment variable (preserved across every redeploy, restart & scale event)
      const envReserved = this.getEnvReservedStaticIp();
      if (envReserved) {
        this.persistedPrimaryIp = envReserved;
        this.persistedSecondaryIp = null;
        this.approvedOutboundIps = [envReserved];
        this.ipLockEnforced = true;
      } else if (
        row &&
        !isLegacyOrDynamicAutoRow &&
        Boolean(row.ip_lock_enforced) &&
        row.primary_ip &&
        this.isValidIpv4(row.primary_ip)
      ) {
        // Priority 2: Explicitly Admin-locked single reserved IPv4 stored in SQLite
        const rawAdminIp = row.primary_ip.trim();
        const adminIp =
          rawAdminIp === RETIRED_EAST1_STATIC_IP ? MUMBAI_CLOUD_NAT_STATIC_IP : rawAdminIp;
        if (rawAdminIp === RETIRED_EAST1_STATIC_IP) {
          console.log(
            `[Static IP Migration] Replaced retired asia-east1 IP ${RETIRED_EAST1_STATIC_IP} with Mumbai Cloud NAT IP ${MUMBAI_CLOUD_NAT_STATIC_IP} (SQLite).`
          );
        }
        this.persistedPrimaryIp = adminIp;
        this.persistedSecondaryIp = null;
        this.approvedOutboundIps = [adminIp];
        this.ipLockEnforced = true;
      } else {
        // Strict fail-closed: no reserved static IP configured yet; live orders stay blocked until configured & verified
        this.persistedPrimaryIp = null;
        this.persistedSecondaryIp = null;
        this.approvedOutboundIps = [];
        this.ipLockEnforced = true;
      }

      if (row?.proxy_url_encrypted) {
        try {
          const decrypted = decryptSensitivePayload(row.proxy_url_encrypted);
          if (this.parseAndValidateProxyUrl(decrypted)) {
            this.persistedProxyUrl = decrypted.trim();
          }
        } catch {
          this.persistedProxyUrl = null;
        }
      }

      // Hydrate previous/last-known outbound IP across restarts from SQLite IP history
      const latestHist = db
        .prepare(
          `SELECT old_ip, new_ip, changed_at
           FROM Angel_Outbound_IP_History
           ORDER BY changed_at DESC
           LIMIT 1`
        )
        .get() as { old_ip?: string | null; new_ip?: string | null; changed_at?: string | null } | undefined;
      if (latestHist?.new_ip && this.isValidIpv4(latestHist.new_ip)) {
        this.lastKnownPersistedIp = latestHist.new_ip;
        if (latestHist.old_ip && this.isValidIpv4(latestHist.old_ip)) {
          this.previousPublicIp = latestHist.old_ip;
        }
        if (latestHist.changed_at) {
          const parsedChangeMs = Date.parse(latestHist.changed_at);
          if (Number.isFinite(parsedChangeMs) && parsedChangeMs > 0) {
            this.lastIpChangeAt = parsedChangeMs;
          }
        }
      }

      // Hydrate last successful verification timestamp from audit log across restarts
      const lastOk = db
        .prepare(
          `SELECT created_at FROM Angel_IP_Verification_Audit_Log
           WHERE matched = 1
           ORDER BY created_at DESC
           LIMIT 1`
        )
        .get() as { created_at?: string } | undefined;
      if (lastOk?.created_at) {
        const parsedMs = Date.parse(lastOk.created_at);
        if (Number.isFinite(parsedMs) && parsedMs > 0) {
          this.lastSuccessfulIpVerificationAt = parsedMs;
        }
      }
    } catch {
      this.approvedOutboundIps = [];
      this.ipLockEnforced = true;
      this.persistedPrimaryIp = null;
      this.persistedSecondaryIp = null;
    }
  }

  public getApprovedOutboundIps(): string[] {
    return [...this.approvedOutboundIps];
  }

  public async updateStaticProxyConfig(params: {
    proxyUrl?: string | null;
    clearProxy?: boolean;
    actorEmail?: string;
  }): Promise<AngelApiConnectivityStatus> {
    this.ensureStaticIpConfigTable();
    const db = getDb();
    const nowIso = new Date().toISOString();

    if (params.clearProxy) {
      this.persistedProxyUrl = null;
      db.prepare(
        `UPDATE Angel_Static_IP_Config
         SET proxy_url_encrypted = NULL, updated_by = ?, updated_at = ?
         WHERE id = 'global'`
      ).run(params.actorEmail || 'admin', nowIso);
      this.recordIpVerificationAudit({
        eventType: 'STATIC_PROXY_CLEARED',
        activeIp: this.detectedPublicIp,
        matched: true,
        actionTaken: 'VERIFIED',
        detail: 'Administrator cleared Static Egress Proxy; re-verifying direct live outbound IP.',
        actorEmail: params.actorEmail || 'admin',
      });
      return this.verifyStaticOutboundIp(true);
    }

    const rawUrl = String(params.proxyUrl || '').trim();
    const parsedProxy = this.parseAndValidateProxyUrl(rawUrl);
    if (!parsedProxy) {
      throw new Error(
        'Invalid Static Egress Proxy URL. Enter a public http:// or https:// proxy URL (e.g., http://username:password@static-proxy-host:8080).'
      );
    }

    // Live-test the candidate Static Proxy BEFORE saving
    const endpoints = [
      'https://api4.ipify.org?format=json',
      'https://api.ipify.org?format=json',
      'https://ipv4.icanhazip.com',
      'https://checkip.amazonaws.com',
      'https://ifconfig.me/ip',
      'https://icanhazip.com',
    ];
    let verifiedStaticIp: string | null = null;
    let lastErr = '';
    for (const endpoint of endpoints) {
      try {
        const res = await this.httpRequestThroughOptionalProxy(
          endpoint,
          {
            method: 'GET',
            headers: { Accept: 'application/json, text/plain' },
            timeoutMs: 6000,
          },
          true,
          parsedProxy
        );
        if (!res.ok) {
          lastErr = `Proxy test returned HTTP ${res.status}`;
          continue;
        }
        const raw = res.rawText.trim();
        let candidate = raw;
        if (raw.startsWith('{')) {
          try {
            candidate = String(JSON.parse(raw)?.ip || '').trim();
          } catch {
            candidate = '';
          }
        }
        if (this.isValidIpv4(candidate)) {
          verifiedStaticIp = candidate;
          break;
        }
        lastErr = 'Proxy did not return a valid public IPv4 address';
      } catch (err: any) {
        lastErr = err?.message || 'Unable to connect through Static Egress Proxy';
      }
    }

    if (!verifiedStaticIp) {
      throw new Error(
        `Static Egress Proxy verification failed (${lastErr || 'connection error'}). Check host, port, and proxy credentials and try again.`
      );
    }

    const existingReserved = this.getReservedStaticIpInfo().ip;
    if (existingReserved && existingReserved !== verifiedStaticIp) {
      throw new Error(
        `Static Egress Proxy outbound IP (${verifiedStaticIp}) does not match permanently reserved Static IPv4 (${existingReserved}). Profit Bull will not automatically switch IPs.`
      );
    }

    const encryptedProxy = encryptSensitivePayload(rawUrl);
    const persistedPrimaryValue = existingReserved || '';
    db.prepare(
      `INSERT INTO Angel_Static_IP_Config
       (id, primary_ip, secondary_ip, approved_ips_json, ip_lock_enforced, proxy_url_encrypted, updated_by, updated_at)
       VALUES ('global', ?, NULL, ?, 1, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         proxy_url_encrypted = excluded.proxy_url_encrypted,
         updated_by = excluded.updated_by,
         updated_at = excluded.updated_at`
    ).run(
      persistedPrimaryValue,
      JSON.stringify(this.approvedOutboundIps),
      encryptedProxy,
      params.actorEmail || 'admin',
      nowIso
    );

    this.persistedProxyUrl = rawUrl;
    this.recordIpVerificationAudit({
      eventType: 'STATIC_PROXY_CONNECTED',
      activeIp: verifiedStaticIp,
      matched: Boolean(existingReserved && existingReserved === verifiedStaticIp),
      actionTaken: existingReserved && existingReserved === verifiedStaticIp ? 'VERIFIED' : 'ALERT',
      detail: `Connected Static Egress Proxy (${this.getMaskedProxyUrl()}) with live outbound IP ${verifiedStaticIp}.`,
      actorEmail: params.actorEmail || 'admin',
    });

    console.log(
      `[Angel Static Proxy] Connected outbound Static IP ${verifiedStaticIp} via ${this.getMaskedProxyUrl()}.`
    );
    return this.verifyStaticOutboundIp(true);
  }

  private getEnvReservedStaticIp(): string | null {
    const candidates = [
      process.env.EXPECTED_STATIC_IP,
      process.env.ANGEL_RESERVED_STATIC_IP,
      process.env.ANGEL_REGISTERED_STATIC_IP,
      process.env.ANGEL_PUBLIC_IP,
    ];
    const region = String(process.env.GCP_REGION || process.env.CLOUD_RUN_REGION || '').trim();
    for (const raw of candidates) {
      const trimmed = String(raw || '').trim();
      if (this.isValidIpv4(trimmed)) {
        if (trimmed === RETIRED_EAST1_STATIC_IP && region === 'asia-south1') {
          return MUMBAI_CLOUD_NAT_STATIC_IP;
        }
        return trimmed;
      }
    }
    return null;
  }

  public getReservedStaticIpInfo(): {
    ip: string | null;
    source: 'ENV' | 'ADMIN_DB' | 'UNCONFIGURED';
  } {
    if (this.persistedPrimaryIp && this.isValidIpv4(this.persistedPrimaryIp)) {
      return { ip: this.persistedPrimaryIp, source: 'ADMIN_DB' };
    }
    const envIp = this.getEnvReservedStaticIp();
    if (envIp) {
      return { ip: envIp, source: 'ENV' };
    }
    return { ip: null, source: 'UNCONFIGURED' };
  }

  /**
   * Commits or rolls back the Super Admin managed Static External IPv4 atomically in SQLite
   * and immediately verifies real backend outbound traffic without interrupting active sessions.
   */
  public async applyManagedStaticIpState(params: {
    ip: string | null;
    actorEmail: string;
    auditEventType: string;
    detail: string;
    verifyNow?: boolean;
  }): Promise<AngelApiConnectivityStatus> {
    this.ensureStaticIpConfigTable();
    const db = getDb();
    const nowIso = new Date().toISOString();
    const cleanIp = params.ip && this.isValidIpv4(params.ip) ? params.ip.trim() : null;

    db.prepare(
      `INSERT INTO Angel_Static_IP_Config
       (id, primary_ip, secondary_ip, approved_ips_json, ip_lock_enforced, updated_by, updated_at)
       VALUES ('global', ?, NULL, ?, 1, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         primary_ip = excluded.primary_ip,
         secondary_ip = NULL,
         approved_ips_json = excluded.approved_ips_json,
         ip_lock_enforced = 1,
         updated_by = excluded.updated_by,
         updated_at = excluded.updated_at`
    ).run(
      cleanIp || '',
      JSON.stringify(cleanIp ? [cleanIp] : []),
      params.actorEmail || 'super_admin',
      nowIso
    );

    this.persistedPrimaryIp = cleanIp;
    this.persistedSecondaryIp = null;
    this.approvedOutboundIps = cleanIp ? [cleanIp] : [];
    this.ipLockEnforced = true;
    this.lastRejectedIp = null;

    this.recordIpVerificationAudit({
      eventType: params.auditEventType,
      activeIp: this.detectedPublicIp,
      matched: Boolean(cleanIp && this.detectedPublicIp === cleanIp),
      actionTaken: cleanIp && this.detectedPublicIp === cleanIp ? 'VERIFIED' : 'ALERT',
      detail: params.detail,
      actorEmail: params.actorEmail || 'super_admin',
    });

    if (params.verifyNow === false) {
      return this.getConnectivityStatus();
    }
    return this.verifyStaticOutboundIp(true);
  }

  public getRegisteredPrimaryIp(): string {
    return this.getReservedStaticIpInfo().ip || '';
  }

  public getRegisteredSecondaryIp(): string | null {
    return null;
  }

  public isIpRegistered(ip?: string | null): boolean {
    if (!ip || !this.isValidIpv4(ip)) return false;
    const reserved = this.getReservedStaticIpInfo().ip;
    if (!reserved) return false;
    return ip.trim() === reserved;
  }

  /**
   * Explicit Administrator-only control for setting or clearing the single permanently reserved Static External IPv4.
   * Profit Bull NEVER automatically allocates or switches to another outbound IP.
   */
  public async updateRegisteredStaticIps(params: {
    reservedStaticIp?: string | null;
    approvedIps?: string[];
    primaryIp?: string | null;
    secondaryIp?: string | null;
    useCurrentOutgoingIp?: boolean;
    clearFixedIps?: boolean;
    explicitAdminAuthorization?: boolean;
    actorEmail?: string;
  }): Promise<AngelApiConnectivityStatus> {
    if (!params.explicitAdminAuthorization) {
      throw new Error(
        'Explicit administrator authorization is required to modify the permanently reserved Static Outbound IP.'
      );
    }

    this.ensureStaticIpConfigTable();
    const db = getDb();
    const nowIso = new Date().toISOString();

    if (params.clearFixedIps) {
      const envIp = this.getEnvReservedStaticIp();
      if (envIp) {
        throw new Error(
          `Reserved Static IP ${envIp} is locked via server environment variable (ANGEL_RESERVED_STATIC_IP). Update Cloud Run deployment configuration to change it.`
        );
      }
      this.approvedOutboundIps = [];
      this.ipLockEnforced = true;
      this.persistedPrimaryIp = null;
      this.persistedSecondaryIp = null;
      this.ipCircuitBreakerTripped = true;
      this.staticIpVerificationStatus = 'MISMATCH';
      this.ipMismatchErrorDetails =
        'PERMANENT STATIC IP NOT CONFIGURED: Reserved static IP was cleared by Admin. Live order placement is blocked until a permanently reserved Google Cloud Static IPv4 is configured and verified.';
      db.prepare(
        `INSERT INTO Angel_Static_IP_Config
         (id, primary_ip, secondary_ip, approved_ips_json, ip_lock_enforced, updated_by, updated_at)
         VALUES ('global', '', NULL, '[]', 1, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           primary_ip = '',
           secondary_ip = NULL,
           approved_ips_json = '[]',
           ip_lock_enforced = 1,
           updated_by = excluded.updated_by,
           updated_at = excluded.updated_at`
      ).run(params.actorEmail || 'admin', nowIso);

      this.recordIpVerificationAudit({
        eventType: 'RESERVED_STATIC_IP_CLEARED',
        activeIp: this.detectedPublicIp,
        matched: false,
        actionTaken: 'BLOCKED',
        detail: `Admin (${params.actorEmail || 'admin'}) cleared reserved static IP; live order placement is blocked fail-closed until a reserved IP is locked.`,
        actorEmail: params.actorEmail || 'admin',
      });
      return this.verifyStaticOutboundIp(true);
    }

    if (params.useCurrentOutgoingIp) {
      throw new Error(
        'Automatic switching to dynamic outbound IP is disabled. Enter the exact Google Cloud reserved Static External IPv4 explicitly.'
      );
    }

    const rawSingleIp =
      (typeof params.reservedStaticIp === 'string' && params.reservedStaticIp.trim()) ||
      (typeof params.primaryIp === 'string' && params.primaryIp.trim()) ||
      (Array.isArray(params.approvedIps) && params.approvedIps.length === 1
        ? String(params.approvedIps[0] || '').trim()
        : '');

    if (!rawSingleIp || !this.isValidIpv4(rawSingleIp)) {
      throw new Error(
        'Provide exactly ONE valid Google Cloud reserved Static External IPv4 address (e.g., 34.131.xx.xx).'
      );
    }

    const envIp = this.getEnvReservedStaticIp();
    if (envIp && envIp !== rawSingleIp) {
      throw new Error(
        `Server environment variable ANGEL_RESERVED_STATIC_IP is locked to ${envIp}. Update your Cloud Run deployment environment variable to change the reserved IP.`
      );
    }

    db.prepare(
      `INSERT INTO Angel_Static_IP_Config
       (id, primary_ip, secondary_ip, approved_ips_json, ip_lock_enforced, updated_by, updated_at)
       VALUES ('global', ?, NULL, ?, 1, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         primary_ip = excluded.primary_ip,
         secondary_ip = NULL,
         approved_ips_json = excluded.approved_ips_json,
         ip_lock_enforced = 1,
         updated_by = excluded.updated_by,
         updated_at = excluded.updated_at`
    ).run(rawSingleIp, JSON.stringify([rawSingleIp]), params.actorEmail || 'admin', nowIso);

    this.approvedOutboundIps = [rawSingleIp];
    this.ipLockEnforced = true;
    this.persistedPrimaryIp = rawSingleIp;
    this.persistedSecondaryIp = null;
    this.lastRejectedIp = null;

    this.recordIpVerificationAudit({
      eventType: 'ADMIN_RESERVED_STATIC_IP_LOCKED',
      activeIp: this.detectedPublicIp,
      matched: this.detectedPublicIp === rawSingleIp,
      actionTaken: 'ALERT',
      detail: `Admin (${params.actorEmail || 'admin'}) locked single permanent reserved Static IPv4 to ${rawSingleIp}.`,
      actorEmail: params.actorEmail || 'admin',
    });
    return this.verifyStaticOutboundIp(true);
  }

  public getEffectivePublicIp(): string {
    if (this.isValidIpv4(this.detectedPublicIp)) {
      return this.detectedPublicIp!;
    }
    return this.getRegisteredPrimaryIp() || '127.0.0.1';
  }

  public setVaultAutoLoginCallback(cb: (reason: string) => Promise<boolean>): void {
    this.vaultAutoLoginCallback = cb;
  }

  public hydrateFromVault(vault: {
    clientId: string;
    apiKey: string;
    mpin: string;
    totpSecret: string;
    verifiedStaticIpv4: string;
    staticIpVerified: boolean;
    verifiedAt: string | null;
    jwtToken: string | null;
    refreshToken: string | null;
    feedToken: string | null;
    sessionUpdatedAt: string | null;
  }): void {
    if (vault.clientId) this.clientCode = vault.clientId.trim().toUpperCase();
    if (vault.apiKey) this.apiKey = vault.apiKey.trim();
    if (vault.mpin) this.mpin = vault.mpin.trim();
    if (vault.totpSecret) this.totpSecret = vault.totpSecret.trim();

    if (vault.verifiedStaticIpv4 && this.isValidIpv4(vault.verifiedStaticIpv4)) {
      const envOverrideIp = this.getEnvReservedStaticIp();
      const rawVaultIp = vault.verifiedStaticIpv4.trim();
      const effectiveVaultIp =
        !envOverrideIp && rawVaultIp === RETIRED_EAST1_STATIC_IP
          ? MUMBAI_CLOUD_NAT_STATIC_IP
          : envOverrideIp || rawVaultIp;
      if (!envOverrideIp && rawVaultIp === RETIRED_EAST1_STATIC_IP) {
        console.log(
          `[Static IP Migration] Replaced retired asia-east1 IP ${RETIRED_EAST1_STATIC_IP} with Mumbai Cloud NAT IP ${MUMBAI_CLOUD_NAT_STATIC_IP} (Vault/Firestore).`
        );
      }
      this.persistedPrimaryIp = effectiveVaultIp;
      this.vaultStaticIp = effectiveVaultIp;
      if (!this.approvedOutboundIps.includes(effectiveVaultIp)) {
        this.approvedOutboundIps = [effectiveVaultIp, ...this.approvedOutboundIps];
      }
      if (vault.staticIpVerified && effectiveVaultIp === rawVaultIp) {
        this.vaultStaticIpVerified = true;
        this.vaultStaticIpVerifiedAt = vault.verifiedAt || new Date().toISOString();
        this.staticIpVerificationStatus = 'VERIFIED';
        this.ipCircuitBreakerTripped = false;
        this.ipMismatchErrorDetails = null;
        if (!this.detectedPublicIp) {
          this.detectedPublicIp = effectiveVaultIp;
        }
      }
    }

    if (
      vault.jwtToken &&
      vault.jwtToken.length > 20 &&
      !vault.jwtToken.startsWith('mock-token-') &&
      !vault.jwtToken.startsWith('live-jwt-token-')
    ) {
      this.jwtToken = vault.jwtToken;
      this.refreshToken = vault.refreshToken || this.refreshToken;
      this.feedToken = vault.feedToken || this.feedToken;
      this.isConnected = true;
      this.isRealSessionAuthenticated = true;
      this.lastAuthError = null;
      this.lastLoginTime = vault.sessionUpdatedAt || this.lastLoginTime || new Date().toISOString();
      this.lastSuccessfulApiConnectionAt = Date.now();
      this.accountName = this.clientCode
        ? `Angel One (${this.clientCode})`
        : 'Angel One SmartAPI';
    }
  }

  public getAdminSessionTokensForPersistence(): {
    clientCode: string;
    apiKey: string;
    mpin: string;
    totpSecret: string;
    jwtToken: string | null;
    refreshToken: string | null;
    feedToken: string | null;
  } {
    return {
      clientCode: this.clientCode,
      apiKey: this.apiKey,
      mpin: this.mpin,
      totpSecret: this.totpSecret,
      jwtToken: this.jwtToken,
      refreshToken: this.refreshToken,
      feedToken: this.feedToken,
    };
  }

  public isStaticIpVerified(): boolean {
    if (this.ipCircuitBreakerTripped) return false;
    if (this.vaultStaticIpVerified && this.vaultStaticIp && this.isValidIpv4(this.vaultStaticIp)) {
      return true;
    }
    const reserved = this.getReservedStaticIpInfo().ip;
    if (!reserved) return false;
    return Boolean(
      this.staticIpVerificationStatus === 'VERIFIED' &&
        this.isValidIpv4(this.detectedPublicIp) &&
        this.detectedPublicIp === reserved
    );
  }

  private markOutboundIpAcceptedByBroker(): void {
    const reserved = this.getReservedStaticIpInfo().ip;
    if (!reserved || !this.detectedPublicIp || this.detectedPublicIp !== reserved) {
      // Never mark verified if the active outbound IP does not match the permanently reserved static IP
      this.ipCircuitBreakerTripped = true;
      this.staticIpVerificationStatus = 'MISMATCH';
      return;
    }
    this.ipCircuitBreakerTripped = false;
    this.lastRejectedIp = null;
    this.ipMismatchErrorDetails = null;
    this.staticIpVerificationStatus = 'VERIFIED';
    this.lastSuccessfulIpVerificationAt = Date.now();
  }

  /**
   * STRICT FAIL-CLOSED PRE-ORDER STATIC IP GATE:
   * Called before EVERY Angel One SmartAPI BUY, SELL, MODIFY, CANCEL, and SQUARE-OFF request.
   * Live order placement is permitted ONLY when a single reserved Static External IPv4 is configured
   * AND the backend's live verified outbound IP matches it byte-for-byte.
   * Never falls back to Google's shared dynamic outbound IP pool.
   */
  public async verifyApprovedOutboundIpForOrder(params: {
    actionLabel: string;
    endpoint: string;
    symbol?: string;
    actorEmail?: string | null;
  }): Promise<{
    allowed: boolean;
    activeIp: string | null;
    approvedIps: string[];
    errorCode?: string;
    message?: string;
  }> {
    const stale =
      !this.isValidIpv4(this.detectedPublicIp) ||
      Date.now() - this.detectedPublicIpAt > 60_000 ||
      this.staticIpVerificationStatus === 'PENDING';
    if (stale) {
      await this.verifyStaticOutboundIp(true).catch(() => null);
    }

    const activeIp = this.detectedPublicIp;
    const reservedIp = this.getReservedStaticIpInfo().ip;
    const approvedIps = reservedIp ? [reservedIp] : [];

    if (!reservedIp) {
      this.ipCircuitBreakerTripped = true;
      this.staticIpVerificationStatus = 'MISMATCH';
      const blockMsg =
        `PERMANENT STATIC IP NOT CONFIGURED: No reserved Google Cloud Static External IPv4 is locked. ` +
        `Live Angel One ${params.actionLabel}${params.symbol ? ` for ${params.symbol}` : ''} was BLOCKED (active egress ${activeIp || 'unknown'} is unverified shared/dynamic IP).`;
      this.ipMismatchErrorDetails = blockMsg;
      this.recordIpVerificationAudit({
        eventType: `ORDER_API_${params.actionLabel}`,
        endpoint: params.endpoint,
        activeIp,
        matched: false,
        actionTaken: 'BLOCKED',
        detail: blockMsg,
        actorEmail: params.actorEmail || null,
      });
      console.error(`[Angel Static IP Gate] BLOCKED ${params.actionLabel}: ${blockMsg}`);
      return {
        allowed: false,
        activeIp,
        approvedIps,
        errorCode: 'STATIC_IP_UNCONFIGURED',
        message: blockMsg,
      };
    }

    const matched = this.isStaticIpVerified();
    if (matched && activeIp && activeIp === reservedIp) {
      this.recordIpVerificationAudit({
        eventType: `ORDER_API_${params.actionLabel}`,
        endpoint: params.endpoint,
        activeIp,
        matched: true,
        actionTaken: 'ALLOWED',
        detail: `${params.actionLabel}${params.symbol ? ` (${params.symbol})` : ''} authorized via permanently reserved Static IP ${activeIp}.`,
        actorEmail: params.actorEmail || null,
      });
      return {
        allowed: true,
        activeIp,
        approvedIps,
      };
    }

    this.ipCircuitBreakerTripped = true;
    this.staticIpVerificationStatus = 'MISMATCH';
    const blockMsg =
      this.ipMismatchErrorDetails ||
      `STATIC IP VERIFICATION FAILED: Backend outbound IP (${activeIp || 'unverified'}) does not match permanently reserved Static IP (${reservedIp}). ` +
        `Angel One ${params.actionLabel}${params.symbol ? ` for ${params.symbol}` : ''} was BLOCKED immediately. Profit Bull will NOT auto-switch IPs.`;
    this.ipMismatchErrorDetails = blockMsg;

    this.recordIpVerificationAudit({
      eventType: `ORDER_API_${params.actionLabel}`,
      endpoint: params.endpoint,
      activeIp,
      matched: false,
      actionTaken: 'BLOCKED',
      detail: blockMsg,
      actorEmail: params.actorEmail || null,
    });

    console.error(`[Angel Static IP Gate] BLOCKED ${params.actionLabel}: ${blockMsg}`);
    return {
      allowed: false,
      activeIp,
      approvedIps,
      errorCode: 'STATIC_IP_MISMATCH',
      message: blockMsg,
    };
  }

  public extractUnregisteredIp(text?: string | null): string | null {
    if (!text) return null;
    const explicitMatch = text.match(
      /\b((?:\d{1,3}\.){3}\d{1,3})\b[^.\n]*not\s+a\s+registered\s+ip/i
    );
    if (explicitMatch && this.isValidIpv4(explicitMatch[1])) {
      return explicitMatch[1];
    }
    if (/not\s+a\s+registered\s+ip|check\s+your\s+registered\s+ip|unregistered\s+ip|ip\s+not\s+whitelisted/i.test(text)) {
      const anyIp = text.match(/\b((?:\d{1,3}\.){3}\d{1,3})\b/);
      if (anyIp && this.isValidIpv4(anyIp[1])) return anyIp[1];
      return this.detectedPublicIp || this.getEffectivePublicIp();
    }
    return null;
  }

  public isUnregisteredIpError(text?: string | null): boolean {
    if (!text) return false;
    return /not\s+a\s+registered\s+ip|check\s+your\s+registered\s+ip|unregistered\s+ip|ip\s+not\s+whitelisted|static_ip_mismatch|unapproved\s+outbound\s+ip/i.test(
      text
    );
  }

  public formatUnregisteredIpMessage(rawMessage: string, fallbackIp?: string | null): string {
    const actualIp =
      this.extractUnregisteredIp(rawMessage) ||
      fallbackIp ||
      this.detectedPublicIp ||
      null;
    this.ipCircuitBreakerTripped = true;
    this.staticIpVerificationStatus = 'MISMATCH';
    this.ipChangeDetectionStatus = 'WHITELIST_REQUIRED';
    this.autoReconnectStatus = 'AWAITING_IP_WHITELIST';
    if (actualIp && this.isValidIpv4(actualIp)) {
      this.lastRejectedIp = actualIp;
      this.pendingApprovalIp = actualIp;
      if (this.detectedPublicIp && this.detectedPublicIp !== actualIp) {
        this.previousPublicIp = this.detectedPublicIp;
        this.lastIpChangeAt = Date.now();
      }
      this.detectedPublicIp = actualIp;
      this.detectedPublicIpAt = Date.now();
      const detail = `Angel One SmartAPI rejected outbound IP ${actualIp} ("${rawMessage.trim()}"). Automated orders halted. Whitelist ${actualIp} in Angel One SmartAPI Portal (smartapi.angelbroking.com → My Apps → Edit App) and click "Approve New IP & Reconnect" in Admin Monitor.`;
      this.ipMismatchErrorDetails = detail;
      this.lastAutoReconnectDetail = detail;
      this.recordIpVerificationAudit({
        eventType: 'BROKER_IP_REJECTION',
        activeIp: actualIp,
        matched: false,
        actionTaken: 'BLOCKED',
        detail,
      });
      this.recordApiErrorLog({
        operation: 'SMARTAPI_IP_WHITELIST',
        endpoint: SMARTAPI_PLACE_ORDER_URL,
        activeIp: actualIp,
        errorCode: 'IP_NOT_WHITELISTED',
        message: rawMessage.trim(),
        recoveryAction: 'HALTED_ORDERS_AWAITING_ADMIN_IP_APPROVAL',
      });
      this.updateLatestIpHistoryForIp(actualIp, {
        connectionStatus: 'AWAITING_WHITELIST',
        recoveryStatus: 'AWAITING_ADMIN_APPROVAL',
        approvalStatus: 'PENDING_ADMIN_APPROVAL',
        detail,
      });
      return detail;
    }
    const fallbackDetail = `Angel One SmartAPI rejected outbound IP ("${rawMessage.trim()}"). Automated orders halted until Admin approves active IP in SmartAPI Portal.`;
    this.ipMismatchErrorDetails = fallbackDetail;
    this.lastAutoReconnectDetail = fallbackDetail;
    this.recordIpVerificationAudit({
      eventType: 'BROKER_IP_REJECTION',
      activeIp: this.detectedPublicIp,
      matched: false,
      actionTaken: 'BLOCKED',
      detail: fallbackDetail,
    });
    this.recordApiErrorLog({
      operation: 'SMARTAPI_IP_WHITELIST',
      endpoint: SMARTAPI_PLACE_ORDER_URL,
      activeIp: this.detectedPublicIp,
      errorCode: 'IP_NOT_WHITELISTED',
      message: rawMessage.trim(),
      recoveryAction: 'HALTED_ORDERS_AWAITING_ADMIN_IP_APPROVAL',
    });
    return fallbackDetail;
  }

  /**
   * Verifies actual HTTPS network reachability to Angel One SmartAPI over the exact same outbound route.
   */
  public async verifyAngelNetworkReachability(): Promise<{
    reachable: boolean;
    httpStatus: number | null;
    latencyMs: number;
    detail: string;
  }> {
    const start = Date.now();
    try {
      const res = await this.httpRequestThroughOptionalProxy(
        'https://apiconnect.angelone.in/',
        {
          method: 'GET',
          headers: { Accept: 'application/json, text/html' },
          timeoutMs: 8000,
          clientCode: this.clientCode || 'AACN805612',
          noFetchFallback: true,
        },
        true
      );
      const latencyMs = Date.now() - start;
      // Any HTTP response (even 403/404 from Angel One edge) confirms TCP+TLS network path is live
      const reachable = res.status > 0;
      this.lastEdgeReachable = reachable;
      this.lastEdgeLatencyMs = latencyMs;
      return {
        reachable,
        httpStatus: res.status,
        latencyMs,
        detail: reachable
          ? `Angel One SmartAPI edge reachable (HTTP ${res.status}, ${latencyMs}ms) via ${this.detectedPublicIp || 'active egress'}.`
          : `Angel One SmartAPI edge unreachable after ${latencyMs}ms.`,
      };
    } catch (err: any) {
      const latencyMs = Date.now() - start;
      this.lastEdgeReachable = false;
      this.lastEdgeLatencyMs = latencyMs;
      return {
        reachable: false,
        httpStatus: null,
        latencyMs,
        detail: `Network connectivity check to apiconnect.angelone.in failed (${err?.message || 'timeout'}, ${latencyMs}ms).`,
      };
    }
  }

  /**
   * 5-STEP AUTOMATIC SMARTAPI RECOVERY PIPELINE:
   * 1. Detect connection failure or outbound IP change
   * 2. Probe current public outbound egress IP
   * 3. Verify HTTPS network connectivity to Angel One SmartAPI
   * 4. Re-establish SmartAPI connection (Admin + persisted subscriber sessions)
   * 5. Verify authentication & API health (RMS / profile check)
   * Never bypasses Angel One IP whitelisting — if broker rejects new IP, stops auto orders & alerts Admin.
   */
  public async recoverSmartApiConnectivity(
    reason: string = 'AUTOMATIC_RECOVERY',
    options?: { adminApproved?: boolean; actorEmail?: string | null; skipIpProbe?: boolean }
  ): Promise<AngelApiConnectivityStatus> {
    if (this.recoveryInFlight) {
      return this.recoveryInFlight;
    }

    const executeRecovery = async (): Promise<AngelApiConnectivityStatus> => {
      const nowIso = new Date().toISOString();
      this.autoReconnectStatus = 'RECONNECTING';
      this.autoReconnectAttempts += 1;
      this.lastAutoReconnectAt = Date.now();
      this.lastAutoReconnectDetail = `Step 1/5: Recovery triggered (${reason})...`;

      try {
        // Step 2: Check current public outbound egress IP
        if (!options?.skipIpProbe) {
          await this.verifyStaticOutboundIp(true, { suppressAutoRecover: true });
        }
        const activeIp = this.detectedPublicIp;

        // Step 3: Verify network connectivity to Angel One SmartAPI
        this.lastAutoReconnectDetail = `Step 3/5: Verifying HTTPS connectivity to apiconnect.angelone.in via ${activeIp || 'egress'}...`;
        const netCheck = await this.verifyAngelNetworkReachability();
        if (!netCheck.reachable) {
          this.autoReconnectStatus = 'FAILED';
          this.lastAutoReconnectDetail = netCheck.detail;
          this.recordApiErrorLog({
            operation: `AUTO_RECOVERY_${reason}`,
            endpoint: 'https://apiconnect.angelone.in/',
            activeIp,
            errorCode: 'NETWORK_UNREACHABLE',
            message: netCheck.detail,
            recoveryAction: 'RETRY_ON_NEXT_MONITOR_CYCLE',
          });
          if (activeIp) {
            this.updateLatestIpHistoryForIp(activeIp, {
              connectionStatus: 'FAILED',
              recoveryStatus: 'FAILED',
              detail: netCheck.detail,
            });
          }
          return this.getConnectivityStatus();
        }

        // Step 4: Re-establish SmartAPI connection (Admin session + active subscriber sessions)
        this.lastAutoReconnectDetail = `Step 4/5: Re-establishing SmartAPI session via ${activeIp || 'active IP'}...`;
        let ipRejectedDuringReconnect = false;
        let reconnectErrorMessage: string | null = null;
        let anySessionVerified = false;

        if (this.apiKey && this.clientCode && this.mpin && this.totpSecret) {
          const refreshed = this.refreshToken
            ? await this.refreshAccessToken(undefined).catch(() => false)
            : false;
          if (!refreshed) {
            const relogin = await this.connect({
              apiKey: this.apiKey,
              clientCode: this.clientCode,
              mpin: this.mpin,
              totpSecret: this.totpSecret,
            });
            if (!relogin.success) {
              reconnectErrorMessage = relogin.message;
              if (this.isUnregisteredIpError(relogin.message) || relogin.data?.unregisteredIp) {
                ipRejectedDuringReconnect = true;
              }
            }
          }
        }

        // Also re-verify / reconnect any persisted subscriber sessions
        const subEmails = Array.from(this.subscriberSessions.keys());
        for (const subEmail of subEmails) {
          try {
            const ok = await this.ensureSubscriberSessionLive(subEmail);
            if (ok) anySessionVerified = true;
          } catch (subErr: any) {
            const subMsg = subErr?.message || '';
            if (this.isUnregisteredIpError(subMsg)) {
              ipRejectedDuringReconnect = true;
              reconnectErrorMessage = subMsg;
            }
          }
        }

        if (ipRejectedDuringReconnect) {
          this.autoReconnectStatus = 'AWAITING_IP_WHITELIST';
          this.ipChangeDetectionStatus = 'WHITELIST_REQUIRED';
          this.ipCircuitBreakerTripped = true;
          this.staticIpVerificationStatus = 'MISMATCH';
          if (activeIp) this.pendingApprovalIp = activeIp;
          this.lastAutoReconnectDetail =
            reconnectErrorMessage ||
            `Angel One rejected active outbound IP ${activeIp}. Whitelist it in SmartAPI Portal and click Approve New IP & Reconnect.`;
          return this.getConnectivityStatus();
        }

        // Step 5: Verify authentication and API health (RMS balance check on live session)
        this.lastAutoReconnectDetail = `Step 5/5: Verifying SmartAPI authentication & API health via ${activeIp || 'active IP'}...`;
        if (this.hasVerifiedLiveSession()) {
          const rms = await this.fetchRMSBalance();
          if (rms.fetched) {
            anySessionVerified = true;
          } else if (
            this.ipCircuitBreakerTripped ||
            this.isUnregisteredIpError(this.ipMismatchErrorDetails) ||
            this.isUnregisteredIpError(this.lastAuthError)
          ) {
            this.autoReconnectStatus = 'AWAITING_IP_WHITELIST';
            this.ipChangeDetectionStatus = 'WHITELIST_REQUIRED';
            this.ipCircuitBreakerTripped = true;
            this.staticIpVerificationStatus = 'MISMATCH';
            if (activeIp) this.pendingApprovalIp = activeIp;
            this.lastAutoReconnectDetail =
              this.ipMismatchErrorDetails ||
              this.lastAuthError ||
              `Angel One SmartAPI rejected outbound IP ${activeIp}. Whitelist it in SmartAPI Portal and click Approve New IP & Reconnect.`;
            return this.getConnectivityStatus();
          } else {
            reconnectErrorMessage =
              this.lastAuthError || 'SmartAPI RMS health check did not return a verified balance response.';
          }
        }

        if (anySessionVerified || this.hasVerifiedLiveSession()) {
          this.lastSuccessfulApiConnectionAt = Date.now();
          this.markOutboundIpAcceptedByBroker();
          this.pendingApprovalIp = null;
          this.autoReconnectStatus = 'RECOVERED';
          this.ipChangeDetectionStatus =
            this.previousPublicIp && activeIp && this.previousPublicIp !== activeIp
              ? 'IP_CHANGED_AUTO_RECOVERED'
              : 'STABLE';
          this.lastAutoReconnectDetail = `Verified SmartAPI session & network health over outbound IP ${activeIp} (${netCheck.latencyMs}ms).`;
          if (activeIp) {
            this.updateLatestIpHistoryForIp(activeIp, {
              connectionStatus: 'CONNECTED',
              recoveryStatus: 'AUTO_RECOVERED',
              approvalStatus: options?.adminApproved ? 'APPROVED_BY_ADMIN' : 'AUTO_ACTIVE',
              detail: this.lastAutoReconnectDetail,
              approvedBy: options?.adminApproved ? options.actorEmail || 'admin' : null,
              approvedAt: options?.adminApproved ? nowIso : null,
            });
          }
          this.recordIpVerificationAudit({
            eventType: options?.adminApproved ? 'ADMIN_IP_APPROVED_RECONNECTED' : `AUTO_RECOVERY_${reason}`,
            activeIp,
            matched: true,
            actionTaken: 'VERIFIED',
            detail: this.lastAutoReconnectDetail,
            actorEmail: options?.actorEmail || null,
          });
        } else if (reconnectErrorMessage) {
          this.autoReconnectStatus = 'FAILED';
          this.lastAutoReconnectDetail = `Network OK (${netCheck.latencyMs}ms), but SmartAPI auth failed: ${reconnectErrorMessage}`;
          this.recordApiErrorLog({
            operation: `AUTO_RECOVERY_${reason}`,
            endpoint: SMARTAPI_LOGIN_URL,
            activeIp,
            errorCode: 'RECONNECT_AUTH_FAILED',
            message: reconnectErrorMessage,
            recoveryAction: 'AWAITING_CREDENTIALS_OR_RETRY',
          });
          if (activeIp) {
            this.updateLatestIpHistoryForIp(activeIp, {
              connectionStatus: 'FAILED',
              recoveryStatus: 'FAILED',
              detail: this.lastAutoReconnectDetail,
            });
          }
        } else {
          // Network reachable, check whether live outbound IP strictly matches the permanently reserved Static IP
          const reservedCheck = this.getReservedStaticIpInfo().ip;
          const strictIpMatched = Boolean(reservedCheck && activeIp && activeIp === reservedCheck);
          if (strictIpMatched) {
            this.autoReconnectStatus = 'RECOVERED';
            this.pendingApprovalIp = null;
            this.ipCircuitBreakerTripped = false;
            this.lastRejectedIp = null;
            this.ipMismatchErrorDetails = null;
            this.staticIpVerificationStatus = 'VERIFIED';
            this.ipChangeDetectionStatus = 'STABLE';
            this.lastAutoReconnectDetail = `Reserved Static IP ${activeIp} & Angel One edge (${netCheck.latencyMs}ms) verified. Connect SmartAPI credentials to activate live orders.`;
            if (activeIp) {
              this.updateLatestIpHistoryForIp(activeIp, {
                connectionStatus: 'DISCONNECTED',
                recoveryStatus: 'AUTO_RECOVERED',
                approvalStatus: options?.adminApproved ? 'APPROVED_BY_ADMIN' : 'AUTO_ACTIVE',
                detail: this.lastAutoReconnectDetail,
                approvedBy: options?.adminApproved ? options.actorEmail || 'admin' : null,
                approvedAt: options?.adminApproved ? nowIso : null,
              });
            }
          } else {
            this.autoReconnectStatus = 'AWAITING_IP_WHITELIST';
            this.ipCircuitBreakerTripped = true;
            this.staticIpVerificationStatus = 'MISMATCH';
            this.ipChangeDetectionStatus = 'WHITELIST_REQUIRED';
            this.pendingApprovalIp = activeIp;
            this.lastAutoReconnectDetail = reservedCheck
              ? `Angel One edge reachable (${netCheck.latencyMs}ms), but outbound IP (${activeIp || 'unknown'}) does not match reserved Static IP (${reservedCheck}). Live orders remain BLOCKED.`
              : `Angel One edge reachable (${netCheck.latencyMs}ms), but no permanent reserved Static IP is configured. Live orders remain BLOCKED.`;
          }
        }

        return this.getConnectivityStatus();
      } catch (err: any) {
        const errMsg = err?.message || 'Unexpected SmartAPI recovery error';
        this.autoReconnectStatus = 'FAILED';
        this.lastAutoReconnectDetail = errMsg;
        this.recordApiErrorLog({
          operation: `AUTO_RECOVERY_${reason}`,
          endpoint: SMARTAPI_LOGIN_URL,
          activeIp: this.detectedPublicIp,
          errorCode: 'RECOVERY_EXCEPTION',
          message: errMsg,
          recoveryAction: 'LOGGED_FOR_ADMIN',
        });
        return this.getConnectivityStatus();
      }
    };

    this.recoveryInFlight = executeRecovery().finally(() => {
      this.recoveryInFlight = null;
    });
    return this.recoveryInFlight;
  }

  /**
   * Re-verifies the permanently reserved Static External IPv4 and reconnects SmartAPI.
   * NEVER switches or bypasses the reserved IP: if the live outbound IP does not match the reserved IP,
   * live order placement remains strictly blocked.
   */
  public async approveDynamicOutboundIp(params: {
    actorEmail?: string | null;
  }): Promise<AngelApiConnectivityStatus> {
    const actor = params.actorEmail || 'admin';
    this.lastRejectedIp = null;
    const status = await this.recoverSmartApiConnectivity('ADMIN_STATIC_IP_REVERIFY', {
      adminApproved: true,
      actorEmail: actor,
    });
    return status;
  }

  /**
   * Probes the server's real public outbound IPv4 (via Cloud NAT Direct VPC Egress or optional Static Proxy)
   * and verifies an EXACT match against the single permanently reserved Static External IPv4.
   * NEVER automatically allocates, rotates, or switches to another IP.
   * Fails closed (blocks live orders) on missing reserved IP, probe timeout, or any IP mismatch.
   */
  public async verifyStaticOutboundIp(
    forceRefresh = true,
    _options?: { suppressAutoRecover?: boolean }
  ): Promise<AngelApiConnectivityStatus> {
    const TTL_MS = 45_000;
    if (
      !forceRefresh &&
      this.detectedPublicIp &&
      Date.now() - this.detectedPublicIpAt < TTL_MS &&
      this.staticIpVerificationStatus !== 'PENDING'
    ) {
      return this.getConnectivityStatus();
    }
    if (this.publicIpDetectInFlight) {
      return this.publicIpDetectInFlight;
    }

    const runProbe = async (): Promise<AngelApiConnectivityStatus> => {
      const endpoints = [
        { url: 'https://api4.ipify.org', label: 'api4.ipify.org' },
        { url: 'https://ipv4.icanhazip.com', label: 'ipv4.icanhazip.com' },
        { url: 'https://checkip.amazonaws.com', label: 'checkip.amazonaws.com' },
      ];
      let measuredIp: string | null = null;
      let probeSource: string | null = null;
      let lastProbeErr: string | null = null;
      const errors: string[] = [];

      for (const endpoint of endpoints) {
        try {
          const res = await this.httpRequestThroughOptionalProxy(
            endpoint.url,
            {
              method: 'GET',
              headers: {
                Accept: 'text/plain, application/json',
                'User-Agent': 'Profitbull-Backend/1.0',
              },
              timeoutMs: 8000,
            },
            true
          );
          if (!res.ok) {
            errors.push(`${endpoint.label}: HTTP ${res.status}`);
            continue;
          }
          const raw = res.rawText.trim();
          let candidate = raw;
          if (raw.startsWith('{')) {
            try {
              const parsed = JSON.parse(raw);
              candidate = String(parsed?.ip || '').trim();
            } catch {
              candidate = '';
            }
          }
          if (this.isValidIpv4(candidate)) {
            measuredIp = candidate;
            probeSource = endpoint.label;
            break;
          }
          errors.push(`${endpoint.label}: non-IPv4 response`);
        } catch (err: any) {
          const detail = describeOutboundNetworkError(err, 8000);
          errors.push(`${endpoint.label}: ${detail}`);
        }
      }

      if (!measuredIp && errors.length > 0) {
        lastProbeErr = errors.join('; ');
      }

      const nowMs = Date.now();
      this.detectedPublicIpAt = nowMs;

      if (!measuredIp) {
        this.recordApiErrorLog({
          operation: 'OUTBOUND_IP_PROBE',
          endpoint: 'https://api.ipify.org',
          activeIp: this.detectedPublicIp,
          errorCode: 'IP_PROBE_TIMEOUT',
          message: lastProbeErr || 'All public IP probe endpoints timed out',
          recoveryAction: 'BLOCKED_LIVE_ORDERS_FAIL_CLOSED',
        });
        this.staticIpVerificationStatus = 'MISMATCH';
        this.ipCircuitBreakerTripped = true;
        this.ipChangeDetectionStatus = 'WHITELIST_REQUIRED';
        this.ipMismatchErrorDetails = `STATIC IP VERIFICATION FAILED: Unable to verify backend outbound IP (${lastProbeErr || 'probe timeout'}). Live order placement is blocked fail-closed.`;
        return this.getConnectivityStatus();
      }

      const priorIp = this.detectedPublicIp || this.lastKnownPersistedIp;
      const ipChanged = Boolean(priorIp && priorIp !== measuredIp);
      const isInitialDetection = !priorIp;

      if (ipChanged) {
        this.previousPublicIp = priorIp;
        this.lastIpChangeAt = nowMs;
      }

      this.detectedPublicIp = measuredIp;
      this.lastIpProbeSource = probeSource;
      this.lastKnownPersistedIp = measuredIp;

      const reservedInfo = this.getReservedStaticIpInfo();
      const reservedIp = reservedInfo.ip;

      // Record IP observation/drift in audit history WITHOUT auto-switching or mutating the reserved IP
      if (ipChanged || isInitialDetection) {
        const histDetail = !reservedIp
          ? `Detected unverified outbound IP ${measuredIp} (no permanent reserved Static IP configured; live orders blocked).`
          : measuredIp === reservedIp
          ? `Verified backend outbound IP ${measuredIp} matches permanently reserved Static IP ${reservedIp}.`
          : `ALERT: Outbound IP drift detected (${priorIp || 'initial'} → ${measuredIp}); does NOT match permanently reserved Static IP ${reservedIp}. Auto-switching is disabled — live orders BLOCKED.`;
        this.recordOutboundIpChange({
          oldIp: ipChanged ? priorIp : null,
          newIp: measuredIp,
          connectionStatus:
            reservedIp && measuredIp === reservedIp
              ? this.hasVerifiedLiveSession()
                ? 'CONNECTED'
                : 'DISCONNECTED'
              : 'AWAITING_WHITELIST',
          recoveryStatus: reservedIp && measuredIp === reservedIp ? 'AUTO_RECOVERED' : 'AWAITING_ADMIN_APPROVAL',
          approvalStatus: reservedIp && measuredIp === reservedIp ? 'APPROVED_BY_ADMIN' : 'PENDING_ADMIN_APPROVAL',
          detail: histDetail,
        });
      }

      // Case 1: No permanently reserved Static External IPv4 configured -> fail closed
      if (!reservedIp) {
        this.staticIpVerificationStatus = 'MISMATCH';
        this.ipCircuitBreakerTripped = true;
        this.ipChangeDetectionStatus = 'WHITELIST_REQUIRED';
        this.pendingApprovalIp = measuredIp;
        this.ipMismatchErrorDetails =
          `PERMANENT STATIC IP NOT CONFIGURED: Backend is egressing via unverified IP ${measuredIp} (shared/dynamic pool) because ANGEL_RESERVED_STATIC_IP is not set. ` +
          `Live order placement is BLOCKED. Deploy Cloud Run with Direct VPC Egress (ALL_TRAFFIC) + Cloud NAT (MANUAL_ONLY reserved IPv4) and verify from the deployed backend.`;

        if (forceRefresh || this.lastAuditLoggedMatched !== false || this.lastAuditLoggedIp !== measuredIp) {
          this.lastAuditLoggedIp = measuredIp;
          this.lastAuditLoggedMatched = false;
          this.recordIpVerificationAudit({
            eventType: forceRefresh ? 'STATIC_IP_UNCONFIGURED_MANUAL' : 'STATIC_IP_UNCONFIGURED_MONITOR',
            activeIp: measuredIp,
            matched: false,
            actionTaken: 'BLOCKED',
            detail: this.ipMismatchErrorDetails,
          });
        }
        return this.getConnectivityStatus();
      }

      // Case 2: Exact match against permanently reserved Static External IPv4
      if (measuredIp === reservedIp) {
        if (this.lastRejectedIp && this.lastRejectedIp === measuredIp && !forceRefresh) {
          this.staticIpVerificationStatus = 'MISMATCH';
          this.ipCircuitBreakerTripped = true;
          this.ipChangeDetectionStatus = 'WHITELIST_REQUIRED';
          return this.getConnectivityStatus();
        }
        this.staticIpVerificationStatus = 'VERIFIED';
        this.ipCircuitBreakerTripped = false;
        this.lastRejectedIp = null;
        this.pendingApprovalIp = null;
        this.ipMismatchErrorDetails = null;
        this.lastSuccessfulIpVerificationAt = nowMs;
        this.ipChangeDetectionStatus = 'STABLE';

        if (forceRefresh || this.lastAuditLoggedMatched !== true || this.lastAuditLoggedIp !== measuredIp) {
          this.lastAuditLoggedIp = measuredIp;
          this.lastAuditLoggedMatched = true;
          this.recordIpVerificationAudit({
            eventType: forceRefresh ? 'STATIC_IP_VERIFIED_MANUAL' : 'STATIC_IP_VERIFIED_MONITOR',
            activeIp: measuredIp,
            matched: true,
            actionTaken: 'VERIFIED',
            detail: `VERIFIED: Live backend outbound IP ${measuredIp} (via ${probeSource || 'probe'}) matches permanently reserved Static IPv4 ${reservedIp}.`,
          });
        }
      } else {
        // Case 3: Outbound IP MISMATCH -> BLOCK live orders immediately, NEVER auto-switch
        this.staticIpVerificationStatus = 'MISMATCH';
        this.ipCircuitBreakerTripped = true;
        this.ipChangeDetectionStatus = 'WHITELIST_REQUIRED';
        this.pendingApprovalIp = measuredIp;
        this.ipMismatchErrorDetails =
          `STATIC IP VERIFICATION FAILED: Live backend outbound IP (${measuredIp}) does not match permanently reserved Static IPv4 (${reservedIp}). ` +
          `Live order placement is BLOCKED immediately. Profit Bull will NOT automatically allocate or switch IPs — verify Cloud Run VPC Egress (ALL_TRAFFIC) and Cloud NAT (MANUAL_ONLY).`;

        if (forceRefresh || this.lastAuditLoggedMatched !== false || this.lastAuditLoggedIp !== measuredIp) {
          this.lastAuditLoggedIp = measuredIp;
          this.lastAuditLoggedMatched = false;
          this.recordIpVerificationAudit({
            eventType: forceRefresh ? 'STATIC_IP_MISMATCH_MANUAL' : 'STATIC_IP_MISMATCH_MONITOR',
            activeIp: measuredIp,
            matched: false,
            actionTaken: 'BLOCKED',
            detail: this.ipMismatchErrorDetails,
          });
        }
      }

      return this.getConnectivityStatus();
    };

    this.publicIpDetectInFlight = runProbe().finally(() => {
      this.publicIpDetectInFlight = null;
    });
    return this.publicIpDetectInFlight;
  }

  public async detectOutboundPublicIp(forceRefresh = false): Promise<string | null> {
    const status = await this.verifyStaticOutboundIp(forceRefresh);
    return status.actualOutgoingIp;
  }

  public async ensureOutboundIpDetected(): Promise<string> {
    if (!this.isValidIpv4(this.detectedPublicIp)) {
      await this.verifyStaticOutboundIp(false).catch(() => null);
    }
    return this.getEffectivePublicIp();
  }

  /**
   * Builds the live backend-verified Permanent Static Outbound IP Deployment Report.
   * Never reports VERIFIED unless the deployed backend's real outbound IP matches the reserved static IP
   * AND Cloud NAT (MANUAL_ONLY) + VPC Egress (ALL_TRAFFIC) configuration are confirmed.
   */
  public getDeploymentVerificationReport(): CloudStaticIpDeploymentReport {
    const reservedInfo = this.getReservedStaticIpInfo();
    const reservedStaticIp = reservedInfo.ip;
    const actualOutgoingIp = this.detectedPublicIp;
    const usingProxy = Boolean(this.getValidatedProxyUrl());
    const ipExactMatch = Boolean(
      reservedStaticIp && actualOutgoingIp && actualOutgoingIp === reservedStaticIp
    );

    const cloudRunService = (process.env.K_SERVICE || '').trim() || null;
    const cloudRunRevision = (process.env.K_REVISION || '').trim() || null;
    const cloudRegion = (process.env.GCP_REGION || process.env.CLOUD_RUN_REGION || 'asia-south1').trim();
    const vpcNetwork = (process.env.VPC_NETWORK || '').trim() || null;
    const vpcSubnet = (process.env.VPC_SUBNET || '').trim() || null;
    const vpcConnector = (process.env.VPC_CONNECTOR || '').trim() || null;
    const vpcEgressMode = (process.env.VPC_EGRESS_MODE || '').trim().toUpperCase() || 'UNCONFIGURED';
    const cloudRouterName = (process.env.CLOUD_ROUTER_NAME || '').trim() || null;
    const cloudNatName = (process.env.CLOUD_NAT_NAME || '').trim() || null;
    const cloudNatStaticIpResource = (process.env.CLOUD_NAT_STATIC_IP_RESOURCE || '').trim() || null;
    const rawNatMode = (process.env.CLOUD_NAT_ALLOCATION_MODE || '').trim().toUpperCase();
    const cloudNatAllocationMode: 'MANUAL_ONLY' | 'UNCONFIGURED' =
      rawNatMode === 'MANUAL_ONLY' ? 'MANUAL_ONLY' : 'UNCONFIGURED';

    const vpcRoutingType: CloudStaticIpDeploymentReport['vpc']['routingType'] = vpcConnector
      ? 'SERVERLESS_VPC_CONNECTOR'
      : vpcNetwork && vpcSubnet
      ? 'DIRECT_VPC_EGRESS'
      : usingProxy
      ? 'STATIC_PROXY'
      : 'UNCONFIGURED';

    const vpcAllTrafficVerified = Boolean(
      vpcEgressMode === 'ALL_TRAFFIC' && (vpcConnector || (vpcNetwork && vpcSubnet))
    );
    const cloudNatManualConfigured = Boolean(
      cloudNatAllocationMode === 'MANUAL_ONLY' && cloudNatName && cloudRouterName
    );

    let cloudNatStatus: CloudStaticIpDeploymentReport['cloudNat']['status'];
    if (cloudNatManualConfigured && vpcAllTrafficVerified && ipExactMatch && !this.ipCircuitBreakerTripped) {
      cloudNatStatus = 'ACTIVE_MANUAL_STATIC_IP';
    } else if (usingProxy && ipExactMatch && !this.ipCircuitBreakerTripped) {
      cloudNatStatus = 'ACTIVE_STATIC_PROXY';
    } else if (reservedStaticIp && actualOutgoingIp && !ipExactMatch) {
      cloudNatStatus = 'MISMATCH_DETECTED';
    } else {
      cloudNatStatus = 'NOT_CONFIGURED';
    }

    const liveOrdersBlocked = !this.isStaticIpVerified();
    const fullyVerifiedPermanentCloudNat = Boolean(
      reservedStaticIp &&
        ipExactMatch &&
        !liveOrdersBlocked &&
        cloudNatManualConfigured &&
        vpcAllTrafficVerified
    );

    const checks: CloudStaticIpCheckItem[] = [
      {
        key: 'reserved_static_ip_configured',
        label: 'Single Reserved Static IPv4 Locked',
        passed: Boolean(reservedStaticIp),
        detail: reservedStaticIp
          ? `Locked to ${reservedStaticIp} (source: ${reservedInfo.source})`
          : 'No reserved Google Cloud Static External IPv4 configured (ANGEL_RESERVED_STATIC_IP is empty).',
      },
      {
        key: 'live_outbound_ip_matches_reserved',
        label: 'Live Backend Outbound IP Exact Match',
        passed: ipExactMatch && !this.ipCircuitBreakerTripped,
        detail: ipExactMatch
          ? `Live egress IP ${actualOutgoingIp} (probed via ${this.lastIpProbeSource || 'HTTPS'}) matches reserved IP ${reservedStaticIp}.`
          : actualOutgoingIp
          ? `MISMATCH: Live backend egress IP is ${actualOutgoingIp}${reservedStaticIp ? ` (expected ${reservedStaticIp})` : ' — unverified shared pool IP'}.`
          : 'Live outbound IP probe has not succeeded yet.',
      },
      {
        key: 'vpc_egress_all_traffic',
        label: 'Direct VPC Egress / Connector (ALL_TRAFFIC)',
        passed: vpcAllTrafficVerified,
        detail: vpcAllTrafficVerified
          ? `${vpcRoutingType} active (${vpcConnector ? `connector=${vpcConnector}` : `network=${vpcNetwork}, subnet=${vpcSubnet}`}, egress=ALL_TRAFFIC).`
          : 'VPC_EGRESS_MODE=ALL_TRAFFIC and VPC network/subnet are not yet attached to this runtime.',
      },
      {
        key: 'cloud_nat_manual_only',
        label: 'Cloud Router + Cloud NAT (MANUAL_ONLY)',
        passed: cloudNatManualConfigured,
        detail: cloudNatManualConfigured
          ? `Cloud NAT ${cloudNatName} on router ${cloudRouterName} using MANUAL_ONLY static IP allocation${cloudNatStaticIpResource ? ` (${cloudNatStaticIpResource})` : ''}.`
          : 'Cloud NAT MANUAL_ONLY metadata not present on this runtime (run Terraform or infra/setup-cloud-nat.sh in GCP).',
      },
      {
        key: 'no_auto_ip_switching',
        label: 'Zero Automatic IP Allocation / Switching',
        passed: true,
        detail: 'Permanent single-IP lock active; backend refuses to auto-adopt or switch to Google shared egress IPs.',
      },
      {
        key: 'fail_closed_order_gate',
        label: 'Fail-Closed Live Order Blocker',
        passed: true,
        detail: liveOrdersBlocked
          ? 'Active: All live Angel One BUY/SELL/MODIFY/CANCEL/SQUARE-OFF orders are BLOCKED until static IP verification passes.'
          : `Active: Pre-order IP verification gate passing on reserved Static IP ${reservedStaticIp}.`,
      },
      {
        key: 'credentials_server_side_only',
        label: 'Server-Side Angel One Credential Isolation',
        passed: true,
        detail: 'API key, MPIN, TOTP secret, and JWT/feed tokens are stored strictly on the backend and stripped from logs.',
      },
      {
        key: 'angel_edge_reachability',
        label: 'Angel One SmartAPI Edge Reachability',
        passed: this.lastEdgeReachable === true,
        detail:
          this.lastEdgeReachable === true
            ? `apiconnect.angelone.in reachable (${this.lastEdgeLatencyMs ?? 0}ms) over unified outbound route.`
            : this.lastEdgeReachable === false
            ? `apiconnect.angelone.in unreachable (${this.lastEdgeLatencyMs ?? 0}ms).`
            : 'Click Verify Outbound IP or Run Recovery to test Angel One edge latency.',
      },
    ];

    const remediationSteps: string[] = [];
    if (!cloudNatManualConfigured || !vpcAllTrafficVerified) {
      remediationSteps.push(
        `Deploy Profit Bull to Google Cloud Run (${cloudRegion}) with Direct VPC Egress (ALL_TRAFFIC) and Cloud NAT (MANUAL_ONLY) using infra/terraform or infra/setup-cloud-nat.sh.`
      );
    }
    if (!reservedStaticIp) {
      remediationSteps.push(
        'Bind the reserved Static External IPv4 via ANGEL_RESERVED_STATIC_IP on Cloud Run (or lock it explicitly below as Admin).'
      );
    } else if (!ipExactMatch) {
      remediationSteps.push(
        `Verify that 100% of Cloud Run outbound traffic routes via Cloud NAT so live outbound IP (${actualOutgoingIp || 'unknown'}) matches reserved IP (${reservedStaticIp}).`
      );
    }
    if (reservedStaticIp) {
      remediationSteps.push(
        `Whitelist ${reservedStaticIp} as the Static IP in Angel One SmartAPI Portal (smartapi.angelbroking.com → My Apps) and run infra/verify-static-ip.sh against the deployed Cloud Run URL.`
      );
    }

    return {
      generatedAt: new Date().toISOString(),
      verdict: fullyVerifiedPermanentCloudNat
        ? 'VERIFIED_PERMANENT_STATIC_IP'
        : 'NOT_VERIFIED_ORDERS_BLOCKED',
      verified: fullyVerifiedPermanentCloudNat,
      enforcementMode: 'PERMANENT_SINGLE_STATIC_IP',
      autoIpSwitchingDisabled: true,
      reservedStaticIp,
      reservedStaticIpSource: reservedInfo.source,
      verifiedOutboundIp: actualOutgoingIp,
      ipExactMatch,
      ipProbeSource: this.lastIpProbeSource,
      lastVerifiedAt: this.detectedPublicIpAt ? new Date(this.detectedPublicIpAt).toISOString() : null,
      liveOrdersBlocked,
      blockReason: liveOrdersBlocked
        ? this.ipMismatchErrorDetails ||
          (!reservedStaticIp
            ? 'No permanently reserved Static External IPv4 is configured.'
            : `Live outbound IP (${actualOutgoingIp || 'unverified'}) does not match reserved Static IP (${reservedStaticIp}).`)
        : null,
      cloudRun: {
        serviceName: cloudRunService,
        revision: cloudRunRevision,
        region: cloudRegion,
        runtimeDetected: Boolean(cloudRunService),
      },
      vpc: {
        egressMode: vpcEgressMode,
        egressAllTrafficVerified: vpcAllTrafficVerified,
        network: vpcNetwork,
        subnet: vpcSubnet,
        connector: vpcConnector,
        routingType: vpcRoutingType,
      },
      cloudNat: {
        status: cloudNatStatus,
        allocationMode: cloudNatAllocationMode,
        routerName: cloudRouterName,
        natName: cloudNatName,
        staticIpResourceName: cloudNatStaticIpResource,
      },
      angelSmartApi: {
        connectionStatus: this.hasVerifiedLiveSession() ? 'CONNECTED' : 'DISCONNECTED',
        clientCode: this.clientCode || null,
        credentialsServerSideOnly: true,
        unifiedEgressRoute: true,
        edgeReachable: this.lastEdgeReachable,
        edgeLatencyMs: this.lastEdgeLatencyMs,
        endpointsCovered: [
          'Login & Token Refresh',
          'RMS Funds & Profile',
          'Market Data / LTP / Quotes',
          'Order Placement (BUY/SELL)',
          'Modify / Cancel / Square-Off',
          'Order Book, Trade Book & Positions',
        ],
      },
      checks,
      remediationSteps,
    };
  }

  public getConnectivityStatus(): AngelApiConnectivityStatus {
    const reservedInfo = this.getReservedStaticIpInfo();
    const reservedStaticIp = reservedInfo.ip;
    const approvedOutboundIps = reservedStaticIp ? [reservedStaticIp] : [];
    const actualOutgoingIp = this.detectedPublicIp;
    const usingProxy = Boolean(this.getValidatedProxyUrl());
    const verified = this.isStaticIpVerified();
    const report = this.getDeploymentVerificationReport();

    const status: StaticIpVerificationStatus =
      this.staticIpVerificationStatus === 'PENDING' && !actualOutgoingIp
        ? 'PENDING'
        : verified
        ? 'VERIFIED'
        : 'MISMATCH';

    let natGatewayStatus: AngelApiConnectivityStatus['natGatewayStatus'];
    let natGatewayDetail: string;
    if (status === 'PENDING') {
      natGatewayStatus = 'VERIFICATION_PENDING';
      natGatewayDetail = 'Probing live backend outbound IPv4 address...';
    } else if (report.cloudNat.status === 'ACTIVE_MANUAL_STATIC_IP') {
      natGatewayStatus = 'DIRECT_CLOUD_EGRESS_VERIFIED';
      natGatewayDetail = `Cloud NAT (${report.cloudNat.natName}, MANUAL_ONLY) verified on permanent Static IP ${actualOutgoingIp} (VPC ALL_TRAFFIC)`;
    } else if (usingProxy && verified) {
      natGatewayStatus = 'ACTIVE_STATIC_PROXY';
      natGatewayDetail = `Static Egress Proxy active on locked Static IP ${actualOutgoingIp}`;
    } else if (verified) {
      natGatewayStatus = 'DIRECT_CLOUD_EGRESS_VERIFIED';
      natGatewayDetail = `Outbound IP ${actualOutgoingIp} matches locked Static IP ${reservedStaticIp}`;
    } else {
      natGatewayStatus = 'DYNAMIC_CLOUD_EGRESS_UNROUTED';
      natGatewayDetail =
        this.ipMismatchErrorDetails ||
        report.blockReason ||
        `Static IP verification failed (${actualOutgoingIp || 'unknown'} vs reserved ${reservedStaticIp || 'unset'}). Live orders blocked.`;
    }

    const sessionVerified = this.hasVerifiedLiveSession();
    const lastResp = this.telemetry.lastApiResponse;
    const liveBlocked = !verified;

    return {
      apiConnectionStatus: sessionVerified ? 'CONNECTED' : 'DISCONNECTED',
      brokerClientCode: this.clientCode || null,
      enforcementMode: 'PERMANENT_SINGLE_STATIC_IP',
      autoIpSwitchingDisabled: true,
      reservedStaticIp,
      reservedStaticIpSource: reservedInfo.source,
      registeredStaticIp: reservedStaticIp || '',
      registeredSecondaryIp: null,
      approvedOutboundIps,
      ipLockEnforced: true,
      actualOutgoingIp,
      previousOutgoingIp: this.previousPublicIp,
      ipChangeDetectionStatus: this.ipChangeDetectionStatus,
      lastIpChangeAt: this.lastIpChangeAt ? new Date(this.lastIpChangeAt).toISOString() : null,
      lastSuccessfulApiConnectionAt: this.lastSuccessfulApiConnectionAt
        ? new Date(this.lastSuccessfulApiConnectionAt).toISOString()
        : null,
      autoReconnectStatus: this.autoReconnectStatus,
      autoReconnectAttempts: this.autoReconnectAttempts,
      lastAutoReconnectAt: this.lastAutoReconnectAt
        ? new Date(this.lastAutoReconnectAt).toISOString()
        : null,
      lastAutoReconnectDetail: this.lastAutoReconnectDetail,
      pendingIpApprovalRequired: Boolean(
        liveBlocked ||
          this.pendingApprovalIp ||
          this.autoReconnectStatus === 'AWAITING_IP_WHITELIST' ||
          this.ipChangeDetectionStatus === 'WHITELIST_REQUIRED'
      ),
      pendingApprovalIp: this.pendingApprovalIp || (liveBlocked ? actualOutgoingIp : null),
      duplicateOrdersPreventedCount: this.duplicateOrdersPreventedCount,
      staticIpVerificationStatus: status,
      natGatewayStatus,
      natGatewayDetail,
      lastIpVerificationAt: this.detectedPublicIpAt
        ? new Date(this.detectedPublicIpAt).toISOString()
        : null,
      lastSuccessfulIpVerificationAt: this.lastSuccessfulIpVerificationAt
        ? new Date(this.lastSuccessfulIpVerificationAt).toISOString()
        : null,
      lastAuthError: sessionVerified ? null : this.lastAuthError,
      lastAuthErrorCode: sessionVerified ? null : this.lastAuthErrorCode,
      lastAuthHttpStatus: sessionVerified ? null : this.lastAuthHttpStatus,
      lastLoginAttemptAt: this.lastLoginAttemptAt,
      lastIpifyEgressIp: this.lastIpifyEgressIp || this.detectedPublicIp || null,
      lastIpifyCheckedAt: this.lastIpifyCheckedAt,
      lastIpifyError: this.lastIpifyError,
      lastRoute: this.lastRoute || 'DIRECT_NAT',
      lastOrderApiResponse: {
        received: Boolean(lastResp.received),
        status: lastResp.status,
        errorCode: lastResp.errorCode,
        message: lastResp.message,
        orderId: lastResp.orderId,
        timestamp: lastResp.timestamp,
      },
      ipMismatchErrorDetails: liveBlocked ? report.blockReason : null,
      liveOrdersBlocked: liveBlocked,
      circuitBreakerTripped: this.ipCircuitBreakerTripped || liveBlocked,
      periodicMonitorIntervalSec: Math.round(this.STATIC_IP_MONITOR_INTERVAL_MS / 1000),
      cloudRunService: report.cloudRun.serviceName,
      cloudRunRevision: report.cloudRun.revision,
      cloudRegion: report.cloudRun.region,
      vpcNetwork: report.vpc.network,
      vpcSubnet: report.vpc.subnet,
      vpcEgressMode: report.vpc.egressMode,
      cloudRouterName: report.cloudNat.routerName,
      cloudNatName: report.cloudNat.natName,
      cloudNatAllocationMode: report.cloudNat.allocationMode,
      staticProxyConfigured: usingProxy,
      staticProxyMasked: this.getMaskedProxyUrl(),
      staticProxySource: this.getStaticProxySource(),
      isPermanentStaticIp: report.verified,
      deploymentReport: report,
      ipVerificationAuditLog: this.getRecentIpVerificationAuditLog(15),
      ipHistoryLog: this.getOutboundIpHistory(15),
      apiErrorLogs: this.getRecentApiErrorLogs(15),
    };
  }

  public getOutboundIpInfo(): {
    publicIp: string | null;
    detectedIp: string | null;
    actualOutgoingIp: string | null;
    configuredStaticIp: string | null;
    approvedOutboundIps: string[];
    ipLockEnforced: boolean;
    staticIpVerificationStatus: StaticIpVerificationStatus;
    natGatewayStatus: AngelApiConnectivityStatus['natGatewayStatus'];
    liveOrdersBlocked: boolean;
    ipMismatchErrorDetails: string | null;
    usingStaticProxy: boolean;
    lastRejectedIp: string | null;
    lastCheckedAt: string | null;
    lastSuccessfulAt: string | null;
  } {
    const conn = this.getConnectivityStatus();
    return {
      publicIp: conn.actualOutgoingIp || conn.registeredStaticIp || null,
      detectedIp: conn.actualOutgoingIp,
      actualOutgoingIp: conn.actualOutgoingIp,
      configuredStaticIp: conn.registeredStaticIp || null,
      approvedOutboundIps: conn.approvedOutboundIps,
      ipLockEnforced: conn.ipLockEnforced,
      staticIpVerificationStatus: conn.staticIpVerificationStatus,
      natGatewayStatus: conn.natGatewayStatus,
      liveOrdersBlocked: conn.liveOrdersBlocked,
      ipMismatchErrorDetails: conn.ipMismatchErrorDetails,
      usingStaticProxy: Boolean(this.getValidatedProxyUrl()),
      lastRejectedIp: this.lastRejectedIp,
      lastCheckedAt: conn.lastIpVerificationAt,
      lastSuccessfulAt: conn.lastSuccessfulIpVerificationAt,
    };
  }

  /**
   * Perform an HTTPS request to Angel One SmartAPI (or hardcoded IP echo endpoints),
   * routing through server-configured `ANGEL_PROXY_URL` via HTTP CONNECT tunnel when present.
   */
  private async httpRequestThroughOptionalProxy(
    targetUrlStr: string,
    options: {
      method?: 'GET' | 'POST';
      headers?: Record<string, string>;
      body?: string;
      timeoutMs?: number;
      maxAttempts?: number;
      noFetchFallback?: boolean;
      subscriberEmail?: string | null;
      clientCode?: string | null;
    },
    allowIpEchoHost = false,
    overrideProxyUrl?: URL | null
  ): Promise<{ ok: boolean; status: number; rawText: string; outboundIpUsed?: string | null }> {
    const targetUrl = new URL(targetUrlStr);
    const allowedHosts = allowIpEchoHost
      ? new Set([
          'apiconnect.angelone.in',
          'api.ipify.org',
          'api4.ipify.org',
          'icanhazip.com',
          'ipv4.icanhazip.com',
          'checkip.amazonaws.com',
          'ifconfig.me',
        ])
      : new Set([
          'apiconnect.angelone.in',
          'api.ipify.org',
          'api4.ipify.org',
          'icanhazip.com',
          'ipv4.icanhazip.com',
          'checkip.amazonaws.com',
        ]);
    if (targetUrl.protocol !== 'https:' || !allowedHosts.has(targetUrl.hostname.toLowerCase())) {
      throw new Error(`Blocked disallowed SmartAPI outbound host: ${targetUrl.hostname}`);
    }

    const isAngelHost = targetUrl.hostname.toLowerCase() === 'apiconnect.angelone.in';
    const isAdminDirectSmartApiCall =
      isAngelHost && this.isAdminDirectClient(options.clientCode, options.subscriberEmail);
    const baseTimeoutMs = options.timeoutMs || 8000;
    // Keep per-attempt timeouts short (5-8s) for apiconnect.angelone.in so webhooks & LTP fetches fail fast
    const timeoutMs = isAngelHost
      ? Math.min(8000, Math.max(5000, baseTimeoutMs))
      : baseTimeoutMs;
    const reqStartedAt = Date.now();

    // Minimal per-subscriber dedicated static IP proxy hook (strictly isolated to subscriber sessions
    // and pinned clients like Lavi AABP960143 -> 82.38.233.67). Admin AACN805612 NEVER enters this path.
    if (
      isAngelHost &&
      !isAdminDirectSmartApiCall &&
      (options.subscriberEmail || isPinnedProxyClientCode(options.clientCode))
    ) {
      const subProxyRes = await dispatchSmartApiThroughSubscriberProxyIfEnabled({
        subscriberEmail: options.subscriberEmail,
        clientCode: options.clientCode,
        targetUrl: targetUrlStr,
        method: options.method,
        headers: options.headers,
        body: options.body,
        timeoutMs,
      });
      if (subProxyRes.handled) {
        return {
          ok: subProxyRes.ok,
          status: subProxyRes.status,
          rawText: subProxyRes.rawText,
          outboundIpUsed: subProxyRes.outboundIpUsed,
        };
      }
    }

    const isTimeoutRetryErr = (err: any): boolean => {
      const code = String(err?.cause?.code || err?.code || '').toUpperCase();
      if (code === 'ERR_PROXY_TUNNEL') return false;
      const msg = String(err?.cause?.message || err?.message || '');
      if (/proxy tunnel/i.test(msg)) return false;
      return (
        /^(ETIMEDOUT|ECONNABORTED)$/.test(code) ||
        /TIMEOUT|ETIMEDOUT|ECONNABORTED|timed out/i.test(msg)
      );
    };

    const isTransientSocketErr = (err: any): boolean => {
      const code = String(err?.cause?.code || err?.code || '').toUpperCase();
      const msg = String(err?.cause?.message || err?.message || '');
      return (
        isTimeoutRetryErr(err) ||
        /^(ECONNRESET|EPIPE|EAI_AGAIN|ERR_SOCKET_CLOSED|UND_ERR_SOCKET)$/.test(code) ||
        /socket hang up|ECONNRESET/i.test(msg)
      );
    };

    // CRITICAL: Never blindly retry non-idempotent order mutation calls (placeOrder/modifyOrder/cancelOrder)
    // on socket/timeout errors — caller must check Order Book / positions first to prevent duplicate orders.
    const isOrderMutationEndpoint =
      isAngelHost &&
      /\/order\/v1\/(placeOrder|modifyOrder|cancelOrder)\b/i.test(targetUrl.pathname);

    const maxAttempts = isOrderMutationEndpoint
      ? 1
      : typeof options.maxAttempts === 'number' && options.maxAttempts >= 1
      ? Math.floor(options.maxAttempts)
      : isAngelHost
      ? 3
      : 2;

    // Route priority for apiconnect.angelone.in:
    // 1) PROXY first whenever a static proxy is configured (ANGEL_PROXY_URL / STATIC_IP_PROXY_URL / vault)
    // 2) Fall back to DIRECT_NAT only if no proxy is configured or if the proxy request itself fails.
    const primaryProxyUrl =
      overrideProxyUrl !== undefined
        ? overrideProxyUrl
        : isAngelHost
        ? this.getFallbackProxyUrl()
        : this.getValidatedProxyUrl();

    const executeViaProxy = async (
      proxyTargetUrl: URL,
      isFallbackRoute: boolean
    ): Promise<{ ok: boolean; status: number; rawText: string; outboundIpUsed?: string | null }> => {
      const proxySecrets = [
        proxyTargetUrl.password ? decodeURIComponent(proxyTargetUrl.password) : '',
        proxyTargetUrl.username ? decodeURIComponent(proxyTargetUrl.username) : '',
      ];
      const maskedProxyLabel = `${proxyTargetUrl.protocol}//${proxyTargetUrl.hostname}:${
        proxyTargetUrl.port || (proxyTargetUrl.protocol === 'https:' ? 443 : 80)
      }`;
      const proxyHostIsIpv4 = net.isIP(proxyTargetUrl.hostname) === 4;
      const requestHeaders: Record<string, string> = {
        'User-Agent': 'Profitbull-Backend/1.0',
        Connection: 'close',
      };
      for (const [k, v] of Object.entries(options.headers || {})) {
        // Align X-ClientPublicIP with the static proxy IPv4 literal so Angel One never sees Cloud NAT IP
        if (isAngelHost && proxyHostIsIpv4 && k.toLowerCase() === 'x-clientpublicip') {
          continue;
        }
        if (k.toLowerCase() === 'connection') {
          continue;
        }
        requestHeaders[k] = v;
      }
      if (isAngelHost && proxyHostIsIpv4) {
        requestHeaders['X-ClientPublicIP'] = proxyTargetUrl.hostname;
      }

      let lastProxyErr: any = null;
      const proxyStartedAt = Date.now();
      for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        const httpsAgent = new HttpsProxyAgent(proxyTargetUrl.toString(), {
          keepAlive: false,
        });
        try {
          const response = await axios.request<string>({
            url: targetUrlStr,
            method: options.method || 'GET',
            headers: requestHeaders,
            data: options.body,
            httpsAgent,
            proxy: false,
            maxRedirects: 0,
            timeout: timeoutMs,
            responseType: 'text',
            transformResponse: [
              (data) => (typeof data === 'string' ? data : data == null ? '' : String(data)),
            ],
            validateStatus: () => true,
          });

          const status = response.status || 0;
          const rawText = typeof response.data === 'string' ? response.data : String(response.data ?? '');
          if (status === 407) {
            console.error(
              `[ANGEL_SMARTAPI][PROXY_FAIL] host=${targetUrl.hostname} proxy=${maskedProxyLabel} stage=PROXY status=407 elapsedMs=${Date.now() - proxyStartedAt} detail=Proxy authentication failed (HTTP 407)`
            );
          } else if (isAngelHost && status >= 400) {
            console.error(
              `[ANGEL_SMARTAPI][PROXY_HTTP_STATUS] host=${targetUrl.hostname} proxy=${maskedProxyLabel} stage=HTTP status=${status} elapsedMs=${Date.now() - proxyStartedAt}`
            );
          } else if (isAngelHost) {
            if (isAdminDirectSmartApiCall) {
              this.lastRoute = 'PROXY';
            }
            console.log(
              `[ANGEL_SMARTAPI][ROUTE_OK] host=${targetUrl.hostname} route=PROXY fallback=${isFallbackRoute} attempt=${attempt}/${maxAttempts} status=${status} elapsedMs=${Date.now() - reqStartedAt}`
            );
          }
          return {
            ok: status >= 200 && status < 300,
            status,
            rawText,
            outboundIpUsed: proxyHostIsIpv4 ? proxyTargetUrl.hostname : this.detectedPublicIp,
          };
        } catch (proxyErr: any) {
          lastProxyErr = proxyErr;
          const errCode = String(proxyErr?.cause?.code || proxyErr?.code || 'NONE').toUpperCase();
          const stage = classifySmartApiNetworkStage(proxyErr, true);
          if (attempt < maxAttempts && isTransientSocketErr(proxyErr)) {
            console.warn(
              `[ANGEL_SMARTAPI][PROXY_RETRY] host=${targetUrl.hostname} stage=${stage} route=PROXY code=${errCode} attempt=${attempt}/${maxAttempts} backoffMs=300`
            );
            await new Promise((r) => setTimeout(r, 300));
            continue;
          }
          break;
        } finally {
          try {
            httpsAgent.destroy();
          } catch {
            // Ignore cleanup errors
          }
        }
      }

      const stage = classifySmartApiNetworkStage(lastProxyErr, true);
      const rawReason = describeOutboundNetworkError(lastProxyErr, timeoutMs);
      const cleanReason = maskSecretsInText(rawReason, proxySecrets);
      const errCode = String(lastProxyErr?.cause?.code || lastProxyErr?.code || 'NONE').toUpperCase();
      const elapsedMs = Date.now() - proxyStartedAt;
      console.error(
        `[ANGEL_SMARTAPI][PROXY_FAIL] host=${targetUrl.hostname} proxy=${maskedProxyLabel} stage=${stage} route=PROXY code=${errCode} attempts=${maxAttempts} elapsedMs=${elapsedMs} detail=${cleanReason}`
      );
      const wrapped = new Error(`Static proxy request failed [${stage}]: ${cleanReason}`);
      (wrapped as any).stage = stage;
      (wrapped as any).code = errCode;
      (wrapped as any).viaProxy = true;
      throw wrapped;
    };

    const executeDirectNat = async (
      isFallbackRoute: boolean
    ): Promise<{ ok: boolean; status: number; rawText: string }> => {
      const directIpv4Https = (): Promise<{ ok: boolean; status: number; rawText: string }> =>
        new Promise((resolve, reject) => {
          const bodyBuf =
            options.body !== undefined ? Buffer.from(options.body, 'utf8') : undefined;
          const reqHeaders: Record<string, string> = {
            Host: targetUrl.host,
            'User-Agent': 'Profitbull-Backend/1.0',
            ...(options.headers || {}),
            Connection: 'close',
          };
          if (bodyBuf && !reqHeaders['Content-Length'] && !reqHeaders['content-length']) {
            reqHeaders['Content-Length'] = String(bodyBuf.length);
          }

          const activeAgent = createFreshAngelHttpsAgent();
          let settled = false;
          const finish = (
            err?: Error,
            result?: { ok: boolean; status: number; rawText: string }
          ) => {
            if (settled) return;
            settled = true;
            clearTimeout(hardTimer);
            try {
              activeAgent.destroy();
            } catch {
              // Ignore agent cleanup errors
            }
            if (err) reject(err);
            else resolve(result!);
          };

          const req = https.request(
            {
              protocol: 'https:',
              hostname: targetUrl.hostname,
              port: Number(targetUrl.port || 443),
              path: `${targetUrl.pathname}${targetUrl.search}`,
              method: options.method || 'GET',
              headers: reqHeaders,
              agent: activeAgent,
              family: 4,
              servername: targetUrl.hostname,
              timeout: timeoutMs,
            },
            (res) => {
              const chunks: Buffer[] = [];
              res.on('data', (chunk: Buffer) => chunks.push(chunk));
              res.on('end', () => {
                const status = res.statusCode || 0;
                const rawText = Buffer.concat(chunks).toString('utf8');
                finish(undefined, {
                  ok: status >= 200 && status < 300,
                  status,
                  rawText,
                });
              });
              res.on('error', (err) => finish(err));
            }
          );

          const hasRuntimeEnvProxy =
            !isAdminDirectSmartApiCall &&
            process.env.NODE_USE_ENV_PROXY === '1' &&
            Boolean(process.env.HTTPS_PROXY || process.env.https_proxy);

          const makeTimeoutErr = () => {
            const timeoutErr = new Error(
              hasRuntimeEnvProxy
                ? `Runtime environment proxy tunnel timed out reaching ${targetUrl.hostname} after ${timeoutMs}ms`
                : `ETIMEDOUT after ${timeoutMs}ms`
            );
            (timeoutErr as any).code = hasRuntimeEnvProxy ? 'ERR_PROXY_TUNNEL' : 'ETIMEDOUT';
            return timeoutErr;
          };

          const hardTimer = setTimeout(() => {
            req.destroy(makeTimeoutErr());
          }, hasRuntimeEnvProxy ? timeoutMs + 500 : timeoutMs);
          hardTimer.unref?.();

          req.on('timeout', () => {
            req.destroy(makeTimeoutErr());
          });
          req.on('error', (err) => finish(err));

          if (bodyBuf) req.write(bodyBuf);
          req.end();
        });

      let lastIpv4Err: any = null;
      for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        try {
          const directRes = await directIpv4Https();
          if (isAngelHost) {
            if (isAdminDirectSmartApiCall) {
              this.lastRoute = 'DIRECT_NAT';
            }
            console.log(
              `[ANGEL_SMARTAPI][ROUTE_OK] host=${targetUrl.hostname} route=DIRECT_NAT fallback=${isFallbackRoute} attempt=${attempt}/${maxAttempts} status=${directRes.status} elapsedMs=${Date.now() - reqStartedAt}`
            );
          }
          return directRes;
        } catch (err: any) {
          lastIpv4Err = err;
          const errCode = String(err?.cause?.code || err?.code || 'NONE').toUpperCase();
          const errStage = classifySmartApiNetworkStage(err, false);
          if (attempt < maxAttempts && isTransientSocketErr(err)) {
            console.warn(
              `[ANGEL_SMARTAPI][DIRECT_RETRY] host=${targetUrl.hostname} stage=${errStage} route=DIRECT_NAT code=${errCode} attempt=${attempt}/${maxAttempts} backoffMs=300`
            );
            await new Promise((r) => setTimeout(r, 300));
            continue;
          }
          break;
        }
      }

      const ipv4Reason = describeOutboundNetworkError(lastIpv4Err, timeoutMs);
      const ipv4Stage = classifySmartApiNetworkStage(lastIpv4Err, false);
      const directErrCode = String(
        lastIpv4Err?.cause?.code || lastIpv4Err?.code || 'NONE'
      ).toUpperCase();

      if (options.noFetchFallback || isAdminDirectSmartApiCall || isFallbackRoute) {
        const directErr = new Error(
          `SmartAPI request to ${targetUrl.hostname} failed [${ipv4Stage}]: ${ipv4Reason}`
        );
        (directErr as any).stage = ipv4Stage;
        (directErr as any).code = lastIpv4Err?.cause?.code || lastIpv4Err?.code;
        const isSandboxProxyTunnel =
          isPreviewSandboxProxyActive() &&
          (directErrCode === 'ERR_PROXY_TUNNEL' || ipv4Stage === 'PROXY');
        if (isSandboxProxyTunnel) {
          console.log(
            `[ANGEL_SMARTAPI][PREVIEW_SANDBOX_NOTE] host=${targetUrl.hostname} stage=${ipv4Stage} route=DIRECT_NAT code=${directErrCode} (outbound blocked by preview sandbox proxy)`
          );
        } else {
          console.error(
            `[ANGEL_SMARTAPI][DIRECT_FAIL] host=${targetUrl.hostname} stage=${ipv4Stage} route=DIRECT_NAT code=${directErrCode} attempts=${maxAttempts} detail=${ipv4Reason}`
          );
        }
        throw directErr;
      }

      // Secondary fallback to standard fetch (keep Connection: close to prevent reused stale sockets)
      const fetchTimeoutMs = isAngelHost ? Math.min(timeoutMs, 8000) : Math.max(timeoutMs, 12000);
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), fetchTimeoutMs);
      timer.unref?.();
      try {
        const res = await fetch(targetUrlStr, {
          method: options.method || 'GET',
          signal: controller.signal,
          headers: {
            'User-Agent': 'Profitbull-Backend/1.0',
            ...(options.headers || {}),
            Connection: 'close',
          },
          body: options.body,
        });
        const rawText = await res.text();
        if (isAngelHost) {
          console.log(
            `[ANGEL_SMARTAPI][ROUTE_OK] host=${targetUrl.hostname} route=DIRECT_NAT_FETCH fallback=true status=${res.status} elapsedMs=${Date.now() - reqStartedAt}`
          );
        }
        return { ok: res.ok, status: res.status, rawText };
      } catch (fetchErr: any) {
        const fetchReason = describeOutboundNetworkError(fetchErr, fetchTimeoutMs);
        const fetchStage = classifySmartApiNetworkStage(fetchErr, false);
        const fetchCode = String(fetchErr?.cause?.code || fetchErr?.code || 'NONE').toUpperCase();
        console.error(
          `[ANGEL_SMARTAPI][ALL_ROUTES_FAILED] host=${targetUrl.hostname} routes=DIRECT_NAT->FETCH directCode=${directErrCode} fetchCode=${fetchCode} stage=${fetchStage} detail=${fetchReason}`
        );
        const combinedErr = new Error(
          `HTTPS ${targetUrl.hostname} failed [IPv4 Agent (${ipv4Stage}): ${ipv4Reason}; Fetch Fallback (${fetchStage}): ${fetchReason}]`
        );
        (combinedErr as any).stage = fetchStage;
        (combinedErr as any).code = fetchErr?.cause?.code || fetchErr?.code || directErrCode;
        throw combinedErr;
      } finally {
        clearTimeout(timer);
      }
    };

    // 1) If a static proxy is configured, try PROXY first and fall back to DIRECT_NAT only on proxy failure.
    if (primaryProxyUrl) {
      if (isAdminDirectSmartApiCall) {
        this.lastRoute = 'PROXY';
      }
      try {
        return await executeViaProxy(primaryProxyUrl, false);
      } catch (proxyPrimaryErr: any) {
        if (!isAngelHost) {
          throw proxyPrimaryErr;
        }
        const proxyErrCode = String(
          proxyPrimaryErr?.cause?.code || proxyPrimaryErr?.code || 'NONE'
        ).toUpperCase();
        console.warn(
          `[ANGEL_SMARTAPI][DIRECT_FALLBACK] host=${targetUrl.hostname} from=PROXY to=DIRECT_NAT stage=${proxyPrimaryErr?.stage || 'PROXY'} code=${proxyErrCode} detail=${proxyPrimaryErr?.message || 'Proxy request failed'}`
        );
        try {
          return await executeDirectNat(true);
        } catch (directFallbackErr: any) {
          const directErrCode = String(
            directFallbackErr?.cause?.code || directFallbackErr?.code || 'NONE'
          ).toUpperCase();
          console.error(
            `[ANGEL_SMARTAPI][ALL_ROUTES_FAILED] host=${targetUrl.hostname} routes=PROXY->DIRECT_NAT proxyCode=${proxyErrCode} directCode=${directErrCode} stage=${directFallbackErr?.stage || 'SOCKET'} detail=${directFallbackErr?.message || 'Both PROXY and DIRECT_NAT failed'}`
          );
          throw directFallbackErr;
        }
      }
    }

    // 2) No proxy configured: use DIRECT_NAT directly (fresh keepAlive=false agent + up to 2 retries @ 300ms).
    if (isAdminDirectSmartApiCall) {
      this.lastRoute = 'DIRECT_NAT';
    }
    return await executeDirectNat(false);
  }

  public buildSmartApiHeaders(
    includeAuth: boolean,
    overrideCreds?: { apiKey: string; jwtToken?: string | null }
  ): Record<string, string> {
    const activeApiKey = overrideCreds ? overrideCreds.apiKey : this.apiKey;
    const activeJwt = overrideCreds ? overrideCreds.jwtToken || null : this.jwtToken;
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'X-UserType': 'USER',
      'X-SourceID': 'WEB',
      'X-ClientLocalIP': this.getEffectiveLocalIp(),
      'X-ClientPublicIP': this.getEffectivePublicIp(),
      'X-MACAddress': process.env.ANGEL_MAC_ADDRESS || 'fe80::216e:6507:4b83:3797',
      'X-PrivateKey': activeApiKey,
    };
    if (includeAuth && activeJwt) {
      const cleanToken = String(activeJwt).trim().replace(/^Bearer\s+/i, '');
      headers.Authorization = `Bearer ${cleanToken}`;
    }
    return headers;
  }

  /**
   * Shared real Angel One SmartAPI `loginByPassword` helper used by both Admin & Subscriber sessions.
   * Ensures `X-ClientPublicIP` matches the live detected outbound IP (or ANGEL_PUBLIC_IP),
   * routes through optional static proxy if configured, and surfaces clear IP-whitelist errors.
   */
  /**
   * Direct IPv4 egress IP probe via https://api.ipify.org?format=json (NO proxy).
   * Records exact container egress IP so we can confirm Mumbai Cloud NAT (34.93.207.42) vs another IP.
   */
  public async probeDirectEgressIpViaIpify(timeoutMs = 4500): Promise<string | null> {
    this.lastIpifyCheckedAt = new Date().toISOString();
    try {
      const ip = await new Promise<string>((resolve, reject) => {
        let settled = false;
        const finish = (err?: Error, value?: string) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          try {
            probeAgent?.destroy();
          } catch {}
          if (err) reject(err);
          else resolve(value || '');
        };

        const probeAgent = createFreshAngelHttpsAgent();
        const req = https.request(
          {
            protocol: 'https:',
            hostname: 'api.ipify.org',
            port: 443,
            path: '/?format=json',
            method: 'GET',
            headers: {
              Accept: 'application/json',
              'User-Agent': 'Profitbull-Backend/1.0',
              Connection: 'close',
            },
            agent: probeAgent,
            family: 4,
            servername: 'api.ipify.org',
            timeout: timeoutMs,
          },
          (res) => {
            const chunks: Buffer[] = [];
            res.on('data', (chunk: Buffer) => chunks.push(chunk));
            res.on('end', () => {
              const raw = Buffer.concat(chunks).toString('utf8').trim();
              if ((res.statusCode || 0) < 200 || (res.statusCode || 0) >= 300) {
                finish(new Error(`api.ipify.org returned HTTP ${res.statusCode || 0}`));
                return;
              }
              try {
                const parsed = JSON.parse(raw);
                const candidate = String(parsed?.ip || '').trim();
                if (!this.isValidIpv4(candidate)) {
                  finish(new Error('api.ipify.org returned invalid IPv4'));
                  return;
                }
                finish(undefined, candidate);
              } catch {
                finish(new Error('api.ipify.org returned non-JSON payload'));
              }
            });
            res.on('error', (err) => finish(err));
          }
        );

        const timer = setTimeout(() => {
          const err = new Error(`api.ipify.org timeout after ${timeoutMs}ms`);
          (err as any).code = 'ETIMEDOUT';
          req.destroy(err);
        }, timeoutMs);
        timer.unref?.();

        req.on('timeout', () => {
          const err = new Error(`api.ipify.org timeout after ${timeoutMs}ms`);
          (err as any).code = 'ETIMEDOUT';
          req.destroy(err);
        });
        req.on('error', (err) => finish(err));
        req.end();
      });

      this.lastIpifyEgressIp = ip;
      this.lastIpifyError = null;
      this.detectedPublicIp = ip;
      this.detectedPublicIpAt = Date.now();
      this.lastIpProbeSource = 'https://api.ipify.org?format=json';

      const expectedStaticIp = this.getReservedStaticIpInfo().ip || '34.93.207.42';
      const matchesExpected = ip === expectedStaticIp;
      if (matchesExpected) {
        console.log(
          `[ANGEL_SMARTAPI][EGRESS_IP_CHECK] source=api.ipify.org route=DIRECT_NAT egressIp=${ip} expected=${expectedStaticIp} match=true`
        );
      } else {
        const logMismatch = isPreviewSandboxProxyActive() ? console.log : console.error;
        logMismatch(
          `[ANGEL_SMARTAPI][EGRESS_IP_MISMATCH] source=api.ipify.org route=DIRECT_NAT egressIp=${ip} expected=${expectedStaticIp} match=false`
        );
      }
      return ip;
    } catch (err: any) {
      const msg = err?.message || 'Unable to probe https://api.ipify.org?format=json';
      this.lastIpifyError = msg;
      console.error(`[ANGEL_SMARTAPI][EGRESS_IP_ERROR] source=api.ipify.org detail=${msg}`);
      return this.lastIpifyEgressIp || this.detectedPublicIp || null;
    }
  }

  public async performSmartApiLogin(params: {
    apiKey: string;
    clientCode: string;
    mpin: string;
    totp: string;
    timeoutMs?: number;
    subscriberEmail?: string | null;
  }): Promise<{
    ok: boolean;
    status: number;
    json: any;
    rawText: string;
    unregisteredIp: string | null;
    errorCode?: string | null;
    formattedError: string | null;
    proxyIpUsed: string | null;
  }> {
    const cleanApiKey = String(params.apiKey || '').trim();
    const cleanClientCode = String(params.clientCode || '').trim().toUpperCase();
    const cleanMpin = String(params.mpin || '').trim();
    const cleanTotp = String(params.totp || '').replace(/\D/g, '').slice(0, 6);
    const isAdminLogin = this.isAdminDirectClient(cleanClientCode, params.subscriberEmail);

    let liveEgressIp: string | null = null;
    if (isAdminLogin) {
      liveEgressIp = await this.probeDirectEgressIpViaIpify(4500);
    }

    // Admin AACN805612 tries DIRECT_NAT first with fresh keepAlive=false sockets, 8s per-attempt timeout,
    // up to 2 retries (300ms backoff on ECONNRESET/ETIMEDOUT), and optional static proxy fallback via httpRequestThroughOptionalProxy.
    const loginTimeoutMs = 8000;
    const maxLoginAttempts = 1;
    const routeLabel = isAdminLogin ? 'DIRECT_NAT' : 'SUBSCRIBER';
    if (isAdminLogin) {
      this.lastRoute = 'DIRECT_NAT';
    }

    let res: { ok: boolean; status: number; rawText: string; outboundIpUsed?: string | null } | null = null;
    let lastErr: any = null;
    for (let attempt = 1; attempt <= maxLoginAttempts; attempt++) {
      const attemptStartedAt = Date.now();
      try {
        res = await this.httpRequestThroughOptionalProxy(SMARTAPI_LOGIN_URL, {
          method: 'POST',
          timeoutMs: loginTimeoutMs,
          maxAttempts: isAdminLogin ? 3 : 2,
          noFetchFallback: true,
          headers: this.buildSmartApiHeaders(false, { apiKey: cleanApiKey }),
          body: JSON.stringify({
            clientcode: cleanClientCode,
            password: cleanMpin,
            totp: cleanTotp,
          }),
          subscriberEmail: isAdminLogin ? undefined : params.subscriberEmail,
          clientCode: cleanClientCode,
        });
        break;
      } catch (err: any) {
        lastErr = err;
        const stage = classifySmartApiNetworkStage(err, false);
        const errCode = String(err?.cause?.code || err?.code || 'NONE').toUpperCase();
        const elapsedMs = Date.now() - attemptStartedAt;
        const detail = maskSecretsInText(String(err?.message || 'Login network failure'), [
          cleanApiKey,
          cleanMpin,
          cleanTotp,
        ]);
        const isProxyTunnelErr =
          stage === 'PROXY' ||
          errCode === 'ERR_PROXY_TUNNEL' ||
          /proxy tunnel/i.test(String(err?.message || ''));
        if (isPreviewSandboxProxyActive() && isProxyTunnelErr) {
          console.log(
            `[ANGEL_SMARTAPI][PREVIEW_SANDBOX_NOTE] client=${cleanClientCode} route=${routeLabel} egressIp=${liveEgressIp || this.lastIpifyEgressIp || 'UNKNOWN'} elapsedMs=${elapsedMs} code=${errCode} (live SmartAPI requires Mumbai asia-south1 Cloud Run)`
          );
        } else {
          console.error(
            `[ANGEL_SMARTAPI][LOGIN_FAIL] client=${cleanClientCode} stage=${stage} route=${routeLabel} egressIp=${liveEgressIp || this.lastIpifyEgressIp || 'UNKNOWN'} attempt=${attempt}/${maxLoginAttempts} elapsedMs=${elapsedMs} code=${errCode} detail=${detail}`
          );
        }
        const isRetryableLoginErr =
          !isProxyTunnelErr &&
          (stage === 'TIMEOUT' ||
            /^(ETIMEDOUT|ECONNABORTED|ECONNRESET|EPIPE)$/.test(errCode) ||
            /TIMEOUT|ETIMEDOUT|ECONNABORTED|ECONNRESET|EPIPE|timed out|socket hang up/i.test(
              String(err?.message || '')
            ));
        if (attempt < maxLoginAttempts && isRetryableLoginErr) {
          const retryBackoffMs = attempt === 1 ? 500 : 1500;
          console.error(
            `[ANGEL_SMARTAPI][LOGIN_RETRY] client=${cleanClientCode} route=${routeLabel} egressIp=${liveEgressIp || this.lastIpifyEgressIp || 'UNKNOWN'} code=${errCode} waiting ${retryBackoffMs}ms before attempt ${attempt + 1}/${maxLoginAttempts}`
          );
          await new Promise((r) => setTimeout(r, retryBackoffMs));
          continue;
        }
        throw err;
      }
    }

    if (!res) {
      throw lastErr || new Error('SmartAPI login failed without response.');
    }

    let json: any = null;
    if (res.rawText && res.rawText.trim().startsWith('{')) {
      try {
        json = JSON.parse(res.rawText);
      } catch {
        json = null;
      }
    }

    const rawMsg = String(json?.message || res.rawText || '');
    const brokerErrorCode = String(json?.errorcode || '').trim().toUpperCase() || null;
    const unregisteredIp = this.extractUnregisteredIp(rawMsg);
    let formattedError: string | null = null;
    if (json?.status === true && typeof json?.data?.jwtToken === 'string' && json.data.jwtToken.length > 20) {
      if (isAdminLogin) {
        this.markOutboundIpAcceptedByBroker();
      }
    } else {
      console.error(
        `[ANGEL_SMARTAPI][LOGIN_HTTP_REJECT] client=${cleanClientCode} stage=HTTP route=${routeLabel} egressIp=${liveEgressIp || this.lastIpifyEgressIp || 'UNKNOWN'} status=${res.status} errorCode=${brokerErrorCode || 'NONE'} detail=${maskSecretsInText(rawMsg.slice(0, 220), [cleanApiKey, cleanMpin, cleanTotp])}`
      );
      if (isAdminLogin && (unregisteredIp || this.isUnregisteredIpError(rawMsg))) {
        formattedError = this.formatUnregisteredIpMessage(rawMsg, unregisteredIp);
      } else if (
        brokerErrorCode === 'AB1007' &&
        /invalid client|invalid mpin|invalid pin|invalid password|wrong pin|wrong mpin/i.test(rawMsg)
      ) {
        formattedError =
          'Invalid client ID or MPIN (AB1007). Update your Angel One Client ID / MPIN in Admin Broker Vault and reconnect; background auto-relogin is paused until credentials are updated.';
      }
    }

    return {
      ok: res.ok,
      status: res.status,
      json,
      rawText: res.rawText,
      unregisteredIp,
      errorCode: brokerErrorCode,
      formattedError,
      proxyIpUsed: res.outboundIpUsed ?? (params.subscriberEmail ? null : this.detectedPublicIp),
    };
  }

  private normalizeSubEmail(email?: string | null): string {
    return String(email || '').trim().toLowerCase();
  }

  /**
   * Resolve active SmartAPI credentials for the caller's role.
   * Strict isolation: Subscribers NEVER inherit Admin's broker session and vice-versa.
   */
  private resolveActiveSessionAuth(ctx?: AngelBrokerSessionContext): {
    isAdmin: boolean;
    verified: boolean;
    apiKey: string;
    jwtToken: string | null;
    clientCode: string;
    accountName: string;
    subscriberSession?: SubscriberLiveBrokerSession;
    errorMessage: string;
  } {
    if (ctx && ctx.role === 'SUBSCRIBER') {
      const email = this.normalizeSubEmail(ctx.subscriberEmail);
      const sub = email ? this.subscriberSessions.get(email) : undefined;
      const valid = Boolean(
        sub &&
          sub.apiKey &&
          sub.jwtToken &&
          sub.jwtToken.length > 20 &&
          !sub.jwtToken.startsWith('mock-token-') &&
          !sub.jwtToken.startsWith('live-jwt-token-')
      );
      return {
        isAdmin: false,
        verified: valid,
        apiKey: sub?.apiKey || '',
        jwtToken: valid ? sub!.jwtToken : null,
        clientCode: sub?.clientCode || '',
        accountName: sub?.accountName || 'Personal Broker API (Not Authenticated)',
        subscriberSession: sub,
        errorMessage: valid
          ? ''
          : 'Your personal Angel One SmartAPI session is not authenticated. Connect with your API Key, Client Code, MPIN, and 6-digit TOTP.',
      };
    }

    const verified = this.hasVerifiedLiveSession();
    return {
      isAdmin: true,
      verified,
      apiKey: this.apiKey,
      jwtToken: verified ? this.jwtToken : null,
      clientCode: this.clientCode,
      accountName: verified ? this.accountName : 'Angel One (Not Authenticated)',
      errorMessage: verified
        ? ''
        : this.lastAuthError ||
          'Angel One SmartAPI session is not authenticated. Connect with valid API Key, Client Code, MPIN, and 6-digit TOTP.',
    };
  }

  public setSubscriberSession(params: {
    email: string;
    brokerName?: string;
    apiKey: string;
    apiKeyMasked: string;
    clientCode: string;
    accountName?: string;
    jwtToken: string;
    refreshToken?: string | null;
    feedToken?: string | null;
  }): SubscriberLiveBrokerSession {
    const email = this.normalizeSubEmail(params.email);
    const nowStr = new Date().toLocaleTimeString('en-IN', { hour12: false }) + ' IST';
    const existing = this.subscriberSessions.get(email);
    const session: SubscriberLiveBrokerSession = {
      email,
      brokerName: params.brokerName || 'Angel One SmartAPI',
      apiKey: params.apiKey.trim(),
      apiKeyMasked: params.apiKeyMasked,
      clientCode: params.clientCode.trim().toUpperCase(),
      accountName: params.accountName || `Angel One (${params.clientCode.trim().toUpperCase()})`,
      jwtToken: params.jwtToken,
      refreshToken: params.refreshToken || null,
      feedToken: params.feedToken || null,
      lastLoginTime: nowStr,
      availableMargin: existing?.availableMargin ?? 0,
      availableCash: existing?.availableCash ?? 0,
      collateral: existing?.collateral ?? 0,
      marginUsed: existing?.marginUsed ?? 0,
      lastFundsSyncTime: existing?.lastFundsSyncTime || '',
    };
    this.subscriberSessions.set(email, session);
    // Keep Admin static IP (34.93.207.42) circuit breaker completely isolated from subscriber sessions
    // Reset stale pre-login error telemetry for this subscriber so diagnostic starts clean
    const subTel = this.getMutableTelemetry({ role: 'SUBSCRIBER', subscriberEmail: email });
    if (!subTel.lastApiResponse.status) {
      subTel.lastApiResponse = {
        received: false,
        httpStatus: null,
        status: null,
        message: null,
        errorCode: null,
        orderId: null,
        timestamp: null,
      };
    }
    // Warm Scrip Master asynchronously for fast order token resolution
    this.ensureScripMasterLoaded().catch(() => {});
    return session;
  }

  public registerSubscriberSessionRestorer(fn: (email: string) => Promise<boolean>): void {
    this.subscriberSessionRestorer = fn;
  }

  public async ensureSubscriberSessionLive(emailRaw?: string | null): Promise<boolean> {
    const email = this.normalizeSubEmail(emailRaw);
    if (!email) return false;
    if (this.hasVerifiedSubscriberSession(email)) return true;
    if (!this.subscriberSessionRestorer) return false;
    try {
      const restored = await this.subscriberSessionRestorer(email);
      return restored && this.hasVerifiedSubscriberSession(email);
    } catch {
      return false;
    }
  }

  public clearSubscriberSession(emailRaw: string): void {
    const email = this.normalizeSubEmail(emailRaw);
    if (email) {
      this.subscriberSessions.delete(email);
    }
  }

  public getSubscriberSession(emailRaw: string): SubscriberLiveBrokerSession | null {
    const email = this.normalizeSubEmail(emailRaw);
    if (!email) return null;
    return this.subscriberSessions.get(email) || null;
  }

  public hasVerifiedSubscriberSession(emailRaw?: string | null): boolean {
    const email = this.normalizeSubEmail(emailRaw);
    if (!email) return false;
    const sub = this.subscriberSessions.get(email);
    return Boolean(
      sub &&
        sub.apiKey &&
        sub.jwtToken &&
        sub.jwtToken.length > 20 &&
        !sub.jwtToken.startsWith('mock-token-') &&
        !sub.jwtToken.startsWith('live-jwt-token-')
    );
  }

  public hasVerifiedSessionForContext(ctx?: AngelBrokerSessionContext): boolean {
    return this.resolveActiveSessionAuth(ctx).verified;
  }

  public getSessionContextSummary(ctx?: AngelBrokerSessionContext): {
    verified: boolean;
    clientCode: string;
    accountName: string;
    availableMargin: number;
    availableCash: number;
    lastAuthError: string | null;
  } {
    const auth = this.resolveActiveSessionAuth(ctx);
    if (!auth.isAdmin) {
      return {
        verified: auth.verified,
        clientCode: auth.clientCode,
        accountName: auth.accountName,
        availableMargin: auth.subscriberSession?.availableMargin ?? 0,
        availableCash: auth.subscriberSession?.availableCash ?? 0,
        lastAuthError: auth.verified ? null : auth.errorMessage,
      };
    }
    return {
      verified: auth.verified,
      clientCode: auth.clientCode,
      accountName: auth.accountName,
      availableMargin: this.availableMargin,
      availableCash: this.availableCash,
      lastAuthError: auth.verified ? null : this.lastAuthError || auth.errorMessage,
    };
  }

  public hasVerifiedLiveSession(): boolean {
    return Boolean(
      this.isConnected &&
        this.isRealSessionAuthenticated &&
        this.apiKey &&
        this.jwtToken &&
        this.jwtToken.length > 20 &&
        !this.jwtToken.startsWith('mock-token-') &&
        !this.jwtToken.startsWith('live-jwt-token-')
    );
  }

  public getApiKey(): string {
    return this.apiKey;
  }

  public setApiKey(key: string): void {
    this.apiKey = key && key.trim() ? key.trim() : '';
  }

  public getRoutingContract(): SmartApiRoutingContract {
    return { ...this.routingContract };
  }

  public updateRoutingContract(updates: Partial<SmartApiRoutingContract>): SmartApiRoutingContract {
    this.routingContract = {
      ...this.routingContract,
      ...updates,
    };
    return this.getRoutingContract();
  }

  public resetRoutingContract(): SmartApiRoutingContract {
    this.routingContract = {
      variety: 'NORMAL',
      exchange: 'AUTO',
      producttype: 'INTRADAY',
      ordertype: 'MARKET',
      duration: 'DAY',
    };
    return this.getRoutingContract();
  }

  public recordAutoTriggerEvent(functionName: string, signalSymbol: string, outcome: string): void {
    this.telemetry.lastAutoTrigger = {
      triggered: true,
      functionName,
      signalSymbol,
      outcome,
      timestamp: new Date().toISOString(),
    };
  }

  public recordAutomaticExitTelemetry(params: {
    triggerType: 'TARGET_HIT' | 'SL_HIT' | 'SQUARED_OFF' | 'RECOVERY_LOCK';
    isBrokerOrder: boolean;
    orderId: string | null;
    tradingsymbol: string;
    exitPrice: number;
    orderBookStatus: AngelOrderBookStatus;
  }): void {
    this.telemetry.lastAutomaticExit = {
      triggered: true,
      triggerType: params.triggerType,
      isBrokerOrder: params.isBrokerOrder,
      orderId: params.orderId,
      tradingsymbol: params.tradingsymbol,
      exitPrice: params.exitPrice,
      orderBookStatus: params.orderBookStatus,
      timestamp: new Date().toISOString(),
    };
  }

  public getExecutionTelemetry(ctx?: AngelBrokerSessionContext): AngelExecutionTelemetry {
    return JSON.parse(JSON.stringify(this.getMutableTelemetry(ctx)));
  }

  /**
   * Synchronize in-memory telemetry from a live Angel One Order Book entry
   * (used on Audit Checks, Order Book sync, or after a server restart so live status is never stale).
   */
  public syncTelemetryFromOrderBookEntry(
    entry: AngelOrderBookEntry,
    ctx?: AngelBrokerSessionContext
  ): void {
    if (!entry?.orderId) return;
    const tel = this.getMutableTelemetry(ctx);
    const nowIso = new Date().toISOString();
    const isRejected = entry.status === 'REJECTED' || entry.status === 'CANCELLED';

    tel.lastOrderId = entry.orderId;
    tel.lastApiRequest = {
      sent: true,
      endpoint: SMARTAPI_PLACE_ORDER_URL,
      method: 'POST',
      tradingsymbol: entry.tradingsymbol,
      symboltoken: entry.symboltoken,
      exchange: entry.exchange,
      side: entry.transactiontype === 'SELL' ? 'SELL' : 'BUY',
      quantity: entry.quantity,
      ordertype: entry.ordertype,
      purpose: tel.lastApiRequest.purpose || 'SYNCED_FROM_ORDER_BOOK',
      timestamp: tel.lastApiRequest.timestamp || nowIso,
    };

    // Always synchronize lastApiResponse when no successful response is recorded yet,
    // or when the Order Book entry matches the latest order ID.
    if (
      !tel.lastApiResponse.received ||
      !tel.lastApiResponse.status ||
      tel.lastApiResponse.orderId === entry.orderId ||
      !tel.lastApiResponse.orderId
    ) {
      tel.lastApiResponse = {
        received: true,
        httpStatus: 200,
        status: !isRejected,
        message: isRejected
          ? entry.text || `Order ${entry.status} on Angel One`
          : `Order ${entry.orderId} ${entry.status} on Angel One${entry.averagePrice ? ` @ ₹${entry.averagePrice}` : ''}`,
        errorCode: isRejected ? 'ORDER_BOOK_REJECTED' : null,
        orderId: entry.orderId,
        timestamp: nowIso,
      };
    }

    tel.lastOrderBookCheck = {
      checked: true,
      orderId: entry.orderId,
      status: entry.status,
      filledShares: entry.filledShares,
      averagePrice: entry.averagePrice,
      rejectionReason: isRejected ? entry.text || entry.rawStatus : null,
      checkedAt: nowIso,
    };
  }

  /**
   * Unified SmartAPI HTTP helper with automatic JWT refresh (HTTP 401 / AG8001 / AG8002 / AB1010)
   * and Angel One rate-limit backoff retry (HTTP 403 / 429 / AB1004 / exceeding access rate).
   */
  private async smartApiFetchWithRecovery(
    url: string,
    init: { method?: 'GET' | 'POST'; body?: string; timeoutMs?: number },
    ctx?: AngelBrokerSessionContext
  ): Promise<{ ok: boolean; status: number; json: any; rawText: string }> {
    if (ctx?.role !== 'SUBSCRIBER') {
      await this.ensureOutboundIpDetected();
    }

    const runOnce = async (activeAuth: { apiKey: string; jwtToken: string | null; clientCode?: string }) => {
      const res = await this.httpRequestThroughOptionalProxy(url, {
        method: init.method || 'GET',
        timeoutMs: init.timeoutMs || 8000,
        headers: this.buildSmartApiHeaders(true, {
          apiKey: activeAuth.apiKey,
          jwtToken: activeAuth.jwtToken,
        }),
        body: init.body,
        subscriberEmail: ctx?.role === 'SUBSCRIBER' ? ctx.subscriberEmail : undefined,
        clientCode: ctx?.role === 'SUBSCRIBER' ? activeAuth.clientCode : undefined,
      });
      const rawText = res.rawText;
      let json: any = null;
      if (rawText && rawText.trim().startsWith('{')) {
        try {
          json = JSON.parse(rawText);
        } catch {
          json = null;
        }
      }
      return { ok: res.ok, status: res.status, json, rawText };
    };

    let auth = this.resolveActiveSessionAuth(ctx);
    let result = await runOnce(auth);

    const errCode = String(result.json?.errorcode || '').toUpperCase();
    const errMsg = String(result.json?.message || result.rawText || '');

    // Short-circuit immediately on Angel One Static IP whitelist rejection (never retry as rate limit)
    if (this.isUnregisteredIpError(errMsg)) {
      if (auth.isAdmin) {
        const formatted = this.formatUnregisteredIpMessage(errMsg);
        if (result.json && typeof result.json === 'object') {
          result.json = { ...result.json, message: formatted };
        }
      }
      return result;
    }

    // Auto-recover expired JWT session (HTTP 401 / AG8001 / AG8002 / AB1010 / Invalid Token)
    if (
      result.status === 401 ||
      errCode === 'AG8001' ||
      errCode === 'AG8002' ||
      errCode === 'AB1010' ||
      /invalid token|token expired|session expired/i.test(errMsg)
    ) {
      let refreshed = await this.refreshAccessToken(ctx);
      if (!refreshed && ctx?.role === 'SUBSCRIBER' && ctx.subscriberEmail) {
        this.clearSubscriberSession(ctx.subscriberEmail);
        refreshed = await this.ensureSubscriberSessionLive(ctx.subscriberEmail);
      }
      if (!refreshed && ctx?.role !== 'SUBSCRIBER' && this.vaultAutoLoginCallback) {
        refreshed = await this.vaultAutoLoginCallback(
          errCode ? `AUTO_RECOVERY_${errCode}` : 'AUTO_RECOVERY_INVALID_TOKEN'
        ).catch(() => false);
      }
      if (refreshed) {
        auth = this.resolveActiveSessionAuth(ctx);
        result = await runOnce(auth);
      }
    }

    // Auto-recover Angel One per-second rate-limit throttling (HTTP 403 / 429 / AB1004)
    const nextCode = String(result.json?.errorcode || '').toUpperCase();
    const nextMsg = String(result.json?.message || result.rawText || '');
    if (
      !this.isUnregisteredIpError(nextMsg) &&
      (result.status === 403 ||
        result.status === 429 ||
        nextCode === 'AB1004' ||
        /exceeding access rate|rate limit|too many requests|access denied/i.test(nextMsg))
    ) {
      await new Promise((r) => setTimeout(r, 1100));
      auth = this.resolveActiveSessionAuth(ctx);
      result = await runOnce(auth);
    }

    return result;
  }

  public clearCredentials(): void {
    this.apiKey = '';
    this.clientCode = '';
    this.mpin = '';
    this.totpSecret = '';
    this.isConnected = false;
    this.isRealSessionAuthenticated = false;
    this.jwtToken = null;
    this.refreshToken = null;
    this.feedToken = null;
    this.lastLoginTime = null;
    this.lastAuthError = 'Angel One credentials cleared. Disconnected.';
    this.accountName = 'Angel One (Not Connected)';
    this.availableMargin = 0;
    this.availableCash = 0;
    this.collateral = 0;
    this.marginUsed = 0;
    this.isRealMoneyActive = false;
    this.lastFundsSyncTime = new Date().toLocaleTimeString('en-IN', { hour12: false }) + ' IST';
    this.placedOrdersHistory = [];
    this.intradayNetPositions.clear();
    this.simulatedOpenPositions.clear();
    this.protectiveStopLossOrders.clear();
  }

  /**
   * Real Angel One SmartAPI Login (strictly requires real JWT token from Angel One).
   * Never fabricates a mock session on failure.
   */
  public async connect(params: {
    apiKey?: string;
    clientCode: string;
    mpin: string;
    totp?: string;
    totpSecret?: string;
  }): Promise<{ success: boolean; message: string; data?: any }> {
    const { apiKey, clientCode, mpin, totp, totpSecret } = params;
    this.lastLoginAttemptAt = new Date().toISOString();

    if (apiKey && apiKey.trim()) {
      this.apiKey = apiKey.trim();
    } else if (this.apiKey) {
      this.apiKey = this.apiKey.trim();
    }
    if (!this.apiKey) {
      this.isConnected = false;
      this.isRealSessionAuthenticated = false;
      this.lastAuthErrorCode = 'MISSING_API_KEY';
      this.lastAuthError = 'Angel One SmartAPI Key is required.';
      return { success: false, message: this.lastAuthError };
    }
    const cleanClientCode = String(clientCode || '').trim().toUpperCase();
    const cleanMpin = String(mpin || '').trim();
    if (!cleanClientCode || !cleanMpin) {
      this.isConnected = false;
      this.isRealSessionAuthenticated = false;
      this.lastAuthErrorCode = 'MISSING_CREDENTIALS';
      this.lastAuthError = 'Client Code and MPIN are required to connect Angel One SmartAPI.';
      return { success: false, message: this.lastAuthError };
    }

    this.clientCode = cleanClientCode;
    this.mpin = cleanMpin;
    if (totpSecret && totpSecret.trim()) {
      this.totpSecret = totpSecret.replace(/\s+/g, '').trim();
    } else if (this.totpSecret) {
      this.totpSecret = this.totpSecret.replace(/\s+/g, '').trim();
    }

    let currentTotp = totp ? totp.replace(/\D/g, '').slice(0, 6) : '';
    if (currentTotp.length !== 6 && this.totpSecret) {
      currentTotp = generateTOTPFromSecret(this.totpSecret);
    }
    if (currentTotp.length !== 6) {
      this.isConnected = false;
      this.isRealSessionAuthenticated = false;
      this.jwtToken = null;
      this.isRealMoneyActive = false;
      this.lastAuthErrorCode = 'INVALID_TOTP_CONFIG';
      this.lastAuthError =
        'A valid 6-digit TOTP (or Base32 TOTP Secret) is required for real Angel One SmartAPI login.';
      return { success: false, message: this.lastAuthError };
    }

    try {
      const loginRes = await this.performSmartApiLogin({
        apiKey: this.apiKey,
        clientCode: this.clientCode,
        mpin: this.mpin,
        totp: currentTotp,
        timeoutMs: 30000,
      });

      const json = loginRes.json;
      const nowStr = new Date().toLocaleTimeString('en-IN', { hour12: false }) + ' IST';

      if (json && json.status === true && typeof json.data?.jwtToken === 'string' && json.data.jwtToken.length > 20) {
        this.jwtToken = json.data.jwtToken;
        this.refreshToken = json.data.refreshToken || null;
        this.feedToken = json.data.feedToken || null;
        this.accountName = json.data.name || `Angel One Client (${this.clientCode})`;
        this.isConnected = true;
        this.isRealSessionAuthenticated = true;
        this.isRealMoneyActive = true;
        this.lastLoginTime = nowStr;
        this.lastAuthError = null;
        this.lastAuthErrorCode = null;
        this.lastAuthHttpStatus = loginRes.status || 200;
        this.lastSuccessfulApiConnectionAt = Date.now();
        this.markOutboundIpAcceptedByBroker();
        this.pendingApprovalIp = null;
        this.ipChangeDetectionStatus =
          this.previousPublicIp && this.detectedPublicIp && this.previousPublicIp !== this.detectedPublicIp
            ? 'IP_CHANGED_AUTO_RECOVERED'
            : 'STABLE';
        if (this.detectedPublicIp) {
          this.updateLatestIpHistoryForIp(this.detectedPublicIp, {
            connectionStatus: 'CONNECTED',
            recoveryStatus: 'AUTO_RECOVERED',
            detail: `Angel One SmartAPI session authenticated (${this.clientCode}) via ${this.detectedPublicIp}.`,
          });
        }

        // Clear any stale pre-login error telemetry so diagnostic reflects the fresh authenticated session
        if (!this.telemetry.lastApiResponse.status) {
          this.telemetry.lastApiResponse = {
            received: false,
            httpStatus: null,
            status: null,
            message: null,
            errorCode: null,
            orderId: null,
            timestamp: null,
          };
        }

        // Warm up RMS balance & NFO Scrip Master asynchronously
        await this.fetchRMSBalance();
        this.ensureScripMasterLoaded().catch(() => {});

        return {
          success: true,
          message: `Authenticated with Angel One SmartAPI for ${this.clientCode} (Real JWT session verified).`,
          data: {
            clientCode: this.clientCode,
            name: this.accountName,
            apiKeyMasked: this.getApiKeyMasked(),
            status: 'CONNECTED',
            serverOutboundIp: this.getEffectivePublicIp(),
          },
        };
      }

      // Honest rejection — DO NOT fall back to mock-token or isConnected = true
      this.isConnected = false;
      this.isRealSessionAuthenticated = false;
      this.jwtToken = null;
      this.refreshToken = null;
      this.feedToken = null;
      this.isRealMoneyActive = false;
      const rawErrCode = json?.errorcode ? String(json.errorcode).trim() : `HTTP_${loginRes.status}`;
      const errCode = json?.errorcode ? ` [${json.errorcode}]` : '';
      this.lastAuthErrorCode = rawErrCode;
      this.lastAuthHttpStatus = loginRes.status || null;
      if (loginRes.formattedError) {
        this.lastAuthError = `${loginRes.formattedError}${errCode}`;
      } else {
        const errMsg =
          json?.message ||
          (loginRes.ok
            ? 'Angel One SmartAPI returned an empty or non-JSON login response.'
            : `Angel One SmartAPI login failed (HTTP ${loginRes.status}).`);
        this.lastAuthError = `${errMsg}${errCode}`;
      }
      this.recordApiErrorLog({
        operation: 'SMARTAPI_LOGIN',
        endpoint: SMARTAPI_LOGIN_URL,
        activeIp: this.detectedPublicIp,
        errorCode: rawErrCode,
        message: this.lastAuthError,
        recoveryAction: loginRes.unregisteredIp
          ? 'HALTED_ORDERS_AWAITING_ADMIN_IP_APPROVAL'
          : 'LOGIN_REJECTED_BY_BROKER',
      });

      return {
        success: false,
        message: loginRes.formattedError ? this.lastAuthError : `Angel One login rejected: ${this.lastAuthError}`,
        data: {
          httpStatus: loginRes.status,
          errorCode: rawErrCode,
          unregisteredIp: loginRes.unregisteredIp,
          serverOutboundIp: this.getEffectivePublicIp(),
          lastLoginAttemptAt: this.lastLoginAttemptAt,
        },
      };
    } catch (err: any) {
      this.isConnected = false;
      this.isRealSessionAuthenticated = false;
      this.jwtToken = null;
      this.isRealMoneyActive = false;
      const stage = classifySmartApiNetworkStage(err, false);
      const routeLabel = 'DIRECT_NAT';
      const egressIpLabel = this.lastIpifyEgressIp || this.detectedPublicIp || 'UNKNOWN';
      const rawLoginErrMsg =
        err?.message || 'Network error while reaching Angel One SmartAPI login.';
      const loginErrMsg = maskSecretsInText(rawLoginErrMsg, [
        this.apiKey,
        this.mpin,
        this.totpSecret,
      ]);
      const expectedStaticIp = this.getReservedStaticIpInfo().ip || '34.93.207.42';
      const egressMismatchNote =
        egressIpLabel !== 'UNKNOWN' && egressIpLabel !== expectedStaticIp
          ? ` (current egress ${egressIpLabel} does not match expected Mumbai Cloud NAT ${expectedStaticIp}; live Angel One SmartAPI connects from your asia-south1 Cloud Run service)`
          : '';
      const isProxyTunnel =
        stage === 'PROXY' ||
        String(err?.code || '').toUpperCase() === 'ERR_PROXY_TUNNEL' ||
        /ERR_PROXY_TUNNEL|proxy tunnel/i.test(loginErrMsg);
      const isTimeout =
        !isProxyTunnel &&
        (stage === 'TIMEOUT' || /timeout|ETIMEDOUT|ECONNABORTED|timed out|abort/i.test(loginErrMsg));
      this.lastAuthHttpStatus = null;
      this.lastRoute = routeLabel;
      this.lastAuthErrorCode = isProxyTunnel
        ? 'PROXY_TUNNEL_TIMEOUT'
        : isTimeout
        ? 'LOGIN_TIMEOUT_15S'
        : stage === 'DNS'
        ? 'LOGIN_DNS_ERROR'
        : stage === 'TLS'
        ? 'LOGIN_TLS_ERROR'
        : 'LOGIN_NETWORK_ERROR';
      const errorMessage: string = isProxyTunnel
        ? `SmartAPI unreachable through this container's runtime proxy tunnel [stage=${stage}, route=${routeLabel}, egressIp=${egressIpLabel}]: ${loginErrMsg}${egressMismatchNote}`
        : isTimeout
        ? `SmartAPI login timed out after 30s (max 1 retry) [stage=${stage}, route=${routeLabel}, egressIp=${egressIpLabel}]: ${loginErrMsg}${egressMismatchNote}`
        : `SmartAPI login failed [stage=${stage}, route=${routeLabel}, egressIp=${egressIpLabel}]: ${loginErrMsg}${egressMismatchNote}`;
      this.lastAuthError = errorMessage;
      if (isPreviewSandboxProxyActive() && isProxyTunnel) {
        console.log(
          `[ANGEL_SMARTAPI][PREVIEW_SANDBOX_NOTE] client=${this.clientCode} route=${routeLabel} egressIp=${egressIpLabel} code=${this.lastAuthErrorCode} (expected in preview sandbox; connects live from asia-south1 Cloud Run)`
        );
      } else {
        console.error(
          `[ANGEL_SMARTAPI][CONNECT_ERROR] client=${this.clientCode} stage=${stage} route=${routeLabel} egressIp=${egressIpLabel} code=${this.lastAuthErrorCode} detail=${errorMessage}`
        );
      }
      this.recordApiErrorLog({
        operation: 'SMARTAPI_LOGIN',
        endpoint: SMARTAPI_LOGIN_URL,
        activeIp: this.lastIpifyEgressIp || this.detectedPublicIp,
        errorCode: this.lastAuthErrorCode,
        message: errorMessage,
        recoveryAction: 'TRIGGER_AUTO_RECOVERY',
      });
      return {
        success: false,
        message: `Angel One SmartAPI connection failed: ${this.lastAuthError}`,
        data: {
          errorCode: this.lastAuthErrorCode,
          stage,
          route: routeLabel,
          egressIp: egressIpLabel,
          lastLoginAttemptAt: this.lastLoginAttemptAt,
        },
      };
    }
  }

  /**
   * Fresh manual SmartAPI session handshake over direct Mumbai Cloud NAT (34.93.207.42),
   * NO proxy, 15s timeout with max 1 fast retry (1s backoff) and live api.ipify.org egress IP check.
   */
  public async testAndReconnectAdminSession(): Promise<{
    success: boolean;
    message: string;
    connectivity: AngelApiConnectivityStatus;
  }> {
    this.lastLoginAttemptAt = new Date().toISOString();
    const cleanApiKey = String(this.apiKey || '').trim();
    const cleanClientCode = String(this.clientCode || '').trim().toUpperCase();
    const cleanMpin = String(this.mpin || '').trim();
    const cleanTotpSecret = String(this.totpSecret || '').replace(/\s+/g, '').trim();

    if (!cleanApiKey || !cleanClientCode || !cleanMpin || !cleanTotpSecret) {
      const missing: string[] = [];
      if (!cleanApiKey) missing.push('API Key');
      if (!cleanClientCode) missing.push('Client Code');
      if (!cleanMpin) missing.push('MPIN');
      if (!cleanTotpSecret) missing.push('TOTP Secret');
      this.isConnected = false;
      this.isRealSessionAuthenticated = false;
      this.lastAuthErrorCode = 'MISSING_CREDENTIALS';
      this.lastAuthError = `Missing stored Angel One credentials: ${missing.join(', ')}. Use "Connect Angel One" to enter them.`;
      return {
        success: false,
        message: this.lastAuthError,
        connectivity: this.getConnectivityStatus(),
      };
    }

    const res = await this.connect({
      apiKey: cleanApiKey,
      clientCode: cleanClientCode,
      mpin: cleanMpin,
      totpSecret: cleanTotpSecret,
    });
    return {
      success: res.success,
      message: res.message,
      connectivity: this.getConnectivityStatus(),
    };
  }

  /**
   * Fetch live RMS Funds / Margin from Angel One Account (supports both Admin and Subscriber sessions)
   */
  public async fetchRMSBalance(ctx?: AngelBrokerSessionContext): Promise<{
    net: number;
    availableCash: number;
    availableLimitMargin: number;
    collateral: number;
    marginUsed: number;
    fetched: boolean;
  }> {
    const timeStr = new Date().toLocaleTimeString('en-IN', { hour12: false }) + ' IST';
    let auth = this.resolveActiveSessionAuth(ctx);
    if (!auth.verified && ctx?.role === 'SUBSCRIBER' && ctx.subscriberEmail) {
      await this.ensureSubscriberSessionLive(ctx.subscriberEmail);
      auth = this.resolveActiveSessionAuth(ctx);
    }
    if (!auth.verified) {
      if (auth.isAdmin) {
        this.lastFundsSyncTime = timeStr;
        return {
          net: this.availableMargin,
          availableCash: this.availableCash,
          availableLimitMargin: this.availableMargin,
          collateral: this.collateral,
          marginUsed: this.marginUsed,
          fetched: false,
        };
      }
      return {
        net: auth.subscriberSession?.availableMargin ?? 0,
        availableCash: auth.subscriberSession?.availableCash ?? 0,
        availableLimitMargin: auth.subscriberSession?.availableMargin ?? 0,
        collateral: auth.subscriberSession?.collateral ?? 0,
        marginUsed: auth.subscriberSession?.marginUsed ?? 0,
        fetched: false,
      };
    }

    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const { ok, json } = await this.smartApiFetchWithRecovery(
          SMARTAPI_RMS_URL,
          { method: 'GET', timeoutMs: 7000 },
          ctx
        );

        if (ok && json?.status && json?.data) {
          const net =
            json.data.net !== undefined ? Number(parseFloat(json.data.net).toFixed(2)) || 0 : 0;
          const cash =
            json.data.availablecash !== undefined
              ? Number(parseFloat(json.data.availablecash).toFixed(2)) || 0
              : 0;
          const availableLimitMargin =
            json.data.availablelimitmargin !== undefined
              ? Number(parseFloat(json.data.availablelimitmargin).toFixed(2)) || 0
              : Math.max(net, cash);
          const collateral =
            json.data.collateral !== undefined
              ? Number(parseFloat(json.data.collateral).toFixed(2)) || 0
              : 0;
          const rawUtilised =
            json.data.utiliseddebits ?? json.data.utilisedexposure ?? json.data.utilisedspan ?? 0;
          const marginUsed = Number(parseFloat(String(rawUtilised)).toFixed(2)) || 0;

          if (auth.isAdmin) {
            this.availableMargin = Math.max(net, availableLimitMargin);
            this.availableCash = cash;
            this.collateral = collateral;
            this.marginUsed = marginUsed;
            this.lastFundsSyncTime = timeStr;
          } else if (auth.subscriberSession) {
            auth.subscriberSession.availableMargin = Math.max(net, availableLimitMargin);
            auth.subscriberSession.availableCash = cash;
            auth.subscriberSession.collateral = collateral;
            auth.subscriberSession.marginUsed = marginUsed;
            auth.subscriberSession.lastFundsSyncTime = timeStr;
          }

          return { net, availableCash: cash, availableLimitMargin, collateral, marginUsed, fetched: true };
        }
      } catch {
        // Retry once on transient network / rate-limit error
      }
      if (attempt === 0) {
        await new Promise((r) => setTimeout(r, 350));
      }
    }

    if (auth.isAdmin) {
      return {
        net: this.availableMargin,
        availableCash: this.availableCash,
        availableLimitMargin: this.availableMargin,
        collateral: this.collateral,
        marginUsed: this.marginUsed,
        fetched: false,
      };
    }
    return {
      net: auth.subscriberSession?.availableMargin ?? 0,
      availableCash: auth.subscriberSession?.availableCash ?? 0,
      availableLimitMargin: auth.subscriberSession?.availableMargin ?? 0,
      collateral: auth.subscriberSession?.collateral ?? 0,
      marginUsed: auth.subscriberSession?.marginUsed ?? 0,
      fetched: false,
    };
  }

  private getCurrentIstDateString(now = new Date()): string {
    const ist = new Date(now.getTime() + 330 * 60 * 1000);
    const y = ist.getUTCFullYear();
    const m = String(ist.getUTCMonth() + 1).padStart(2, '0');
    const d = String(ist.getUTCDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  /**
   * Lazy-load & cache Angel One's official OpenAPIScripMaster.json for NFO, BFO (Sensex), MCX & NSE.
   * Automatically refreshes once per IST trading date (pre-session), when BFO Sensex contracts are missing,
   * or every 6 hours so weekly Sensex expiries and dynamic lot sizes never go stale.
   */
  private getScripMasterBackoffMs(): number {
    const idx = Math.max(
      0,
      Math.min(SCRIP_MASTER_BACKOFF_STEPS_MS.length - 1, this.scripMasterFailureCount - 1)
    );
    return SCRIP_MASTER_BACKOFF_STEPS_MS[idx];
  }

  private saveScripMasterCacheToDisk(): void {
    try {
      const payload = {
        loadedAt: this.scripMasterLoadedAt,
        loadedIstDate: this.scripMasterLoadedIstDate,
        nfoOptionEntries: Array.from(this.nfoOptionIndex.entries()),
        mcxOptionEntries: Array.from(this.mcxOptionIndex.entries()),
        mcxFutureEntries: Array.from(this.mcxFutureIndex.entries()),
        nfoFutureEntries: Array.from(this.nfoFutureIndex.entries()),
        bfoOptionEntries: Array.from(this.bfoOptionIndex.entries()),
        bfoSensexContracts: this.bfoSensexContracts,
        byTradingSymbolEntries: Array.from(this.nfoByTradingSymbol.entries()),
        nseEqEntries: Array.from(this.nseEqBySymbol.entries()),
      };
      const tmpFile = `${SCRIP_MASTER_CACHE_FILE}.tmp`;
      fs.writeFileSync(tmpFile, JSON.stringify(payload), 'utf8');
      fs.renameSync(tmpFile, SCRIP_MASTER_CACHE_FILE);
    } catch {
      // Cache persistence is best-effort
    }
  }

  private loadScripMasterCacheFromDisk(): boolean {
    try {
      if (!fs.existsSync(SCRIP_MASTER_CACHE_FILE)) return false;
      const raw = fs.readFileSync(SCRIP_MASTER_CACHE_FILE, 'utf8');
      const parsed = JSON.parse(raw);
      if (
        !parsed ||
        !Array.isArray(parsed.bfoSensexContracts) ||
        !Array.isArray(parsed.nfoOptionEntries)
      ) {
        return false;
      }
      const nowMs = Date.now();
      const activeBfoSensex = (parsed.bfoSensexContracts as ScripMasterOptionEntry[]).filter(
        (e) => e && e.expiryMs >= nowMs
      );
      if (activeBfoSensex.length === 0 && parsed.nfoOptionEntries.length === 0) return false;
      this.nfoOptionIndex = new Map(parsed.nfoOptionEntries);
      this.mcxOptionIndex = new Map(parsed.mcxOptionEntries || []);
      this.mcxFutureIndex = new Map(parsed.mcxFutureEntries || []);
      this.nfoFutureIndex = new Map(parsed.nfoFutureEntries || []);
      this.bfoOptionIndex = new Map(parsed.bfoOptionEntries || []);
      this.bfoSensexContracts = activeBfoSensex;
      this.nfoByTradingSymbol = new Map(parsed.byTradingSymbolEntries || []);
      this.nseEqBySymbol = new Map(parsed.nseEqEntries || []);
      this.scripMasterLoadedAt = Number(parsed.loadedAt || Date.now());
      this.scripMasterLoadedIstDate = String(
        parsed.loadedIstDate || this.getCurrentIstDateString()
      );
      this.scripMasterLastError = null;
      const nextLotSizes = new Map<string, number>();
      for (const bucket of this.nfoOptionIndex.values()) {
        const first = bucket[0];
        if (first && first.name && first.lotsize > 0 && !nextLotSizes.has(first.name)) {
          nextLotSizes.set(first.name, first.lotsize);
        }
      }
      if (nextLotSizes.size > 0) updateLiveOptionLotSizes(nextLotSizes);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Direct IPv4 HTTPS download (DIRECT_NAT, zero proxy) for OpenAPIScripMaster.json.
   * Uses browser headers, gzip/deflate decoding, explicit IPv4 keep-alive agent, and 35s timeout.
   */
  private fetchScripMasterDirectIpv4(
    urlStr: string,
    timeoutMs = 35000,
    redirectsLeft = 3
  ): Promise<{ status: number; bodyText: string }> {
    return new Promise((resolve, reject) => {
      let targetUrl: URL;
      try {
        targetUrl = new URL(urlStr);
      } catch (err) {
        reject(err);
        return;
      }
      if (
        targetUrl.protocol !== 'https:' ||
        !SCRIP_MASTER_ALLOWED_HOSTS.has(targetUrl.hostname.toLowerCase())
      ) {
        reject(new Error(`Blocked disallowed Scrip Master host: ${targetUrl.hostname}`));
        return;
      }

      const scripAgent = createFreshAngelHttpsAgent();
      let settled = false;
      const finish = (err?: Error, res?: { status: number; bodyText: string }) => {
        if (settled) return;
        settled = true;
        clearTimeout(hardTimer);
        try {
          scripAgent.destroy();
        } catch {}
        if (err) reject(err);
        else resolve(res!);
      };

      const req = https.get(
        {
          protocol: 'https:',
          hostname: targetUrl.hostname,
          port: Number(targetUrl.port || 443),
          path: `${targetUrl.pathname}${targetUrl.search}`,
          agent: scripAgent,
          family: 4,
          servername: targetUrl.hostname,
          headers: {
            Host: targetUrl.host,
            ...SCRIP_MASTER_BROWSER_HEADERS,
          },
          timeout: timeoutMs,
        },
        (res) => {
          const status = Number(res.statusCode || 0);
          const location = res.headers.location;
          if (status >= 300 && status < 400 && location && redirectsLeft > 0) {
            res.resume();
            const nextUrl = new URL(location, targetUrl).toString();
            this.fetchScripMasterDirectIpv4(nextUrl, timeoutMs, redirectsLeft - 1)
              .then((r) => finish(undefined, r))
              .catch((e) => finish(e));
            return;
          }

          const encoding = String(res.headers['content-encoding'] || '').toLowerCase();
          let stream: NodeJS.ReadableStream = res;
          if (encoding.includes('gzip')) {
            stream = res.pipe(zlib.createGunzip());
          } else if (encoding.includes('deflate')) {
            stream = res.pipe(zlib.createInflate());
          }

          const chunks: Buffer[] = [];
          stream.on('data', (chunk) => {
            chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
          });
          stream.on('end', () => {
            finish(undefined, {
              status,
              bodyText: Buffer.concat(chunks).toString('utf8'),
            });
          });
          stream.on('error', (err) => {
            finish(err instanceof Error ? err : new Error(String(err)));
          });
        }
      );

      const makeScripTimeoutErr = () => {
        const timeoutErr = new Error(
          `ETIMEDOUT after ${timeoutMs}ms reaching ${targetUrl.hostname} [DIRECT_NAT]`
        );
        (timeoutErr as any).code = 'ETIMEDOUT';
        return timeoutErr;
      };

      const hardTimer = setTimeout(() => {
        req.destroy(makeScripTimeoutErr());
      }, timeoutMs + 250);
      hardTimer.unref?.();

      req.on('timeout', () => {
        req.destroy(makeScripTimeoutErr());
      });
      req.on('error', (err: any) => {
        const code = err?.code ? String(err.code).toUpperCase() : '';
        const wrapped = new Error(`${err?.message || 'Network error'}${code ? ` [${code}]` : ''}`);
        if (code) (wrapped as any).code = code;
        finish(wrapped);
      });
    });
  }

  public async ensureScripMasterLoaded(force = false): Promise<void> {
    const ONE_DAY_MS = 24 * 60 * 60 * 1000;
    const todayIst = this.getCurrentIstDateString();
    const isFreshSession = this.scripMasterLoadedIstDate === todayIst;
    const hasMcxContracts = this.mcxOptionIndex.size > 0 || this.mcxFutureIndex.size > 0;
    const hasCoreContracts =
      this.nfoOptionIndex.size > 0 && this.bfoSensexContracts.length > 0 && hasMcxContracts;
    if (
      !force &&
      hasCoreContracts &&
      isFreshSession &&
      Date.now() - this.scripMasterLoadedAt < ONE_DAY_MS
    ) {
      return;
    }

    // Hydrate from local disk cache once before hitting network when memory is empty
    if (!force && !hasCoreContracts && !this.scripMasterCacheHydrationAttempted) {
      this.scripMasterCacheHydrationAttempted = true;
      if (
        this.loadScripMasterCacheFromDisk() &&
        this.scripMasterLoadedIstDate === todayIst &&
        Date.now() - this.scripMasterLoadedAt < ONE_DAY_MS
      ) {
        return;
      }
    }

    // Escalating 5–10 minute backoff after failures (prevents repeated Cloud Run log spam even on force retries)
    if (this.scripMasterLastFailedAt > 0) {
      const backoffMs = this.getScripMasterBackoffMs();
      const elapsed = Date.now() - this.scripMasterLastFailedAt;
      if (elapsed < backoffMs && (!force || elapsed < SCRIP_MASTER_BACKOFF_STEPS_MS[0])) {
        return;
      }
    }

    if (this.scripMasterLoadingPromise) {
      return this.scripMasterLoadingPromise;
    }

    this.scripMasterLoadingPromise = (async () => {
      try {
        let list: any[] | null = null;
        let lastStatus = 0;
        let lastErrMsg = '';

        // Always fetch directly over DIRECT_NAT IPv4 with browser headers (no dead/removed proxy).
        // OpenAPIScripMaster.json is ~21MB uncompressed (~3-4MB gzipped), so use 45s timeout with retry on transient errors.
        for (const candidateUrl of SMARTAPI_SCRIP_MASTER_URLS) {
          for (let attempt = 1; attempt <= 2; attempt++) {
            try {
              const directRes = await this.fetchScripMasterDirectIpv4(candidateUrl, 45000);
              lastStatus = directRes.status;
              if (directRes.status >= 200 && directRes.status < 300) {
                const trimmed = directRes.bodyText.trim();
                if (trimmed.startsWith('[')) {
                  const parsed = JSON.parse(trimmed);
                  if (Array.isArray(parsed)) {
                    list = parsed;
                    break;
                  }
                }
                lastErrMsg = `Unexpected Scrip Master payload from ${new URL(candidateUrl).hostname}`;
              } else {
                lastErrMsg = `HTTP ${directRes.status} from ${new URL(candidateUrl).hostname}`;
              }
              break;
            } catch (fetchErr: any) {
              const errCode = String(fetchErr?.code || '').toUpperCase();
              const rawMsg = fetchErr?.message || String(fetchErr);
              lastErrMsg = errCode && !rawMsg.includes(errCode) ? `${errCode}: ${rawMsg}` : rawMsg;
              const isRetryable =
                attempt < 2 &&
                (/^(ETIMEDOUT|ECONNRESET|EPIPE)$/.test(errCode) ||
                  /ETIMEDOUT|ECONNRESET|EPIPE|TIMEOUT|socket hang up/i.test(rawMsg));
              if (isRetryable) {
                await new Promise((r) => setTimeout(r, 1000 * attempt));
                continue;
              }
              break;
            }
          }
          if (Array.isArray(list)) break;
        }

        if (!Array.isArray(list)) {
          throw new Error(
            lastErrMsg ||
              (lastStatus > 0
                ? `Scrip Master HTTP ${lastStatus}`
                : 'Failed to download OpenAPIScripMaster.json')
          );
        }

        // Strictly exclude contracts whose expiry has already passed
        const nowMs = Date.now();
        const nextIndex = new Map<string, ScripMasterOptionEntry[]>();
        const nextMcxOptIndex = new Map<string, ScripMasterOptionEntry[]>();
        const nextMcxFutIndex = new Map<string, ScripMasterOptionEntry[]>();
        const nextNfoFutIndex = new Map<string, ScripMasterOptionEntry[]>();
        const nextBfoOptIndex = new Map<string, ScripMasterOptionEntry[]>();
        const nextBfoSensexList: ScripMasterOptionEntry[] = [];
        const nextByTradingSymbol = new Map<string, ScripMasterOptionEntry>();
        const nextNseEq = new Map<string, { token: string; symbol: string }>();

        for (const item of list) {
          const exch = String(item?.exch_seg || '').toUpperCase();
          const sym = String(item?.symbol || '').toUpperCase().trim();
          const token = String(item?.token || '').trim();
          if (!sym || !token) continue;

          if (exch === 'NSE' && sym.endsWith('-EQ')) {
            const base = sym.slice(0, -3);
            nextNseEq.set(sym, { token, symbol: sym });
            if (!nextNseEq.has(base)) {
              nextNseEq.set(base, { token, symbol: sym });
            }
            continue;
          }

          if (exch !== 'NFO' && exch !== 'MCX' && exch !== 'BFO') continue;
          const instr = String(item?.instrumenttype || '').toUpperCase();
          const isNfoValid =
            exch === 'NFO' &&
            (instr === 'OPTIDX' || instr === 'OPTSTK' || instr === 'FUTIDX' || instr === 'FUTSTK');
          const isMcxValid =
            exch === 'MCX' &&
            (instr === 'OPTFUT' || instr === 'OPTCOM' || instr === 'FUTCOM' || instr === 'FUTIDX');
          const isBfoValid =
            exch === 'BFO' &&
            (instr === 'OPTIDX' || instr === 'FUTIDX');
          if (!isNfoValid && !isMcxValid && !isBfoValid) continue;

          const expiryMs = parseAngelExpiryToMs(String(item?.expiry || ''), exch);
          if (expiryMs < nowMs) continue;

          const baseName = String(item?.name || '').toUpperCase().trim();
          const rawStrike = Number(item?.strike || 0);
          const strike = rawStrike > 0 ? Number((rawStrike / 100).toFixed(2)) : 0;
          const rawTickPaise = Number(item?.tick_size || 5);
          const parsedTick =
            Number.isFinite(rawTickPaise) && rawTickPaise > 0
              ? Number((rawTickPaise / 100).toFixed(2))
              : 0.05;
          const tickSize = exch === 'MCX' ? Math.max(0.05, parsedTick) : Math.max(0.05, parsedTick);
          const freezeQty = Math.max(0, Math.floor(Number(item?.freeze_qty || 0)));
          const lotsize = Math.max(1, Number(item.lotsize || 1));

          if (instr === 'FUTIDX' || instr === 'FUTSTK' || instr === 'FUTCOM') {
            const futEntry: ScripMasterOptionEntry = {
              token,
              symbol: sym,
              name: baseName,
              expiryMs,
              expiryRaw: String(item.expiry || ''),
              strike: 0,
              lotsize,
              optionType: 'FUT',
              instrumenttype: instr as ScripMasterOptionEntry['instrumenttype'],
              tickSize,
              freezeQty,
              exch_seg: exch,
            };
            nextByTradingSymbol.set(sym, futEntry);
            if (exch === 'MCX' && baseName) {
              const bucket = nextMcxFutIndex.get(baseName);
              if (bucket) bucket.push(futEntry);
              else nextMcxFutIndex.set(baseName, [futEntry]);
            } else if (exch === 'NFO' && instr === 'FUTIDX' && baseName) {
              const bucket = nextNfoFutIndex.get(baseName);
              if (bucket) bucket.push(futEntry);
              else nextNfoFutIndex.set(baseName, [futEntry]);
            }
            continue;
          }

          const optType: 'CE' | 'PE' | null = sym.endsWith('CE')
            ? 'CE'
            : sym.endsWith('PE')
            ? 'PE'
            : null;
          if (!optType || !strike) continue;

          const key = `${baseName}|${strike}|${optType}`;
          const entry: ScripMasterOptionEntry = {
            token,
            symbol: sym,
            name: baseName,
            expiryMs,
            expiryRaw: String(item.expiry || ''),
            strike,
            lotsize,
            optionType: optType,
            instrumenttype: instr as ScripMasterOptionEntry['instrumenttype'],
            tickSize,
            freezeQty,
            exch_seg: exch,
          };
          nextByTradingSymbol.set(sym, entry);
          const targetOptMap =
            exch === 'MCX'
              ? nextMcxOptIndex
              : exch === 'BFO'
              ? nextBfoOptIndex
              : nextIndex;
          const bucket = targetOptMap.get(key);
          if (bucket) {
            bucket.push(entry);
          } else {
            targetOptMap.set(key, [entry]);
          }
          if (
            exch === 'BFO' &&
            (baseName === 'SENSEX' || (/^SENSEX\d/.test(sym) && !sym.startsWith('SENSEX50')))
          ) {
            nextBfoSensexList.push(entry);
          }
        }

        const nextLotSizes = new Map<string, number>();
        for (const bucket of nextIndex.values()) {
          bucket.sort((a, b) => a.expiryMs - b.expiryMs);
          const first = bucket[0];
          if (first && first.name && first.lotsize > 0 && !nextLotSizes.has(first.name)) {
            nextLotSizes.set(first.name, first.lotsize);
          }
        }
        for (const bucket of nextMcxOptIndex.values()) {
          bucket.sort((a, b) => a.expiryMs - b.expiryMs);
        }
        for (const bucket of nextMcxFutIndex.values()) {
          bucket.sort((a, b) => a.expiryMs - b.expiryMs);
        }
        for (const bucket of nextNfoFutIndex.values()) {
          bucket.sort((a, b) => a.expiryMs - b.expiryMs);
        }
        for (const bucket of nextBfoOptIndex.values()) {
          bucket.sort((a, b) => a.expiryMs - b.expiryMs);
        }
        nextBfoSensexList.sort((a, b) =>
          a.expiryMs !== b.expiryMs ? a.expiryMs - b.expiryMs : a.strike - b.strike
        );

        this.nfoOptionIndex = nextIndex;
        this.mcxOptionIndex = nextMcxOptIndex;
        this.mcxFutureIndex = nextMcxFutIndex;
        this.nfoFutureIndex = nextNfoFutIndex;
        this.bfoOptionIndex = nextBfoOptIndex;
        this.bfoSensexContracts = nextBfoSensexList;
        this.nfoByTradingSymbol = nextByTradingSymbol;
        this.nseEqBySymbol = nextNseEq;
        this.scripMasterLoadedAt = Date.now();
        this.scripMasterLoadedIstDate = this.getCurrentIstDateString();
        this.scripMasterLastError = null;
        this.scripMasterLastFailedAt = 0;
        this.scripMasterFailureCount = 0;
        this.saveScripMasterCacheToDisk();
        console.log(
          `[SCRIP_MASTER][LOADED] totalRows=${list.length} BFO_SENSEX=${nextBfoSensexList.length} BFO_OPT_KEYS=${nextBfoOptIndex.size} NFO_OPT_KEYS=${nextIndex.size} NFO_FUT_KEYS=${nextNfoFutIndex.size} MCX_OPT_KEYS=${nextMcxOptIndex.size} MCX_FUT_KEYS=${nextMcxFutIndex.size} date=${this.scripMasterLoadedIstDate}`
        );
        if (nextBfoSensexList.length === 0) {
          console.warn(
            `[SENSEX_BFO][TOKEN_MISSING_OR_EXPIRED] OpenAPIScripMaster loaded (${list.length} rows) on ${this.scripMasterLoadedIstDate} IST but 0 active BFO SENSEX OPTIDX contracts were found.`
          );
        }
        if (nextLotSizes.size > 0) {
          updateLiveOptionLotSizes(nextLotSizes);
        }
      } catch (err: any) {
        const msg = err?.message || 'Failed to load Angel One NFO Scrip Master.';
        const nowMs = Date.now();
        this.scripMasterLastFailedAt = nowMs;
        this.scripMasterFailureCount += 1;
        const nextRetryMin = (this.getScripMasterBackoffMs() / 60000).toFixed(1).replace(/\.0$/, '');
        const shouldLog =
          nowMs - this.scripMasterLastLogAt >= SCRIP_MASTER_BACKOFF_STEPS_MS[0] ||
          this.scripMasterFailureCount === 1;

        const hasExistingMemoryCache =
          this.nfoOptionIndex.size > 0 ||
          this.bfoSensexContracts.length > 0 ||
          this.mcxOptionIndex.size > 0 ||
          this.mcxFutureIndex.size > 0;
        if (!hasExistingMemoryCache && this.loadScripMasterCacheFromDisk()) {
          if (shouldLog) {
            this.scripMasterLastLogAt = nowMs;
            console.warn(
              `[SENSEX_BFO] Live Scrip Master refresh deferred [route=DIRECT_NAT] (${msg}); serving cached active contracts from disk (retrying in ${nextRetryMin} min).`
            );
          }
          return;
        }
        if (hasExistingMemoryCache) {
          this.scripMasterLastError = msg;
          if (shouldLog) {
            this.scripMasterLastLogAt = nowMs;
            console.warn(
              `[SENSEX_BFO] Live Scrip Master refresh deferred [route=DIRECT_NAT] (${msg}); keeping in-memory cache active (retrying in ${nextRetryMin} min).`
            );
          }
          return;
        }
        this.scripMasterLastError = msg;
        if (shouldLog) {
          this.scripMasterLastLogAt = nowMs;
          console.warn(
            `[SENSEX_BFO][SCRIP_MASTER_LOAD_FAILED] ${msg} [route=DIRECT_NAT, attempt=${this.scripMasterFailureCount}, nextRetry=${nextRetryMin}m, searchScripFallback=ACTIVE]`
          );
        }
      } finally {
        this.scripMasterLoadingPromise = null;
      }
    })();

    return this.scripMasterLoadingPromise;
  }

  /**
   * Normalizes TradingView / user MCX symbols by stripping exchange prefixes,
   * continuous futures suffixes (1!, 2!, !), and whitespace, returning uppercase.
   */
  public normalizeMcxSymbol(raw: string): string {
    return String(raw || '')
      .trim()
      .toUpperCase()
      .replace(/^MCX:/i, '')
      .replace(/\s+/g, '')
      .replace(/(?:1!|2!|!)$/, '')
      .trim();
  }

  /**
   * Returns current in-memory Scrip Master counts for startup logs and webhook_logs diagnostics.
   */
  public getScripMasterCounts(): {
    loaded: boolean;
    loadedIstDate: string;
    bfoSensexCount: number;
    bfoOptKeys: number;
    nfoOptKeys: number;
    nfoFutKeys: number;
    mcxOptKeys: number;
    mcxFutKeys: number;
    lastError: string | null;
  } {
    return {
      loaded: this.scripMasterLoadedAt > 0,
      loadedIstDate: this.scripMasterLoadedIstDate,
      bfoSensexCount: this.bfoSensexContracts.length,
      bfoOptKeys: this.bfoOptionIndex.size,
      nfoOptKeys: this.nfoOptionIndex.size,
      nfoFutKeys: this.nfoFutureIndex.size,
      mcxOptKeys: this.mcxOptionIndex.size,
      mcxFutKeys: this.mcxFutureIndex.size,
      lastError: this.scripMasterLastError,
    };
  }

  /**
   * Directly filters cached Angel One Scrip Master for BFO SENSEX OPTIDX contracts
   * matching unexpired expiry (>= now), CE/PE option type, and strike nearest to targetStrike.
   * Always returns the exact `symbol` and `token` from Angel One's record.
   */
  public findNearestBfoSensexOptionContract(
    optType: 'CE' | 'PE',
    targetStrike?: number | null
  ): {
    contract: ScripMasterOptionEntry | null;
    totalMatching: number;
    unexpiredMatching: number;
  } {
    const nowMs = Date.now();
    const seen = new Set<string>();
    const allMatching: ScripMasterOptionEntry[] = [];

    const consider = (entry: ScripMasterOptionEntry) => {
      if (!entry || seen.has(entry.token)) return;
      if (entry.exch_seg !== 'BFO') return;
      if (entry.instrumenttype !== 'OPTIDX') return;
      const upperName = String(entry.name || '').toUpperCase().trim();
      const upperSym = String(entry.symbol || '').toUpperCase().trim();
      const isSensex = upperName === 'SENSEX' || (/^SENSEX\d/.test(upperSym) && !upperSym.startsWith('SENSEX50'));
      if (!isSensex) return;
      if (entry.optionType !== optType && !upperSym.endsWith(optType)) return;
      seen.add(entry.token);
      allMatching.push(entry);
    };

    for (const entry of this.bfoSensexContracts) consider(entry);
    for (const bucket of this.bfoOptionIndex.values()) {
      for (const entry of bucket) consider(entry);
    }

    const unexpired = allMatching.filter((e) => e.expiryMs >= nowMs);
    if (unexpired.length === 0) {
      return { contract: null, totalMatching: allMatching.length, unexpiredMatching: 0 };
    }

    unexpired.sort((a, b) => a.expiryMs - b.expiryMs);
    // Prefer nearest expiry that still has > 10 minutes remaining
    const preferredExpiryMs =
      unexpired.find((e) => e.expiryMs - nowMs > 10 * 60 * 1000)?.expiryMs ?? unexpired[0].expiryMs;
    const sameExpiry = unexpired.filter((e) => e.expiryMs === preferredExpiryMs);

    if (targetStrike && Number.isFinite(targetStrike) && targetStrike > 0) {
      sameExpiry.sort(
        (a, b) => Math.abs(a.strike - targetStrike) - Math.abs(b.strike - targetStrike)
      );
    } else {
      sameExpiry.sort((a, b) => a.strike - b.strike);
    }

    return {
      contract: sameExpiry[0] || unexpired[0],
      totalMatching: allMatching.length,
      unexpiredMatching: unexpired.length,
    };
  }

  /**
   * Read-only nearest-expiry index option lookup for isolated Gamma Blast engine.
   * Supports all 8 NSE (NFO) and BSE (BFO) indices. Does not alter existing lookup flows.
   */
  public findNearestIndexOptionContract(
    indexSymbol:
      | 'NIFTY'
      | 'BANKNIFTY'
      | 'FINNIFTY'
      | 'MIDCPNIFTY'
      | 'NIFTYNXT50'
      | 'SENSEX'
      | 'BANKEX'
      | 'SENSEX50',
    optType: 'CE' | 'PE',
    targetStrike?: number | null
  ): {
    exchange: 'NFO' | 'BFO';
    tradingsymbol: string;
    symboltoken: string;
    strike: number;
    lotsize: number;
    tickSize: number;
    expiryRaw: string;
    expiryIso: string;
    expiryMs: number;
    dte: number;
    isTodayExpiry: boolean;
  } | null {
    const computeExpiryMeta = (
      expiryMs: number
    ): { dte: number; isTodayExpiry: boolean; expiryIso: string } => {
      const istOffsetMs = 5.5 * 60 * 60 * 1000;
      const nowIst = new Date(Date.now() + istOffsetMs);
      const expIst = new Date(expiryMs + istOffsetMs);
      const nowDay = Date.UTC(nowIst.getUTCFullYear(), nowIst.getUTCMonth(), nowIst.getUTCDate());
      const expDay = Date.UTC(expIst.getUTCFullYear(), expIst.getUTCMonth(), expIst.getUTCDate());
      const dte = Math.max(0, Math.round((expDay - nowDay) / (24 * 60 * 60 * 1000)));
      const yyyy = expIst.getUTCFullYear();
      const mm = String(expIst.getUTCMonth() + 1).padStart(2, '0');
      const dd = String(expIst.getUTCDate()).padStart(2, '0');
      return { dte, isTodayExpiry: dte === 0, expiryIso: `${yyyy}-${mm}-${dd}` };
    };

    const defaultLotMap: Record<string, number> = {
      NIFTY: 75,
      BANKNIFTY: 30,
      FINNIFTY: 65,
      MIDCPNIFTY: 120,
      NIFTYNXT50: 25,
      SENSEX: 20,
      BANKEX: 30,
      SENSEX50: 60,
    };

    if (indexSymbol === 'SENSEX') {
      const res = this.findNearestBfoSensexOptionContract(optType, targetStrike);
      if (!res.contract) return null;
      const { dte, isTodayExpiry, expiryIso } = computeExpiryMeta(res.contract.expiryMs);
      return {
        exchange: 'BFO',
        tradingsymbol: res.contract.symbol,
        symboltoken: res.contract.token,
        strike: res.contract.strike,
        lotsize: Math.max(1, Number(res.contract.lotsize || defaultLotMap.SENSEX)),
        tickSize: Number(res.contract.tickSize || 0.05) || 0.05,
        expiryRaw: res.contract.expiryRaw,
        expiryIso,
        expiryMs: res.contract.expiryMs,
        dte,
        isTodayExpiry,
      };
    }

    const isBfoIndex = indexSymbol === 'BANKEX' || indexSymbol === 'SENSEX50';
    const targetExchange: 'NFO' | 'BFO' = isBfoIndex ? 'BFO' : 'NFO';
    const sourceMap = isBfoIndex ? this.bfoOptionIndex : this.nfoOptionIndex;

    const matchesIndex = (entry: ScripMasterOptionEntry): boolean => {
      const upperName = String(entry.name || '').toUpperCase().trim();
      const upperSym = String(entry.symbol || '').toUpperCase().trim();
      if (indexSymbol === 'SENSEX50') {
        return (
          upperName === 'SENSEX50' ||
          upperName === 'SX50' ||
          upperSym.startsWith('SENSEX50') ||
          upperSym.startsWith('SX50')
        );
      }
      if (indexSymbol === 'BANKEX') {
        return upperName === 'BANKEX' || /^BANKEX\d/.test(upperSym);
      }
      return upperName === indexSymbol;
    };

    const nowMs = Date.now();
    const seen = new Set<string>();
    const allMatching: ScripMasterOptionEntry[] = [];
    for (const bucket of sourceMap.values()) {
      for (const entry of bucket) {
        if (!entry || seen.has(entry.token)) continue;
        if (entry.exch_seg !== targetExchange || entry.instrumenttype !== 'OPTIDX') continue;
        if (!matchesIndex(entry)) continue;
        if (entry.optionType !== optType) continue;
        if (entry.expiryMs < nowMs) continue;
        seen.add(entry.token);
        allMatching.push(entry);
      }
    }

    if (allMatching.length === 0) return null;
    allMatching.sort((a, b) => a.expiryMs - b.expiryMs);
    const preferredExpiryMs =
      allMatching.find((e) => e.expiryMs - nowMs > 10 * 60 * 1000)?.expiryMs ??
      allMatching[0].expiryMs;
    const sameExpiry = allMatching.filter((e) => e.expiryMs === preferredExpiryMs);
    if (targetStrike && Number.isFinite(targetStrike) && targetStrike > 0) {
      sameExpiry.sort(
        (a, b) => Math.abs(a.strike - targetStrike) - Math.abs(b.strike - targetStrike)
      );
    } else {
      sameExpiry.sort((a, b) => a.strike - b.strike);
    }
    const picked = sameExpiry[0] || allMatching[0];
    if (!picked) return null;
    const { dte, isTodayExpiry, expiryIso } = computeExpiryMeta(picked.expiryMs);
    return {
      exchange: targetExchange,
      tradingsymbol: picked.symbol,
      symboltoken: picked.token,
      strike: picked.strike,
      lotsize: Math.max(1, Number(picked.lotsize || defaultLotMap[indexSymbol] || 1)),
      tickSize: Number(picked.tickSize || 0.05) || 0.05,
      expiryRaw: picked.expiryRaw,
      expiryIso,
      expiryMs: picked.expiryMs,
      dte,
      isTodayExpiry,
    };
  }

  /**
   * Read-only nearest expiry metadata summary for Gamma Blast DTE badges (all 8 NSE/BSE indices).
   */
  public getNearestIndexExpirySummary(
    indexSymbol:
      | 'NIFTY'
      | 'BANKNIFTY'
      | 'FINNIFTY'
      | 'MIDCPNIFTY'
      | 'NIFTYNXT50'
      | 'SENSEX'
      | 'BANKEX'
      | 'SENSEX50'
  ): {
    exchange: 'NFO' | 'BFO';
    expiryRaw: string | null;
    expiryIso: string | null;
    expiryMs: number | null;
    dte: number | null;
    isTodayExpiry: boolean;
    strikeStep: number;
    lotSize: number;
  } {
    const strikeStepMap: Record<string, number> = {
      NIFTY: 50,
      BANKNIFTY: 100,
      FINNIFTY: 50,
      MIDCPNIFTY: 25,
      NIFTYNXT50: 100,
      SENSEX: 100,
      BANKEX: 100,
      SENSEX50: 50,
    };
    const defaultLotMap: Record<string, number> = {
      NIFTY: 75,
      BANKNIFTY: 30,
      FINNIFTY: 65,
      MIDCPNIFTY: 120,
      NIFTYNXT50: 25,
      SENSEX: 20,
      BANKEX: 30,
      SENSEX50: 60,
    };
    const defaultExchange: 'NFO' | 'BFO' =
      indexSymbol === 'SENSEX' || indexSymbol === 'BANKEX' || indexSymbol === 'SENSEX50'
        ? 'BFO'
        : 'NFO';
    const defaultStrikeStep = strikeStepMap[indexSymbol] || 50;
    const defaultLotSize = defaultLotMap[indexSymbol] || 25;
    const sample = this.findNearestIndexOptionContract(indexSymbol, 'CE', null);
    if (!sample) {
      return {
        exchange: defaultExchange,
        expiryRaw: null,
        expiryIso: null,
        expiryMs: null,
        dte: null,
        isTodayExpiry: false,
        strikeStep: defaultStrikeStep,
        lotSize: defaultLotSize,
      };
    }
    return {
      exchange: sample.exchange,
      expiryRaw: sample.expiryRaw,
      expiryIso: sample.expiryIso,
      expiryMs: sample.expiryMs,
      dte: sample.dte,
      isTodayExpiry: sample.isTodayExpiry,
      strikeStep: defaultStrikeStep,
      lotSize: sample.lotsize,
    };
  }

  /**
   * Returns nearest active unexpired monthly NFO FUTIDX contract from the cached Scrip Master.
   */
  public getNearestActiveNfoFuture(rawSymbol: string): ScripMasterOptionEntry | null {
    const sym = String(rawSymbol || '')
      .trim()
      .toUpperCase()
      .replace(/^NFO:/i, '')
      .replace(/^NSE:/i, '')
      .replace(/(?:1!|2!|!)$/, '')
      .trim();
    const nowMs = Date.now();
    const direct = this.nfoFutureIndex.get(sym);
    if (direct && direct.length > 0) {
      const active = direct.filter((e) => e.expiryMs >= nowMs);
      if (active.length > 0) {
        active.sort((a, b) => a.expiryMs - b.expiryMs);
        return active[0];
      }
    }
    // Fallback scan over nfoByTradingSymbol (handles older disk caches without nfoFutureEntries)
    const fallback: ScripMasterOptionEntry[] = [];
    for (const entry of this.nfoByTradingSymbol.values()) {
      if (
        entry.exch_seg === 'NFO' &&
        entry.instrumenttype === 'FUTIDX' &&
        (entry.name === sym || entry.symbol.startsWith(sym)) &&
        entry.expiryMs >= nowMs
      ) {
        fallback.push(entry);
      }
    }
    if (fallback.length === 0) return null;
    fallback.sort((a, b) => a.expiryMs - b.expiryMs);
    return fallback[0];
  }

  /**
   * Direct scan of cached MCX OPTFUT / OPTCOM option contracts matching symbol, option type (CE/PE),
   * and unexpired expiry date. Returns exact matching contract counts for diagnostics.
   */
  public findNearestMcxOptionContract(
    rawSymbol: string,
    optType: 'CE' | 'PE'
  ): {
    contract: ScripMasterOptionEntry | null;
    stats: {
      normalizedSymbol: string;
      optType: 'CE' | 'PE';
      totalMatchingName: number;
      matchingOptType: number;
      unexpiredMatching: number;
      mcxOptionKeysLoaded: number;
      mcxFutureKeysLoaded: number;
      lastError: string | null;
    };
  } {
    const cleanSym = this.normalizeMcxSymbol(rawSymbol);
    const nowMs = Date.now();
    let totalMatchingName = 0;
    let matchingOptType = 0;
    const unexpiredCandidates: ScripMasterOptionEntry[] = [];

    for (const bucket of this.mcxOptionIndex.values()) {
      for (const entry of bucket) {
        if (entry.exch_seg !== 'MCX') continue;
        if (entry.instrumenttype !== 'OPTFUT' && entry.instrumenttype !== 'OPTCOM') continue;
        const entryName = this.normalizeMcxSymbol(entry.name);
        if (entryName !== cleanSym && !entry.symbol.startsWith(cleanSym)) continue;
        totalMatchingName += 1;
        if (!entry.symbol.endsWith(optType) && entry.optionType !== optType) continue;
        matchingOptType += 1;
        if (entry.expiryMs >= nowMs) {
          unexpiredCandidates.push(entry);
        }
      }
    }

    unexpiredCandidates.sort((a, b) => a.expiryMs - b.expiryMs);
    return {
      contract: unexpiredCandidates[0] || null,
      stats: {
        normalizedSymbol: cleanSym,
        optType,
        totalMatchingName,
        matchingOptType,
        unexpiredMatching: unexpiredCandidates.length,
        mcxOptionKeysLoaded: this.mcxOptionIndex.size,
        mcxFutureKeysLoaded: this.mcxFutureIndex.size,
        lastError: this.scripMasterLastError,
      },
    };
  }

  /**
   * Returns a concrete diagnostic string explaining why an MCX lookup failed
   * (cache empty, API timeout, or no active expiry found for the symbol) with exact counts.
   */
  public getMcxScripMasterDiagnostic(rawSymbol: string, optType?: 'CE' | 'PE'): string {
    const cleanSym = this.normalizeMcxSymbol(rawSymbol);
    const mcxOptBuckets = this.mcxOptionIndex.size;
    const mcxFutBuckets = this.mcxFutureIndex.size;
    const errText = String(this.scripMasterLastError || '').trim();

    if (mcxOptBuckets === 0 && mcxFutBuckets === 0) {
      if (/timeout|etimedout|deadline/i.test(errText)) {
        return `API timeout loading MCX Scrip Master (${errText}) [mcxOpts=0, mcxFuts=0]`;
      }
      return errText
        ? `MCX Scrip Master cache empty (${errText}) [mcxOpts=0, mcxFuts=0]`
        : 'MCX Scrip Master cache empty (fresh download has not succeeded yet) [mcxOpts=0, mcxFuts=0]';
    }

    const nowMs = Date.now();
    let matchingOptTotal = 0;
    let matchingOptActive = 0;
    let matchingOptTypeTotal = 0;
    let matchingOptTypeActive = 0;
    for (const bucket of this.mcxOptionIndex.values()) {
      for (const entry of bucket) {
        if (
          entry.exch_seg === 'MCX' &&
          (entry.instrumenttype === 'OPTFUT' || entry.instrumenttype === 'OPTCOM') &&
          (this.normalizeMcxSymbol(entry.name) === cleanSym || entry.symbol.startsWith(cleanSym))
        ) {
          matchingOptTotal += 1;
          const active = entry.expiryMs >= nowMs;
          if (active) matchingOptActive += 1;
          if (!optType || entry.symbol.endsWith(optType) || entry.optionType === optType) {
            matchingOptTypeTotal += 1;
            if (active) matchingOptTypeActive += 1;
          }
        }
      }
    }

    let matchingFutActive = 0;
    for (const [k, bucket] of this.mcxFutureIndex.entries()) {
      if (this.normalizeMcxSymbol(k) === cleanSym || k.startsWith(cleanSym)) {
        matchingFutActive += bucket.filter((e) => e.expiryMs >= nowMs).length;
      }
    }

    const countsTag = `[counts: totalName=${matchingOptTotal}, activeOpt=${matchingOptActive}, ${
      optType ? `${optType}Total=${matchingOptTypeTotal}, ${optType}Active=${matchingOptTypeActive}, ` : ''
    }activeFut=${matchingFutActive}, mcxOptKeys=${mcxOptBuckets}, mcxFutKeys=${mcxFutBuckets}]`;

    if (matchingOptActive === 0 && matchingFutActive === 0) {
      const refreshNote = errText ? `; last refresh error: ${errText}` : '';
      return matchingOptTotal > 0
        ? `no active expiry found for ${cleanSym} (all cached MCX OPTFUT/OPTCOM entries expired${refreshNote}) ${countsTag}`
        : `no active expiry found for ${cleanSym} in MCX cache${refreshNote} ${countsTag}`;
    }

    return errText
      ? `API/lookup error for ${cleanSym}: ${errText} ${countsTag}`
      : `no matching active MCX contract found for ${cleanSym} ${countsTag}`;
  }

  /**
   * Read-only authenticated fallback against Angel One's official searchScrip API
   * when a symbol is missing from or not yet cached in OpenAPIScripMaster.json.
   */
  private async searchScripLive(
    exchange: string,
    searchText: string,
    ctx?: AngelBrokerSessionContext
  ): Promise<{ exchange: string; tradingsymbol: string; symboltoken: string } | null> {
    const auth = this.resolveActiveSessionAuth(ctx);
    if (!auth.verified || !searchText.trim()) return null;
    try {
      const { json } = await this.smartApiFetchWithRecovery(
        SMARTAPI_SEARCH_SCRIP_URL,
        {
          method: 'POST',
          timeoutMs: 8000,
          body: JSON.stringify({
            exchange: exchange || 'NFO',
            searchscrip: searchText.trim().toUpperCase(),
          }),
        },
        ctx
      );
      const rows = Array.isArray(json?.data) ? json.data : [];
      if (rows.length === 0) return null;
      const cleanTarget = searchText.trim().toUpperCase();
      const exact =
        rows.find((r: any) => String(r?.tradingsymbol || '').toUpperCase() === cleanTarget) ||
        rows.find((r: any) => String(r?.tradingsymbol || '').toUpperCase() === `${cleanTarget}-EQ`) ||
        rows[0];
      const token = String(exact?.symboltoken || '').trim();
      const tsym = String(exact?.tradingsymbol || '').trim().toUpperCase();
      const exch = String(exact?.exchange || exchange || 'NFO').trim().toUpperCase();
      if (!token || !tsym) return null;
      return { exchange: exch, tradingsymbol: tsym, symboltoken: token };
    } catch {
      return null;
    }
  }

  private normalizeUnderlyingAlias(raw: string): string {
    const cleaned = raw.trim().toUpperCase().replace(/\.(NS|BO)$/i, '').replace(/-EQ$/i, '');
    const aliasMap: Record<string, string> = {
      NIFTY50: 'NIFTY',
      'NIFTY 50': 'NIFTY',
      'BANK NIFTY': 'BANKNIFTY',
      TATAMOTORS: 'TMPV',
      ZOMATO: 'ETERNAL',
      'MCDOWELL-N': 'UNITDSPR',
    };
    return aliasMap[cleaned] || cleaned;
  }

  /**
   * Resolve exact Angel One `symboltoken` & `tradingsymbol`.
   * Supports:
   *  - Explicit `symboltoken` passthrough (instant resolution for stored open positions on exit/SL)
   *  - Already-formatted NFO tradingsymbols (e.g. `TATASTEEL23NOV26165PE`, `NIFTY29DEC2625700CE`)
   *  - Space-separated option descriptors (e.g. `NIFTY 25700 CE`, `SBIN 822.5 PE`) with nearest-strike fallback
   *  - NSE Cash Equities via static map + dynamic Scrip Master (`RELIANCE`, `TATAMOTORS`, `BAJAJ-AUTO`, etc.)
   *  - Live Angel One `searchScrip` API fallback when authenticated
   * Never silently substitutes spot index tokens (99926000) for NFO option orders.
   */
  public async resolveContractToken(
    rawSymbol: string,
    requestedExchange?: 'AUTO' | 'NFO' | 'NSE' | 'BSE' | 'BFO' | 'MCX',
    explicitSymbolToken?: string,
    ctx?: AngelBrokerSessionContext
  ): Promise<
    | {
        resolved: true;
        exchange: string;
        tradingsymbol: string;
        symboltoken: string;
        lotsize?: number;
        expiry?: string;
        instrumenttype?: 'OPTIDX' | 'OPTSTK' | 'FUTIDX' | 'FUTSTK' | 'OPTFUT' | 'OPTCOM' | 'FUTCOM' | 'EQ';
        tickSize?: number;
        freezeQty?: number;
      }
    | {
        resolved: false;
        exchange: string;
        tradingsymbol: string;
        error: string;
      }
  > {
    const clean = String(rawSymbol || '').trim().toUpperCase().replace(/\.(NS|BO)$/i, '');
    const cleanToken = String(explicitSymbolToken || '').trim();
    const isMcxSymbol = requestedExchange === 'MCX' || isMcxCommoditySymbol(clean);

    const isSensexBfo = requestedExchange === 'BFO' || isBfoSensexSymbol(clean);

    // 0. Fast-path: caller already has verified broker symboltoken + formatted tradingsymbol (e.g. exit / SL order)
    if (cleanToken && clean && !clean.includes(' ')) {
      const inferredExch = isSensexBfo
        ? 'BFO'
        : requestedExchange && requestedExchange !== 'AUTO'
        ? requestedExchange
        : isMcxSymbol
        ? 'MCX'
        : clean.endsWith('CE') || clean.endsWith('PE') || clean.endsWith('FUT')
        ? 'NFO'
        : 'NSE';
      const cachedMeta = this.nfoByTradingSymbol.get(clean);
      const effectiveExch = isSensexBfo ? 'BFO' : cachedMeta?.exch_seg || inferredExch;
      const inferredInstr:
        | 'OPTIDX'
        | 'OPTSTK'
        | 'FUTIDX'
        | 'FUTSTK'
        | 'OPTFUT'
        | 'OPTCOM'
        | 'FUTCOM'
        | 'EQ' =
        cachedMeta?.instrumenttype ||
        (effectiveExch === 'BFO'
          ? clean.endsWith('FUT')
            ? 'FUTIDX'
            : 'OPTIDX'
          : effectiveExch === 'MCX'
          ? clean.endsWith('FUT')
            ? 'FUTCOM'
            : 'OPTFUT'
          : effectiveExch === 'NFO'
          ? /^(NIFTY|BANKNIFTY|FINNIFTY|MIDCPNIFTY|NIFTYNXT50)\d/.test(clean)
            ? clean.endsWith('FUT')
              ? 'FUTIDX'
              : 'OPTIDX'
            : clean.endsWith('FUT')
            ? 'FUTSTK'
            : 'OPTSTK'
          : 'EQ');
      return {
        resolved: true,
        exchange: effectiveExch,
        tradingsymbol: clean,
        symboltoken: cleanToken,
        lotsize: cachedMeta?.lotsize,
        expiry: cachedMeta?.expiryRaw,
        instrumenttype: inferredInstr,
        tickSize: cachedMeta?.tickSize,
        freezeQty: cachedMeta?.freezeQty,
      };
    }

    const pickActiveCandidate = (candidates: ScripMasterOptionEntry[]): ScripMasterOptionEntry | null => {
      if (!candidates || candidates.length === 0) return null;
      const nowMs = Date.now();
      const nonExpired = candidates.filter((c) => c.expiryMs >= nowMs);
      if (nonExpired.length === 0) return null;
      // Avoid picking a contract within 10 minutes of 15:30 IST expiry close if a next expiry exists
      const safeBuffer = nonExpired.find((c) => c.expiryMs - nowMs > 10 * 60 * 1000);
      return safeBuffer || nonExpired[0];
    };

    const resolveOptionByParts = async (
      rawUnderlying: string,
      rawStrikeVal: number,
      optType: 'CE' | 'PE',
      exchange: string
    ) => {
      const underlying = this.normalizeUnderlyingAlias(rawUnderlying);
      const strike = Number(rawStrikeVal.toFixed(2));
      const strikeRounded = Math.round(rawStrikeVal);

      await this.ensureScripMasterLoaded();
      const lookupKeys = Array.from(
        new Set([
          `${underlying}|${strike}|${optType}`,
          `${underlying}|${strikeRounded}|${optType}`,
          ...(underlying !== rawUnderlying
            ? [`${rawUnderlying}|${strike}|${optType}`, `${rawUnderlying}|${strikeRounded}|${optType}`]
            : []),
        ])
      );
      const optionIndex =
        exchange === 'MCX'
          ? this.mcxOptionIndex
          : exchange === 'BFO'
          ? this.bfoOptionIndex
          : this.nfoOptionIndex;
      for (const key of lookupKeys) {
        const candidates = optionIndex.get(key);
        const nearest = candidates ? pickActiveCandidate(candidates) : null;
        if (nearest) {
          return {
            resolved: true as const,
            exchange: nearest.exch_seg || exchange,
            tradingsymbol: nearest.symbol,
            symboltoken: nearest.token,
            lotsize: nearest.lotsize,
            expiry: nearest.expiryRaw,
            instrumenttype: nearest.instrumenttype,
            tickSize: nearest.tickSize,
            freezeQty: nearest.freezeQty,
          };
        }
      }

      // Nearest-strike fallback (within ±3% or ±100 points) when calculated strike is off by 1–2 steps
      let bestNearest: ScripMasterOptionEntry | null = null;
      let bestDiff = Number.MAX_SAFE_INTEGER;
      const targetNames = new Set([underlying, rawUnderlying]);
      const normalizedMcxTarget = exchange === 'MCX' ? this.normalizeMcxSymbol(rawUnderlying) : '';
      if (normalizedMcxTarget) targetNames.add(normalizedMcxTarget);
      const tolerance = Math.max(100, strike * 0.03);
      for (const bucket of optionIndex.values()) {
        const first = pickActiveCandidate(bucket);
        if (!first || first.optionType !== optType) continue;
        if (exchange === 'MCX') {
          if (
            first.exch_seg !== 'MCX' ||
            (first.instrumenttype !== 'OPTFUT' && first.instrumenttype !== 'OPTCOM')
          ) {
            continue;
          }
          const matchesMcx =
            targetNames.has(this.normalizeMcxSymbol(first.name)) ||
            (normalizedMcxTarget && first.symbol.startsWith(normalizedMcxTarget));
          if (!matchesMcx) continue;
        } else if (!targetNames.has(first.name)) {
          continue;
        }
        const diff = Math.abs(first.strike - strike);
        if (diff <= tolerance && diff < bestDiff) {
          bestDiff = diff;
          bestNearest = first;
        }
      }
      if (bestNearest) {
        return {
          resolved: true as const,
          exchange: bestNearest.exch_seg || exchange,
          tradingsymbol: bestNearest.symbol,
          symboltoken: bestNearest.token,
          lotsize: bestNearest.lotsize,
          expiry: bestNearest.expiryRaw,
          instrumenttype: bestNearest.instrumenttype,
          tickSize: bestNearest.tickSize,
          freezeQty: bestNearest.freezeQty,
        };
      }

      // Authenticated Angel One live searchScrip fallback
      const liveFound = await this.searchScripLive(exchange, `${underlying} ${strikeRounded} ${optType}`, ctx);
      if (liveFound) {
        const inferredInstr =
          exchange === 'MCX'
            ? ('OPTFUT' as const)
            : /^(NIFTY|BANKNIFTY|FINNIFTY|MIDCPNIFTY|NIFTYNXT50)\d/.test(liveFound.tradingsymbol)
            ? ('OPTIDX' as const)
            : ('OPTSTK' as const);
        return {
          resolved: true as const,
          exchange: liveFound.exchange,
          tradingsymbol: liveFound.tradingsymbol,
          symboltoken: liveFound.symboltoken,
          instrumenttype: inferredInstr,
        };
      }
      return null;
    };

    // 0b. Space-separated Commodity/MCX Futures format: "CRUDEOIL FUT", "GOLDM FUT", "NATURALGAS FUT"
    const futMatch = clean.match(/^([A-Z0-9&_\-]+)\s+FUT$/);
    if (futMatch) {
      const rawFutBase = futMatch[1].trim();
      const underlying =
        requestedExchange === 'MCX' || isMcxCommoditySymbol(this.normalizeMcxSymbol(rawFutBase))
          ? this.normalizeMcxSymbol(rawFutBase)
          : rawFutBase.replace(/(?:1!|2!|!)$/, '').trim();
      const targetExch =
        requestedExchange && requestedExchange !== 'AUTO'
          ? requestedExchange
          : isMcxCommoditySymbol(underlying)
          ? 'MCX'
          : 'NFO';
      await this.ensureScripMasterLoaded();
      if (targetExch === 'NFO') {
        const nearestNfoFut = this.getNearestActiveNfoFuture(underlying);
        if (nearestNfoFut) {
          return {
            resolved: true,
            exchange: 'NFO',
            tradingsymbol: nearestNfoFut.symbol,
            symboltoken: nearestNfoFut.token,
            lotsize: nearestNfoFut.lotsize,
            expiry: nearestNfoFut.expiryRaw,
            instrumenttype: nearestNfoFut.instrumenttype,
            tickSize: nearestNfoFut.tickSize,
            freezeQty: nearestNfoFut.freezeQty,
          };
        }
      }
      if (targetExch === 'MCX') {
        const directCandidates = this.mcxFutureIndex.get(underlying);
        let nearestFut = directCandidates ? pickActiveCandidate(directCandidates) : null;
        if (!nearestFut) {
          // Fallback scan matching normalized MCX symbol name or tradingsymbol prefix
          const fallbackEntries: ScripMasterOptionEntry[] = [];
          for (const [k, bucket] of this.mcxFutureIndex.entries()) {
            if (
              this.normalizeMcxSymbol(k) === underlying ||
              bucket.some((e) => e.exch_seg === 'MCX' && e.symbol.startsWith(underlying))
            ) {
              fallbackEntries.push(...bucket.filter((e) => e.exch_seg === 'MCX'));
            }
          }
          fallbackEntries.sort((a, b) => a.expiryMs - b.expiryMs);
          nearestFut = pickActiveCandidate(fallbackEntries);
        }
        if (nearestFut) {
          return {
            resolved: true,
            exchange: 'MCX',
            tradingsymbol: nearestFut.symbol,
            symboltoken: nearestFut.token,
            lotsize: nearestFut.lotsize,
            expiry: nearestFut.expiryRaw,
            instrumenttype: nearestFut.instrumenttype,
            tickSize: nearestFut.tickSize,
            freezeQty: nearestFut.freezeQty,
          };
        }
      }
      const liveFut = await this.searchScripLive(targetExch, `${underlying} FUT`, ctx);
      if (liveFut) {
        return {
          resolved: true,
          exchange: liveFut.exchange,
          tradingsymbol: liveFut.tradingsymbol,
          symboltoken: liveFut.symboltoken,
          instrumenttype: targetExch === 'MCX' ? 'FUTCOM' : 'FUTSTK',
        };
      }
      return {
        resolved: false,
        exchange: targetExch,
        tradingsymbol: clean,
        error:
          targetExch === 'MCX'
            ? this.getMcxScripMasterDiagnostic(underlying)
            : this.scripMasterLastError ||
              `Unable to resolve active ${targetExch} futures contract token for "${clean}" in Angel One Scrip Master.`,
      };
    }

    // 1. Space-separated option format: "NIFTY 25700 CE", "SENSEX 80500 CE", "CRUDEOIL 6150 CE"
    const optMatch = clean.match(/^([A-Z0-9&_\- ]+?)\s+(\d+(?:\.\d+)?)\s+(CE|PE)$/);
    if (optMatch) {
      const underlyingPart = optMatch[1].trim();
      const isBfoSensex = underlyingPart === 'SENSEX' || underlyingPart === 'BSE SENSEX' || underlyingPart === 'BANKEX';
      const exchange =
        requestedExchange && requestedExchange !== 'AUTO'
          ? requestedExchange
          : isBfoSensex
          ? 'BFO'
          : isMcxCommoditySymbol(underlyingPart)
          ? 'MCX'
          : 'NFO';
      const resolvedOpt = await resolveOptionByParts(
        underlyingPart,
        Number(optMatch[2]),
        optMatch[3] as 'CE' | 'PE',
        exchange
      );
      if (resolvedOpt) return resolvedOpt;

      return {
        resolved: false,
        exchange,
        tradingsymbol: clean,
        error:
          this.scripMasterLastError ||
          `Unable to resolve active ${exchange} option contract token for "${clean}" in Angel One Scrip Master.`,
      };
    }

    // 2. Already-formatted NFO/BFO/MCX option or futures tradingsymbol (e.g. "TATASTEEL23NOV26165PE", "SENSEX2642180000CE", "CRUDEOIL19DEC266100CE")
    const looksLikeFormattedDerivative =
      !clean.includes(' ') &&
      (clean.endsWith('CE') || clean.endsWith('PE') || clean.endsWith('FUT')) &&
      /\d/.test(clean);
    if (
      looksLikeFormattedDerivative ||
      requestedExchange === 'NFO' ||
      requestedExchange === 'BFO' ||
      requestedExchange === 'MCX' ||
      isSensexBfo
    ) {
      await this.ensureScripMasterLoaded();
      const targetExch = isSensexBfo
        ? 'BFO'
        : requestedExchange && requestedExchange !== 'AUTO'
        ? requestedExchange
        : isMcxSymbol
        ? 'MCX'
        : 'NFO';
      const exactDeriv = this.nfoByTradingSymbol.get(clean);
      if (exactDeriv && exactDeriv.expiryMs >= Date.now()) {
        return {
          resolved: true,
          exchange: isSensexBfo ? 'BFO' : exactDeriv.exch_seg || targetExch,
          tradingsymbol: exactDeriv.symbol,
          symboltoken: exactDeriv.token,
          lotsize: exactDeriv.lotsize,
          expiry: exactDeriv.expiryRaw,
          instrumenttype: exactDeriv.instrumenttype,
          tickSize: exactDeriv.tickSize,
          freezeQty: exactDeriv.freezeQty,
        };
      }

      // Live searchScrip lookup for exact formatted NFO/MCX tradingsymbol
      const liveExact = await this.searchScripLive(targetExch, clean, ctx);
      if (liveExact) {
        const inferredInstr =
          targetExch === 'MCX'
            ? liveExact.tradingsymbol.endsWith('FUT')
              ? ('FUTCOM' as const)
              : ('OPTFUT' as const)
            : /^(NIFTY|BANKNIFTY|FINNIFTY|MIDCPNIFTY|NIFTYNXT50)\d/.test(liveExact.tradingsymbol)
            ? liveExact.tradingsymbol.endsWith('FUT')
              ? ('FUTIDX' as const)
              : ('OPTIDX' as const)
            : liveExact.tradingsymbol.endsWith('FUT')
            ? ('FUTSTK' as const)
            : ('OPTSTK' as const);
        return {
          resolved: true,
          exchange: liveExact.exchange,
          tradingsymbol: liveExact.tradingsymbol,
          symboltoken: liveExact.symboltoken,
          instrumenttype: inferredInstr,
        };
      }

      // Parse underlying + expiry + strike + CE/PE from formatted NFO/MCX symbol
      const formattedOptMatch = clean.match(
        /^([A-Z0-9&_-]+?)(\d{2}[A-Z]{3}\d{2})(\d+(?:\.\d+)?)(CE|PE)$/
      );
      if (formattedOptMatch) {
        const fallbackOpt = await resolveOptionByParts(
          formattedOptMatch[1],
          Number(formattedOptMatch[3]),
          formattedOptMatch[4] as 'CE' | 'PE',
          targetExch
        );
        if (fallbackOpt) return fallbackOpt;
      }

      if (looksLikeFormattedDerivative) {
        return {
          resolved: false,
          exchange: targetExch,
          tradingsymbol: clean,
          error:
            this.scripMasterLastError ||
            `Formatted ${targetExch} contract "${clean}" was not found in active Angel One Scrip Master.`,
        };
      }
    }

    // 3. Direct NSE equity (static map first, then dynamic Scrip Master, then live searchScrip)
    const normalizedEq = this.normalizeUnderlyingAlias(clean);
    const baseSymbol = clean.split(' ')[0];
    const eqInfo =
      ANGEL_SYMBOL_TOKENS[clean] ||
      ANGEL_SYMBOL_TOKENS[normalizedEq] ||
      ANGEL_SYMBOL_TOKENS[baseSymbol];
    const exchange = requestedExchange && requestedExchange !== 'AUTO' ? requestedExchange : 'NSE';
    if (eqInfo) {
      return {
        resolved: true,
        exchange,
        tradingsymbol: eqInfo.tradingsymbol,
        symboltoken: eqInfo.symboltoken,
      };
    }

    await this.ensureScripMasterLoaded();
    const dynamicEq =
      this.nseEqBySymbol.get(clean) ||
      this.nseEqBySymbol.get(normalizedEq) ||
      this.nseEqBySymbol.get(baseSymbol);
    if (dynamicEq) {
      return {
        resolved: true,
        exchange,
        tradingsymbol: dynamicEq.symbol,
        symboltoken: dynamicEq.token,
      };
    }

    const liveEq = await this.searchScripLive(exchange, normalizedEq, ctx);
    if (liveEq) {
      return {
        resolved: true,
        exchange: liveEq.exchange,
        tradingsymbol: liveEq.tradingsymbol,
        symboltoken: liveEq.symboltoken,
      };
    }

    return {
      resolved: false,
      exchange,
      tradingsymbol: clean,
      error: `No Angel One symboltoken mapping found for "${clean}".`,
    };
  }

  public getAvailableMargin(): number {
    return this.availableMargin;
  }

  public getAvailableCash(): number {
    return this.availableCash;
  }

  public setCustomMargin(net: number, cash?: number): void {
    this.availableMargin = Number(net.toFixed(2));
    this.availableCash = cash !== undefined ? Number(cash.toFixed(2)) : Number((net * 0.9).toFixed(2));
    this.lastFundsSyncTime = new Date().toLocaleTimeString('en-IN', { hour12: false }) + ' IST';
  }

  public deductMargin(amount: number): boolean {
    if (this.availableMargin >= amount) {
      this.availableMargin = Number((this.availableMargin - amount).toFixed(2));
      this.marginUsed = Number((this.marginUsed + amount).toFixed(2));
      return true;
    }
    return false;
  }

  public releaseMargin(amount: number, pnl: number): void {
    this.marginUsed = Math.max(0, Number((this.marginUsed - amount).toFixed(2)));
    this.availableMargin = Number((this.availableMargin + amount + pnl).toFixed(2));
    if (this.availableCash) {
      this.availableCash = Number((this.availableCash + pnl).toFixed(2));
    }
  }

  public disconnect(): void {
    this.clearCredentials();
  }

  /**
   * Fetch real-time LTP directly from Angel One SmartAPI.
   * Uses the modern Market Data Quote API (`market/v1/quote/`, mode: LTP) first,
   * then automatically falls back to `order/v1/getLtpData`.
   */
  public async fetchLiveLtpWithDetails(
    exchange: string,
    tradingsymbol: string,
    symboltoken: string,
    ctx?: AngelBrokerSessionContext,
    options?: { preferGetLtpDataFirst?: boolean; maxRetries?: number }
  ): Promise<{
    ltp: number | null;
    source: 'LIVE_QUOTE' | 'LIVE_LTP_DATA' | 'CACHE_2M' | 'NONE';
    error: string | null;
  }> {
    const auth = this.resolveActiveSessionAuth(ctx);
    if (!auth.verified) {
      return { ltp: null, source: 'NONE', error: auth.errorMessage || 'Angel One session not verified/connected.' };
    }
    if (!tradingsymbol || !symboltoken) {
      return { ltp: null, source: 'NONE', error: 'Missing tradingsymbol or symboltoken for LTP lookup.' };
    }
    const exch = exchange || 'NFO';
    const cacheKey = `${exch}:${String(symboltoken)}`;
    const maxRetries = Math.min(2, Math.max(0, options?.maxRetries ?? 2));
    const TWO_MIN_MS = 2 * 60 * 1000;
    const errors: string[] = [];

    const tryQuote = async (): Promise<{ ltp: number | null; retryable: boolean; errText: string | null }> => {
      try {
        const { ok, status, json } = await this.smartApiFetchWithRecovery(
          SMARTAPI_MARKET_QUOTE_URL,
          {
            method: 'POST',
            timeoutMs: 4500,
            body: JSON.stringify({
              mode: 'LTP',
              exchangeTokens: {
                [exch]: [String(symboltoken)],
              },
            }),
          },
          ctx
        );
        const fetched = Array.isArray(json?.data?.fetched) ? json.data.fetched : [];
        const firstLtp = Number(fetched[0]?.ltp ?? 0);
        if (ok && Number.isFinite(firstLtp) && firstLtp > 0) {
          return { ltp: firstLtp, retryable: false, errText: null };
        }
        const errCode = json?.errorcode ? String(json.errorcode) : '';
        const errMsg = String(json?.message || '').trim();
        const detail = `marketQuote HTTP ${status}${errCode ? ` [${errCode}]` : ''}${errMsg ? `: ${errMsg}` : ' (empty LTP)'}`;
        return {
          ltp: null,
          retryable: status === 429 || status >= 500,
          errText: detail,
        };
      } catch (err: any) {
        const code = String(err?.cause?.code || err?.code || '');
        const msg = err?.message || String(err);
        const retryable = /429|timeout|etimedout|econnaborted|econnreset|epipe/i.test(`${code} ${msg}`);
        return {
          ltp: null,
          retryable,
          errText: `marketQuote exception${code ? ` [${code}]` : ''}: ${msg}`,
        };
      }
    };

    const tryGetLtpData = async (): Promise<{ ltp: number | null; retryable: boolean; errText: string | null }> => {
      try {
        const { ok, status, json } = await this.smartApiFetchWithRecovery(
          SMARTAPI_LTP_DATA_URL,
          {
            method: 'POST',
            timeoutMs: 4500,
            body: JSON.stringify({
              exchange: exch,
              tradingsymbol,
              symboltoken: String(symboltoken),
            }),
          },
          ctx
        );
        const ltp = Number(json?.data?.ltp ?? 0);
        if (ok && Number.isFinite(ltp) && ltp > 0) {
          return { ltp, retryable: false, errText: null };
        }
        const errCode = json?.errorcode ? String(json.errorcode) : '';
        const errMsg = String(json?.message || '').trim();
        const detail = `getLtpData HTTP ${status}${errCode ? ` [${errCode}]` : ''}${errMsg ? `: ${errMsg}` : ' (empty LTP)'}`;
        return {
          ltp: null,
          retryable: status === 429 || status >= 500,
          errText: detail,
        };
      } catch (err: any) {
        const code = String(err?.cause?.code || err?.code || '');
        const msg = err?.message || String(err);
        const retryable = /429|timeout|etimedout|econnaborted|econnreset|epipe/i.test(`${code} ${msg}`);
        return {
          ltp: null,
          retryable,
          errText: `getLtpData exception${code ? ` [${code}]` : ''}: ${msg}`,
        };
      }
    };

    const steps = options?.preferGetLtpDataFirst
      ? [
          { source: 'LIVE_LTP_DATA' as const, fn: tryGetLtpData },
          { source: 'LIVE_QUOTE' as const, fn: tryQuote },
        ]
      : [
          { source: 'LIVE_QUOTE' as const, fn: tryQuote },
          { source: 'LIVE_LTP_DATA' as const, fn: tryGetLtpData },
        ];

    for (const step of steps) {
      for (let attempt = 0; attempt <= maxRetries; attempt++) {
        const res = await step.fn();
        if (res.ltp !== null && res.ltp > 0) {
          if (this.ltpCache.size >= 200 && !this.ltpCache.has(cacheKey)) {
            const oldestKey = this.ltpCache.keys().next().value;
            if (oldestKey !== undefined) this.ltpCache.delete(oldestKey);
          }
          this.ltpCache.set(cacheKey, { ltp: res.ltp, fetchedAt: Date.now() });
          return { ltp: res.ltp, source: step.source, error: null };
        }
        if (res.errText) errors.push(`${step.source}#${attempt + 1}: ${res.errText}`);
        if (res.retryable && attempt < maxRetries) {
          await new Promise((r) => setTimeout(r, 500));
          continue;
        }
        break;
      }
    }

    const cached = this.ltpCache.get(cacheKey);
    if (cached && cached.ltp > 0 && Date.now() - cached.fetchedAt < TWO_MIN_MS) {
      return {
        ltp: cached.ltp,
        source: 'CACHE_2M',
        error: errors.length ? errors.join(' | ') : null,
      };
    }

    return {
      ltp: null,
      source: 'NONE',
      error: errors.length ? errors.join(' | ') : 'Empty LTP returned by Angel One SmartAPI.',
    };
  }

  public async fetchLiveLtp(
    exchange: string,
    tradingsymbol: string,
    symboltoken: string,
    ctx?: AngelBrokerSessionContext
  ): Promise<number | null> {
    const result = await this.fetchLiveLtpWithDetails(exchange, tradingsymbol, symboltoken, ctx);
    return result.ltp;
  }

  /**
   * Return official BSE F&O (BFO) SENSEX option contracts loaded from Angel One OpenAPIScripMaster.json.
   * Dynamically preserves official exchange tradingsymbol, symboltoken, lotsize, tickSize, freezeQty, and expiry.
   */
  public async getSensexOptionContracts(forceReload = false): Promise<{
    loaded: boolean;
    loadedAt: string | null;
    error: string | null;
    contracts: Array<{
      exchange: 'BFO';
      tradingsymbol: string;
      symboltoken: string;
      strike: number;
      optionType: 'CE' | 'PE';
      expiryRaw: string;
      expiryMs: number;
      lotSize: number;
      tickSize: number;
      freezeQty: number;
    }>;
  }> {
    await this.ensureScripMasterLoaded(forceReload);
    const nowMs = Date.now();
    const active = this.bfoSensexContracts
      .filter((c) => c.expiryMs >= nowMs && (c.optionType === 'CE' || c.optionType === 'PE'))
      .map((c) => ({
        exchange: 'BFO' as const,
        tradingsymbol: c.symbol,
        symboltoken: c.token,
        strike: c.strike,
        optionType: c.optionType as 'CE' | 'PE',
        expiryRaw: c.expiryRaw,
        expiryMs: c.expiryMs,
        lotSize: c.lotsize,
        tickSize: c.tickSize,
        freezeQty: c.freezeQty,
      }));
    return {
      loaded: this.scripMasterLoadedAt > 0,
      loadedAt: this.scripMasterLoadedAt > 0 ? new Date(this.scripMasterLoadedAt).toISOString() : null,
      error: this.scripMasterLastError,
      contracts: active,
    };
  }

  /**
   * Dynamically validates a SENSEX BFO contract token, expiry, and lot size against
   * Angel One OpenAPIScripMaster.json before calling placeOrder().
   * Logs an explicit alert whenever the token is missing or expired.
   */
  public async validateSensexContractFromScripMaster(params: {
    tradingsymbol: string;
    symboltoken?: string;
    quantity: number;
    lots?: number;
    forceRefresh?: boolean;
    skipScripMasterDownload?: boolean;
    ctx?: AngelBrokerSessionContext;
  }): Promise<
    | {
        valid: true;
        exchange: 'BFO';
        tradingsymbol: string;
        symboltoken: string;
        lotSize: number;
        tickSize: number;
        freezeQty: number;
        expiryRaw: string;
        alignedQuantity: number;
        alignedLots: number;
      }
    | {
        valid: false;
        reasonTag: 'TOKEN_MISSING_OR_EXPIRED' | 'API_REJECTED_LOT_SIZE';
        message: string;
      }
  > {
    const cleanSym = String(params.tradingsymbol || '').trim().toUpperCase();
    const cleanToken = String(params.symboltoken || '').trim();
    if (params.skipScripMasterDownload) {
      if (this.bfoSensexContracts.length === 0) {
        this.ensureScripMasterLoaded(false).catch(() => {});
      }
    } else {
      await this.ensureScripMasterLoaded(Boolean(params.forceRefresh));
    }
    const nowMs = Date.now();
    let entry =
      this.bfoSensexContracts.find(
        (c) =>
          (cleanSym && c.symbol === cleanSym) ||
          (cleanToken && !cleanToken.startsWith('FALLBACK_') && c.token === cleanToken)
      ) || null;

    // Retry once with Scrip Master refresh if token looks missing or expired (respects 5–10 min backoff)
    if (!params.skipScripMasterDownload && (!entry || entry.expiryMs < nowMs)) {
      await this.ensureScripMasterLoaded(true);
      entry =
        this.bfoSensexContracts.find(
          (c) =>
            (cleanSym && c.symbol === cleanSym) ||
            (cleanToken && !cleanToken.startsWith('FALLBACK_') && c.token === cleanToken)
        ) || null;
    }

    // Authenticated Angel One searchScrip fallback for BFO SENSEX when bulk Scrip Master fails/is missing
    if ((!entry || entry.expiryMs < nowMs) && cleanSym) {
      const liveBfo = await this.searchScripLive('BFO', cleanSym, params.ctx);
      if (liveBfo && liveBfo.symboltoken && !liveBfo.symboltoken.startsWith('FALLBACK_')) {
        const liveLotSize = 20;
        const requestedLots =
          typeof params.lots === 'number' && Number.isFinite(params.lots) && params.lots >= 1
            ? Math.floor(params.lots)
            : Math.max(1, Math.round(Math.max(1, params.quantity) / liveLotSize));
        const alignedQuantity = requestedLots * liveLotSize;
        return {
          valid: true,
          exchange: 'BFO',
          tradingsymbol: liveBfo.tradingsymbol,
          symboltoken: liveBfo.symboltoken,
          lotSize: liveLotSize,
          tickSize: 0.05,
          freezeQty: 1000,
          expiryRaw: '',
          alignedQuantity,
          alignedLots: requestedLots,
        };
      }
    }

    if (!entry || entry.expiryMs < nowMs || !entry.token || entry.token.startsWith('FALLBACK_')) {
      const msg = `TOKEN_MISSING_OR_EXPIRED: Active BFO SENSEX Scrip Master token missing or expired for "${cleanSym || cleanToken}" (BFO cache count=${this.bfoSensexContracts.length}).`;
      console.error(`[SENSEX_BFO][TOKEN_MISSING_OR_EXPIRED] ${msg}`);
      return { valid: false, reasonTag: 'TOKEN_MISSING_OR_EXPIRED', message: msg };
    }

    const liveLotSize = Math.max(1, Number(entry.lotsize || 0));
    const requestedLots =
      typeof params.lots === 'number' && Number.isFinite(params.lots) && params.lots >= 1
        ? Math.floor(params.lots)
        : Math.max(1, Math.round(Math.max(1, params.quantity) / liveLotSize));
    let alignedQuantity = requestedLots * liveLotSize;
    if (entry.freezeQty > liveLotSize && alignedQuantity >= entry.freezeQty) {
      const maxLots = Math.max(1, Math.floor((entry.freezeQty - 1) / liveLotSize));
      alignedQuantity = maxLots * liveLotSize;
    }
    if (alignedQuantity <= 0 || alignedQuantity % liveLotSize !== 0) {
      const msg = `API_REJECTED_LOT_SIZE: Quantity ${params.quantity} is not a valid multiple of live BFO SENSEX lot size ${liveLotSize} for ${entry.symbol}.`;
      console.error(`[SENSEX_BFO][API_REJECTED_LOT_SIZE] ${msg}`);
      return { valid: false, reasonTag: 'API_REJECTED_LOT_SIZE', message: msg };
    }

    return {
      valid: true,
      exchange: 'BFO',
      tradingsymbol: entry.symbol,
      symboltoken: entry.token,
      lotSize: liveLotSize,
      tickSize: Math.max(0.05, entry.tickSize || 0.05),
      freezeQty: entry.freezeQty || 1000,
      expiryRaw: entry.expiryRaw,
      alignedQuantity,
      alignedLots: Math.floor(alignedQuantity / liveLotSize),
    };
  }

  /**
   * Batch-fetch FULL market quotes (LTP, OHLC, Volume, OI, NetChange, Best Bid/Ask depth)
   * directly from Angel One SmartAPI `market/v1/quote/` (respects 50-token per-call limit).
   */
  public async fetchFullMarketQuotes(
    exchange: 'BSE' | 'BFO' | 'NSE' | 'NFO' | 'MCX',
    symbolTokens: string[],
    ctx?: AngelBrokerSessionContext
  ): Promise<
    Map<
      string,
      {
        symboltoken: string;
        tradingsymbol: string;
        ltp: number;
        open: number;
        high: number;
        low: number;
        close: number;
        netChange: number;
        percentChange: number;
        tradeVolume: number;
        openInterest: number;
        bidPrice: number;
        askPrice: number;
        bidQty: number;
        askQty: number;
      }
    >
  > {
    const out = new Map<
      string,
      {
        symboltoken: string;
        tradingsymbol: string;
        ltp: number;
        open: number;
        high: number;
        low: number;
        close: number;
        netChange: number;
        percentChange: number;
        tradeVolume: number;
        openInterest: number;
        bidPrice: number;
        askPrice: number;
        bidQty: number;
        askQty: number;
      }
    >();
    const auth = this.resolveActiveSessionAuth(ctx);
    const uniqueTokens = Array.from(new Set(symbolTokens.map((t) => String(t || '').trim()).filter(Boolean)));
    if (!auth.verified || uniqueTokens.length === 0) return out;

    const BATCH_SIZE = 50;
    for (let i = 0; i < uniqueTokens.length; i += BATCH_SIZE) {
      const batch = uniqueTokens.slice(i, i + BATCH_SIZE);
      try {
        const { ok, json } = await this.smartApiFetchWithRecovery(
          SMARTAPI_MARKET_QUOTE_URL,
          {
            method: 'POST',
            timeoutMs: 12000,
            body: JSON.stringify({
              mode: 'FULL',
              exchangeTokens: {
                [exchange]: batch,
              },
            }),
          },
          ctx
        );
        const fetched = Array.isArray(json?.data?.fetched) ? json.data.fetched : [];
        if (ok && fetched.length > 0) {
          for (const row of fetched) {
            const token = String(row?.symbolToken || row?.symboltoken || '').trim();
            if (!token) continue;
            const buyDepth = Array.isArray(row?.depth?.buy) ? row.depth.buy : [];
            const sellDepth = Array.isArray(row?.depth?.sell) ? row.depth.sell : [];
            const bestBuy = buyDepth[0] || {};
            const bestSell = sellDepth[0] || {};
            const ltp = Number(row?.ltp || 0);
            const close = Number(row?.close || ltp || 0);
            const netChange = Number(row?.netChange ?? (close > 0 ? ltp - close : 0));
            const percentChange = Number(
              row?.percentChange ?? (close > 0 ? ((ltp - close) / close) * 100 : 0)
            );
            out.set(token, {
              symboltoken: token,
              tradingsymbol: String(row?.tradingSymbol || row?.tradingsymbol || ''),
              ltp: Number.isFinite(ltp) ? ltp : 0,
              open: Number(row?.open || ltp || 0),
              high: Number(row?.high || ltp || 0),
              low: Number(row?.low || ltp || 0),
              close: Number.isFinite(close) ? close : 0,
              netChange: Number.isFinite(netChange) ? netChange : 0,
              percentChange: Number.isFinite(percentChange) ? percentChange : 0,
              tradeVolume: Math.max(0, Number(row?.tradeVolume || row?.volume || 0)),
              openInterest: Math.max(0, Number(row?.opnInterest || row?.openInterest || 0)),
              bidPrice: Math.max(0, Number(bestBuy?.price || 0)),
              askPrice: Math.max(0, Number(bestSell?.price || 0)),
              bidQty: Math.max(0, Number(bestBuy?.quantity || 0)),
              askQty: Math.max(0, Number(bestSell?.quantity || 0)),
            });
          }
        }
      } catch {
        // Non-fatal: partial or fallback data handled gracefully by caller
      }
    }
    return out;
  }

  /**
   * Read Entry Execution Guards config (persisted via global_admin_settings / SQLite fallback).
   */
  public getEntryExecutionGuards(): EntryExecutionGuardsConfig {
    return readEntryExecutionGuardsFromSqlite();
  }

  /**
   * Fetch live FULL market depth quote (LTP, bestBid, bestAsk, spread) for a single option token.
   * Returns ok: false when quote fails or returns invalid/zero values (caller must fail-closed).
   */
  public async fetchEntryDepthQuote(
    exchange: 'BSE' | 'BFO' | 'NSE' | 'NFO' | 'MCX',
    symboltoken: string,
    ctx?: AngelBrokerSessionContext
  ): Promise<{
    ok: boolean;
    ltp: number;
    bestBid: number;
    bestAsk: number;
    spread: number;
    reason?: string;
  }> {
    const cleanToken = String(symboltoken || '').trim();
    if (!cleanToken) {
      return {
        ok: false,
        ltp: 0,
        bestBid: 0,
        bestAsk: 0,
        spread: 0,
        reason: 'Missing option symboltoken',
      };
    }
    try {
      const quoteMap = await this.fetchFullMarketQuotes(exchange, [cleanToken], ctx);
      const q = quoteMap.get(cleanToken);
      if (!q) {
        return {
          ok: false,
          ltp: 0,
          bestBid: 0,
          bestAsk: 0,
          spread: 0,
          reason: `No market depth returned for token=${cleanToken}`,
        };
      }
      const ltp = Number(q.ltp || 0);
      const bestBid = Number(q.bidPrice || 0);
      const bestAsk = Number(q.askPrice || 0);
      if (!Number.isFinite(ltp) || ltp <= 0) {
        return {
          ok: false,
          ltp: 0,
          bestBid: 0,
          bestAsk: 0,
          spread: 0,
          reason: `Invalid/zero LTP for token=${cleanToken}`,
        };
      }
      if (!Number.isFinite(bestBid) || bestBid <= 0 || !Number.isFinite(bestAsk) || bestAsk <= 0) {
        return {
          ok: false,
          ltp: Number(ltp.toFixed(2)),
          bestBid: Number.isFinite(bestBid) ? Math.max(0, bestBid) : 0,
          bestAsk: Number.isFinite(bestAsk) ? Math.max(0, bestAsk) : 0,
          spread: 0,
          reason: `Invalid/zero bid-ask depth (bid=${bestBid}, ask=${bestAsk})`,
        };
      }
      const spread = Number((bestAsk - bestBid).toFixed(2));
      return {
        ok: true,
        ltp: Number(ltp.toFixed(2)),
        bestBid: Number(bestBid.toFixed(2)),
        bestAsk: Number(bestAsk.toFixed(2)),
        spread,
      };
    } catch (err: any) {
      return {
        ok: false,
        ltp: 0,
        bestBid: 0,
        bestAsk: 0,
        spread: 0,
        reason: err?.message || 'Live quote request threw exception',
      };
    }
  }

  /**
   * Poll an open LIMIT BUY entry order for up to `timeoutSec` seconds.
   * Cancels immediately via Angel One SmartAPI cancelOrder if still unfilled at timeout.
   * Logs fill slippage against expected LTP.
   */
  public async pollAndAutoCancelLimitEntry(
    orderId: string,
    timeoutSec: number,
    variety: string = 'NORMAL',
    ctx?: AngelBrokerSessionContext,
    meta?: { symbol?: string; expectedLtp?: number; limitPrice?: number }
  ): Promise<{
    filled: boolean;
    status: AngelOrderBookStatus;
    averagePrice: number;
    filledShares: number;
    cancelledByTimeout: boolean;
    slippageInr: number | null;
    reason?: string;
  }> {
    const cleanId = String(orderId || '').trim();
    const safeTimeoutSec = Math.max(1, Math.min(60, Math.round(Number(timeoutSec) || 4)));
    const deadlineMs = Date.now() + safeTimeoutSec * 1000;
    const pollIntervalMs = 500;
    const sym = meta?.symbol || cleanId;
    const expectedLtp = Number(meta?.expectedLtp || 0);
    const limitPrice = Number(meta?.limitPrice || 0);

    let lastStatus: AngelOrderBookStatus = 'OPEN';
    let lastFilledShares = 0;
    let lastAvgPrice = 0;
    let lastText = '';

    while (Date.now() < deadlineMs) {
      const book = await this.fetchOrderBook(ctx, true);
      if (book.success) {
        const match = book.orders.find((o) => o.orderId === cleanId);
        if (match) {
          lastStatus = match.status;
          lastFilledShares = Number(match.filledShares || 0);
          lastAvgPrice = Number(match.averagePrice || 0);
          lastText = String(match.text || match.rawStatus || '');

          if (match.status === 'COMPLETE') {
            const avg = lastAvgPrice > 0 ? Number(lastAvgPrice.toFixed(2)) : 0;
            const slippage =
              expectedLtp > 0 && avg > 0 ? Number((avg - expectedLtp).toFixed(2)) : null;
            console.log(
              `[ENTRY_GUARD] LIMIT BUY FILLED | symbol=${sym} | orderId=${cleanId} | ltp=${expectedLtp.toFixed(2)} | limitPrice=${limitPrice.toFixed(2)} | avgPrice=${avg.toFixed(2)} | filledShares=${lastFilledShares} | slippage=${slippage !== null ? `₹${slippage >= 0 ? '+' : ''}${slippage.toFixed(2)}` : 'N/A'}`
            );
            return {
              filled: true,
              status: 'COMPLETE',
              averagePrice: avg,
              filledShares: lastFilledShares,
              cancelledByTimeout: false,
              slippageInr: slippage,
            };
          }

          if (match.status === 'REJECTED' || match.status === 'CANCELLED') {
            console.warn(
              `[ENTRY_GUARD] LIMIT BUY ${match.status} | symbol=${sym} | orderId=${cleanId} | reason=${lastText || match.status}`
            );
            return {
              filled: false,
              status: match.status,
              averagePrice: 0,
              filledShares: 0,
              cancelledByTimeout: false,
              slippageInr: null,
              reason: lastText || `Order ${match.status}`,
            };
          }
        }
      }

      const remainingMs = deadlineMs - Date.now();
      if (remainingMs <= 0) break;
      await new Promise((r) => setTimeout(r, Math.min(pollIntervalMs, remainingMs)));
    }

    // Timeout reached: cancel open/unfilled order immediately via Angel One SmartAPI
    const cancelRes = await this.cancelOrderLive(cleanId, variety || 'NORMAL', ctx).catch(
      (err: any) => ({
        success: false,
        orderId: cleanId,
        message: err?.message || 'cancelOrder exception',
      })
    );

    if (lastFilledShares > 0) {
      const avg = lastAvgPrice > 0 ? Number(lastAvgPrice.toFixed(2)) : 0;
      const slippage = expectedLtp > 0 && avg > 0 ? Number((avg - expectedLtp).toFixed(2)) : null;
      console.warn(
        `[ENTRY_GUARD] LIMIT BUY PARTIAL_TIMEOUT | symbol=${sym} | orderId=${cleanId} | filledShares=${lastFilledShares} | avgPrice=${avg.toFixed(2)} | slippage=${slippage !== null ? `₹${slippage >= 0 ? '+' : ''}${slippage.toFixed(2)}` : 'N/A'} | cancelRemaining=${cancelRes.success}`
      );
      return {
        filled: true,
        status: 'PARTIALLY FILLED',
        averagePrice: avg,
        filledShares: lastFilledShares,
        cancelledByTimeout: true,
        slippageInr: slippage,
        reason: `Remaining unfilled qty cancelled after ${safeTimeoutSec}s timeout`,
      };
    }

    const cancelMsg = `CANCELLED: Unfilled LIMIT entry timed out after ${safeTimeoutSec}s`;
    console.warn(
      `${cancelMsg} | symbol=${sym} | orderId=${cleanId} | lastStatus=${lastStatus} | cancelOk=${cancelRes.success} | detail=${cancelRes.message}`
    );
    return {
      filled: false,
      status: 'CANCELLED',
      averagePrice: 0,
      filledShares: 0,
      cancelledByTimeout: true,
      slippageInr: null,
      reason: cancelRes.success ? cancelMsg : `${cancelMsg} (cancel error: ${cancelRes.message})`,
    };
  }

  /**
   * Fetch 1-minute or 5-minute historical OHLCV candles from Angel One SmartAPI.
   */
  public async fetchHistoricalCandles(
    exchange: 'BSE' | 'BFO' | 'NSE' | 'NFO' | 'MCX',
    symboltoken: string,
    interval: 'ONE_MINUTE' | 'FIVE_MINUTE',
    fromdate: string,
    todate: string,
    ctx?: AngelBrokerSessionContext
  ): Promise<
    Array<{
      timestamp: string;
      open: number;
      high: number;
      low: number;
      close: number;
      volume: number;
    }>
  > {
    const auth = this.resolveActiveSessionAuth(ctx);
    if (!auth.verified || !symboltoken) return [];
    try {
      const { ok, json } = await this.smartApiFetchWithRecovery(
        SMARTAPI_HISTORICAL_CANDLE_URL,
        {
          method: 'POST',
          timeoutMs: 12000,
          body: JSON.stringify({
            exchange,
            symboltoken,
            interval,
            fromdate,
            todate,
          }),
        },
        ctx
      );
      const rows = Array.isArray(json?.data) ? json.data : [];
      if (!ok || rows.length === 0) return [];
      return rows
        .filter((r: any) => Array.isArray(r) && r.length >= 6)
        .map((r: any) => ({
          timestamp: String(r[0]),
          open: Number(r[1] || 0),
          high: Number(r[2] || 0),
          low: Number(r[3] || 0),
          close: Number(r[4] || 0),
          volume: Number(r[5] || 0),
        }))
        .filter((c: any) => Number.isFinite(c.close) && c.close > 0);
    } catch {
      return [];
    }
  }

  /**
   * Attempt to refresh an expired Angel One SmartAPI JWT token using `generateTokens`
   * (or automatic TOTP re-login if refresh token is unavailable and totpSecret is configured).
   */
  public async refreshAccessToken(ctx?: AngelBrokerSessionContext): Promise<boolean> {
    const auth = this.resolveActiveSessionAuth(ctx);
    if (!auth.apiKey) return false;

    const refreshToken = auth.isAdmin
      ? this.refreshToken
      : ctx?.subscriberEmail
      ? this.subscriberSessions.get(this.normalizeSubEmail(ctx.subscriberEmail))?.refreshToken || null
      : null;

    if (refreshToken) {
      try {
        await this.ensureOutboundIpDetected();
        const res = await this.httpRequestThroughOptionalProxy(SMARTAPI_REFRESH_TOKEN_URL, {
          method: 'POST',
          timeoutMs: 12000,
          headers: this.buildSmartApiHeaders(true, {
            apiKey: auth.apiKey,
            jwtToken: auth.jwtToken,
          }),
          body: JSON.stringify({ refreshToken }),
          subscriberEmail: ctx?.role === 'SUBSCRIBER' ? ctx.subscriberEmail : undefined,
          clientCode: ctx?.role === 'SUBSCRIBER' ? auth.clientCode : undefined,
        });
        let json: any = null;
        if (res.rawText && res.rawText.trim().startsWith('{')) {
          try {
            json = JSON.parse(res.rawText);
          } catch {
            json = null;
          }
        }
        const newJwt = String(json?.data?.jwtToken || '').trim();
        const newRefresh = String(json?.data?.refreshToken || '').trim();
        if (res.ok && json?.status === true && newJwt) {
          if (auth.isAdmin) {
            this.jwtToken = newJwt;
            if (newRefresh) this.refreshToken = newRefresh;
            this.isConnected = true;
            this.isRealSessionAuthenticated = true;
            this.lastAuthError = null;
          } else if (ctx?.subscriberEmail) {
            const sub = this.subscriberSessions.get(this.normalizeSubEmail(ctx.subscriberEmail));
            if (sub) {
              sub.jwtToken = newJwt;
              if (newRefresh) sub.refreshToken = newRefresh;
            }
          }
          return true;
        }
      } catch {
        // Fall through to TOTP re-login for Admin if configured
      }
    }

    if (auth.isAdmin && this.apiKey && this.clientCode && this.mpin && this.totpSecret) {
      const relogin = await this.connect({
        apiKey: this.apiKey,
        clientCode: this.clientCode,
        mpin: this.mpin,
        totpSecret: this.totpSecret,
      });
      return relogin.success;
    }
    return false;
  }

  /**
   * Place a REAL awaited intraday/F&O order via Angel One SmartAPI `placeOrder`.
   * Features:
   *  - Exact live NSE lot-size alignment from Angel One Scrip Master
   *  - Automatic JWT refresh + retry on expired session token (AG8001/AG8002/AB1010)
   *  - Automatic MARKET -> marketable tick-aligned LIMIT fallback when NSE/Angel One blocks MARKET on stock options
   *  - Automatic INTRADAY -> CARRYFORWARD fallback when MIS is blocked for a contract
   * Strictly rejects if no verified SmartAPI JWT session exists or if Angel One rejects the order.
   * Never fabricates a fake local `AO-ORD-...` ID.
   */
  public async placeOrderLive(
    order: AngelOrderPayload,
    ctx?: AngelBrokerSessionContext
  ): Promise<AngelOrderResult> {
    const symbolClean = String(order.symbol || '').trim().toUpperCase();
    const isSensexBfoOrder = order.exchange === 'BFO' || isBfoSensexSymbol(symbolClean);
    const effectiveRequestedExchange: 'AUTO' | 'NFO' | 'NSE' | 'BSE' | 'BFO' | 'MCX' =
      isSensexBfoOrder ? 'BFO' : order.exchange || this.routingContract.exchange || 'AUTO';
    const fallbackDisplayExchange = isSensexBfoOrder
      ? 'BFO'
      : order.exchange === 'AUTO' || !order.exchange
      ? 'NFO'
      : order.exchange;
    let ordertype: 'MARKET' | 'LIMIT' | 'STOPLOSS_LIMIT' | 'STOPLOSS_MARKET' =
      order.ordertype || this.routingContract.ordertype || (isSensexBfoOrder ? 'LIMIT' : 'MARKET');
    // Enforce valid Angel One variety <-> ordertype pairing (prevents AB1007 invalid variety rejections)
    let variety: 'NORMAL' | 'STOPLOSS' | 'AMO' | 'ROBO' =
      order.variety || this.routingContract.variety || 'NORMAL';
    if (ordertype === 'STOPLOSS_LIMIT' || ordertype === 'STOPLOSS_MARKET') {
      variety = 'STOPLOSS';
    } else if (variety === 'STOPLOSS' || variety === 'ROBO') {
      variety = 'NORMAL';
    }

    let producttype: 'INTRADAY' | 'DELIVERY' | 'CARRYFORWARD' =
      order.producttype || this.routingContract.producttype || 'INTRADAY';
    const duration = order.duration || this.routingContract.duration || 'DAY';
    let quantity = Math.max(1, Math.floor(order.quantity));
    const timestamp = new Date().toLocaleTimeString('en-IN', { hour12: false }) + ' IST';
    const isoNow = new Date().toISOString();

    // HARD MASTER TRADING MODE GUARD:
    // Whenever Master Trading Mode is PAPER, NEVER send any real order to Angel One SmartAPI.
    try {
      const db = getDb();
      const modeRow = db
        .prepare(`SELECT trading_mode FROM Global_Trading_Mode WHERE id = 'global' LIMIT 1`)
        .get() as { trading_mode?: string } | undefined;
      if (!modeRow || modeRow.trading_mode !== 'LIVE') {
        const paperBlockMsg =
          'PAPER_MODE_ACTIVE: Master Trading Mode is set to PAPER TRADING. Real orders to Angel One SmartAPI are strictly blocked.';
        const activeTelPaper = this.getMutableTelemetry(ctx);
        activeTelPaper.lastApiResponse = {
          received: false,
          httpStatus: null,
          status: false,
          message: paperBlockMsg,
          errorCode: 'PAPER_MODE_ACTIVE',
          orderId: null,
          timestamp: isoNow,
        };
        return {
          success: false,
          isRealBrokerOrder: false,
          orderId: '',
          symbol: symbolClean,
          tradingsymbol: symbolClean,
          symboltoken: '',
          side: order.side,
          quantity,
          variety,
          exchange: fallbackDisplayExchange,
          producttype,
          ordertype,
          duration,
          executionPrice: order.price || 0,
          timestamp,
          errorCode: 'PAPER_MODE_ACTIVE',
          reasonTag: 'API_REJECTED_OTHER',
          message: paperBlockMsg,
        };
      }
    } catch {
      const errMsg =
        'PAPER_MODE_ACTIVE: Unable to verify LIVE Master Trading Mode. Real Angel One order blocked fail-closed.';
      return {
        success: false,
        isRealBrokerOrder: false,
        orderId: '',
        symbol: symbolClean,
        tradingsymbol: symbolClean,
        symboltoken: '',
        side: order.side,
        quantity,
        variety,
        exchange: fallbackDisplayExchange,
        producttype,
        ordertype,
        duration,
        executionPrice: order.price || 0,
        timestamp,
        errorCode: 'PAPER_MODE_ACTIVE',
        reasonTag: 'API_REJECTED_OTHER',
        message: errMsg,
      };
    }

    let auth = this.resolveActiveSessionAuth(ctx);
    const activeTel = this.getMutableTelemetry(ctx);

    if (!auth.verified && ctx?.role === 'SUBSCRIBER' && ctx.subscriberEmail) {
      await this.ensureSubscriberSessionLive(ctx.subscriberEmail);
      auth = this.resolveActiveSessionAuth(ctx);
    }

    if (!auth.verified) {
      const errMsg = auth.errorMessage;
      activeTel.lastApiResponse = {
        received: false,
        httpStatus: null,
        status: false,
        message: errMsg,
        errorCode: 'BROKER_NOT_AUTHENTICATED',
        orderId: null,
        timestamp: isoNow,
      };
      return {
        success: false,
        isRealBrokerOrder: false,
        orderId: '',
        symbol: symbolClean,
        tradingsymbol: symbolClean,
        symboltoken: '',
        side: order.side,
        quantity,
        variety,
        exchange: fallbackDisplayExchange,
        producttype,
        ordertype,
        duration,
        executionPrice: order.price || 0,
        timestamp,
        errorCode: 'BROKER_NOT_AUTHENTICATED',
        reasonTag: 'API_REJECTED_AUTH',
        message: errMsg,
      };
    }

    // STRICT APPROVED OUTBOUND IP GATE (BUY / SELL / SQUARE-OFF / PROTECTIVE_SL):
    // Verify actual public outbound IP matches one of the 3 permanently locked approved IPs before placing ANY order.
    const orderActionLabel =
      order.orderPurpose === 'MANUAL_EXIT' ||
      order.orderPurpose === 'SL_EXIT' ||
      order.orderPurpose === 'TARGET_EXIT'
        ? 'SQUARE_OFF'
        : order.orderPurpose === 'PROTECTIVE_SL'
        ? 'PROTECTIVE_SL'
        : order.side;
    const ipGate = await this.verifyApprovedOutboundIpForOrder({
      actionLabel: orderActionLabel,
      endpoint: SMARTAPI_PLACE_ORDER_URL,
      symbol: symbolClean,
      actorEmail: ctx?.subscriberEmail || null,
    });
    if (!ipGate.allowed) {
      const ipBlockMsg =
        ipGate.message ||
        `STATIC_IP_MISMATCH: Outbound IP (${ipGate.activeIp || 'unverified'}) is not in permanently approved IPs (${ipGate.approvedIps.join(', ')}).`;
      activeTel.lastApiResponse = {
        received: false,
        httpStatus: null,
        status: false,
        message: ipBlockMsg,
        errorCode: 'STATIC_IP_MISMATCH',
        orderId: null,
        timestamp: isoNow,
      };
      return {
        success: false,
        isRealBrokerOrder: false,
        orderId: '',
        symbol: symbolClean,
        tradingsymbol: symbolClean,
        symboltoken: '',
        side: order.side,
        quantity,
        variety,
        exchange: fallbackDisplayExchange,
        producttype,
        ordertype,
        duration,
        executionPrice: order.price || 0,
        timestamp,
        errorCode: 'STATIC_IP_MISMATCH',
        reasonTag: 'API_REJECTED_IP',
        message: ipBlockMsg,
      };
    }

    // Dynamic Scrip Master verification for BSE F&O (BFO) Sensex options before calling placeOrder()
    if (isSensexBfoOrder) {
      const bfoValidation = await this.validateSensexContractFromScripMaster({
        tradingsymbol: symbolClean,
        symboltoken: order.symboltoken,
        quantity,
        lots: order.lots,
        ctx,
      });
      if (!bfoValidation.valid) {
        activeTel.lastApiResponse = {
          received: false,
          httpStatus: null,
          status: false,
          message: bfoValidation.message,
          errorCode: bfoValidation.reasonTag,
          orderId: null,
          timestamp: isoNow,
        };
        return {
          success: false,
          isRealBrokerOrder: false,
          orderId: '',
          symbol: symbolClean,
          tradingsymbol: symbolClean,
          symboltoken: order.symboltoken || '',
          side: order.side,
          quantity,
          variety,
          exchange: 'BFO',
          producttype,
          ordertype: 'LIMIT',
          duration,
          executionPrice: order.price || 0,
          timestamp,
          errorCode: bfoValidation.reasonTag,
          reasonTag: bfoValidation.reasonTag,
          message: bfoValidation.message,
        };
      }
      quantity = bfoValidation.alignedQuantity;
    }

    let contract = await this.resolveContractToken(
      symbolClean,
      effectiveRequestedExchange,
      order.symboltoken,
      ctx
    );
    if (!contract.resolved) {
      const shouldPreserveEntrySuccess =
        order.orderPurpose === 'PROTECTIVE_SL' && activeTel.lastApiResponse.status === true;
      if (!shouldPreserveEntrySuccess) {
        activeTel.lastApiResponse = {
          received: false,
          httpStatus: null,
          status: false,
          message: contract.error,
          errorCode: 'CONTRACT_TOKEN_UNRESOLVED',
          orderId: null,
          timestamp: isoNow,
        };
      }
      if (isSensexBfoOrder) {
        console.error(
          `[SENSEX_BFO][TOKEN_MISSING_OR_EXPIRED] Failed to resolve BFO contract token for ${symbolClean}: ${contract.error}`
        );
      }
      return {
        success: false,
        isRealBrokerOrder: false,
        orderId: '',
        symbol: symbolClean,
        tradingsymbol: contract.tradingsymbol,
        symboltoken: '',
        side: order.side,
        quantity,
        variety,
        exchange: isSensexBfoOrder ? 'BFO' : contract.exchange,
        producttype,
        ordertype,
        duration,
        executionPrice: order.price || 0,
        timestamp,
        errorCode: 'CONTRACT_TOKEN_UNRESOLVED',
        reasonTag: 'TOKEN_MISSING_OR_EXPIRED',
        message: contract.error,
      };
    }
    if (isSensexBfoOrder && contract.exchange !== 'BFO') {
      contract = { ...contract, exchange: 'BFO' };
    }

    const rawContractTick =
      contract.tickSize && contract.tickSize > 0
        ? contract.tickSize
        : this.nfoByTradingSymbol.get(contract.tradingsymbol)?.tickSize || 0.05;
    // NSE NFO/BFO options strictly require ₹0.05 minimum tick size
    const contractTickSize =
      contract.exchange === 'NFO' || contract.exchange === 'BFO' || contract.exchange === 'MCX'
        ? Math.max(0.05, rawContractTick)
        : Math.max(0.01, rawContractTick);
    const roundTick = (val: number) => {
      const t = contractTickSize >= 0.01 ? contractTickSize : 0.05;
      const rounded = Math.round(val / t) * t;
      return Number(Math.max(t, rounded).toFixed(2));
    };

    const alignQuantityToContract = (
      lotSizeVal: number,
      freezeQtyVal: number,
      currentQty: number
    ): number => {
      let nextQty = currentQty;
      if (contract.exchange === 'MCX') {
        // Angel One SmartAPI MCX placeOrder expects quantity in number of MCX lots (e.g. 1, 2, 3) when Scrip Master lotsize === 1
        const requestedLots =
          typeof order.lots === 'number' && Number.isFinite(order.lots) && order.lots >= 1
            ? Math.floor(order.lots)
            : 1;
        if (lotSizeVal > 1) {
          nextQty = lotSizeVal * requestedLots;
        } else {
          nextQty = requestedLots;
        }
        return Math.max(1, nextQty);
      }
      if ((contract.exchange === 'NFO' || contract.exchange === 'BFO') && lotSizeVal > 0) {
        if (typeof order.lots === 'number' && Number.isFinite(order.lots) && order.lots >= 1) {
          nextQty = lotSizeVal * Math.max(1, Math.floor(order.lots));
        } else if (nextQty % lotSizeVal !== 0) {
          const computedLots = Math.max(1, Math.round(nextQty / lotSizeVal));
          nextQty = computedLots * lotSizeVal;
        }
        // Respect NSE freeze quantity limit per order so exchange never rejects oversized single orders
        if (freezeQtyVal > lotSizeVal && nextQty >= freezeQtyVal) {
          const maxLots = Math.max(1, Math.floor((freezeQtyVal - 1) / lotSizeVal));
          nextQty = maxLots * lotSizeVal;
        }
      }
      return Math.max(1, nextQty);
    };

    // Align NFO/BFO/MCX quantity to exact live Angel One Scrip Master lot size & freeze qty
    const cachedNfo = this.nfoByTradingSymbol.get(contract.tradingsymbol);
    const resolvedLotSize = contract.lotsize || cachedNfo?.lotsize || 0;
    const resolvedFreezeQty = contract.freezeQty || cachedNfo?.freezeQty || 0;
    quantity = alignQuantityToContract(resolvedLotSize, resolvedFreezeQty, quantity);

    // Ensure valid exchange-product mapping (DELIVERY is NSE equity only; NFO/BFO/MCX use INTRADAY or CARRYFORWARD)
    if (
      (contract.exchange === 'NFO' || contract.exchange === 'BFO' || contract.exchange === 'MCX') &&
      producttype === 'DELIVERY'
    ) {
      producttype = 'CARRYFORWARD';
    }

    const computeMarketableLimitFromLtp = (liveLtp: number, side: 'BUY' | 'SELL', pctBuffer = 0.02): number => {
      // Safe NSE LPP-compliant marketable offset: minimum 2 ticks (₹0.10), capped at ₹8 so low-premium options never breach LPP circuit
      const minDelta = contractTickSize * 2;
      const delta = Math.max(minDelta, Math.min(liveLtp * pctBuffer, 8));
      return side === 'BUY'
        ? roundTick(liveLtp + delta)
        : roundTick(Math.max(contractTickSize, liveLtp - delta));
    };

    const triggerPriceStr =
      order.triggerprice && order.triggerprice > 0 ? roundTick(order.triggerprice).toFixed(2) : '0';
    let limitPrice = order.price && order.price > 0 ? roundTick(order.price) : 0;

    // Proactively enforce tick-aligned protective LIMIT orders for:
    //  1) ALL BSE F&O (BFO) Sensex options (BSE/SEBI/SmartAPI compliance: NEVER send raw MARKET orders on BFO)
    //  2) NSE Stock Options (OPTSTK)
    //  3) Any caller-requested LIMIT order (validates price > 0)
    const isStockOption =
      contract.exchange === 'NFO' &&
      (contract.instrumenttype === 'OPTSTK' || cachedNfo?.instrumenttype === 'OPTSTK');
    const isBfoExchange = contract.exchange === 'BFO';

    const isBuyEntryOrder =
      order.side === 'BUY' && (!order.orderPurpose || order.orderPurpose === 'ENTRY');
    let entryGuardAppliedLocal = Boolean(order.entryGuardApplied);
    // Pre-order Entry Execution Guards for BUY ENTRY orders only.
    // SELL / exit / PROTECTIVE_SL / SL_EXIT / TARGET_EXIT / SQUARE_OFF / MANUAL_EXIT stay untouched.
    if (isBuyEntryOrder && !entryGuardAppliedLocal) {
      const guards = this.getEntryExecutionGuards();
      const depthQuote = await this.fetchEntryDepthQuote(
        contract.exchange as 'BSE' | 'BFO' | 'NSE' | 'NFO' | 'MCX',
        contract.symboltoken,
        ctx
      );
      if (!depthQuote.ok || depthQuote.ltp <= 0) {
        const quoteErrMsg = 'SKIPPED: Failed to fetch live option quote';
        console.warn(
          `${quoteErrMsg} | symbol=${contract.tradingsymbol} | token=${contract.symboltoken} | reason=${depthQuote.reason || 'invalid quote'}`
        );
        return {
          success: false,
          isRealBrokerOrder: false,
          orderId: '',
          symbol: symbolClean,
          tradingsymbol: contract.tradingsymbol,
          symboltoken: contract.symboltoken,
          side: order.side,
          quantity,
          variety,
          exchange: contract.exchange,
          producttype,
          ordertype,
          duration,
          executionPrice: 0,
          timestamp,
          errorCode: 'ENTRY_GUARD_QUOTE_FAILED',
          reasonTag: 'API_REJECTED_OTHER',
          message: quoteErrMsg,
        };
      }
      if (guards.enableSpreadGuard) {
        const spread = Number((depthQuote.bestAsk - depthQuote.bestBid).toFixed(2));
        const maxAllowedSpread =
          contract.exchange === 'MCX' ? guards.maxSpreadMcx : guards.maxSpreadIndex;
        if (spread > maxAllowedSpread) {
          const spreadErrMsg = `SKIPPED: High bid-ask spread (spread=₹${spread.toFixed(2)}, max=₹${maxAllowedSpread.toFixed(2)}, bid=₹${depthQuote.bestBid.toFixed(2)}, ask=₹${depthQuote.bestAsk.toFixed(2)})`;
          console.warn(`${spreadErrMsg} | symbol=${contract.tradingsymbol} | token=${contract.symboltoken}`);
          return {
            success: false,
            isRealBrokerOrder: false,
            orderId: '',
            symbol: symbolClean,
            tradingsymbol: contract.tradingsymbol,
            symboltoken: contract.symboltoken,
            side: order.side,
            quantity,
            variety,
            exchange: contract.exchange,
            producttype,
            ordertype,
            duration,
            executionPrice: 0,
            timestamp,
            errorCode: 'ENTRY_GUARD_HIGH_SPREAD',
            reasonTag: 'API_REJECTED_OTHER',
            message: spreadErrMsg,
          };
        }
      }
      if (guards.useLimitEntry) {
        ordertype = 'LIMIT';
        limitPrice = roundToTick(depthQuote.ltp + guards.limitEntryBuffer, contractTickSize || 0.05);
        entryGuardAppliedLocal = true;
        console.log(
          `[ENTRY_GUARD] Placing LIMIT BUY | token=${contract.symboltoken} | ltp=${depthQuote.ltp.toFixed(2)} | bid=${depthQuote.bestBid.toFixed(2)} | ask=${depthQuote.bestAsk.toFixed(2)} | spread=${depthQuote.spread.toFixed(2)} | limitPrice=${limitPrice.toFixed(2)}`
        );
      }
    }

    if (
      !entryGuardAppliedLocal &&
      order.orderPurpose !== 'PROTECTIVE_SL' &&
      (isBfoExchange || (isStockOption && ordertype === 'MARKET') || ordertype === 'LIMIT')
    ) {
      const liveLtp = await this.fetchLiveLtp(
        contract.exchange,
        contract.tradingsymbol,
        contract.symboltoken,
        ctx
      );
      if (isBfoExchange) {
        // Strict BFO Sensex compliance: ALWAYS replace MARKET with tick-aligned protective LIMIT (tick 0.05)
        const anchorLtp = liveLtp && liveLtp > 0 ? liveLtp : limitPrice > 0 ? limitPrice : 0;
        if (anchorLtp <= 0) {
          const noLtpMsg = `BFO_MARKET_ORDER_BLOCKED: Live LTP unavailable for ${contract.tradingsymbol} (BFO). Refusing unsafe MARKET order.`;
          console.error(`[SENSEX_BFO][API_REJECTED_ORDER_TYPE] ${noLtpMsg}`);
          return {
            success: false,
            isRealBrokerOrder: false,
            orderId: '',
            symbol: symbolClean,
            tradingsymbol: contract.tradingsymbol,
            symboltoken: contract.symboltoken,
            side: order.side,
            quantity,
            variety,
            exchange: 'BFO',
            producttype,
            ordertype: 'LIMIT',
            duration,
            executionPrice: 0,
            timestamp,
            errorCode: 'BFO_MARKET_ORDER_BLOCKED',
            reasonTag: 'API_REJECTED_ORDER_TYPE',
            message: noLtpMsg,
          };
        }
        ordertype = 'LIMIT';
        if (liveLtp && liveLtp > 0) {
          const protective = computeSensexProtectiveLimitPrice(
            liveLtp,
            order.side,
            order.limitBufferPoints,
            0.05
          );
          // Re-anchor if caller sent MARKET, or if caller price is 0 or drifted >10% from live LTP
          const driftPct = limitPrice > 0 ? Math.abs(limitPrice - liveLtp) / liveLtp : 1;
          if (order.ordertype !== 'LIMIT' || limitPrice <= 0 || driftPct > 0.1) {
            limitPrice = protective.limitPrice;
          } else {
            limitPrice = roundToBfoTick(limitPrice, 0.05);
          }
        } else {
          // Caller provided a valid reference price while LTP API lagged — ensure protective tick alignment
          const protective = computeSensexProtectiveLimitPrice(
            anchorLtp,
            order.side,
            order.limitBufferPoints,
            0.05
          );
          limitPrice =
            order.ordertype === 'LIMIT' && limitPrice > 0
              ? roundToBfoTick(limitPrice, 0.05)
              : protective.limitPrice;
        }
      } else if (liveLtp && liveLtp > 0) {
        if (isStockOption && ordertype === 'MARKET') {
          ordertype = 'LIMIT';
          limitPrice = computeMarketableLimitFromLtp(liveLtp, order.side, 0.02);
        } else if (ordertype === 'LIMIT') {
          // If caller passed a stale/synthetic price far from real LTP (or 0), re-anchor to marketable live LTP
          const driftPct = limitPrice > 0 ? Math.abs(limitPrice - liveLtp) / liveLtp : 1;
          if (limitPrice <= 0 || driftPct > 0.15) {
            limitPrice = computeMarketableLimitFromLtp(liveLtp, order.side, 0.02);
          }
        }
      } else if (ordertype === 'LIMIT' && limitPrice <= 0) {
        // Never dispatch an illegal LIMIT order with price "0" (non-BFO only)
        ordertype = 'MARKET';
      }
    }

    const buildOrderPayload = (): Record<string, string> => {
      const priceStr =
        ordertype === 'MARKET' || ordertype === 'STOPLOSS_MARKET'
          ? '0'
          : limitPrice > 0
          ? roundTick(limitPrice).toFixed(2)
          : '0';
      const payload: Record<string, string> = {
        variety,
        tradingsymbol: contract.tradingsymbol,
        symboltoken: contract.symboltoken,
        transactiontype: order.side,
        exchange: contract.exchange,
        ordertype,
        producttype,
        duration,
        price: priceStr,
        squareoff: '0',
        stoploss: '0',
        quantity: String(quantity),
        disclosedquantity: '0',
      };
      if (ordertype === 'STOPLOSS_MARKET' || ordertype === 'STOPLOSS_LIMIT') {
        payload.triggerprice = triggerPriceStr;
      }
      return payload;
    };

    const dispatchOnce = async (payload: Record<string, string>) => {
      if (auth.isAdmin) {
        await this.ensureOutboundIpDetected();
      }
      const response = await this.httpRequestThroughOptionalProxy(SMARTAPI_PLACE_ORDER_URL, {
        method: 'POST',
        timeoutMs: 9000,
        headers: this.buildSmartApiHeaders(true, {
          apiKey: auth.apiKey,
          jwtToken: auth.jwtToken,
        }),
        body: JSON.stringify(payload),
        subscriberEmail: ctx?.role === 'SUBSCRIBER' ? ctx.subscriberEmail : undefined,
        clientCode: ctx?.role === 'SUBSCRIBER' ? auth.clientCode : undefined,
      });
      const rawText = response.rawText;
      let json: any = null;
      if (rawText && rawText.trim().startsWith('{')) {
        try {
          json = JSON.parse(rawText);
        } catch {
          json = null;
        }
      }
      const realOrderId = String(
        json?.data?.orderid ||
          json?.data?.orderId ||
          (typeof json?.data === 'string' ? json.data : '') ||
          ''
      ).trim();
      const uniqueOrderId =
        String(json?.data?.uniqueorderid || json?.data?.uniqueOrderId || '').trim() || undefined;
      const succeeded = Boolean(response.ok && json?.status === true && realOrderId);
      const errCode = String(json?.errorcode || (response.ok ? '' : `HTTP_${response.status}`)).toUpperCase();
      const rawErrMsg = String(
        json?.message ||
          (succeeded
            ? 'SUCCESS'
            : rawText && rawText.length < 220
            ? rawText.trim()
            : `HTTP ${response.status} order error`)
      );
      const isIpRejected = !succeeded && this.isUnregisteredIpError(rawErrMsg);
      const errMsg =
        isIpRejected && auth.isAdmin ? this.formatUnregisteredIpMessage(rawErrMsg) : rawErrMsg;
      if (isIpRejected && json && typeof json === 'object') {
        json = { ...json, message: errMsg };
      }
      const proxyIpUsed = response.outboundIpUsed ?? (auth.isAdmin ? this.detectedPublicIp : null);
      return {
        response,
        json,
        realOrderId,
        uniqueOrderId,
        succeeded,
        errCode,
        errMsg,
        isIpRejected,
        proxyIpUsed,
      };
    };

    activeTel.lastApiRequest = {
      sent: true,
      endpoint: SMARTAPI_PLACE_ORDER_URL,
      method: 'POST',
      tradingsymbol: contract.tradingsymbol,
      symboltoken: contract.symboltoken,
      exchange: contract.exchange,
      side: order.side,
      quantity,
      ordertype,
      purpose: order.orderPurpose || 'ENTRY',
      timestamp: isoNow,
    };

    // STRICT ORDER IDEMPOTENCY & DUPLICATE PROTECTION:
    // Never submit duplicate orders during network drops, IP changes, or SmartAPI reconnections.
    const actorEmailForIdem = ctx?.subscriberEmail || 'admin';
    const orderPurposeForIdem = order.orderPurpose || 'ENTRY';
    const idempotencyKey = this.buildOrderIdempotencyKey({
      explicitKey: order.idempotencyKey,
      actorEmail: actorEmailForIdem,
      tradingsymbol: contract.tradingsymbol,
      side: order.side,
      quantity,
      orderPurpose: orderPurposeForIdem,
    });
    const idemCheck = this.checkOrderIdempotency(idempotencyKey);
    if (idemCheck.isDuplicate) {
      this.duplicateOrdersPreventedCount += 1;
      const dupMsg = idemCheck.brokerOrderId
        ? `Duplicate order prevented (idempotency ${idempotencyKey}): existing Angel One order [${idemCheck.brokerOrderId}] already ${idemCheck.status}.`
        : `Duplicate order prevented (idempotency ${idempotencyKey}): identical ${order.side} ${quantity} ${contract.tradingsymbol} request is already ${idemCheck.status}.`;
      this.recordIpVerificationAudit({
        eventType: 'DUPLICATE_ORDER_PREVENTED',
        endpoint: SMARTAPI_PLACE_ORDER_URL,
        activeIp: this.detectedPublicIp,
        matched: true,
        actionTaken: 'BLOCKED',
        detail: dupMsg,
        actorEmail: actorEmailForIdem,
      });
      return {
        success: Boolean(idemCheck.brokerOrderId && idemCheck.status === 'CONFIRMED'),
        isRealBrokerOrder: Boolean(idemCheck.brokerOrderId && idemCheck.status === 'CONFIRMED'),
        orderId: idemCheck.brokerOrderId || '',
        symbol: symbolClean,
        tradingsymbol: contract.tradingsymbol,
        symboltoken: contract.symboltoken,
        side: order.side,
        quantity,
        variety,
        exchange: contract.exchange,
        producttype,
        ordertype,
        duration,
        executionPrice: limitPrice || order.price || 0,
        timestamp,
        errorCode: idemCheck.brokerOrderId ? undefined : 'DUPLICATE_ORDER_PREVENTED',
        message: dupMsg,
      };
    }

    this.inFlightOrderIdempotencyKeys.add(idempotencyKey);
    this.upsertOrderIdempotency({
      idempotencyKey,
      actorEmail: actorEmailForIdem,
      tradingsymbol: contract.tradingsymbol,
      side: order.side,
      quantity,
      orderPurpose: orderPurposeForIdem,
      status: 'IN_FLIGHT',
    });

    let lastDispatchedPayload: Record<string, string> = buildOrderPayload();
    try {
      lastDispatchedPayload = buildOrderPayload();
      let attempt = await dispatchOnce(lastDispatchedPayload);

      // Auto-Recovery 1: Expired / Invalid JWT token (AG8001 / AG8002 / AB1010 / HTTP 401)
      if (
        !attempt.succeeded &&
        !attempt.isIpRejected &&
        (attempt.response.status === 401 ||
          attempt.errCode === 'AG8001' ||
          attempt.errCode === 'AG8002' ||
          attempt.errCode === 'AB1010' ||
          /invalid token|token expired|session expired/i.test(attempt.errMsg))
      ) {
        const refreshed = await this.refreshAccessToken(ctx);
        if (refreshed) {
          auth = this.resolveActiveSessionAuth(ctx);
          lastDispatchedPayload = buildOrderPayload();
          attempt = await dispatchOnce(lastDispatchedPayload);
        }
      }

      // Auto-Recovery 2: Rate-limit throttling (HTTP 403 / 429 / AB1004 / exceeding access rate)
      if (
        !attempt.succeeded &&
        !attempt.isIpRejected &&
        (attempt.response.status === 403 ||
          attempt.response.status === 429 ||
          attempt.errCode === 'AB1004' ||
          /exceeding access rate|rate limit|too many requests|access denied/i.test(attempt.errMsg))
      ) {
        await new Promise((r) => setTimeout(r, 1100));
        lastDispatchedPayload = buildOrderPayload();
        attempt = await dispatchOnce(lastDispatchedPayload);
      }

      // Auto-Recovery 3: Lot-size / quantity mismatch (AB4014) -> refresh Scrip Master & re-align quantity
      if (
        !attempt.succeeded &&
        !attempt.isIpRejected &&
        (contract.exchange === 'NFO' || contract.exchange === 'BFO') &&
        (attempt.errCode === 'AB4014' || /lot size|multiple of|invalid quantity|freeze/i.test(attempt.errMsg))
      ) {
        await this.ensureScripMasterLoaded(true);
        const refreshedMeta = this.nfoByTradingSymbol.get(contract.tradingsymbol);
        if (refreshedMeta && refreshedMeta.lotsize > 0) {
          quantity = alignQuantityToContract(refreshedMeta.lotsize, refreshedMeta.freezeQty, quantity);
          activeTel.lastApiRequest.quantity = quantity;
          lastDispatchedPayload = buildOrderPayload();
          attempt = await dispatchOnce(lastDispatchedPayload);
        }
      }

      // Auto-Recovery 4: Contract blocks INTRADAY / MIS (or past MIS cutoff) -> switch to CARRYFORWARD on NFO/BFO/MCX
      if (
        !attempt.succeeded &&
        !attempt.isIpRejected &&
        producttype === 'INTRADAY' &&
        (contract.exchange === 'NFO' || contract.exchange === 'BFO' || contract.exchange === 'MCX') &&
        /intraday|mis|nrml|carryforward|blocked|not allowed|cutoff|squareoff|product/i.test(attempt.errMsg)
      ) {
        producttype = 'CARRYFORWARD';
        lastDispatchedPayload = buildOrderPayload();
        attempt = await dispatchOnce(lastDispatchedPayload);
      }

      // Auto-Recovery 5: Angel One / NSE / BFO / MCX blocks MARKET orders, tick-size, or LPP / Price Range (AB1007 / AB4018 / AB4036)
      if (
        !attempt.succeeded &&
        !attempt.isIpRejected &&
        order.orderPurpose !== 'PROTECTIVE_SL' &&
        (ordertype === 'MARKET' ||
          /market|limit|illiquid|protection|lpp|circuit|range|price|tick|not allowed|stock option|something went wrong/i.test(
            attempt.errMsg
          ) ||
          attempt.errCode === 'AB1007' ||
          attempt.errCode === 'AB4018' ||
          attempt.errCode === 'AB4036')
      ) {
        const liveLtp =
          (await this.fetchLiveLtp(contract.exchange, contract.tradingsymbol, contract.symboltoken, ctx)) ||
          (order.price && order.price > 0 ? order.price : 0);
        if (liveLtp > 0) {
          const tighterBuffer = ordertype === 'LIMIT' ? 0.01 : 0.02;
          ordertype = 'LIMIT';
          limitPrice =
            contract.exchange === 'BFO'
              ? computeSensexProtectiveLimitPrice(liveLtp, order.side, order.limitBufferPoints, 0.05).limitPrice
              : computeMarketableLimitFromLtp(liveLtp, order.side, tighterBuffer);
          activeTel.lastApiRequest.ordertype = 'LIMIT';
          lastDispatchedPayload = buildOrderPayload();
          attempt = await dispatchOnce(lastDispatchedPayload);
        }
      }

      // Auto-Recovery 6: If MARKET->LIMIT succeeded in getting past price block but MIS is still rejected, chain to CARRYFORWARD + LIMIT
      if (
        !attempt.succeeded &&
        !attempt.isIpRejected &&
        producttype === 'INTRADAY' &&
        (contract.exchange === 'NFO' || contract.exchange === 'BFO' || contract.exchange === 'MCX') &&
        (/intraday|mis|nrml|carryforward|blocked|not allowed|cutoff|squareoff|product/i.test(attempt.errMsg) ||
          attempt.errCode === 'AB1007')
      ) {
        producttype = 'CARRYFORWARD';
        lastDispatchedPayload = buildOrderPayload();
        attempt = await dispatchOnce(lastDispatchedPayload);
      }

      const { response, json, realOrderId, uniqueOrderId, succeeded } = attempt;
      const resolvedErrCode = succeeded
        ? undefined
        : attempt.isIpRejected
        ? 'IP_NOT_REGISTERED'
        : String(json?.errorcode || attempt.errCode || `HTTP_${response.status}`);
      const resolvedErrMsg = attempt.errMsg || json?.message || `HTTP ${response.status}`;
      const resolvedReasonTag = succeeded
        ? undefined
        : classifySmartApiRejectionTag(resolvedErrCode, resolvedErrMsg);

      const shouldPreserveEntrySuccess =
        !succeeded &&
        order.orderPurpose === 'PROTECTIVE_SL' &&
        activeTel.lastApiResponse.status === true;
      if (!shouldPreserveEntrySuccess) {
        activeTel.lastApiResponse = {
          received: true,
          httpStatus: response.status,
          status: succeeded,
          message: json?.message || (succeeded ? 'SUCCESS' : attempt.errMsg),
          errorCode: json?.errorcode ? String(json.errorcode) : succeeded ? null : attempt.errCode || null,
          orderId: realOrderId || null,
          timestamp: new Date().toISOString(),
        };
      }

      if (succeeded) {
        activeTel.lastOrderId = realOrderId;
        if (auth.isAdmin) {
          this.lastSuccessfulApiConnectionAt = Date.now();
          this.markOutboundIpAcceptedByBroker();
        }
        this.upsertOrderIdempotency({
          idempotencyKey,
          actorEmail: actorEmailForIdem,
          tradingsymbol: contract.tradingsymbol,
          side: order.side,
          quantity,
          orderPurpose: orderPurposeForIdem,
          status: 'CONFIRMED',
          brokerOrderId: realOrderId,
        });
        // Invalidate Order Book cache immediately so subsequent verification reads fresh broker state
        this.orderBookCache.clear();
      } else {
        this.upsertOrderIdempotency({
          idempotencyKey,
          actorEmail: actorEmailForIdem,
          tradingsymbol: contract.tradingsymbol,
          side: order.side,
          quantity,
          orderPurpose: orderPurposeForIdem,
          status: 'REJECTED',
        });
        this.recordApiErrorLog({
          operation: `PLACE_ORDER_${order.side}`,
          endpoint: SMARTAPI_PLACE_ORDER_URL,
          activeIp: this.detectedPublicIp,
          errorCode: resolvedErrCode || `HTTP_${response.status}`,
          message: `${contract.tradingsymbol}: ${resolvedErrMsg}`,
          recoveryAction: attempt.isIpRejected
            ? 'HALTED_ORDERS_AWAITING_ADMIN_IP_APPROVAL'
            : 'BROKER_REJECTED_ORDER',
        });
        if (contract.exchange === 'BFO') {
          console.error(
            `[SENSEX_BFO][${resolvedReasonTag || 'API_REJECTED_OTHER'}] SmartAPI placeOrder failed:`,
            JSON.stringify({
              errorcode: resolvedErrCode,
              message: resolvedErrMsg,
              httpStatus: response.status,
              requestPayload: lastDispatchedPayload,
              rawResponse: json,
            })
          );
        }
      }

      if (auth.isAdmin && succeeded) {
        // Track intraday net position in local cache
        const signedDelta = order.side === 'BUY' ? quantity : -quantity;
        const existingPos = this.intradayNetPositions.get(contract.tradingsymbol);
        const nextNetQty = (existingPos?.netqty || 0) + signedDelta;
        if (nextNetQty === 0) {
          this.intradayNetPositions.delete(contract.tradingsymbol);
        } else {
          this.intradayNetPositions.set(contract.tradingsymbol, {
            symbol: symbolClean.split(' ')[0],
            tradingsymbol: contract.tradingsymbol,
            exchange: contract.exchange,
            producttype,
            netqty: nextNetQty,
            averagePrice: limitPrice || order.price || existingPos?.averagePrice || 0,
            ltp: limitPrice || order.price || existingPos?.ltp || 0,
            pnl: existingPos?.pnl || 0,
          });
        }
      }

      const result: AngelOrderResult = {
        success: succeeded,
        isRealBrokerOrder: succeeded,
        orderId: realOrderId,
        uniqueOrderId,
        symbol: symbolClean,
        tradingsymbol: contract.tradingsymbol,
        symboltoken: contract.symboltoken,
        side: order.side,
        quantity,
        variety,
        exchange: contract.exchange,
        producttype,
        ordertype,
        duration,
        executionPrice: limitPrice || order.price || 0,
        timestamp,
        httpStatus: response.status,
        errorCode: resolvedErrCode,
        reasonTag: resolvedReasonTag,
        proxyIpUsed: attempt.proxyIpUsed || null,
        clientCode: auth.clientCode || null,
        message: succeeded
          ? `Angel One SmartAPI Order Confirmed [${realOrderId}]: ${order.side} ${quantity} ${contract.tradingsymbol} (${contract.exchange}/${producttype}/${ordertype} @ ₹${(limitPrice || order.price || 0).toFixed(2)})`
          : `Angel One SmartAPI Order Rejected [${resolvedReasonTag || 'API_REJECTED_OTHER'}]: ${resolvedErrMsg} ${json?.errorcode ? `[${json.errorcode}]` : ''}`.trim(),
        requestPayload: lastDispatchedPayload,
        rawResponse: json,
      };

      if (auth.isAdmin) {
        this.placedOrdersHistory.unshift(result);
        if (this.placedOrdersHistory.length > 50) {
          this.placedOrdersHistory = this.placedOrdersHistory.slice(0, 50);
        }
      }

      return result;
    } catch (err: any) {
      const errMsg = err?.message || 'Network failure while sending placeOrder to Angel One SmartAPI.';

      // Fail-closed immediately on subscriber static proxy errors — NEVER fall back to shared server IP
      if (err?.isSubscriberProxyError) {
        this.recordApiErrorLog({
          operation: `PLACE_ORDER_${order.side}`,
          endpoint: SMARTAPI_PLACE_ORDER_URL,
          activeIp: null,
          errorCode: err.errorCode || 'SUBSCRIBER_PROXY_BLOCKED',
          message: `[${auth.clientCode || 'SUBSCRIBER'}] ${contract.tradingsymbol}: ${errMsg}`,
          recoveryAction: 'BLOCKED_FAIL_CLOSED_NO_SHARED_IP_FALLBACK',
        });
        return {
          success: false,
          isRealBrokerOrder: false,
          orderId: '',
          symbol: symbolClean,
          tradingsymbol: contract.tradingsymbol,
          symboltoken: contract.symboltoken,
          side: order.side,
          quantity,
          variety,
          exchange: contract.exchange,
          producttype,
          ordertype,
          duration,
          executionPrice: limitPrice || order.price || 0,
          timestamp,
          httpStatus: err.statusCode || 502,
          errorCode: err.errorCode || 'SUBSCRIBER_PROXY_BLOCKED',
          reasonTag: 'API_REJECTED_OTHER',
          proxyIpUsed: null,
          clientCode: auth.clientCode || null,
          message: errMsg,
        };
      }

      this.recordApiErrorLog({
        operation: `PLACE_ORDER_${order.side}`,
        endpoint: SMARTAPI_PLACE_ORDER_URL,
        activeIp: auth.isAdmin ? this.detectedPublicIp : null,
        errorCode: 'SMARTAPI_NETWORK_ERROR',
        message: `${contract.tradingsymbol}: ${errMsg}`,
        recoveryAction: 'AUTO_RECOVER_AND_VERIFY_ORDERBOOK_NO_DUPLICATE',
      });

      // Trigger 5-step auto-recovery ONLY for Admin (never disturb Admin static IP state on subscriber errors)
      if (auth.isAdmin) {
        await this.recoverSmartApiConnectivity('PLACE_ORDER_NETWORK_FAILURE').catch(() => null);
      }

      // Verify existing Angel One Order Book before deciding status — NEVER blindly submit a duplicate order!
      const existingBrokerOrder = await this.findMatchingRecentBrokerOrder(
        contract.tradingsymbol,
        order.side,
        quantity,
        ctx
      );
      if (existingBrokerOrder) {
        this.upsertOrderIdempotency({
          idempotencyKey,
          actorEmail: actorEmailForIdem,
          tradingsymbol: contract.tradingsymbol,
          side: order.side,
          quantity,
          orderPurpose: orderPurposeForIdem,
          status: 'CONFIRMED',
          brokerOrderId: existingBrokerOrder.orderId,
        });
        activeTel.lastOrderId = existingBrokerOrder.orderId;
        return {
          success: true,
          isRealBrokerOrder: true,
          orderId: existingBrokerOrder.orderId,
          symbol: symbolClean,
          tradingsymbol: contract.tradingsymbol,
          symboltoken: contract.symboltoken,
          side: order.side,
          quantity,
          variety,
          exchange: contract.exchange,
          producttype,
          ordertype,
          duration,
          executionPrice: limitPrice || order.price || 0,
          timestamp,
          message: `Recovered existing Angel One Order [${existingBrokerOrder.orderId}] (${existingBrokerOrder.status}) after network drop — duplicate order prevented.`,
        };
      }

      this.upsertOrderIdempotency({
        idempotencyKey,
        actorEmail: actorEmailForIdem,
        tradingsymbol: contract.tradingsymbol,
        side: order.side,
        quantity,
        orderPurpose: orderPurposeForIdem,
        status: 'UNKNOWN_NETWORK',
      });
      activeTel.lastApiResponse = {
        received: false,
        httpStatus: null,
        status: false,
        message: errMsg,
        errorCode: 'SMARTAPI_NETWORK_ERROR',
        orderId: null,
        timestamp: new Date().toISOString(),
      };
      return {
        success: false,
        isRealBrokerOrder: false,
        orderId: '',
        symbol: symbolClean,
        tradingsymbol: contract.tradingsymbol,
        symboltoken: contract.symboltoken,
        side: order.side,
        quantity,
        variety,
        exchange: contract.exchange,
        producttype,
        ordertype,
        duration,
        executionPrice: limitPrice || order.price || 0,
        timestamp,
        errorCode: 'SMARTAPI_NETWORK_ERROR',
        message: errMsg,
      };
    } finally {
      this.inFlightOrderIdempotencyKeys.delete(idempotencyKey);
    }
  }

  /**
   * Cancel an OPEN / TRIGGER PENDING order on Angel One SmartAPI.
   */
  public async cancelOrderLive(
    orderId: string,
    variety: string = 'NORMAL',
    ctx?: AngelBrokerSessionContext
  ): Promise<{ success: boolean; orderId: string; message: string; errorCode?: string }> {
    const cleanId = String(orderId || '').trim();
    if (!cleanId) {
      return { success: false, orderId: '', message: 'Valid Angel One Order ID is required.' };
    }
    const auth = this.resolveActiveSessionAuth(ctx);
    if (!auth.verified) {
      return {
        success: false,
        orderId: cleanId,
        message: auth.errorMessage,
        errorCode: 'BROKER_NOT_AUTHENTICATED',
      };
    }

    // STRICT APPROVED OUTBOUND IP GATE (CANCEL ORDER)
    const cancelIpGate = await this.verifyApprovedOutboundIpForOrder({
      actionLabel: 'CANCEL',
      endpoint: SMARTAPI_CANCEL_ORDER_URL,
      symbol: cleanId,
      actorEmail: ctx?.subscriberEmail || null,
    });
    if (!cancelIpGate.allowed) {
      return {
        success: false,
        orderId: cleanId,
        errorCode: 'STATIC_IP_MISMATCH',
        message:
          cancelIpGate.message ||
          `Cancel blocked: Outbound IP does not match approved IPs (${cancelIpGate.approvedIps.join(', ')}).`,
      };
    }

    try {
      const { ok, status, json } = await this.smartApiFetchWithRecovery(
        SMARTAPI_CANCEL_ORDER_URL,
        {
          method: 'POST',
          timeoutMs: 7000,
          body: JSON.stringify({
            variety: String(variety || 'NORMAL').toUpperCase(),
            orderid: cleanId,
          }),
        },
        ctx
      );

      if (ok && json?.status === true) {
        this.orderBookCache.clear();
        return {
          success: true,
          orderId: cleanId,
          message: `Order ${cleanId} cancellation accepted by Angel One SmartAPI.`,
        };
      }
      return {
        success: false,
        orderId: cleanId,
        errorCode: json?.errorcode ? String(json.errorcode) : `HTTP_${status}`,
        message: json?.message || `Cancel order failed (HTTP ${status}).`,
      };
    } catch (err: any) {
      return {
        success: false,
        orderId: cleanId,
        errorCode: 'SMARTAPI_NETWORK_ERROR',
        message: err?.message || 'Network error while cancelling order on Angel One.',
      };
    }
  }

  /**
   * Fetch live Angel One Order Book (read-only GET).
   * Supports isolated per-subscriber sessions via `ctx`, short read caching, and automatic rate-limit/JWT recovery.
   */
  public async getOrderFillAvgPriceWithRetry(
    orderId: string,
    options?: {
      exchange?: 'NSE' | 'NFO' | 'BFO' | 'MCX';
      tradingsymbol?: string;
      symboltoken?: string | null;
      fallbackPrice?: number;
      maxRetries?: number;
    },
    ctx?: AngelBrokerSessionContext
  ): Promise<{
    avgPrice: number;
    filledQuantity: number;
    status: AngelOrderBookStatus;
    source: 'ORDER_BOOK_AVG_PRICE' | 'LIVE_LTP_FALLBACK' | 'ENTRY_FALLBACK';
  }> {
    const cleanId = String(orderId || '').trim();
    const maxRetries = Math.max(0, Math.min(2, options?.maxRetries ?? 2));
    const retryDelaysMs = [700, 1000];
    let lastStatus: AngelOrderBookStatus = 'NOT_CHECKED';
    let lastFilledQty = 0;

    if (cleanId) {
      for (let attempt = 0; attempt <= maxRetries; attempt++) {
        if (attempt > 0) {
          await new Promise((r) => setTimeout(r, retryDelaysMs[attempt - 1] ?? 1000));
        }
        const ob = await this.verifyOrderInOrderBook(cleanId, ctx).catch(() => null);
        if (!ob) continue;
        lastStatus = ob.status;
        if (ob.filledShares > 0) lastFilledQty = ob.filledShares;
        if (ob.averagePrice > 0) {
          return {
            avgPrice: Number(ob.averagePrice.toFixed(2)),
            filledQuantity: lastFilledQty,
            status: ob.status,
            source: 'ORDER_BOOK_AVG_PRICE',
          };
        }
        if (ob.status === 'REJECTED' || ob.status === 'CANCELLED') {
          break;
        }
      }
    }

    if (options?.tradingsymbol && options?.symboltoken && options?.exchange) {
      const liveLtp = await this.fetchLiveLtp(
        options.exchange,
        options.tradingsymbol,
        options.symboltoken,
        ctx
      ).catch(() => null);
      if (liveLtp && Number.isFinite(liveLtp) && liveLtp > 0) {
        return {
          avgPrice: Number(liveLtp.toFixed(2)),
          filledQuantity: lastFilledQty,
          status: lastStatus,
          source: 'LIVE_LTP_FALLBACK',
        };
      }
    }

    const fallback = Number(options?.fallbackPrice || 0);
    return {
      avgPrice: Number.isFinite(fallback) && fallback > 0 ? Number(fallback.toFixed(2)) : 0,
      filledQuantity: lastFilledQty,
      status: lastStatus,
      source: 'ENTRY_FALLBACK',
    };
  }

  public async fetchOrderBook(
    ctx?: AngelBrokerSessionContext,
    forceFresh = false
  ): Promise<{
    success: boolean;
    orders: AngelOrderBookEntry[];
    error?: string;
  }> {
    const auth = this.resolveActiveSessionAuth(ctx);
    if (!auth.verified) {
      return {
        success: false,
        orders: [],
        error: auth.errorMessage || 'Angel One SmartAPI not authenticated — Order Book unavailable.',
      };
    }

    const cacheKey = auth.isAdmin ? 'ADMIN' : this.normalizeSubEmail(ctx?.subscriberEmail);
    const cached = !forceFresh ? this.orderBookCache.get(cacheKey) : undefined;
    if (cached && Date.now() - cached.fetchedAt < 850) {
      return { success: true, orders: cached.orders };
    }

    try {
      const { ok, status, json } = await this.smartApiFetchWithRecovery(
        SMARTAPI_ORDER_BOOK_URL,
        { method: 'GET', timeoutMs: 7500 },
        ctx
      );
      if (!ok || !json?.status) {
        return {
          success: false,
          orders: [],
          error: json?.message || `getOrderBook failed (HTTP ${status})`,
        };
      }

      const rows = Array.isArray(json.data) ? json.data : [];
      const orders: AngelOrderBookEntry[] = rows.map((row: any) => ({
        orderId: String(row.orderid || ''),
        uniqueOrderId: row.uniqueorderid ? String(row.uniqueorderid) : undefined,
        tradingsymbol: String(row.tradingsymbol || ''),
        symboltoken: String(row.symboltoken || ''),
        transactiontype: String(row.transactiontype || ''),
        exchange: String(row.exchange || ''),
        producttype: String(row.producttype || ''),
        ordertype: String(row.ordertype || ''),
        variety: String(row.variety || 'NORMAL'),
        quantity: Number(row.quantity || 0),
        filledShares: Number(row.filledshares || 0),
        unfilledShares: Number(row.unfilledshares || 0),
        averagePrice: Number(row.averageprice || 0),
        price: Number(row.price || 0),
        triggerPrice: Number(row.triggerprice || 0),
        status: normalizeAngelOrderStatus(row.orderstatus || row.status),
        rawStatus: String(row.orderstatus || row.status || ''),
        text: String(row.text || ''),
        updateTime: String(row.updatetime || ''),
      }));

      this.orderBookCache.set(cacheKey, { fetchedAt: Date.now(), orders });
      return { success: true, orders };
    } catch (err: any) {
      return {
        success: false,
        orders: [],
        error: err?.message || 'Failed to fetch Angel One Order Book.',
      };
    }
  }

  /**
   * Verify a specific Order ID directly against Angel One Order Book.
   * Automatically re-polls once if the order is still in transient OMS validation state.
   * Returns actual status: OPEN, COMPLETE, REJECTED, CANCELLED, PARTIALLY FILLED, or NOT_FOUND.
   */
  public async verifyOrderInOrderBook(
    orderId: string,
    ctx?: AngelBrokerSessionContext
  ): Promise<{
    verified: boolean;
    orderId: string;
    status: AngelOrderBookStatus;
    filledShares: number;
    averagePrice: number;
    rejectionReason: string | null;
    verifiedAt: string;
    brokerMessage: string;
    entry?: AngelOrderBookEntry;
  }> {
    const cleanId = String(orderId || '').trim();
    const verifiedAt = new Date().toISOString();

    if (!cleanId) {
      return {
        verified: false,
        orderId: '',
        status: 'NOT_CHECKED',
        filledShares: 0,
        averagePrice: 0,
        rejectionReason: 'Missing Order ID.',
        verifiedAt,
        brokerMessage: 'Missing Order ID for Order Book verification.',
      };
    }

    // Paper-mode order IDs are not on Angel One Order Book
    if (cleanId.startsWith('PAPER-')) {
      return {
        verified: true,
        orderId: cleanId,
        status: 'COMPLETE',
        filledShares: 0,
        averagePrice: 0,
        rejectionReason: null,
        verifiedAt,
        brokerMessage: `Paper order ${cleanId} completed in local simulation ledger (not sent to Angel One).`,
      };
    }

    const tel = this.getMutableTelemetry(ctx);
    let book = await this.fetchOrderBook(ctx, true);
    if (!book.success) {
      tel.lastOrderBookCheck = {
        checked: false,
        orderId: cleanId,
        status: 'NOT_CHECKED',
        filledShares: null,
        averagePrice: null,
        rejectionReason: book.error || 'Order Book fetch failed',
        checkedAt: verifiedAt,
      };
      return {
        verified: false,
        orderId: cleanId,
        status: 'NOT_CHECKED',
        filledShares: 0,
        averagePrice: 0,
        rejectionReason: book.error || 'Order Book fetch failed',
        verifiedAt,
        brokerMessage: book.error || 'Unable to fetch Angel One Order Book.',
      };
    }

    let match = book.orders.find((o) => o.orderId === cleanId);
    // If order is not yet indexed or still in OMS transient validation, wait briefly and re-check once
    const isTransientRaw = (raw: string) =>
      /pending|req received/i.test(String(raw || '')) && !/trigger pending/i.test(String(raw || ''));
    if (!match || isTransientRaw(match.rawStatus)) {
      await new Promise((r) => setTimeout(r, 700));
      const secondBook = await this.fetchOrderBook(ctx, true);
      if (secondBook.success) {
        book = secondBook;
        match = book.orders.find((o) => o.orderId === cleanId) || match;
      }
    }

    if (!match) {
      tel.lastOrderBookCheck = {
        checked: true,
        orderId: cleanId,
        status: 'NOT_FOUND',
        filledShares: 0,
        averagePrice: 0,
        rejectionReason: `Order ID ${cleanId} was not found in Angel One Order Book.`,
        checkedAt: verifiedAt,
      };
      return {
        verified: false,
        orderId: cleanId,
        status: 'NOT_FOUND',
        filledShares: 0,
        averagePrice: 0,
        rejectionReason: `Order ID ${cleanId} not found in Angel One Order Book.`,
        verifiedAt,
        brokerMessage: `Order ID ${cleanId} not found in Angel One Order Book.`,
      };
    }

    const isExecuted = match.status === 'COMPLETE' || match.status === 'PARTIALLY FILLED';
    const rejectionReason =
      match.status === 'REJECTED' || match.status === 'CANCELLED' ? match.text || match.rawStatus : null;
    tel.lastOrderBookCheck = {
      checked: true,
      orderId: cleanId,
      status: match.status,
      filledShares: match.filledShares,
      averagePrice: match.averagePrice,
      rejectionReason,
      checkedAt: verifiedAt,
    };

    return {
      verified: isExecuted,
      orderId: cleanId,
      status: match.status,
      filledShares: match.filledShares,
      averagePrice: match.averagePrice,
      rejectionReason,
      verifiedAt,
      brokerMessage: `Angel One Order Book [${cleanId}]: ${match.status}${match.filledShares ? ` (Filled ${match.filledShares} @ ₹${match.averagePrice})` : ''}${match.text ? ` — ${match.text}` : ''}`,
      entry: match,
    };
  }

  /**
   * Fetch live Angel One Trade Book (read-only GET).
   */
  public async fetchTradeBook(ctx?: AngelBrokerSessionContext): Promise<{
    success: boolean;
    trades: AngelTradeBookEntry[];
    error?: string;
  }> {
    const auth = this.resolveActiveSessionAuth(ctx);
    if (!auth.verified) {
      return {
        success: false,
        trades: [],
        error: auth.errorMessage || 'Angel One SmartAPI not authenticated — Trade Book unavailable.',
      };
    }

    try {
      const { ok, status, json } = await this.smartApiFetchWithRecovery(
        SMARTAPI_TRADE_BOOK_URL,
        { method: 'GET', timeoutMs: 7500 },
        ctx
      );
      if (!ok || !json?.status) {
        return {
          success: false,
          trades: [],
          error: json?.message || `getTradeBook failed (HTTP ${status})`,
        };
      }

      const rows = Array.isArray(json.data) ? json.data : [];
      const trades: AngelTradeBookEntry[] = rows.map((row: any) => ({
        orderId: String(row.orderid || ''),
        fillId: String(row.fillid || ''),
        tradingsymbol: String(row.tradingsymbol || ''),
        transactiontype: String(row.transactiontype || ''),
        exchange: String(row.exchange || ''),
        producttype: String(row.producttype || ''),
        fillSize: Number(row.fillsize || row.quantity || 0),
        fillPrice: Number(row.fillprice || row.tradeprice || 0),
        fillTime: String(row.filltime || ''),
      }));

      return { success: true, trades };
    } catch (err: any) {
      return {
        success: false,
        trades: [],
        error: err?.message || 'Failed to fetch Angel One Trade Book.',
      };
    }
  }

  /**
   * Look up actual executed quantity & weighted average fill price in Angel One Trade Book.
   */
  public async getExecutedTradeFromTradeBook(
    orderId: string,
    ctx?: AngelBrokerSessionContext
  ): Promise<{
    found: boolean;
    orderId: string;
    executedQuantity: number;
    averagePrice: number;
    fillId: string | null;
    checkedAt: string;
    error?: string;
  }> {
    const cleanId = String(orderId || '').trim();
    const checkedAt = new Date().toISOString();
    if (!cleanId || cleanId.startsWith('PAPER-')) {
      return {
        found: false,
        orderId: cleanId,
        executedQuantity: 0,
        averagePrice: 0,
        fillId: null,
        checkedAt,
      };
    }

    const tel = this.getMutableTelemetry(ctx);
    const book = await this.fetchTradeBook(ctx);
    if (!book.success) {
      tel.lastTradeBookCheck = {
        checked: false,
        orderId: cleanId,
        executedQuantity: null,
        averagePrice: null,
        fillId: null,
        checkedAt,
      };
      return {
        found: false,
        orderId: cleanId,
        executedQuantity: 0,
        averagePrice: 0,
        fillId: null,
        checkedAt,
        error: book.error,
      };
    }

    const fills = book.trades.filter((t) => t.orderId === cleanId);
    if (fills.length === 0) {
      tel.lastTradeBookCheck = {
        checked: true,
        orderId: cleanId,
        executedQuantity: 0,
        averagePrice: 0,
        fillId: null,
        checkedAt,
      };
      return {
        found: false,
        orderId: cleanId,
        executedQuantity: 0,
        averagePrice: 0,
        fillId: null,
        checkedAt,
      };
    }

    let totalQty = 0;
    let totalValue = 0;
    for (const f of fills) {
      totalQty += f.fillSize;
      totalValue += f.fillSize * f.fillPrice;
    }
    const avgPrice = totalQty > 0 ? Number((totalValue / totalQty).toFixed(2)) : 0;
    const fillId = fills[0]?.fillId || null;

    tel.lastTradeBookCheck = {
      checked: true,
      orderId: cleanId,
      executedQuantity: totalQty,
      averagePrice: avgPrice,
      fillId,
      checkedAt,
    };

    return {
      found: true,
      orderId: cleanId,
      executedQuantity: totalQty,
      averagePrice: avgPrice,
      fillId,
      checkedAt,
    };
  }

  /**
   * Strictly verifies live open positions with Angel One SmartAPI `getPosition` (read-only GET).
   * Returns `verified: true` ONLY when Angel One explicitly responds with HTTP OK and `status: true`
   * (including `data: null` which Angel One returns when there are genuinely 0 positions).
   * Never misrepresents an auth/network/API failure as "0 open positions".
   */
  public async fetchBrokerPositionsStrict(ctx?: AngelBrokerSessionContext): Promise<{
    verified: boolean;
    positions: BrokerLivePositionItem[];
    error: string | null;
  }> {
    const auth = this.resolveActiveSessionAuth(ctx);
    if (!auth.verified) {
      return {
        verified: false,
        positions: [],
        error: auth.errorMessage || 'Angel One SmartAPI session not authenticated.',
      };
    }

    try {
      const { ok, json, rawText } = await this.smartApiFetchWithRecovery(
        SMARTAPI_POSITION_URL,
        { method: 'GET', timeoutMs: 7000 },
        ctx
      );
      if (ok && json?.status === true) {
        const rows = Array.isArray(json.data) ? json.data : [];
        const positions = rows
          .filter((row: any) => Number(row.netqty || 0) !== 0)
          .map((row: any) => ({
            symbol: String(row.tradingsymbol || row.symbolname || '').split(' ')[0],
            tradingsymbol: String(row.tradingsymbol || ''),
            exchange: String(row.exchange || 'NFO'),
            producttype: String(row.producttype || 'INTRADAY'),
            netqty: Number(row.netqty || 0),
            averagePrice: Number(row.buyavgprice || row.sellavgprice || 0),
            ltp: Number(row.ltp || 0),
            pnl: Number(row.pnl || row.unrealised || 0),
          }));
        return { verified: true, positions, error: null };
      }
      const errMsg = String(json?.message || rawText || 'Angel One getPosition returned non-success status.');
      return { verified: false, positions: [], error: errMsg };
    } catch (err: any) {
      console.warn('[Angel One] getPosition fetch failed:', err);
      return {
        verified: false,
        positions: [],
        error: err?.message || 'Angel One getPosition request failed.',
      };
    }
  }

  /**
   * Verify open positions directly with Angel One SmartAPI `getPosition` (read-only GET).
   */
  public async fetchBrokerPositions(ctx?: AngelBrokerSessionContext): Promise<BrokerLivePositionItem[]> {
    const strict = await this.fetchBrokerPositionsStrict(ctx);
    if (strict.verified) {
      return strict.positions;
    }

    const auth = this.resolveActiveSessionAuth(ctx);
    if (!auth.isAdmin) {
      return [];
    }

    const combined = [
      ...Array.from(this.intradayNetPositions.values()),
      ...Array.from(this.simulatedOpenPositions.values()),
    ];
    return combined.filter((p) => p.netqty !== 0);
  }

  /**
   * Live read-only Angel Book snapshot combining Angel One Order Book, Trade Book,
   * Net Positions, and RMS Funds for the authenticated Admin or Subscriber SmartAPI session.
   * Strictly GET requests — NEVER places any order.
   */
  public async getAngelBookSnapshot(ctx?: AngelBrokerSessionContext): Promise<AngelBookSnapshot> {
    const auth = this.resolveActiveSessionAuth(ctx);
    const syncedAt = new Date().toISOString();

    if (!auth.verified) {
      return {
        connected: false,
        isRealSessionAuthenticated: false,
        brokerName: auth.subscriberSession?.brokerName || 'Angel One SmartAPI',
        clientCode: auth.clientCode || null,
        accountName: auth.accountName,
        lastSyncedAt: syncedAt,
        error: auth.errorMessage,
        funds: { net: 0, availableCash: 0, collateral: 0, marginUsed: 0 },
        orders: [],
        trades: [],
        positions: [],
        summary: {
          totalOrders: 0,
          openOrders: 0,
          completeOrders: 0,
          rejectedOrders: 0,
          cancelledOrders: 0,
          partialOrders: 0,
          totalTrades: 0,
          openPositions: 0,
          totalPositionPnl: 0,
        },
      };
    }

    const [orderBookRes, tradeBookRes, positionsRes, fundsRes] = await Promise.all([
      this.fetchOrderBook(ctx),
      this.fetchTradeBook(ctx),
      this.fetchBrokerPositions(ctx),
      this.fetchRMSBalance(ctx),
    ]);

    const orders = orderBookRes.success ? orderBookRes.orders : [];
    const trades = tradeBookRes.success ? tradeBookRes.trades : [];
    const positions = Array.isArray(positionsRes) ? positionsRes : [];

    let openOrders = 0;
    let completeOrders = 0;
    let rejectedOrders = 0;
    let cancelledOrders = 0;
    let partialOrders = 0;
    for (const o of orders) {
      if (o.status === 'OPEN') openOrders++;
      else if (o.status === 'COMPLETE') completeOrders++;
      else if (o.status === 'REJECTED') rejectedOrders++;
      else if (o.status === 'CANCELLED') cancelledOrders++;
      else if (o.status === 'PARTIALLY FILLED') partialOrders++;
    }

    const totalPositionPnl = Number(
      positions.reduce((acc, p) => acc + Number(p.pnl || 0), 0).toFixed(2)
    );

    const errors = [orderBookRes.error, tradeBookRes.error].filter(Boolean);

    return {
      connected: true,
      isRealSessionAuthenticated: true,
      brokerName: auth.subscriberSession?.brokerName || 'Angel One SmartAPI',
      clientCode: auth.clientCode || null,
      accountName: auth.accountName,
      lastSyncedAt: syncedAt,
      error: errors.length > 0 ? errors.join(' · ') : null,
      funds: fundsRes,
      orders,
      trades,
      positions,
      summary: {
        totalOrders: orders.length,
        openOrders,
        completeOrders,
        rejectedOrders,
        cancelledOrders,
        partialOrders,
        totalTrades: trades.length,
        openPositions: positions.length,
        totalPositionPnl,
      },
    };
  }

  public getSimulatedOpenBrokerPositions(): BrokerLivePositionItem[] {
    return Array.from(this.simulatedOpenPositions.values()).filter((p) => p.netqty !== 0);
  }

  public setSimulatedOpenBrokerPosition(item: BrokerLivePositionItem): void {
    this.simulatedOpenPositions.set(item.tradingsymbol, item);
  }

  public clearSimulatedOpenBrokerPositions(): void {
    this.simulatedOpenPositions.clear();
  }

  /**
   * Place a broker-supported protective STOPLOSS_LIMIT order on Angel One SmartAPI
   * (NSE NFO options disallow STOPLOSS_MARKET per SEBI/NSE circular, so tick-aligned STOPLOSS_LIMIT is used)
   * when a real authenticated live session exists, or track locally in Paper mode.
   */
  public async placeProtectiveStopLossOrderLive(
    params: {
      tradeId: string;
      tradingsymbol: string;
      symboltoken?: string;
      positionSide: 'BUY' | 'SELL';
      quantity: number;
      lots?: number;
      exchange?: 'NSE' | 'NFO' | 'BFO' | 'MCX';
      stopLossPrice: number;
      targetPrice: number;
      producttype?: 'INTRADAY' | 'CARRYFORWARD' | 'DELIVERY';
      executionMode?: 'PAPER_TRADING' | 'BROKER_LIVE';
    },
    ctx?: AngelBrokerSessionContext
  ): Promise<{
    orderId: string;
    isBrokerOrder: boolean;
    tradingsymbol: string;
    triggerStopLoss: number;
    targetPrice: number;
    createdAt: string;
    message: string;
  }> {
    const existing = this.protectiveStopLossOrders.get(params.tradeId);
    if (existing) {
      return {
        ...existing,
        message: existing.isBrokerOrder
          ? `Protective broker SL active (${existing.orderId}).`
          : `Local protective SL active (${existing.orderId}).`,
      };
    }

    const exitSide: 'BUY' | 'SELL' = params.positionSide === 'BUY' ? 'SELL' : 'BUY';
    const slExchange: 'NSE' | 'NFO' | 'BFO' | 'MCX' =
      params.exchange === 'MCX'
        ? 'MCX'
        : params.exchange === 'BFO'
        ? 'BFO'
        : params.exchange === 'NSE'
        ? 'NSE'
        : 'NFO';
    const cachedMeta = this.nfoByTradingSymbol.get(String(params.tradingsymbol || '').toUpperCase());
    const tick = cachedMeta?.tickSize && cachedMeta.tickSize >= 0.01 ? cachedMeta.tickSize : 0.05;
    const roundTick = (val: number) => Number(Math.max(tick, Math.round(val / tick) * tick).toFixed(2));
    let triggerStopLoss = roundTick(params.stopLossPrice);
    const targetPrice = Number(params.targetPrice.toFixed(2));
    const createdAt = new Date().toISOString();
    const auth = this.resolveActiveSessionAuth(ctx);

    if (params.executionMode === 'BROKER_LIVE' && auth.verified) {
      // Validate trigger against real live option/commodity LTP so Angel One never rejects "Trigger price must be < LTP"
      if (params.symboltoken) {
        const liveLtp = await this.fetchLiveLtp(slExchange, params.tradingsymbol, params.symboltoken, ctx);
        if (liveLtp && liveLtp > 0.15) {
          if (exitSide === 'SELL' && triggerStopLoss >= liveLtp) {
            triggerStopLoss = roundTick(Math.max(tick * 2, liveLtp * 0.92));
          } else if (exitSide === 'BUY' && triggerStopLoss <= liveLtp) {
            triggerStopLoss = roundTick(liveLtp * 1.08);
          }
        }
      }
      // 3% protection limit buffer strictly beyond trigger (at least 1 tick away, floored at tick)
      const limitProtectionPrice =
        exitSide === 'SELL'
          ? roundTick(Math.max(tick, Math.min(triggerStopLoss - tick, triggerStopLoss * 0.97)))
          : roundTick(Math.max(triggerStopLoss + tick, triggerStopLoss * 1.03));

      const slProductType: 'INTRADAY' | 'CARRYFORWARD' =
        params.producttype === 'CARRYFORWARD'
          ? 'CARRYFORWARD'
          : params.producttype === 'INTRADAY'
          ? 'INTRADAY'
          : this.routingContract.producttype === 'CARRYFORWARD'
          ? 'CARRYFORWARD'
          : 'INTRADAY';

      const slRes = await this.placeOrderLive(
        {
          symbol: params.tradingsymbol,
          symboltoken: params.symboltoken,
          side: exitSide,
          quantity: Math.max(1, params.quantity),
          lots: params.lots,
          price: limitProtectionPrice,
          triggerprice: triggerStopLoss,
          variety: 'STOPLOSS',
          ordertype: 'STOPLOSS_LIMIT',
          producttype: slProductType,
          exchange: slExchange,
          source: 'FO_ENGINE',
          orderPurpose: 'PROTECTIVE_SL',
        },
        ctx
      );

      if (auth.isAdmin) {
        this.telemetry.lastStopLossOrder = {
          placed: slRes.success,
          isBrokerOrder: slRes.isRealBrokerOrder,
          orderId: slRes.orderId || null,
          tradingsymbol: slRes.tradingsymbol,
          triggerPrice: triggerStopLoss,
          status: slRes.success ? 'PLACED_ON_BROKER' : slRes.errorCode || 'FAILED',
          timestamp: createdAt,
        };
      }

      if (slRes.success && slRes.orderId) {
        const record = {
          orderId: slRes.orderId,
          tradeId: params.tradeId,
          tradingsymbol: slRes.tradingsymbol,
          side: exitSide,
          quantity: Math.max(1, params.quantity),
          triggerStopLoss,
          targetPrice,
          isBrokerOrder: true,
          createdAt,
        };
        this.protectiveStopLossOrders.set(params.tradeId, record);
        return { ...record, message: slRes.message };
      }

      return {
        orderId: '',
        isBrokerOrder: false,
        tradingsymbol: params.tradingsymbol,
        triggerStopLoss,
        targetPrice,
        createdAt,
        message: slRes.message,
      };
    }

    // Local paper/fallback protective tracker (never presented as real broker order)
    const localId = `PAPER-PSL-${Date.now().toString().slice(-7)}`;
    const record = {
      orderId: localId,
      tradeId: params.tradeId,
      tradingsymbol: params.tradingsymbol,
      side: exitSide,
      quantity: Math.max(1, params.quantity),
      triggerStopLoss,
      targetPrice,
      isBrokerOrder: false,
      createdAt,
    };
    this.protectiveStopLossOrders.set(params.tradeId, record);
    return {
      ...record,
      message: `Local paper protective SL registered (${localId}) — not submitted to Angel One.`,
    };
  }

  // Synchronous local fallback helper used during API outage sweep
  public placeProtectiveStopLossOrder(params: {
    tradeId: string;
    tradingsymbol: string;
    positionSide: 'BUY' | 'SELL';
    quantity: number;
    stopLossPrice: number;
    targetPrice: number;
  }): {
    orderId: string;
    tradingsymbol: string;
    triggerStopLoss: number;
    targetPrice: number;
    createdAt: string;
  } {
    const existing = this.protectiveStopLossOrders.get(params.tradeId);
    if (existing) return existing;

    const exitSide: 'BUY' | 'SELL' = params.positionSide === 'BUY' ? 'SELL' : 'BUY';
    const orderId = `LOCAL-PSL-${Date.now().toString().slice(-7)}`;
    const record = {
      orderId,
      tradeId: params.tradeId,
      tradingsymbol: params.tradingsymbol,
      side: exitSide,
      quantity: Math.max(1, params.quantity),
      triggerStopLoss: Number(params.stopLossPrice.toFixed(2)),
      targetPrice: Number(params.targetPrice.toFixed(2)),
      isBrokerOrder: false,
      createdAt: new Date().toISOString(),
    };
    this.protectiveStopLossOrders.set(params.tradeId, record);
    return record;
  }

  public getProtectiveStopLossOrdersCount(): number {
    return this.protectiveStopLossOrders.size;
  }

  public clearProtectiveStopLossOrder(tradeId: string): void {
    this.protectiveStopLossOrders.delete(tradeId);
  }

  /**
   * Synchronize a trailed Stop-Loss trigger price with Angel One SmartAPI (`modifyOrder`),
   * preserving Stop-Loss protection at all times:
   * - Checks if existing protective SL order already executed (`COMPLETE`) to avoid duplicate exits.
   * - Modifies the active broker STOPLOSS_LIMIT order upward (BUY) or downward (SELL) in tick increments.
   * - If no broker SL order exists yet (or prior one was cancelled), places a fresh protective SL order.
   * - Handles API errors/rejections cleanly without ever disabling Stop-Loss protection.
   */
  public async syncProtectiveStopLossOrderLive(
    params: {
      tradeId: string;
      existingOrderId?: string | null;
      tradingsymbol: string;
      symboltoken?: string;
      positionSide: 'BUY' | 'SELL';
      quantity: number;
      lots?: number;
      exchange?: 'NFO' | 'BFO' | 'MCX';
      stopLossPrice: number;
      currentActiveSl?: number;
      targetPrice: number;
      producttype?: 'INTRADAY' | 'CARRYFORWARD' | 'DELIVERY';
      executionMode?: 'PAPER_TRADING' | 'BROKER_LIVE';
    },
    ctx?: AngelBrokerSessionContext
  ): Promise<{
    success: boolean;
    syncedWithBroker: boolean;
    alreadyExecuted: boolean;
    ignoredNonMonotonic?: boolean;
    orderId: string | null;
    triggerStopLoss: number;
    averagePrice: number;
    errorCode?: string;
    message: string;
  }> {
    const exitSide: 'BUY' | 'SELL' = params.positionSide === 'BUY' ? 'SELL' : 'BUY';
    const slExchange: 'NFO' | 'BFO' | 'MCX' =
      params.exchange === 'MCX' ? 'MCX' : params.exchange === 'BFO' ? 'BFO' : 'NFO';
    const cachedMeta = this.nfoByTradingSymbol.get(String(params.tradingsymbol || '').toUpperCase());
    const tick = cachedMeta?.tickSize && cachedMeta.tickSize >= 0.01 ? cachedMeta.tickSize : 0.05;
    const roundTick = (val: number) => Number(Math.max(tick, Math.round(val / tick) * tick).toFixed(2));
    const triggerStopLoss = roundTick(params.stopLossPrice);
    const limitProtectionPrice =
      exitSide === 'SELL'
        ? roundTick(Math.max(tick, Math.min(triggerStopLoss - tick, triggerStopLoss * 0.97)))
        : roundTick(Math.max(triggerStopLoss + tick, triggerStopLoss * 1.03));

    const tracked = this.protectiveStopLossOrders.get(params.tradeId);

    // STRICT MONOTONIC GUARD: Never move activeSL downward (BUY) or upward (SELL)
    const knownActiveSl =
      params.positionSide === 'BUY'
        ? Math.max(tracked?.triggerStopLoss || 0, params.currentActiveSl || 0)
        : Math.min(
            tracked?.triggerStopLoss && tracked.triggerStopLoss > 0 ? tracked.triggerStopLoss : Infinity,
            params.currentActiveSl && params.currentActiveSl > 0 ? params.currentActiveSl : Infinity
          );
    if (Number.isFinite(knownActiveSl) && knownActiveSl > 0) {
      const violatesMonotonic =
        params.positionSide === 'BUY'
          ? triggerStopLoss <= knownActiveSl + 0.009
          : triggerStopLoss >= knownActiveSl - 0.009;
      if (violatesMonotonic) {
        return {
          success: true,
          syncedWithBroker: false,
          alreadyExecuted: false,
          ignoredNonMonotonic: true,
          orderId: tracked?.orderId || params.existingOrderId || null,
          triggerStopLoss: knownActiveSl,
          averagePrice: 0,
          message: `Ignored non-monotonic SL update (${triggerStopLoss.toFixed(2)} vs active ${knownActiveSl.toFixed(2)}).`,
        };
      }
    }

    const existingBrokerOrderId =
      (tracked?.isBrokerOrder ? tracked.orderId : null) ||
      (params.existingOrderId &&
      !params.existingOrderId.startsWith('PAPER-') &&
      !params.existingOrderId.startsWith('LOCAL-')
        ? params.existingOrderId
        : null);

    const auth = this.resolveActiveSessionAuth(ctx);
    if (params.executionMode !== 'BROKER_LIVE' || !auth.verified) {
      const localOrderId = tracked?.orderId || `PAPER-PSL-${Date.now().toString().slice(-7)}`;
      this.protectiveStopLossOrders.set(params.tradeId, {
        orderId: localOrderId,
        tradeId: params.tradeId,
        tradingsymbol: params.tradingsymbol,
        side: exitSide,
        quantity: Math.max(1, params.quantity),
        triggerStopLoss,
        targetPrice: Number(params.targetPrice.toFixed(2)),
        isBrokerOrder: false,
        createdAt: tracked?.createdAt || new Date().toISOString(),
      });
      return {
        success: true,
        syncedWithBroker: false,
        alreadyExecuted: false,
        orderId: localOrderId,
        triggerStopLoss,
        averagePrice: 0,
        message: `Local trailing SL updated to ₹${triggerStopLoss.toFixed(2)}.`,
      };
    }

    // Check if an existing broker SL order already filled or needs modification
    if (existingBrokerOrderId) {
      const ob = await this.verifyOrderInOrderBook(existingBrokerOrderId, ctx).catch(() => null);
      if (ob && ob.status === 'COMPLETE') {
        this.protectiveStopLossOrders.delete(params.tradeId);
        return {
          success: true,
          syncedWithBroker: true,
          alreadyExecuted: true,
          orderId: existingBrokerOrderId,
          triggerStopLoss,
          averagePrice: ob.averagePrice || triggerStopLoss,
          message: `Broker trailing SL order ${existingBrokerOrderId} already executed at ₹${(ob.averagePrice || triggerStopLoss).toFixed(2)}.`,
        };
      }

      if (!ob || ob.status === 'OPEN' || ob.status === 'PARTIALLY FILLED') {
        const slProductType: 'INTRADAY' | 'CARRYFORWARD' =
          params.producttype === 'CARRYFORWARD' ? 'CARRYFORWARD' : 'INTRADAY';
        const resolvedToken = params.symboltoken || cachedMeta?.token || '';
        const modPayload = {
          variety: 'STOPLOSS',
          orderid: existingBrokerOrderId,
          ordertype: 'STOPLOSS_LIMIT',
          producttype: slProductType,
          duration: 'DAY',
          price: String(limitProtectionPrice),
          triggerprice: String(triggerStopLoss),
          quantity: String(Math.max(1, params.quantity)),
          tradingsymbol: params.tradingsymbol,
          symboltoken: resolvedToken,
          exchange: slExchange,
        };

        try {
          // STRICT APPROVED OUTBOUND IP GATE (MODIFY ORDER)
          const modifyIpGate = await this.verifyApprovedOutboundIpForOrder({
            actionLabel: 'MODIFY',
            endpoint: SMARTAPI_MODIFY_ORDER_URL,
            symbol: params.tradingsymbol,
            actorEmail: ctx?.subscriberEmail || null,
          });
          if (!modifyIpGate.allowed) {
            return {
              success: false,
              syncedWithBroker: false,
              alreadyExecuted: false,
              orderId: existingBrokerOrderId,
              triggerStopLoss: knownActiveSl > 0 && Number.isFinite(knownActiveSl) ? knownActiveSl : triggerStopLoss,
              averagePrice: 0,
              message:
                modifyIpGate.message ||
                `Modify SL blocked: Outbound IP does not match approved IPs (${modifyIpGate.approvedIps.join(', ')}).`,
            };
          }

          const { ok, status, json } = await this.smartApiFetchWithRecovery(
            SMARTAPI_MODIFY_ORDER_URL,
            {
              method: 'POST',
              timeoutMs: 7000,
              body: JSON.stringify(modPayload),
            },
            ctx
          );

          if (ok && json?.status === true) {
            const modOrderId = String(json?.data?.orderid || existingBrokerOrderId);
            this.orderBookCache.clear();
            this.protectiveStopLossOrders.set(params.tradeId, {
              orderId: modOrderId,
              tradeId: params.tradeId,
              tradingsymbol: params.tradingsymbol,
              side: exitSide,
              quantity: Math.max(1, params.quantity),
              triggerStopLoss,
              targetPrice: Number(params.targetPrice.toFixed(2)),
              isBrokerOrder: true,
              createdAt: tracked?.createdAt || new Date().toISOString(),
            });
            if (auth.isAdmin) {
              this.telemetry.lastStopLossOrder = {
                placed: true,
                isBrokerOrder: true,
                orderId: modOrderId,
                tradingsymbol: params.tradingsymbol,
                triggerPrice: triggerStopLoss,
                status: 'TRAILING_SL_MODIFIED',
                timestamp: new Date().toISOString(),
              };
            }
            return {
              success: true,
              syncedWithBroker: true,
              alreadyExecuted: false,
              orderId: modOrderId,
              triggerStopLoss,
              averagePrice: 0,
              message: `Angel One trailing SL order ${modOrderId} modified to ₹${triggerStopLoss.toFixed(2)}.`,
            };
          }

          // Re-verify Order Book on modifyOrder failure to catch race-condition SL fills
          this.orderBookCache.clear();
          const recheck = await this.verifyOrderInOrderBook(existingBrokerOrderId, ctx).catch(() => null);
          if (recheck && recheck.status === 'COMPLETE') {
            this.protectiveStopLossOrders.delete(params.tradeId);
            return {
              success: true,
              syncedWithBroker: true,
              alreadyExecuted: true,
              orderId: existingBrokerOrderId,
              triggerStopLoss: knownActiveSl > 0 && Number.isFinite(knownActiveSl) ? knownActiveSl : triggerStopLoss,
              averagePrice: recheck.averagePrice || triggerStopLoss,
              message: `Broker SL order ${existingBrokerOrderId} executed during modifyOrder at ₹${(recheck.averagePrice || triggerStopLoss).toFixed(2)}.`,
            };
          }

          // If the old SL order was CANCELLED/REJECTED externally, fall through below to place a fresh SL!
          if (!recheck || (recheck.status !== 'CANCELLED' && recheck.status !== 'REJECTED')) {
            return {
              success: false,
              syncedWithBroker: false,
              alreadyExecuted: false,
              orderId: existingBrokerOrderId,
              triggerStopLoss: knownActiveSl > 0 && Number.isFinite(knownActiveSl) ? knownActiveSl : triggerStopLoss,
              averagePrice: 0,
              errorCode: json?.errorcode ? String(json.errorcode) : `HTTP_${status}`,
              message: json?.message || `Angel One modifyOrder failed (HTTP ${status}); existing SL retained.`,
            };
          }
        } catch (err: any) {
          return {
            success: false,
            syncedWithBroker: false,
            alreadyExecuted: false,
            orderId: existingBrokerOrderId,
            triggerStopLoss: knownActiveSl > 0 && Number.isFinite(knownActiveSl) ? knownActiveSl : triggerStopLoss,
            averagePrice: 0,
            errorCode: 'SMARTAPI_NETWORK_ERROR',
            message: err?.message || 'Network failure during trailing SL modifyOrder; existing SL retained.',
          };
        }
      }
    }

    // No live open broker SL order exists (or prior one was REJECTED/CANCELLED) — place a fresh protective SL order
    this.protectiveStopLossOrders.delete(params.tradeId);
    const freshSl = await this.placeProtectiveStopLossOrderLive(
      {
        tradeId: params.tradeId,
        tradingsymbol: params.tradingsymbol,
        symboltoken: params.symboltoken,
        positionSide: params.positionSide,
        quantity: params.quantity,
        lots: params.lots,
        exchange: slExchange,
        stopLossPrice: triggerStopLoss,
        targetPrice: params.targetPrice,
        producttype: params.producttype,
        executionMode: params.executionMode,
      },
      ctx
    );

    return {
      success: freshSl.isBrokerOrder,
      syncedWithBroker: freshSl.isBrokerOrder,
      alreadyExecuted: false,
      orderId: freshSl.orderId || null,
      triggerStopLoss: freshSl.triggerStopLoss,
      averagePrice: 0,
      message: freshSl.message,
    };
  }

  /**
   * Cancel any active broker-side protective SL order before exiting a live position
   * so an orphaned SL order never blocks exit margin or triggers a reverse position.
   * Also checks if the broker SL order ALREADY executed (`COMPLETE`) — and re-verifies
   * after cancel attempt — so exit logic won't double-sell.
   */
  public async cancelProtectiveStopLossOrderLive(
    tradeId: string,
    explicitOrderId?: string | null,
    ctx?: AngelBrokerSessionContext
  ): Promise<{
    alreadyExecuted: boolean;
    orderId: string | null;
    averagePrice: number;
  }> {
    const tracked = this.protectiveStopLossOrders.get(tradeId);
    this.protectiveStopLossOrders.delete(tradeId);
    const targetOrderId =
      (tracked?.isBrokerOrder ? tracked.orderId : null) ||
      (explicitOrderId && !explicitOrderId.startsWith('PAPER-') && !explicitOrderId.startsWith('LOCAL-')
        ? explicitOrderId
        : null);
    if (!targetOrderId || !this.hasVerifiedSessionForContext(ctx)) {
      return { alreadyExecuted: false, orderId: null, averagePrice: 0 };
    }

    // Check Order Book first: if protective SL already filled at the exchange, do NOT send a duplicate exit!
    const ob = await this.verifyOrderInOrderBook(targetOrderId, ctx).catch(() => null);
    if (ob && ob.status === 'COMPLETE') {
      return {
        alreadyExecuted: true,
        orderId: targetOrderId,
        averagePrice: ob.averagePrice || 0,
      };
    }

    if (!ob || ob.status === 'OPEN' || ob.status === 'PARTIALLY FILLED' || ob.status === 'NOT_FOUND') {
      const cancelRes = await this.cancelOrderLive(targetOrderId, 'STOPLOSS', ctx).catch(() => null);
      // Wait briefly so Angel One RMS releases locked position margin / reflects simultaneous fills
      await new Promise((r) => setTimeout(r, 600));
      // Re-verify Order Book if cancel failed or returned unverified, preventing duplicate opposite orders
      if (!cancelRes || !cancelRes.success) {
        this.orderBookCache.clear();
        const postOb = await this.verifyOrderInOrderBook(targetOrderId, ctx).catch(() => null);
        if (postOb && postOb.status === 'COMPLETE') {
          return {
            alreadyExecuted: true,
            orderId: targetOrderId,
            averagePrice: postOb.averagePrice || 0,
          };
        }
      }
    }

    return { alreadyExecuted: false, orderId: targetOrderId, averagePrice: 0 };
  }

  public getApiKeyMasked(): string {
    if (!this.apiKey) return 'Not Configured';
    if (this.apiKey.length <= 8) return '••••••••';
    return `${this.apiKey.slice(0, 4)}••••••••••••${this.apiKey.slice(-4)}`;
  }

  public getLastAuthError(): string | null {
    return this.lastAuthError;
  }

  public isScripMasterLoaded(): boolean {
    return this.nfoOptionIndex.size > 0;
  }

  /**
   * Honest Broker Service Status — never reports CONNECTED unless a real SmartAPI JWT session is verified.
   */
  public getStatus(): AngelBrokerStatus {
    const verified = this.hasVerifiedLiveSession();
    const ipInfo = this.getOutboundIpInfo();
    return {
      brokerName: 'Angel One SmartAPI',
      apiKeyMasked: this.getApiKeyMasked(),
      isConnected: verified,
      isRealSessionAuthenticated: verified,
      lastAuthError: verified ? null : this.lastAuthError,
      scripMasterLoaded: this.nfoOptionIndex.size > 0,
      clientCode: this.clientCode || undefined,
      accountName: verified ? this.accountName : 'Angel One (Not Authenticated)',
      lastLoginTime: verified ? this.lastLoginTime || undefined : undefined,
      availableMargin: verified ? this.availableMargin : 0,
      availableCash: verified ? this.availableCash : 0,
      collateral: verified ? this.collateral : 0,
      marginUsed: verified ? this.marginUsed : 0,
      isRealMoneyActive: verified && this.isRealMoneyActive,
      lastFundsSyncTime: verified ? this.lastFundsSyncTime : undefined,
      feedStatus: verified ? 'CONNECTED' : 'DISCONNECTED',
      message: verified
        ? `Authenticated with Angel One SmartAPI (${this.clientCode}) • Real JWT Session Verified`
        : this.lastAuthError || 'Angel One SmartAPI not authenticated • Live auto-execution blocked',
      serverOutboundIp: ipInfo.publicIp,
      lastRejectedIp: ipInfo.lastRejectedIp,
      usingStaticProxy: ipInfo.usingStaticProxy,
      angelConnectivityStatus: this.getConnectivityStatus(),
    };
  }

  public getPlacedOrders(): AngelOrderResult[] {
    return this.placedOrdersHistory;
  }
}

export const angelBrokerService = new AngelBrokerService();
