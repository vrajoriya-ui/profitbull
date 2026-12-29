import crypto from 'crypto';
import { FieldValue } from 'firebase-admin/firestore';
import { getAdminFirestore, APP_CONFIG_COLLECTION } from './firebaseAdminFirestore';
import { decryptSensitivePayload, encryptSensitivePayload } from './security';
import { getDb } from './db';

export const BROKER_PERSISTENT_SESSIONS_COLLECTION = 'broker_persistent_sessions';
export const ADMIN_PERSISTENT_SESSION_ID = 'admin_primary';

export interface PersistentBrokerSessionDoc {
  accountKey: string;
  role: 'ADMIN' | 'SUBSCRIBER';
  email: string;
  clientCode: string;
  brokerName: string;
  apiKeyEnc: string | null;
  mpinEnc: string | null;
  totpSecretEnc: string | null;
  jwtTokenEnc: string | null;
  refreshTokenEnc: string | null;
  feedTokenEnc: string | null;
  keepAliveOnLogout: boolean;
  autoTradeEnabled: boolean;
  isConnected: boolean;
  accountName: string | null;
  lastLoginAt: string | null;
  lastRefreshAt: string | null;
  lastVerifiedAt: string | null;
  lastError: string | null;
  updatedAt: string;
}

export interface DecryptedPersistentBrokerSession {
  accountKey: string;
  role: 'ADMIN' | 'SUBSCRIBER';
  email: string;
  clientCode: string;
  brokerName: string;
  apiKey: string;
  mpin: string;
  totpSecret: string;
  jwtToken: string | null;
  refreshToken: string | null;
  feedToken: string | null;
  keepAliveOnLogout: boolean;
  autoTradeEnabled: boolean;
  isConnected: boolean;
  accountName: string | null;
  lastLoginAt: string | null;
  lastRefreshAt: string | null;
  lastVerifiedAt: string | null;
  lastError: string | null;
  updatedAt: string;
}

const WATCHDOG_INTERVAL_MS = 10 * 60 * 1000; // 10 minutes
const TOKEN_STALE_AGE_MS = 18 * 60 * 60 * 1000; // 18 hours (Angel One JWTs expire daily early morning)
const FIRESTORE_PERMISSION_BACKOFF_MS = 30 * 60 * 1000; // 30 minutes backoff on PERMISSION_DENIED

let watchdogTimer: ReturnType<typeof setInterval> | null = null;
let watchdogInFlight = false;
let sqliteTableReady = false;
let firestorePermissionBackoffUntilMs = 0;
let firestorePermissionLoggedOnce = false;

function isPermissionDeniedError(err: any): boolean {
  const code = err?.code;
  const msg = String(err?.message || '');
  return (
    code === 7 ||
    code === 'permission-denied' ||
    code === 'PERMISSION_DENIED' ||
    /PERMISSION_DENIED|Missing or insufficient permissions/i.test(msg)
  );
}

function shouldAttemptFirestore(): boolean {
  return Date.now() >= firestorePermissionBackoffUntilMs;
}

function handleFirestoreAccessError(context: string, err: any): void {
  if (isPermissionDeniedError(err)) {
    firestorePermissionBackoffUntilMs = Date.now() + FIRESTORE_PERMISSION_BACKOFF_MS;
    if (!firestorePermissionLoggedOnce) {
      firestorePermissionLoggedOnce = true;
      console.log(
        `[SESSION_PERSIST][FALLBACK] Firestore Admin SDK returned PERMISSION_DENIED during ${context}; using encrypted local SQLite store for this runtime.`
      );
    }
    return;
  }
  console.warn(
    `[SESSION_PERSIST][FAILED] context=${context} reason=${err?.message || String(err)}`
  );
}

