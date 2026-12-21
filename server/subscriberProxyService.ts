import crypto from 'crypto';
import dns from 'dns/promises';
import net from 'net';
import axios from 'axios';
import { HttpsProxyAgent } from 'https-proxy-agent';
import { FieldValue, Timestamp, type DocumentReference } from 'firebase-admin/firestore';
import { getDb } from './db';
import {
  getAdminFirestore,
  SUBSCRIBERS_COLLECTION,
  FirestorePersistenceError,
} from './firebaseAdminFirestore';

const IPIFY_VERIFY_URL = 'https://api.ipify.org?format=json';
const PROXY_CACHE_TTL_MS = 3000;

export interface SubscriberProxyPublicView {
  proxy_host: string;
  proxy_port: number | null;
  proxy_user: string;
  has_password: boolean;
  proxy_enabled: boolean;
  proxy_verified_ip: string | null;
  proxy_updated_at: string | null;
}

export interface SubscriberProxySaveInput {
  proxy_host?: unknown;
  proxy_port?: unknown;
  proxy_user?: unknown;
  proxy_pass?: unknown;
  proxy_enabled?: unknown;
}

export interface SubscriberProxyVerifyResult {
  success: boolean;
  outbound_ip?: string;
  proxy_verified_ip?: string | null;
  proxy_updated_at?: string | null;
  error?: string;
}

interface SubscriberProxyStoredRecord {
  docId: string;
  proxy_protocol: 'http' | 'https';
  proxy_host: string;
  proxy_port: number | null;
  proxy_user: string;
  proxy_pass: string;
  proxy_enabled: boolean;
  proxy_verified_ip: string | null;
  proxy_updated_at: string | null;
}

export type SubscriberProxyErrorCode =
  | 'SUBSCRIBER_PROXY_INVALID'
  | 'SUBSCRIBER_PROXY_INCOMPLETE'
  | 'SUBSCRIBER_PROXY_CONNECTION_FAILED'
  | 'SUBSCRIBER_PROXY_FIRESTORE_ERROR';

export class SubscriberProxyError extends Error {
  public readonly isSubscriberProxyError = true;
  public readonly statusCode: number;
  public readonly errorCode: SubscriberProxyErrorCode;

  constructor(
    message: string,
    options: { statusCode?: number; errorCode: SubscriberProxyErrorCode }
  ) {
    super(message);
    this.name = 'SubscriberProxyError';
    this.statusCode = options.statusCode ?? 400;
    this.errorCode = options.errorCode;
  }
}

interface CachedSubscriberProxyEntry {
  fetchedAtMs: number;
  record: SubscriberProxyStoredRecord;
}

const subscriberProxyCache = new Map<string, CachedSubscriberProxyEntry>();
const knownProxyEnabledEmails = new Set<string>();

function normalizeEmail(emailRaw?: string | null): string {
  return String(emailRaw || '').trim().toLowerCase();
}

function sanitizeDocId(raw: string): string {
  const cleaned = String(raw || '')
    .trim()
    .replace(/[^a-zA-Z0-9_\-]/g, '_')
    .slice(0, 128);
  return cleaned || `sub_${Date.now()}`;
}

function toIsoTimestamp(value: unknown): string | null {
  if (!value) return null;
  if (value instanceof Timestamp) return value.toDate().toISOString();
  if (typeof (value as any)?.toDate === 'function') {
    try {
      return (value as any).toDate().toISOString();
    } catch {
      return null;
    }
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed ? trimmed : null;
  }
  return null;
}

function isPrivateOrBlockedIpv4(ip: string): boolean {
  const parts = ip.split('.').map((p) => Number(p));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT / shared internal
  if (a >= 224) return true; // Multicast & reserved
  return false;
}

function isBlockedHostname(host: string): boolean {
  const lower = host.toLowerCase();
  if (
    lower === 'localhost' ||
    lower === 'ip6-localhost' ||
    lower === 'metadata.google.internal' ||
    lower === 'metadata' ||
    lower.endsWith('.local') ||
    lower.endsWith('.internal') ||
    lower.endsWith('.localhost')
  ) {
    return true;
  }
  const ipVersion = net.isIP(lower);
  if (ipVersion === 4) {
    return isPrivateOrBlockedIpv4(lower);
  }
  if (ipVersion === 6) {
    // Reject loopback, link-local, unique-local, or IPv6 literals for IPv4 static proxy
    return true;
  }
  return false;
}

