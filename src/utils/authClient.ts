const AUTH_TOKEN_STORAGE_KEY = 'nse_auth_token';
const ADMIN_SESSION_STORAGE_KEY = 'pb_admin_session';
const DEVICE_ID_STORAGE_KEY = 'nse_device_id';
const VALID_JWT_RE = /^[A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]+$/;
const VALID_DEVICE_ID_RE = /^[A-Za-z0-9._\-]{8,64}$/;

export interface StoredAdminSession {
  authenticated: true;
  isAdmin: true;
  role: 'ADMIN';
  accessLevel: 'ADMIN_FULL';
  email: string;
  fullName: string;
  loggedInAt: string;
}

export function getStoredAdminSession(): StoredAdminSession | null {
  try {
    if (typeof window === 'undefined') return null;
    const raw = window.localStorage.getItem(ADMIN_SESSION_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (
      parsed &&
      parsed.authenticated === true &&
      (parsed.isAdmin === true || parsed.role === 'ADMIN') &&
      typeof parsed.email === 'string' &&
      parsed.email.trim().length > 0
    ) {
      return {
        authenticated: true,
        isAdmin: true,
        role: 'ADMIN',
        accessLevel: 'ADMIN_FULL',
        email: parsed.email.trim().toLowerCase(),
        fullName:
          typeof parsed.fullName === 'string' && parsed.fullName.trim()
            ? parsed.fullName.trim()
            : 'Administrator',
        loggedInAt:
          typeof parsed.loggedInAt === 'string' && parsed.loggedInAt
            ? parsed.loggedInAt
            : new Date().toISOString(),
      };
    }
    window.localStorage.removeItem(ADMIN_SESSION_STORAGE_KEY);
    return null;
  } catch {
    return null;
  }
}

export function setStoredAdminSession(session: StoredAdminSession | null): void {
  try {
    if (typeof window === 'undefined') return;
    if (session && session.email) {
      window.localStorage.setItem(ADMIN_SESSION_STORAGE_KEY, JSON.stringify(session));
    } else {
      window.localStorage.removeItem(ADMIN_SESSION_STORAGE_KEY);
    }
  } catch {
    // Ignore storage errors
  }
}

export function getOrCreateDeviceId(): string {
  try {
    const existing = localStorage.getItem(DEVICE_ID_STORAGE_KEY);
    const trimmed = existing ? existing.trim() : '';
    if (VALID_DEVICE_ID_RE.test(trimmed)) {
      return trimmed;
    }
    const randomPart =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID().replace(/-/g, '')
        : `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`;
    const nextId = `dev_${randomPart.replace(/[^A-Za-z0-9._\-]/g, '').slice(0, 24)}`;
    localStorage.setItem(DEVICE_ID_STORAGE_KEY, nextId);
    return nextId;
  } catch {
    return `dev_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
  }
}

export function getDeviceLabel(): string {
  if (typeof navigator === 'undefined') return 'Web Browser';
  const ua = navigator.userAgent || '';

  let os = 'Desktop';
  if (/Android/i.test(ua)) os = 'Android';
  else if (/iPhone/i.test(ua)) os = 'iPhone';
  else if (/iPad/i.test(ua)) os = 'iPad';
  else if (/Windows/i.test(ua)) os = 'Windows';
  else if (/Mac OS X|Macintosh/i.test(ua)) os = 'macOS';
  else if (/Linux/i.test(ua)) os = 'Linux';

  let browser = 'Browser';
  if (/Edg\//i.test(ua)) browser = 'Edge';
  else if (/OPR\//i.test(ua) || /Opera/i.test(ua)) browser = 'Opera';
  else if (/Chrome\//i.test(ua) && !/Edg\//i.test(ua)) browser = 'Chrome';
  else if (/Firefox\//i.test(ua)) browser = 'Firefox';
  else if (/Safari\//i.test(ua) && !/Chrome\//i.test(ua)) browser = 'Safari';

  return `${browser} · ${os}`;
}

export function getStoredAuthToken(): string | null {
  try {
    const raw =
      localStorage.getItem(AUTH_TOKEN_STORAGE_KEY) ||
      sessionStorage.getItem(AUTH_TOKEN_STORAGE_KEY);
    if (!raw) return null;
    const cleaned = raw.trim();
    if (!VALID_JWT_RE.test(cleaned)) {
      localStorage.removeItem(AUTH_TOKEN_STORAGE_KEY);
      sessionStorage.removeItem(AUTH_TOKEN_STORAGE_KEY);
      return null;
    }
    return cleaned;
  } catch {
    return null;
  }
}

export function isAuthTokenPersisted(): boolean {
  try {
    if (typeof window === 'undefined') return true;
    if (localStorage.getItem(AUTH_TOKEN_STORAGE_KEY)) return true;
    if (sessionStorage.getItem(AUTH_TOKEN_STORAGE_KEY)) return false;
    return true;
  } catch {
    return true;
  }
}

export function setStoredAuthToken(token: string | null, persist = true): void {
  try {
    if (token) {
      const cleaned = token.trim();
      if (VALID_JWT_RE.test(cleaned)) {
        if (persist) {
          localStorage.setItem(AUTH_TOKEN_STORAGE_KEY, cleaned);
          sessionStorage.removeItem(AUTH_TOKEN_STORAGE_KEY);
        } else {
          sessionStorage.setItem(AUTH_TOKEN_STORAGE_KEY, cleaned);
          localStorage.removeItem(AUTH_TOKEN_STORAGE_KEY);
        }
      }
    } else {
      localStorage.removeItem(AUTH_TOKEN_STORAGE_KEY);
      sessionStorage.removeItem(AUTH_TOKEN_STORAGE_KEY);
      localStorage.removeItem(ADMIN_SESSION_STORAGE_KEY);
    }
  } catch {
    // Ignore storage errors
  }
}

export class ApiResponseParseError extends Error {
  public readonly status: number;
  public readonly isHtmlResponse: boolean;

  constructor(message: string, status: number, isHtmlResponse: boolean) {
    super(message);
    this.name = 'ApiResponseParseError';
    this.status = status;
    this.isHtmlResponse = isHtmlResponse;
  }
}

export async function safeJsonResponse<T = any>(res: Response): Promise<T> {
  const text = await res.text();
  const trimmed = text.trim();
  if (!trimmed) {
    return {} as T;
  }
  const contentType = (res.headers.get('content-type') || '').toLowerCase();
  const looksLikeHtml =
    contentType.includes('text/html') ||
    trimmed.startsWith('<!doctype') ||
    trimmed.startsWith('<!DOCTYPE') ||
    trimmed.startsWith('<html');

  if (looksLikeHtml) {
    throw new ApiResponseParseError(
      `Server is reconnecting (HTTP ${res.status}). Retrying automatically...`,
      res.status,
      true
    );
  }
  try {
    return JSON.parse(trimmed) as T;
  } catch {
    throw new ApiResponseParseError(
      `Unexpected server response (HTTP ${res.status}). Please try again.`,
      res.status,
      false
    );
  }
}

export const SESSION_TERMINATED_EVENT = 'nse-session-terminated';

export type NetworkTier = 'offline' | '2g' | '3g' | '4g' | '5g';

export interface NetworkProfile {
  isOnline: boolean;
  isSlow: boolean;
  saveData: boolean;
  tier: NetworkTier;
  effectiveType: string;
  measuredLatencyMs: number | null;
  recommendedPollMs: number;
  recommendedAdminPollMs: number;
  recommendedSessionPollMs: number;
  recommendedBookPollMs: number;
  recommendedPaperPollMs: number;
  recommendedTimeoutMs: number;
}

interface NavigatorConnectionLike {
  effectiveType?: string;
  type?: string;
  saveData?: boolean;
  downlink?: number;
  rtt?: number;
  addEventListener?: (type: string, listener: () => void) => void;
  removeEventListener?: (type: string, listener: () => void) => void;
}

function getNavigatorConnection(): NavigatorConnectionLike | null {
  if (typeof navigator === 'undefined') return null;
  const nav = navigator as Navigator & {
    connection?: NavigatorConnectionLike;
    mozConnection?: NavigatorConnectionLike;
    webkitConnection?: NavigatorConnectionLike;
  };
  return nav.connection || nav.mozConnection || nav.webkitConnection || null;
}

// EWMA passive latency tracker so iOS Safari / Firefox (without navigator.connection) also adapt to 3G/4G/5G
let ewmaLatencyMs: number | null = null;
let lastNotifiedTier: NetworkTier | null = null;
const profileListeners = new Set<(profile: NetworkProfile) => void>();

function notifyNetworkListenersIfChanged(force = false): void {
  const next = getNetworkProfile();
  if (!force && lastNotifiedTier === next.tier) return;
  lastNotifiedTier = next.tier;
  profileListeners.forEach((cb) => {
    try {
      cb(next);
    } catch {
      // Ignore listener failure
    }
  });
}

function recordApiLatency(durationMs: number): void {
  if (!Number.isFinite(durationMs) || durationMs <= 0 || durationMs > 60_000) return;
  ewmaLatencyMs =
    ewmaLatencyMs === null
      ? durationMs
      : Math.round(ewmaLatencyMs * 0.7 + durationMs * 0.3);
  notifyNetworkListenersIfChanged(false);
}

function resolveNetworkTier(): {
  isOnline: boolean;
  tier: NetworkTier;
  effectiveType: string;
  saveData: boolean;
} {
  const isOnline = typeof navigator !== 'undefined' ? navigator.onLine !== false : true;
  const conn = getNavigatorConnection();
  const effectiveType = (conn?.effectiveType || '4g').toLowerCase();
  const saveData = Boolean(conn?.saveData);
  const downlink = typeof conn?.downlink === 'number' ? conn.downlink : null;
  const rtt = typeof conn?.rtt === 'number' ? conn.rtt : null;

  if (!isOnline) {
    return { isOnline: false, tier: 'offline', effectiveType: 'offline', saveData };
  }

  if (
    saveData ||
    effectiveType === 'slow-2g' ||
    effectiveType === '2g' ||
    (downlink !== null && downlink > 0 && downlink < 0.45) ||
    (ewmaLatencyMs !== null && ewmaLatencyMs >= 1900)
  ) {
    return { isOnline: true, tier: '2g', effectiveType: saveData ? 'save-data' : '2g', saveData };
  }

  if (
    effectiveType === '3g' ||
    (downlink !== null && downlink > 0 && downlink < 2.0) ||
    (rtt !== null && rtt >= 300) ||
    (ewmaLatencyMs !== null && ewmaLatencyMs >= 750)
  ) {
    return { isOnline: true, tier: '3g', effectiveType: '3g', saveData };
  }

  // Detect fast 5G / WiFi vs standard 4G LTE
  const isHighSpeed =
    (downlink !== null && downlink >= 10 && (rtt === null || rtt <= 80)) ||
    (ewmaLatencyMs !== null && ewmaLatencyMs <= 220 && (downlink === null || downlink >= 8));

  return {
    isOnline: true,
    tier: isHighSpeed ? '5g' : '4g',
    effectiveType: isHighSpeed ? '5g' : '4g',
    saveData,
  };
}

export const DEFAULT_AUTO_REFRESH_SEC = 10;
export const AUTO_REFRESH_UPDATED_EVENT = 'pb-auto-refresh-updated';

export function broadcastAutoRefreshInterval(intervalSec: number): void {
  if (typeof window === 'undefined') return;
  const clamped = Math.max(5, Math.min(60, Math.round(Number(intervalSec) || DEFAULT_AUTO_REFRESH_SEC)));
  window.dispatchEvent(
    new CustomEvent(AUTO_REFRESH_UPDATED_EVENT, { detail: { intervalSec: clamped } })
  );
}

export function getNetworkProfile(): NetworkProfile {
  const { isOnline, tier, effectiveType, saveData } = resolveNetworkTier();
  const isSlow = tier === '2g' || tier === '3g';

  const intervalsByTier: Record<
    NetworkTier,
    {
      poll: number;
      admin: number;
      session: number;
      book: number;
      paper: number;
      timeout: number;
    }
  > = {
    offline: { poll: 40_000, admin: 55_000, session: 90_000, book: 35_000, paper: 30_000, timeout: 30_000 },
    '2g': { poll: 40_000, admin: 55_000, session: 90_000, book: 35_000, paper: 30_000, timeout: 35_000 },
    '3g': { poll: 25_000, admin: 35_000, session: 60_000, book: 25_000, paper: 20_000, timeout: 28_000 },
    '4g': { poll: 10_000, admin: 10_000, session: 45_000, book: 10_000, paper: 10_000, timeout: 16_000 },
    '5g': { poll: 10_000, admin: 10_000, session: 40_000, book: 10_000, paper: 10_000, timeout: 12_000 },
  };

  const cfg = intervalsByTier[tier];

  return {
    isOnline,
    isSlow,
    saveData,
    tier,
    effectiveType,
    measuredLatencyMs: ewmaLatencyMs,
    recommendedPollMs: cfg.poll,
    recommendedAdminPollMs: cfg.admin,
    recommendedSessionPollMs: cfg.session,
    recommendedBookPollMs: cfg.book,
    recommendedPaperPollMs: cfg.paper,
    recommendedTimeoutMs: cfg.timeout,
  };
}

export function subscribeNetworkProfile(listener: (profile: NetworkProfile) => void): () => void {
  if (typeof window === 'undefined') return () => {};
  profileListeners.add(listener);
  const notify = () => notifyNetworkListenersIfChanged(true);
  window.addEventListener('online', notify);
  window.addEventListener('offline', notify);
  const conn = getNavigatorConnection();
  conn?.addEventListener?.('change', notify);
  return () => {
    profileListeners.delete(listener);
    window.removeEventListener('online', notify);
    window.removeEventListener('offline', notify);
    conn?.removeEventListener?.('change', notify);
  };
}

// Client-side ETag cache + in-flight GET request coalescing (eliminates duplicate 3G fetches & enables 0-byte 304 polls)
interface EtagCacheEntry {
  etag: string;
  data: any;
  updatedAt: number;
}

const etagCache = new Map<string, EtagCacheEntry>();
const inFlightGetRequests = new Map<string, Promise<Response>>();
let lastEtagCacheToken: string | null = null;

export function clearClientNetworkCaches(): void {
  etagCache.clear();
  inFlightGetRequests.clear();
  lastEtagCacheToken = null;
}

function ensureEtagCacheScopedToToken(token: string | null): void {
  if (token !== lastEtagCacheToken) {
    etagCache.clear();
    lastEtagCacheToken = token;
  }
}

const MARKET_SNAPSHOT_KEY = 'pb_last_market_snapshot_v1';

export function saveMarketSnapshot<T>(scopeKey: string, payload: T): void {
  if (typeof window === 'undefined' || !scopeKey) return;
  try {
    sessionStorage.setItem(
      MARKET_SNAPSHOT_KEY,
      JSON.stringify({ scopeKey, savedAt: Date.now(), payload })
    );
  } catch {
    // Ignore storage quota errors on mobile browsers
  }
}

export function loadMarketSnapshot<T>(scopeKey: string, maxAgeMs = 15 * 60_000): T | null {
  if (typeof window === 'undefined' || !scopeKey) return null;
  try {
    const raw = sessionStorage.getItem(MARKET_SNAPSHOT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (
      parsed?.scopeKey === scopeKey &&
      typeof parsed?.savedAt === 'number' &&
      Date.now() - parsed.savedAt <= maxAgeMs &&
      parsed.payload
    ) {
      return parsed.payload as T;
    }
    return null;
  } catch {
    return null;
  }
}

export function clearMarketSnapshot(): void {
  if (typeof window === 'undefined') return;
  try {
    sessionStorage.removeItem(MARKET_SNAPSHOT_KEY);
  } catch {
    // Ignore storage errors
  }
}

async function fetchWithAdaptiveTimeout(
  input: RequestInfo | URL,
  fetchInit: RequestInit,
  headers: Headers,
  timeoutMs: number
): Promise<Response> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    throw new Error('You are currently offline. Waiting for internet connection...');
  }

  const executeOnce = async (): Promise<Response> => {
    let controller: AbortController | null = null;
    let timeoutId: ReturnType<typeof setTimeout> | null = null;
    let signal = fetchInit.signal;

    if (!signal && timeoutMs > 0 && typeof AbortController !== 'undefined') {
      controller = new AbortController();
      signal = controller.signal;
      timeoutId = setTimeout(() => controller?.abort(), timeoutMs);
    }

    const startedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
    try {
      const res = await fetch(input, {
        cache: 'no-store',
        ...fetchInit,
        signal,
        headers,
      });
      const elapsed =
        (typeof performance !== 'undefined' ? performance.now() : Date.now()) - startedAt;
      if (res.status < 500) {
        recordApiLatency(elapsed);
      }
      return res;
    } catch (err: any) {
      if (err?.name === 'AbortError') {
        recordApiLatency(timeoutMs);
        throw new Error('Network is slow or timed out. Retrying automatically...');
      }
      throw err;
    } finally {
      if (timeoutId) clearTimeout(timeoutId);
    }
  };

  const method = String(fetchInit.method || 'GET').toUpperCase();
  const isIdempotentGet = method === 'GET' || method === 'HEAD';

  try {
    const res = await executeOnce();
    if (isIdempotentGet && (res.status === 502 || res.status === 503 || res.status === 504)) {
      const jitter = Math.floor(Math.random() * 250);
      await new Promise((r) => setTimeout(r, 850 + jitter));
      return await executeOnce();
    }
    return res;
  } catch (err: any) {
    if (isIdempotentGet && typeof navigator !== 'undefined' && navigator.onLine !== false) {
      const baseDelay = getNetworkProfile().isSlow ? 1400 : 750;
      const jitter = Math.floor(Math.random() * 300);
      await new Promise((r) => setTimeout(r, baseDelay + jitter));
      return await executeOnce();
    }
    throw err;
  }
}

export async function publicFetch(
  input: RequestInfo | URL,
  init: RequestInit & { timeoutMs?: number } = {}
): Promise<Response> {
  const profile = getNetworkProfile();
  const { timeoutMs = profile.recommendedTimeoutMs, ...fetchInit } = init;
  const headers = new Headers(fetchInit.headers || {});
  if (!headers.has('Accept')) {
    headers.set('Accept', 'application/json');
  }
  return fetchWithAdaptiveTimeout(input, fetchInit, headers, timeoutMs);
}

export async function authFetch(
  input: RequestInfo | URL,
  init: RequestInit & { timeoutMs?: number } = {}
): Promise<Response> {
  const token = getStoredAuthToken();
  const deviceId = getOrCreateDeviceId();
  const profile = getNetworkProfile();
  const { timeoutMs = profile.recommendedTimeoutMs, ...fetchInit } = init;
  const headers = new Headers(fetchInit.headers || {});
  if (!headers.has('Accept')) {
    headers.set('Accept', 'application/json');
  }
  if (token && VALID_JWT_RE.test(token) && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${token}`);
  }
  if (deviceId && VALID_DEVICE_ID_RE.test(deviceId) && !headers.has('X-Device-Id')) {
    headers.set('X-Device-Id', deviceId);
  }

  const method = String(fetchInit.method || 'GET').toUpperCase();
  const canCoalesce =
    method === 'GET' &&
    typeof input === 'string' &&
    !fetchInit.signal &&
    !headers.has('If-None-Match');
  const coalesceKey = canCoalesce ? `${token || 'anon'}::${input}` : null;

  let response: Response;
  if (coalesceKey && inFlightGetRequests.has(coalesceKey)) {
    const sharedRes = await inFlightGetRequests.get(coalesceKey)!;
    response = sharedRes.clone();
  } else if (coalesceKey) {
    const pending = fetchWithAdaptiveTimeout(input, fetchInit, headers, timeoutMs).finally(() => {
      inFlightGetRequests.delete(coalesceKey);
    });
    inFlightGetRequests.set(coalesceKey, pending);
    const sharedRes = await pending;
    response = sharedRes.clone();
  } else {
    response = await fetchWithAdaptiveTimeout(input, fetchInit, headers, timeoutMs);
  }

  if (
    typeof window !== 'undefined' &&
    token &&
    (response.status === 401 || response.status === 403)
  ) {
    const isActiveAdminSession = Boolean(getStoredAdminSession());
    try {
      const cloned = response.clone();
      const body = await safeJsonResponse(cloned);
      const code = body?.errorCode;
      if (isActiveAdminSession) {
        // Admin sessions stay logged in until Admin manually clicks Logout
        if (code === 'ADMIN_MANUAL_LOGOUT') {
          clearClientNetworkCaches();
          clearMarketSnapshot();
          window.dispatchEvent(
            new CustomEvent(SESSION_TERMINATED_EVENT, {
              detail: {
                errorCode: code,
                error: body?.error || null,
              },
            })
          );
        }
      } else if (
        response.status === 401 ||
        code === 'EMAIL_NOT_APPROVED' ||
        code === 'SUBSCRIPTION_EXPIRED' ||
        code === 'SUBSCRIPTION_REQUIRED'
      ) {
        clearClientNetworkCaches();
        clearMarketSnapshot();
        window.dispatchEvent(
          new CustomEvent(SESSION_TERMINATED_EVENT, {
            detail: {
              errorCode: code || 'SESSION_TERMINATED',
              error: body?.error || null,
            },
          })
        );
      }
    } catch {
      if (!isActiveAdminSession && response.status === 401) {
        clearClientNetworkCaches();
        clearMarketSnapshot();
        window.dispatchEvent(
          new CustomEvent(SESSION_TERMINATED_EVENT, {
            detail: { errorCode: 'SESSION_TERMINATED', error: null },
          })
        );
      }
    }
  }

  return response;
}