function ensurePersistentSessionsTable(): void {
  if (sqliteTableReady) return;
  try {
    const db = getDb();
    db.exec(`
      CREATE TABLE IF NOT EXISTS Persistent_Broker_Sessions (
        account_key TEXT PRIMARY KEY,
        role TEXT NOT NULL DEFAULT 'SUBSCRIBER',
        email TEXT NOT NULL DEFAULT '',
        client_code TEXT NOT NULL,
        broker_name TEXT NOT NULL DEFAULT 'Angel One SmartAPI',
        api_key_enc TEXT,
        mpin_enc TEXT,
        totp_secret_enc TEXT,
        jwt_token_enc TEXT,
        refresh_token_enc TEXT,
        feed_token_enc TEXT,
        keep_alive_on_logout INTEGER NOT NULL DEFAULT 1,
        auto_trade_enabled INTEGER NOT NULL DEFAULT 0,
        is_connected INTEGER NOT NULL DEFAULT 0,
        account_name TEXT,
        last_login_at TEXT,
        last_refresh_at TEXT,
        last_verified_at TEXT,
        last_error TEXT,
        updated_at TEXT NOT NULL
      );
    `);
    sqliteTableReady = true;
  } catch {
    // Non-fatal during early boot
  }
}

function savePatchToSqlite(patch: Record<string, any>): void {
  try {
    ensurePersistentSessionsTable();
    const db = getDb();
    const existing = db
      .prepare(`SELECT * FROM Persistent_Broker_Sessions WHERE account_key = ? LIMIT 1`)
      .get(patch.accountKey) as Record<string, any> | undefined;

    const merged = {
      account_key: patch.accountKey,
      role: patch.role ?? existing?.role ?? 'SUBSCRIBER',
      email: patch.email ?? existing?.email ?? '',
      client_code: patch.clientCode ?? existing?.client_code ?? '',
      broker_name: patch.brokerName ?? existing?.broker_name ?? 'Angel One SmartAPI',
      api_key_enc: 'apiKeyEnc' in patch ? patch.apiKeyEnc : existing?.api_key_enc ?? null,
      mpin_enc: 'mpinEnc' in patch ? patch.mpinEnc : existing?.mpin_enc ?? null,
      totp_secret_enc:
        'totpSecretEnc' in patch ? patch.totpSecretEnc : existing?.totp_secret_enc ?? null,
      jwt_token_enc: 'jwtTokenEnc' in patch ? patch.jwtTokenEnc : existing?.jwt_token_enc ?? null,
      refresh_token_enc:
        'refreshTokenEnc' in patch ? patch.refreshTokenEnc : existing?.refresh_token_enc ?? null,
      feed_token_enc:
        'feedTokenEnc' in patch ? patch.feedTokenEnc : existing?.feed_token_enc ?? null,
      keep_alive_on_logout:
        'keepAliveOnLogout' in patch
          ? patch.keepAliveOnLogout
            ? 1
            : 0
          : existing?.keep_alive_on_logout ?? 1,
      auto_trade_enabled:
        'autoTradeEnabled' in patch
          ? patch.autoTradeEnabled
            ? 1
            : 0
          : existing?.auto_trade_enabled ?? 0,
      is_connected:
        'isConnected' in patch ? (patch.isConnected ? 1 : 0) : existing?.is_connected ?? 0,
      account_name: 'accountName' in patch ? patch.accountName : existing?.account_name ?? null,
      last_login_at: 'lastLoginAt' in patch ? patch.lastLoginAt : existing?.last_login_at ?? null,
      last_refresh_at:
        'lastRefreshAt' in patch ? patch.lastRefreshAt : existing?.last_refresh_at ?? null,
      last_verified_at:
        'lastVerifiedAt' in patch ? patch.lastVerifiedAt : existing?.last_verified_at ?? null,
      last_error: 'lastError' in patch ? patch.lastError : existing?.last_error ?? null,
      updated_at: patch.updatedAt || new Date().toISOString(),
    };

    if (!merged.client_code) return;

    db.prepare(
      `INSERT INTO Persistent_Broker_Sessions (
         account_key, role, email, client_code, broker_name,
         api_key_enc, mpin_enc, totp_secret_enc,
         jwt_token_enc, refresh_token_enc, feed_token_enc,
         keep_alive_on_logout, auto_trade_enabled, is_connected,
         account_name, last_login_at, last_refresh_at, last_verified_at, last_error, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(account_key) DO UPDATE SET
         role = excluded.role,
         email = excluded.email,
         client_code = excluded.client_code,
         broker_name = excluded.broker_name,
         api_key_enc = excluded.api_key_enc,
         mpin_enc = excluded.mpin_enc,
         totp_secret_enc = excluded.totp_secret_enc,
         jwt_token_enc = excluded.jwt_token_enc,
         refresh_token_enc = excluded.refresh_token_enc,
         feed_token_enc = excluded.feed_token_enc,
         keep_alive_on_logout = excluded.keep_alive_on_logout,
         auto_trade_enabled = excluded.auto_trade_enabled,
         is_connected = excluded.is_connected,
         account_name = excluded.account_name,
         last_login_at = excluded.last_login_at,
         last_refresh_at = excluded.last_refresh_at,
         last_verified_at = excluded.last_verified_at,
         last_error = excluded.last_error,
         updated_at = excluded.updated_at`
    ).run(
      merged.account_key,
      merged.role,
      merged.email,
      merged.client_code,
      merged.broker_name,
      merged.api_key_enc,
      merged.mpin_enc,
      merged.totp_secret_enc,
      merged.jwt_token_enc,
      merged.refresh_token_enc,
      merged.feed_token_enc,
      merged.keep_alive_on_logout,
      merged.auto_trade_enabled,
      merged.is_connected,
      merged.account_name,
      merged.last_login_at,
      merged.last_refresh_at,
      merged.last_verified_at,
      merged.last_error,
      merged.updated_at
    );
  } catch {
    // Non-fatal
  }
}