async function assertResolvedProxyHostIsPublic(host: string): Promise<void> {
  if (net.isIP(host) === 4) {
    if (isPrivateOrBlockedIpv4(host)) {
      throw new SubscriberProxyError(
        'Proxy Host cannot point to a private, loopback, or internal IP address.',
        { statusCode: 400, errorCode: 'SUBSCRIBER_PROXY_INVALID' }
      );
    }
    return;
  }
  const records = await dns.lookup(host, { all: true }).catch(() => []);
  for (const rec of records) {
    if (rec.family === 4 && isPrivateOrBlockedIpv4(rec.address)) {
      throw new SubscriberProxyError(
        'Proxy Host resolves to a private or internal network address and is blocked.',
        { statusCode: 400, errorCode: 'SUBSCRIBER_PROXY_INVALID' }
      );
    }
    if (rec.family === 6) {
      const lower = rec.address.toLowerCase();
      if (lower === '::1' || lower.startsWith('fc') || lower.startsWith('fd') || lower.startsWith('fe80:')) {
        throw new SubscriberProxyError(
          'Proxy Host resolves to an internal IPv6 address and is blocked.',
          { statusCode: 400, errorCode: 'SUBSCRIBER_PROXY_INVALID' }
        );
      }
    }
  }
}

function extractProxyProtocol(rawHost: unknown, rawProtocol?: unknown): 'http' | 'https' {
  const protoStr = String(rawProtocol ?? '').trim().toLowerCase().replace(/:$/, '');
  if (protoStr === 'https') return 'https';
  const hostStr = String(rawHost ?? '').trim().toLowerCase();
  if (hostStr.startsWith('https://')) return 'https';
  return 'http';
}