export interface ConditionalJsonResult<T> {
  res: Response;
  status: number;
  ok: boolean;
  notModified: boolean;
  data: T | null;
}

/**
 * Conditional GET helper that attaches If-None-Match from the in-memory ETag store
 * so unchanged polling responses transfer 0 bytes (HTTP 304) across 3G/4G/5G networks.
 */
export async function authFetchJsonWithEtag<T = any>(
  url: string,
  init: RequestInit & { timeoutMs?: number; bypassEtag?: boolean } = {}
): Promise<ConditionalJsonResult<T>> {
  const token = getStoredAuthToken();
  ensureEtagCacheScopedToToken(token);
  const { bypassEtag = false, ...restInit } = init;
  const cacheKey = url;
  const cached = !bypassEtag ? etagCache.get(cacheKey) : undefined;
  const headers = new Headers(restInit.headers || {});
  if (cached?.etag && !headers.has('If-None-Match')) {
    headers.set('If-None-Match', cached.etag);
  }

  const res = await authFetch(url, {
    ...restInit,
    method: 'GET',
    headers,
  });

  if (res.status === 304 && cached) {
    cached.updatedAt = Date.now();
    return {
      res,
      status: 304,
      ok: true,
      notModified: true,
      data: cached.data as T,
    };
  }

  if (!res.ok) {
    return {
      res,
      status: res.status,
      ok: false,
      notModified: false,
      data: null,
    };
  }

  const data = await safeJsonResponse<T>(res);
  const etag = res.headers.get('etag');
  if (etag) {
    if (etagCache.size >= 40) {
      const oldestKey = etagCache.keys().next().value;
      if (oldestKey) etagCache.delete(oldestKey);
    }
    etagCache.set(cacheKey, { etag, data, updatedAt: Date.now() });
  }
  return {
    res,
    status: res.status,
    ok: true,
    notModified: false,
    data,
  };
}