function rowToDocShape(row: Record<string, any>): Record<string, any> {
  return {
    accountKey: row.account_key,
    role: row.role,
    email: row.email,
    clientCode: row.client_code,
    brokerName: row.broker_name,
    apiKeyEnc: row.api_key_enc,
    mpinEnc: row.mpin_enc,
    totpSecretEnc: row.totp_secret_enc,
    jwtTokenEnc: row.jwt_token_enc,
    refreshTokenEnc: row.refresh_token_enc,
    feedTokenEnc: row.feed_token_enc,
    keepAliveOnLogout: Boolean(row.keep_alive_on_logout),
    autoTradeEnabled: Boolean(row.auto_trade_enabled),
    isConnected: Boolean(row.is_connected),
    accountName: row.account_name,
    lastLoginAt: row.last_login_at,
    lastRefreshAt: row.last_refresh_at,
    lastVerifiedAt: row.last_verified_at,
    lastError: row.last_error,
    updatedAt: row.updated_at,
  };
}

function listActivePersistentSessionsFromSqlite(): DecryptedPersistentBrokerSession[] {
  try {
    ensurePersistentSessionsTable();
    const db = getDb();
    const rows = db
      .prepare(
        `SELECT * FROM Persistent_Broker_Sessions
          WHERE keep_alive_on_logout = 1
            AND (is_connected = 1 OR auto_trade_enabled = 1)
          LIMIT 100`
      )
      .all() as Array<Record<string, any>>;
    const results: DecryptedPersistentBrokerSession[] = [];
    for (const row of rows) {
      const decoded = decodeDoc(rowToDocShape(row));
      if (decoded) results.push(decoded);
    }
    return results;
  } catch {
    return [];
  }
}

export function buildSubscriberSessionAccountKey(emailRaw: string): string {
  const cleanEmail = String(emailRaw || '').trim().toLowerCase();
  const hash = crypto.createHash('sha256').update(cleanEmail).digest('hex').slice(0, 20);
  return `sub_${hash}`;
}

function safeEncrypt(raw?: string | null): string | null {
  const val = String(raw || '').trim();
  if (!val) return null;
  return encryptSensitivePayload(val);
}

function safeDecrypt(enc?: string | null): string {
  if (!enc || typeof enc !== 'string') return '';
  try {
    return decryptSensitivePayload(enc) || '';
  } catch {
    return '';
  }
}

function safeMaskApiKey(apiKey: string): string {
  const clean = String(apiKey || '').trim();
  if (!clean) return 'Not Configured';
  if (clean.length <= 6) return '••••••';
  return `${clean.slice(0, 3)}••••${clean.slice(-3)}`;
}