function sanitizeProxyHost(rawHost: unknown, required: boolean): string {
  let host = String(rawHost ?? '').trim();
  if (!host) {
    if (required) {
      throw new SubscriberProxyError('Proxy Host / Static IP is required.', {
        statusCode: 400,
        errorCode: 'SUBSCRIBER_PROXY_INVALID',
      });
    }
    return '';
  }

  // Allow users who paste http://ip or https://host without path
  host = host.replace(/^https?:\/\//i, '').replace(/\/+$/, '');

  if (
    host.length > 253 ||
    /[\s@/?#:<>'"\\]/.test(host) ||
    /[\x00-\x1f\x7f]/.test(host)
  ) {
    throw new SubscriberProxyError(
      'Invalid Proxy Host. Enter a public IPv4 address (e.g., 103.21.58.10) or public hostname without protocol or port.',
      { statusCode: 400, errorCode: 'SUBSCRIBER_PROXY_INVALID' }
    );
  }

  const ipVersion = net.isIP(host);
  const validHostname =
    ipVersion === 4 ||
    /^[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(\.[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)+$/.test(
      host
    );

  if (!validHostname || isBlockedHostname(host)) {
    throw new SubscriberProxyError(
      'Proxy Host must be a valid public IPv4 address or public domain (private, loopback, and internal hosts are blocked).',
      { statusCode: 400, errorCode: 'SUBSCRIBER_PROXY_INVALID' }
    );
  }

  return host;
}

function sanitizeProxyPort(rawPort: unknown, required: boolean): number | null {
  const str = String(rawPort ?? '').trim();
  if (!str) {
    if (required) {
      throw new SubscriberProxyError('Proxy Port is required (1–65535).', {
        statusCode: 400,
        errorCode: 'SUBSCRIBER_PROXY_INVALID',
      });
    }
    return null;
  }
  const num = Number(str);
  if (!Number.isInteger(num) || num < 1 || num > 65535) {
    throw new SubscriberProxyError('Proxy Port must be a whole number between 1 and 65535.', {
      statusCode: 400,
      errorCode: 'SUBSCRIBER_PROXY_INVALID',
    });
  }
  return num;
}

function sanitizeProxyCredential(rawVal: unknown, fieldLabel: string): string {
  const val = String(rawVal ?? '').trim();
  if (val.length > 256 || /[\r\n\x00]/.test(val)) {
    throw new SubscriberProxyError(`${fieldLabel} contains invalid characters or exceeds 256 characters.`, {
      statusCode: 400,
      errorCode: 'SUBSCRIBER_PROXY_INVALID',
    });
  }
  return val;
}

function maskProxySecretsInMessage(rawMessage: string, secrets: string[]): string {
  let msg = String(rawMessage || 'Proxy connection error');
  // Strip any embedded user:pass@ in URLs
  msg = msg.replace(/(https?:\/\/)[^@\s/]+@/gi, '$1***:***@');
  for (const s of secrets) {
    if (s && s.length >= 2) {
      msg = msg.split(s).join('***');
      const encoded = encodeURIComponent(s);
      if (encoded && encoded !== s) {
        msg = msg.split(encoded).join('***');
      }
    }
  }
  return msg.slice(0, 320);
}

function describeProxyNetworkError(err: unknown, secrets: string[]): string {
  const e = err as any;
  const status = e?.response?.status;
  if (status === 407) {
    return 'Proxy authentication failed (HTTP 407). Verify your Proxy Username and Proxy Password.';
  }
  const code = String(e?.code || e?.cause?.code || '').toUpperCase();
  if (code === 'ECONNREFUSED') {
    return 'Proxy connection refused (ECONNREFUSED). Verify Proxy Host and Port.';
  }
  if (code === 'ETIMEDOUT' || code === 'ECONNABORTED') {
    return 'Proxy connection timed out. Check if the static proxy server is reachable and active.';
  }
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') {
    return 'Proxy hostname could not be resolved. Check your Proxy Host.';
  }
  if (code === 'ECONNRESET') {
    return 'Proxy closed the connection unexpectedly (ECONNRESET). Check credentials or IP allowlist on your proxy provider.';
  }
  const rawMsg =
    e?.message || e?.cause?.message || (status ? `Proxy returned HTTP ${status}` : 'Unable to connect through proxy');
  return maskProxySecretsInMessage(String(rawMsg), secrets);
}

function buildProxyAgentFromConfig(cfg: SubscriberProxyStoredRecord): HttpsProxyAgent<string> {
  const protocol: 'http' | 'https' = cfg.proxy_protocol === 'https' ? 'https' : 'http';
  const host = sanitizeProxyHost(cfg.proxy_host, true);
  const port = sanitizeProxyPort(cfg.proxy_port, true)!;
  const user = sanitizeProxyCredential(cfg.proxy_user, 'Proxy Username');
  const pass = sanitizeProxyCredential(cfg.proxy_pass, 'Proxy Password');
  if (!user || !pass) {
    throw new SubscriberProxyError(
      'Your Static IP Proxy is enabled, but Proxy Username or Proxy Password is missing.',
      { statusCode: 400, errorCode: 'SUBSCRIBER_PROXY_INCOMPLETE' }
    );
  }
  const proxyUrl = `${protocol}://${encodeURIComponent(user)}:${encodeURIComponent(pass)}@${host}:${port}`;
  const parsed = new URL(proxyUrl);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new SubscriberProxyError('Only HTTP and HTTPS proxy URLs are supported.', {
      statusCode: 400,
      errorCode: 'SUBSCRIBER_PROXY_INVALID',
    });
  }
  return new HttpsProxyAgent(parsed.toString());
}

function toPublicView(record: SubscriberProxyStoredRecord): SubscriberProxyPublicView {
  return {
    proxy_host: record.proxy_host,
    proxy_port: record.proxy_port,
    proxy_user: record.proxy_user,
    has_password: Boolean(record.proxy_pass && record.proxy_pass.length > 0),
    proxy_enabled: Boolean(record.proxy_enabled),
    proxy_verified_ip: record.proxy_verified_ip,
    proxy_updated_at: record.proxy_updated_at,
  };
}

function parseStoredProxyFields(
  docId: string,
  data: Record<string, any> | undefined
): SubscriberProxyStoredRecord {
  const raw = data && typeof data === 'object' ? data : {};
  const portRaw = raw.proxy_port;
  const parsedPort =
    typeof portRaw === 'number' && Number.isInteger(portRaw) && portRaw >= 1 && portRaw <= 65535
      ? portRaw
      : typeof portRaw === 'string' && /^\d+$/.test(portRaw.trim())
      ? (() => {
          const n = Number(portRaw.trim());
          return n >= 1 && n <= 65535 ? n : null;
        })()
      : null;

  const rawHostStr = typeof raw.proxy_host === 'string' ? raw.proxy_host.trim() : '';
  const proxyProtocol = extractProxyProtocol(rawHostStr, raw.proxy_protocol);
  const cleanHost = rawHostStr.replace(/^https?:\/\//i, '').replace(/\/+$/, '');
  const cleanUser = typeof raw.proxy_user === 'string' ? raw.proxy_user.trim() : '';
  const cleanPass = typeof raw.proxy_pass === 'string' ? raw.proxy_pass.trim() : '';
  const hasAllFourFields = Boolean(cleanHost && parsedPort && cleanUser && cleanPass);

  // Route through proxy whenever explicitly enabled OR all 4 proxy fields are saved without explicit false
  const effectiveEnabled =
    raw.proxy_enabled === true
      ? true
      : raw.proxy_enabled === false
      ? false
      : hasAllFourFields;

  return {
    docId,
    proxy_protocol: proxyProtocol,
    proxy_host: cleanHost,
    proxy_port: parsedPort,
    proxy_user: cleanUser,
    proxy_pass: cleanPass,
    proxy_enabled: effectiveEnabled,
    proxy_verified_ip:
      typeof raw.proxy_verified_ip === 'string' && raw.proxy_verified_ip.trim()
        ? raw.proxy_verified_ip.trim()
        : null,
    proxy_updated_at: toIsoTimestamp(raw.proxy_updated_at),
  };
}

/**
 * Resolves the canonical Firestore document reference for ONLY the authenticated subscriber.
 * Uses their existing `subscribers/{approvedId}` document when present, falling back to
 * an email lookup in `subscribers` or a deterministic per-email document ID.
 */
async function resolveSubscriberFirestoreDocRef(emailRaw: string): Promise<{
  docId: string;
  docRef: DocumentReference;
}> {
  const cleanEmail = normalizeEmail(emailRaw);
  if (!cleanEmail) {
    throw new SubscriberProxyError('Authenticated subscriber email is required.', {
      statusCode: 401,
      errorCode: 'SUBSCRIBER_PROXY_INVALID',
    });
  }

  const firestore = getAdminFirestore();

  // 1. Check local SQLite Approved_Emails mapping (matches `subscriptionService.buildFirestoreSubscriberDoc`)
  try {
    const sqlite = getDb();
    const row = sqlite
      .prepare('SELECT id FROM Approved_Emails WHERE LOWER(email) = LOWER(?) LIMIT 1')
      .get(cleanEmail) as { id?: string } | undefined;
    if (row?.id) {
      const docId = sanitizeDocId(row.id);
      return {
        docId,
        docRef: firestore.collection(SUBSCRIBERS_COLLECTION).doc(docId),
      };
    }
  } catch {
    // Non-fatal: continue to Firestore lookup
  }

  // 2. Fallback: look up existing document by exact email match in Firestore `subscribers`
  const byEmailSnap = await firestore
    .collection(SUBSCRIBERS_COLLECTION)
    .where('email', '==', cleanEmail)
    .limit(1)
    .get();

  if (!byEmailSnap.empty) {
    const existingDoc = byEmailSnap.docs[0];
    return {
      docId: existingDoc.id,
      docRef: existingDoc.ref,
    };
  }

  // 3. Deterministic isolated doc ID scoped to this subscriber's email
  const fallbackId = `sub_${crypto.createHash('sha256').update(cleanEmail).digest('hex').slice(0, 24)}`;
  return {
    docId: fallbackId,
    docRef: firestore.collection(SUBSCRIBERS_COLLECTION).doc(fallbackId),
  };
}

async function readSubscriberProxyFromFirestore(
  emailRaw: string
): Promise<{ docRef: DocumentReference; record: SubscriberProxyStoredRecord }> {
  const cleanEmail = normalizeEmail(emailRaw);
  try {
    const { docId, docRef } = await resolveSubscriberFirestoreDocRef(cleanEmail);
    const snap = await docRef.get();
    const record = parseStoredProxyFields(docId, snap.exists ? snap.data() : undefined);
    if (record.proxy_enabled) {
      knownProxyEnabledEmails.add(cleanEmail);
    } else {
      knownProxyEnabledEmails.delete(cleanEmail);
    }
    subscriberProxyCache.set(cleanEmail, { fetchedAtMs: Date.now(), record });
    return { docRef, record };
  } catch (err: any) {
    if (err instanceof SubscriberProxyError) throw err;
    if (err instanceof FirestorePersistenceError) {
      throw new SubscriberProxyError(err.message, {
        statusCode: err.statusCode,
        errorCode: 'SUBSCRIBER_PROXY_FIRESTORE_ERROR',
      });
    }
    const rawMsg = err instanceof Error ? err.message : String(err || 'Firestore read failed');
    const isPerm =
      err?.code === 7 ||
      /permission_denied|missing or insufficient permissions|could not load the default credentials/i.test(
        rawMsg
      );
    throw new SubscriberProxyError(
      isPerm
        ? 'Firestore read denied for your subscriber proxy settings. Ensure the server service account has Firestore permissions.'
        : `Failed to read proxy settings from Firestore: ${rawMsg}`,
      {
        statusCode: 503,
        errorCode: 'SUBSCRIBER_PROXY_FIRESTORE_ERROR',
      }
    );
  }
}

export function invalidateSubscriberProxyCache(emailRaw?: string | null): void {
  const cleanEmail = normalizeEmail(emailRaw);
  if (cleanEmail) {
    subscriberProxyCache.delete(cleanEmail);
  }
}

export async function getSubscriberProxyPublic(
  emailRaw: string
): Promise<SubscriberProxyPublicView> {
  const { record } = await readSubscriberProxyFromFirestore(emailRaw);
  return toPublicView(record);
}

export async function saveSubscriberProxy(
  emailRaw: string,
  input: SubscriberProxySaveInput
): Promise<SubscriberProxyPublicView> {
  const cleanEmail = normalizeEmail(emailRaw);
  const { docRef, record: existing } = await readSubscriberProxyFromFirestore(cleanEmail);

  const proxyEnabled =
    typeof input.proxy_enabled === 'boolean' ? input.proxy_enabled : true;

  const hasHostInput = input.proxy_host !== undefined;
  const hasPortInput = input.proxy_port !== undefined;
  const hasUserInput = input.proxy_user !== undefined;

  const rawHost = hasHostInput ? input.proxy_host : existing.proxy_host;
  const rawPort = hasPortInput ? input.proxy_port : existing.proxy_port;
  const rawUser = hasUserInput ? input.proxy_user : existing.proxy_user;
  const newPass = sanitizeProxyCredential(input.proxy_pass ?? '', 'Proxy Password');
  const proxyProtocol = extractProxyProtocol(rawHost, hasHostInput ? undefined : existing.proxy_protocol);

  const host = sanitizeProxyHost(rawHost, proxyEnabled);
  const port = sanitizeProxyPort(rawPort, proxyEnabled);
  const user = sanitizeProxyCredential(rawUser, 'Proxy Username');

  if (proxyEnabled) {
    if (!user) {
      throw new SubscriberProxyError('Proxy Username is required when Static Proxy is enabled.', {
        statusCode: 400,
        errorCode: 'SUBSCRIBER_PROXY_INVALID',
      });
    }
    const effectivePass = newPass || existing.proxy_pass;
    if (!effectivePass) {
      throw new SubscriberProxyError('Proxy Password is required when Static Proxy is enabled.', {
        statusCode: 400,
        errorCode: 'SUBSCRIBER_PROXY_INVALID',
      });
    }
  }

  const connectionChanged =
    host !== existing.proxy_host ||
    port !== existing.proxy_port ||
    user !== existing.proxy_user ||
    newPass.length > 0;

  const mergePayload: Record<string, unknown> = {
    proxy_protocol: proxyProtocol,
    proxy_host: host,
    proxy_port: port,
    proxy_user: user,
    proxy_enabled: proxyEnabled,
    proxy_updated_at: FieldValue.serverTimestamp(),
  };

  // Only update proxy_pass if a new non-empty value is provided
  if (newPass.length > 0) {
    mergePayload.proxy_pass = newPass;
  }

  if (connectionChanged) {
    mergePayload.proxy_verified_ip = null;
  }

  try {
    await docRef.set(mergePayload, { merge: true });
  } catch (err: any) {
    const rawMsg = err instanceof Error ? err.message : String(err || 'Firestore write failed');
    const isPerm =
      err?.code === 7 ||
      /permission_denied|missing or insufficient permissions|could not load the default credentials/i.test(
        rawMsg
      );
    throw new SubscriberProxyError(
      isPerm
        ? 'Firestore write denied while saving your proxy settings. Ensure the server service account has Firestore write permissions.'
        : `Failed to save proxy settings to Firestore: ${rawMsg}`,
      {
        statusCode: 503,
        errorCode: 'SUBSCRIBER_PROXY_FIRESTORE_ERROR',
      }
    );
  }

  invalidateSubscriberProxyCache(cleanEmail);
  const { record: updated } = await readSubscriberProxyFromFirestore(cleanEmail);
  return toPublicView(updated);
}

export async function verifySubscriberProxyIp(
  emailRaw: string
): Promise<SubscriberProxyVerifyResult> {
  const cleanEmail = normalizeEmail(emailRaw);
  const { docRef, record } = await readSubscriberProxyFromFirestore(cleanEmail);

  const missingFields: string[] = [];
  if (!record.proxy_host) missingFields.push('Proxy Host');
  if (!record.proxy_port) missingFields.push('Proxy Port');
  if (!record.proxy_user) missingFields.push('Proxy Username');
  if (!record.proxy_pass) missingFields.push('Proxy Password');

  if (missingFields.length > 0) {
    return {
      success: false,
      error: `Please save your complete proxy details first (missing: ${missingFields.join(', ')}).`,
    };
  }

  let httpsAgent: HttpsProxyAgent<string>;
  try {
    await assertResolvedProxyHostIsPublic(record.proxy_host);
    httpsAgent = buildProxyAgentFromConfig(record);
  } catch (err: any) {
    return {
      success: false,
      error: err?.message || 'Invalid proxy configuration.',
    };
  }

  const secrets = [record.proxy_pass, record.proxy_user];
  try {
    const response = await axios.get(IPIFY_VERIFY_URL, {
      httpsAgent,
      proxy: false,
      timeout: 12000,
      maxRedirects: 0,
      headers: {
        Accept: 'application/json',
        'User-Agent': 'Profitbull-ProxyVerify/1.0',
      },
    });

    const outboundIp = String(response?.data?.ip || '').trim();
    if (!outboundIp || net.isIP(outboundIp) === 0) {
      return {
        success: false,
        error: 'Proxy connected, but IP verification endpoint did not return a valid IP address.',
      };
    }

    await docRef.set(
      {
        proxy_verified_ip: outboundIp,
        proxy_updated_at: FieldValue.serverTimestamp(),
      },
      { merge: true }
    );

    invalidateSubscriberProxyCache(cleanEmail);
    const refreshed = await readSubscriberProxyFromFirestore(cleanEmail).catch(() => null);

    return {
      success: true,
      outbound_ip: outboundIp,
      proxy_verified_ip: outboundIp,
      proxy_updated_at: refreshed?.record.proxy_updated_at || new Date().toISOString(),
    };
  } catch (err: any) {
    const cleanReason = describeProxyNetworkError(err, secrets);
    console.error(`[SUBSCRIBER_PROXY][VERIFY_FAILED] ${cleanEmail}: ${cleanReason}`);
    return {
      success: false,
      error: cleanReason,
    };
  }
}

/**
 * Minimal outbound SmartAPI routing hook for subscribers.
 * - If subscriber has `proxy_enabled === true` in Firestore:
 *     - Routes the SmartAPI request through `HttpsProxyAgent` (`proxy: false`).
 *     - Fail-closed: if any of the 4 fields is missing/invalid or the proxy fails to connect,
 *       throws `SubscriberProxyError` and NEVER falls back to the shared Cloud Run IP.
 * - If `proxy_enabled` is false or not set:
 *     - Returns `{ handled: false }` so existing SmartAPI routing runs untouched.
 */
export async function dispatchSmartApiThroughSubscriberProxyIfEnabled(params: {
  subscriberEmail: string;
  targetUrl: string;
  method?: 'GET' | 'POST';
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
}): Promise<
  | { handled: false }
  | { handled: true; ok: boolean; status: number; rawText: string; outboundIpUsed: string | null }
> {
  const cleanEmail = normalizeEmail(params.subscriberEmail);
  if (!cleanEmail) {
    return { handled: false };
  }

  let record: SubscriberProxyStoredRecord | null = null;
  const cached = subscriberProxyCache.get(cleanEmail);
  if (cached && Date.now() - cached.fetchedAtMs <= PROXY_CACHE_TTL_MS) {
    record = cached.record;
  } else {
    try {
      const fresh = await readSubscriberProxyFromFirestore(cleanEmail);
      record = fresh.record;
    } catch (err: any) {
      // Fail-closed if this subscriber is known to have static proxy enabled
      if (knownProxyEnabledEmails.has(cleanEmail)) {
        const msg =
          'Your dedicated Static IP Proxy is enabled, but proxy settings could not be verified from Firestore. Order blocked (fail-closed — shared server IP fallback prevented).';
        console.error(`[SUBSCRIBER_PROXY][FAIL_CLOSED] ${cleanEmail}: ${err?.message || msg}`);
        throw new SubscriberProxyError(msg, {
          statusCode: 503,
          errorCode: 'SUBSCRIBER_PROXY_FIRESTORE_ERROR',
        });
      }
      // If Firestore is not accessible for a user without a configured static proxy,
      // leave existing behavior untouched so current users aren't disrupted.
      return { handled: false };
    }
  }

  if (!record || record.proxy_enabled !== true) {
    return { handled: false };
  }

  // Fail-closed check: all 4 fields must be present and valid
  const missing: string[] = [];
  if (!record.proxy_host) missing.push('proxy_host');
  if (!record.proxy_port) missing.push('proxy_port');
  if (!record.proxy_user) missing.push('proxy_user');
  if (!record.proxy_pass) missing.push('proxy_pass');

  if (missing.length > 0) {
    const msg = `Static Proxy is enabled for your account, but required proxy fields are missing (${missing.join(', ')}). Order blocked to prevent fallback to shared server IP — update "My Static IP / Proxy Settings".`;
    console.error(`[SUBSCRIBER_PROXY][BLOCKED_INCOMPLETE] ${cleanEmail}: ${msg}`);
    throw new SubscriberProxyError(msg, {
      statusCode: 400,
      errorCode: 'SUBSCRIBER_PROXY_INCOMPLETE',
    });
  }

  let httpsAgent: HttpsProxyAgent<string>;
  try {
    await assertResolvedProxyHostIsPublic(record.proxy_host);
    httpsAgent = buildProxyAgentFromConfig(record);
  } catch (err: any) {
    const msg = `Static Proxy configuration is invalid (${err?.message || 'invalid host/port'}). Order blocked to prevent fallback to shared server IP.`;
    console.error(`[SUBSCRIBER_PROXY][BLOCKED_INVALID] ${cleanEmail}: ${msg}`);
    throw new SubscriberProxyError(msg, {
      statusCode: 400,
      errorCode: 'SUBSCRIBER_PROXY_INCOMPLETE',
    });
  }

  const requestHeaders: Record<string, string> = {
    'User-Agent': 'Profitbull-Backend/1.0',
  };
  for (const [k, v] of Object.entries(params.headers || {})) {
    // Strip inherited server outbound IP so Angel One never sees the default Cloud Run IP
    if (k.toLowerCase() === 'x-clientpublicip') continue;
    requestHeaders[k] = v;
  }

  // Align Angel One X-ClientPublicIP header with the subscriber's dedicated static IPv4 when known
  const dedicatedIp =
    record.proxy_verified_ip && net.isIP(record.proxy_verified_ip) === 4
      ? record.proxy_verified_ip
      : net.isIP(record.proxy_host) === 4
      ? record.proxy_host
      : null;
  if (dedicatedIp) {
    requestHeaders['X-ClientPublicIP'] = dedicatedIp;
  }

  const secrets = [record.proxy_pass, record.proxy_user];
  try {
    const response = await axios.request<string>({
      url: params.targetUrl,
      method: params.method || 'GET',
      headers: requestHeaders,
      data: params.body,
      httpsAgent,
      proxy: false,
      maxRedirects: 0,
      timeout: Math.max(9000, params.timeoutMs || 12000),
      responseType: 'text',
      transformResponse: [(data) => (typeof data === 'string' ? data : data == null ? '' : String(data))],
      validateStatus: () => true,
    });

    const status = response.status || 0;
    const rawText = typeof response.data === 'string' ? response.data : String(response.data ?? '');
    return {
      handled: true,
      ok: status >= 200 && status < 300,
      status,
      rawText,
      outboundIpUsed: dedicatedIp,
    };
  } catch (err: any) {
    const cleanReason = describeProxyNetworkError(err, secrets);
    const msg = `Dedicated Static Proxy connection failed (${cleanReason}). Request/order blocked (fail-closed — shared Cloud Run server IP fallback is disabled).`;
    console.error(
      `[SUBSCRIBER_PROXY][FAIL_CLOSED_CONNECT] ${cleanEmail} -> ${params.targetUrl}: ${cleanReason}`
    );
    throw new SubscriberProxyError(msg, {
      statusCode: 502,
      errorCode: 'SUBSCRIBER_PROXY_CONNECTION_FAILED',
    });
  }
}