// Shared singleton Admin SSE hub (prevents multiple simultaneous EventSource connections in Admin tabs)
export interface AdminRealtimeEventPayload {
  eventType: 'connected' | 'sync';
  data: any;
}

type AdminEventListener = (payload: AdminRealtimeEventPayload) => void;

const adminListeners = new Set<AdminEventListener>();
let sharedAdminEs: EventSource | null = null;
let sharedAdminToken: string | null = null;
let pagehideBound = false;

function teardownAdminEventSource(): void {
  if (sharedAdminEs) {
    try {
      sharedAdminEs.close();
    } catch {
      // Ignore close error
    }
    sharedAdminEs = null;
    sharedAdminToken = null;
  }
}

export function subscribeAdminEvents(listener: AdminEventListener): () => void {
  if (typeof window === 'undefined' || typeof EventSource === 'undefined') {
    return () => {};
  }

  const token = getStoredAuthToken();
  if (!token) {
    return () => {};
  }

  adminListeners.add(listener);

  if (!pagehideBound) {
    pagehideBound = true;
    window.addEventListener('pagehide', teardownAdminEventSource);
  }

  if (!sharedAdminEs || sharedAdminToken !== token || sharedAdminEs.readyState === EventSource.CLOSED) {
    teardownAdminEventSource();
    try {
      const es = new EventSource(`/api/admin/events?token=${encodeURIComponent(token)}`);
      sharedAdminEs = es;
      sharedAdminToken = token;

      es.addEventListener('connected', (evt) => {
        let parsed: any = {};
        try {
          parsed = JSON.parse((evt as MessageEvent).data);
        } catch {
          parsed = {};
        }
        adminListeners.forEach((cb) => {
          try {
            cb({ eventType: 'connected', data: parsed });
          } catch {
            // Ignore listener error
          }
        });
      });

      es.addEventListener('sync', (evt) => {
        let parsed: any = {};
        try {
          parsed = JSON.parse((evt as MessageEvent).data);
        } catch {
          parsed = {};
        }
        adminListeners.forEach((cb) => {
          try {
            cb({ eventType: 'sync', data: parsed });
          } catch {
            // Ignore listener error
          }
        });
      });
    } catch {
      teardownAdminEventSource();
    }
  }

  return () => {
    adminListeners.delete(listener);
    if (adminListeners.size === 0) {
      teardownAdminEventSource();
    }
  };
}