function safeGetDb() {
  try {
    return getAdminFirestore();
  } catch {
    return null;
  }
}

function decodeDoc(raw: Record<string, any>): DecryptedPersistentBrokerSession | null {
  const accountKey = String(raw?.accountKey || '').trim();
  const email = String(raw?.email || '').trim().toLowerCase();
  const clientCode = String(raw?.clientCode || '').trim().toUpperCase();
  if (!accountKey || !clientCode) return null;
  const jwt = safeDecrypt(raw?.jwtTokenEnc) || null;
  const refresh = safeDecrypt(raw?.refreshTokenEnc) || null;
  const feed = safeDecrypt(raw?.feedTokenEnc) || null;
  return {
    accountKey,
    role: raw?.role === 'ADMIN' ? 'ADMIN' : 'SUBSCRIBER',
    email,
    clientCode,
    brokerName: String(raw?.brokerName || 'Angel One SmartAPI'),
    apiKey: safeDecrypt(raw?.apiKeyEnc),
    mpin: safeDecrypt(raw?.mpinEnc),
    totpSecret: safeDecrypt(raw?.totpSecretEnc),
    jwtToken: jwt && jwt.length > 20 ? jwt : null,
    refreshToken: refresh || null,
    feedToken: feed || null,
    keepAliveOnLogout: raw?.keepAliveOnLogout !== false,
    autoTradeEnabled: Boolean(raw?.autoTradeEnabled),
    isConnected: Boolean(raw?.isConnected),
    accountName: raw?.accountName ? String(raw.accountName) : null,
    lastLoginAt: raw?.lastLoginAt ? String(raw.lastLoginAt) : null,
    lastRefreshAt: raw?.lastRefreshAt ? String(raw.lastRefreshAt) : null,
    lastVerifiedAt: raw?.lastVerifiedAt ? String(raw.lastVerifiedAt) : null,
    lastError: raw?.lastError ? String(raw.lastError) : null,
    updatedAt: raw?.updatedAt ? String(raw.updatedAt) : new Date().toISOString(),
  };
}

/**
 * Persist encrypted Angel One credentials, live JWT/refresh/feed tokens,
 * `autoTradeEnabled`, and `keepAliveOnLogout: true` in server-only Firestore.
 * Browser clients cannot read this collection (default-deny Firestore rules).
 */
export async function savePersistentBrokerSession(params: {
  accountKey: string;
  role: 'ADMIN' | 'SUBSCRIBER';
  email: string;
  clientCode: string;
  brokerName?: string;
  apiKey?: string | null;
  mpin?: string | null;
  totpSecret?: string | null;
  jwtToken?: string | null;
  refreshToken?: string | null;
  feedToken?: string | null;
  keepAliveOnLogout?: boolean;
  autoTradeEnabled?: boolean;
  isConnected?: boolean;
  accountName?: string | null;
  lastLoginAt?: string | null;
  lastRefreshAt?: string | null;
  lastVerifiedAt?: string | null;
  lastError?: string | null;
}): Promise<boolean> {
  const nowIso = new Date().toISOString();
  const patch: Record<string, any> = {
    accountKey: params.accountKey,
    role: params.role,
    email: String(params.email || '').trim().toLowerCase(),
    clientCode: String(params.clientCode || '').trim().toUpperCase(),
    brokerName: String(params.brokerName || 'Angel One SmartAPI'),
    keepAliveOnLogout: params.keepAliveOnLogout !== false,
    updatedAt: nowIso,
  };

  if (params.apiKey !== undefined && String(params.apiKey || '').trim()) {
    patch.apiKeyEnc = safeEncrypt(params.apiKey);
  }
  if (params.mpin !== undefined && String(params.mpin || '').trim()) {
    patch.mpinEnc = safeEncrypt(params.mpin);
  }
  if (params.totpSecret !== undefined && String(params.totpSecret || '').trim()) {
    patch.totpSecretEnc = safeEncrypt(
      String(params.totpSecret).trim().toUpperCase().replace(/[\s-]/g, '')
    );
  }
  if (params.jwtToken !== undefined) {
    patch.jwtTokenEnc = params.jwtToken ? safeEncrypt(params.jwtToken) : null;
  }
  if (params.refreshToken !== undefined) {
    patch.refreshTokenEnc = params.refreshToken ? safeEncrypt(params.refreshToken) : null;
  }
  if (params.feedToken !== undefined) {
    patch.feedTokenEnc = params.feedToken ? safeEncrypt(params.feedToken) : null;
  }
  if (typeof params.autoTradeEnabled === 'boolean') {
    patch.autoTradeEnabled = params.autoTradeEnabled;
  }
  if (typeof params.isConnected === 'boolean') {
    patch.isConnected = params.isConnected;
  }
  if (params.accountName !== undefined) {
    patch.accountName = params.accountName;
  }
  if (params.lastLoginAt !== undefined) {
    patch.lastLoginAt = params.lastLoginAt;
  }
  if (params.lastRefreshAt !== undefined) {
    patch.lastRefreshAt = params.lastRefreshAt;
  }
  if (params.lastVerifiedAt !== undefined) {
    patch.lastVerifiedAt = params.lastVerifiedAt;
  }
  if (params.lastError !== undefined) {
    patch.lastError = params.lastError;
  }

  // Always mirror encrypted session locally to SQLite first
  savePatchToSqlite(patch);

  const db = safeGetDb();
  if (!db || !shouldAttemptFirestore()) return true;

  try {
    await db
      .collection(BROKER_PERSISTENT_SESSIONS_COLLECTION)
      .doc(params.accountKey)
      .set(
        {
          ...patch,
          firestoreUpdatedAt: FieldValue.serverTimestamp(),
        },
        { merge: true }
      );
    return true;
  } catch (err: any) {
    handleFirestoreAccessError(`save:${params.accountKey}`, err);
    return true;
  }
}

/**
 * Update only `autoTradeEnabled` for an account without wiping broker credentials/tokens.
 */
export async function setPersistentAutoTradeEnabled(
  accountKey: string,
  enabled: boolean
): Promise<void> {
  const nowIso = new Date().toISOString();
  savePatchToSqlite({
    accountKey,
    autoTradeEnabled: Boolean(enabled),
    updatedAt: nowIso,
  });

  const db = safeGetDb();
  if (!db || !shouldAttemptFirestore()) return;
  try {
    await db
      .collection(BROKER_PERSISTENT_SESSIONS_COLLECTION)
      .doc(accountKey)
      .set(
        {
          accountKey,
          autoTradeEnabled: Boolean(enabled),
          updatedAt: nowIso,
          firestoreUpdatedAt: FieldValue.serverTimestamp(),
        },
        { merge: true }
      );
  } catch (err: any) {
    handleFirestoreAccessError(`setAutoTrade:${accountKey}`, err);
  }
}

/**
 * Explicitly clear persistent broker credentials and disable keep-alive ONLY when the user
 * manually clicks "Disconnect API" / "Clear Credentials" — NEVER on UI logout!
 */
export async function disablePersistentBrokerSession(
  accountKey: string,
  reason = 'MANUAL_DISCONNECT'
): Promise<void> {
  const nowIso = new Date().toISOString();
  const clearPatch: Record<string, any> = {
    accountKey,
    apiKeyEnc: null,
    mpinEnc: null,
    totpSecretEnc: null,
    jwtTokenEnc: null,
    refreshTokenEnc: null,
    feedTokenEnc: null,
    keepAliveOnLogout: false,
    autoTradeEnabled: false,
    isConnected: false,
    lastError: `Disconnected (${reason})`,
    updatedAt: nowIso,
  };
  savePatchToSqlite(clearPatch);

  const db = safeGetDb();
  if (db && shouldAttemptFirestore()) {
    try {
      await db
        .collection(BROKER_PERSISTENT_SESSIONS_COLLECTION)
        .doc(accountKey)
        .set(
          {
            ...clearPatch,
            firestoreUpdatedAt: FieldValue.serverTimestamp(),
          },
          { merge: true }
        );
    } catch (err: any) {
      handleFirestoreAccessError(`disable:${accountKey}`, err);
    }
  }
  console.log(
    `[SESSION_PERSIST][DISCONNECTED] accountKey=${accountKey} reason=${reason}`
  );
}

export async function getDecryptedPersistentSession(
  accountKey: string
): Promise<DecryptedPersistentBrokerSession | null> {
  const db = safeGetDb();
  if (db && shouldAttemptFirestore()) {
    try {
      const snap = await db
        .collection(BROKER_PERSISTENT_SESSIONS_COLLECTION)
        .doc(accountKey)
        .get();
      if (snap.exists) {
        const raw = snap.data() as Record<string, any>;
        savePatchToSqlite(raw);
        return decodeDoc(raw);
      }
      return null;
    } catch (err: any) {
      handleFirestoreAccessError(`get:${accountKey}`, err);
    }
  }

  try {
    ensurePersistentSessionsTable();
    const row = getDb()
      .prepare(`SELECT * FROM Persistent_Broker_Sessions WHERE account_key = ? LIMIT 1`)
      .get(accountKey) as Record<string, any> | undefined;
    return row ? decodeDoc(rowToDocShape(row)) : null;
  } catch {
    return null;
  }
}

export async function listActivePersistentSessions(): Promise<DecryptedPersistentBrokerSession[]> {
  const db = safeGetDb();
  if (db && shouldAttemptFirestore()) {
    try {
      const snap = await db
        .collection(BROKER_PERSISTENT_SESSIONS_COLLECTION)
        .limit(100)
        .get();
      const results: DecryptedPersistentBrokerSession[] = [];
      for (const doc of snap.docs) {
        const raw = doc.data() as Record<string, any>;
        savePatchToSqlite(raw);
        const decoded = decodeDoc(raw);
        if (!decoded) continue;
        if (decoded.keepAliveOnLogout && (decoded.isConnected || decoded.autoTradeEnabled)) {
          results.push(decoded);
        }
      }
      return results;
    } catch (err: any) {
      handleFirestoreAccessError('list:ALL', err);
    }
  }
  return listActivePersistentSessionsFromSqlite();
}

function isTokenStale(isoTimestamp: string | null): boolean {
  if (!isoTimestamp) return true;
  const ms = Date.parse(isoTimestamp);
  if (!Number.isFinite(ms)) return true;
  return Date.now() - ms > TOKEN_STALE_AGE_MS;
}

/**
 * Seed local SQLite Subscriber_Broker_APIs from Firestore persistent session on Cloud Run cold boot
 * so existing subscriber broker/TOTP lookup helpers keep working seamlessly.
 */
function mirrorSubscriberCredsToSqlite(session: DecryptedPersistentBrokerSession): void {
  if (session.role !== 'SUBSCRIBER' || !session.email || !session.apiKey || !session.mpin) {
    return;
  }
  try {
    const db = getDb();
    const existing = db
      .prepare('SELECT id FROM Subscriber_Broker_APIs WHERE LOWER(email) = LOWER(?) LIMIT 1')
      .get(session.email) as { id?: string } | undefined;
    const nowIso = new Date().toISOString();
    const apiKeyEnc = encryptSensitivePayload(session.apiKey);
    const mpinEnc = encryptSensitivePayload(session.mpin);
    const totpEnc = session.totpSecret ? encryptSensitivePayload(session.totpSecret) : null;
    const masked = safeMaskApiKey(session.apiKey);
    if (existing?.id) {
      db.prepare(
        `UPDATE Subscriber_Broker_APIs
         SET client_code = ?,
             api_key_encrypted = ?,
             api_key_masked = ?,
             mpin_encrypted = ?,
             totp_secret_encrypted = COALESCE(?, totp_secret_encrypted),
             has_totp_secret = CASE WHEN ? IS NOT NULL THEN 1 ELSE has_totp_secret END,
             connection_status = 'CONNECTED',
             updated_at = ?
         WHERE id = ?`
      ).run(session.clientCode, apiKeyEnc, masked, mpinEnc, totpEnc, totpEnc, nowIso, existing.id);
    } else {
      const id = `sbapi_${crypto.createHash('sha256').update(session.email).digest('hex').slice(0, 12)}`;
      db.prepare(
        `INSERT OR IGNORE INTO Subscriber_Broker_APIs
         (id, email, broker_name, client_code, api_key_encrypted, api_key_masked, mpin_encrypted,
          totp_secret_encrypted, has_totp_secret, connection_status, status_message, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'CONNECTED', ?, ?, ?)`
      ).run(
        id,
        session.email,
        session.brokerName || 'Angel One SmartAPI',
        session.clientCode,
        apiKeyEnc,
        masked,
        mpinEnc,
        totpEnc,
        totpEnc ? 1 : 0,
        'Hydrated from persistent server session.',
        nowIso,
        nowIso
      );
    }
  } catch {
    // Non-fatal: in-memory Angel One session hydration still proceeds
  }
}

export interface PersistentSessionHooks {
  hydrateAdminSession: (session: {
    clientId: string;
    apiKey: string;
    mpin: string;
    totpSecret: string;
    jwtToken: string | null;
    refreshToken: string | null;
    feedToken: string | null;
    sessionUpdatedAt: string | null;
  }) => void;
  autoReloginAdmin: (reason: string) => Promise<boolean>;
  verifyAdminSessionLive: () => Promise<boolean>;
  hydrateSubscriberJwt: (session: {
    email: string;
    brokerName: string;
    apiKey: string;
    apiKeyMasked: string;
    clientCode: string;
    accountName: string;
    jwtToken: string;
    refreshToken: string | null;
    feedToken: string | null;
  }) => void;
  autoReloginSubscriber: (email: string, reason: string) => Promise<boolean>;
  verifySubscriberSessionLive: (email: string) => Promise<boolean>;
}

/**
 * Boot-time hydration: reads all persistent keep-alive accounts from Firestore
 * (plus legacy admin_console_state.brokerVault fallback if present), restores live JWTs,
 * and triggers background TOTP re-login for any expired/missing sessions.
 */
export async function hydratePersistentSessionsOnBoot(
  hooks: PersistentSessionHooks
): Promise<{ totalActive: number; adminActive: boolean; subscribersActive: number; reloginsTriggered: number }> {
  let activeSessions = await listActivePersistentSessions();
  let hasAdminDoc = activeSessions.some((s) => s.role === 'ADMIN');

  // Legacy fallback: check app_config/admin_console_state.brokerVault if admin_primary isn't written yet
  if (!hasAdminDoc) {
    try {
      const db = safeGetDb();
      if (db) {
        const snap = await db.collection(APP_CONFIG_COLLECTION).doc('admin_console_state').get();
        const vault = snap.exists ? (snap.data() as any)?.brokerVault : null;
        if (vault?.isConnected && vault?.clientId && vault?.apiKeyEnc && vault?.mpinEnc) {
          const decodedAdmin: DecryptedPersistentBrokerSession = {
            accountKey: ADMIN_PERSISTENT_SESSION_ID,
            role: 'ADMIN',
            email: String(vault.updatedBy || 'admin').toLowerCase(),
            clientCode: String(vault.clientId).trim().toUpperCase(),
            brokerName: 'Angel One SmartAPI',
            apiKey: safeDecrypt(vault.apiKeyEnc),
            mpin: safeDecrypt(vault.mpinEnc),
            totpSecret: safeDecrypt(vault.totpSecretEnc),
            jwtToken: null,
            refreshToken: null,
            feedToken: null,
            keepAliveOnLogout: true,
            autoTradeEnabled: Boolean(vault.autoTradeEnabled ?? true),
            isConnected: true,
            accountName: vault.accountName || null,
            lastLoginAt: vault.lastConnectedAt || null,
            lastRefreshAt: null,
            lastVerifiedAt: null,
            lastError: null,
            updatedAt: vault.updatedAt || new Date().toISOString(),
          };
          activeSessions = [decodedAdmin, ...activeSessions];
          hasAdminDoc = true;
        }
      }
    } catch {
      // Non-fatal fallback
    }
  }

  let reloginsTriggered = 0;
  let adminActive = false;
  let subscribersActive = 0;

  for (const session of activeSessions) {
    if (session.role === 'ADMIN') {
      adminActive = true;
      hooks.hydrateAdminSession({
        clientId: session.clientCode,
        apiKey: session.apiKey,
        mpin: session.mpin,
        totpSecret: session.totpSecret,
        jwtToken: session.jwtToken,
        refreshToken: session.refreshToken,
        feedToken: session.feedToken,
        sessionUpdatedAt: session.lastRefreshAt || session.lastLoginAt,
      });

      const needsRelogin =
        (!session.jwtToken || isTokenStale(session.lastRefreshAt || session.lastLoginAt)) &&
        Boolean(session.apiKey && session.mpin && session.totpSecret);
      if (needsRelogin) {
        reloginsTriggered += 1;
        void hooks.autoReloginAdmin('BOOT_HYDRATE').catch(() => {});
      }
    } else {
      subscribersActive += 1;
      mirrorSubscriberCredsToSqlite(session);
      if (session.jwtToken && session.apiKey && !isTokenStale(session.lastRefreshAt || session.lastLoginAt)) {
        hooks.hydrateSubscriberJwt({
          email: session.email,
          brokerName: session.brokerName,
          apiKey: session.apiKey,
          apiKeyMasked: safeMaskApiKey(session.apiKey),
          clientCode: session.clientCode,
          accountName: session.accountName || `Angel One (${session.clientCode})`,
          jwtToken: session.jwtToken,
          refreshToken: session.refreshToken,
          feedToken: session.feedToken,
        });
      } else if (session.apiKey && session.mpin && session.totpSecret) {
        reloginsTriggered += 1;
        void hooks.autoReloginSubscriber(session.email, 'BOOT_HYDRATE').catch(() => {});
      }
    }
  }

  console.log(
    `[SESSION_PERSIST][HYDRATED] activeAccounts=${activeSessions.length} (admin=${adminActive ? 1 : 0}, subscribers=${subscribersActive}, reloginsTriggered=${reloginsTriggered})`
  );

  return {
    totalActive: activeSessions.length,
    adminActive,
    subscribersActive,
    reloginsTriggered,
  };
}

/**
 * Lightweight periodic watchdog (every 10 minutes): verifies active SmartAPI sessions
 * and auto-refreshes with TOTP if any token is missing, stale, or rejected (401/Invalid Token).
 */
export function startPersistentSessionWatchdog(hooks: PersistentSessionHooks): void {
  if (watchdogTimer) return;

  watchdogTimer = setInterval(() => {
    if (watchdogInFlight) return;
    watchdogInFlight = true;
    void (async () => {
      try {
        const active = await listActivePersistentSessions();
        for (const session of active) {
          if (!session.apiKey || !session.mpin || !session.totpSecret) continue;
          try {
            if (session.role === 'ADMIN') {
              const healthy = await hooks.verifyAdminSessionLive();
              if (!healthy) {
                const ok = await hooks.autoReloginAdmin('WATCHDOG_AUTO_REFRESH');
                if (ok) {
                  console.log(
                    `[SESSION_PERSIST][AUTO_RELOGIN] role=ADMIN clientCode=${session.clientCode} reason=WATCHDOG_AUTO_REFRESH`
                  );
                }
              }
            } else if (session.email) {
              const healthy = await hooks.verifySubscriberSessionLive(session.email);
              if (!healthy) {
                const ok = await hooks.autoReloginSubscriber(session.email, 'WATCHDOG_AUTO_REFRESH');
                if (ok) {
                  console.log(
                    `[SESSION_PERSIST][AUTO_RELOGIN] role=SUBSCRIBER clientCode=${session.clientCode} reason=WATCHDOG_AUTO_REFRESH`
                  );
                }
              }
            }
          } catch (err: any) {
            console.warn(
              `[SESSION_PERSIST][FAILED] role=${session.role} clientCode=${session.clientCode} reason=${err?.message || String(err)}`
            );
          }
          // Gentle pacing between accounts
          await new Promise((r) => setTimeout(r, 400));
        }
      } finally {
        watchdogInFlight = false;
      }
    })();
  }, WATCHDOG_INTERVAL_MS);
  watchdogTimer.unref?.();
}

export function stopPersistentSessionWatchdog(): void {
  if (watchdogTimer) {
    clearInterval(watchdogTimer);
    watchdogTimer = null;
  }
}
