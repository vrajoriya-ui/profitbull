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

let watchdogTimer: ReturnType<typeof setInterval> | null = null;
let watchdogInFlight = false;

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
  const db = safeGetDb();
  if (!db) return false;
  const nowIso = new Date().toISOString();
  const docRef = db.collection(BROKER_PERSISTENT_SESSIONS_COLLECTION).doc(params.accountKey);

  try {
    const patch: Record<string, any> = {
      accountKey: params.accountKey,
      role: params.role,
      email: String(params.email || '').trim().toLowerCase(),
      clientCode: String(params.clientCode || '').trim().toUpperCase(),
      brokerName: String(params.brokerName || 'Angel One SmartAPI'),
      keepAliveOnLogout: params.keepAliveOnLogout !== false,
      updatedAt: nowIso,
      firestoreUpdatedAt: FieldValue.serverTimestamp(),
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

    await docRef.set(patch, { merge: true });
    return true;
  } catch (err: any) {
    console.warn(
      `[SESSION_PERSIST][FAILED] accountKey=${params.accountKey} clientCode=${params.clientCode} reason=Firestore save error: ${err?.message || String(err)}`
    );
    return false;
  }
}

/**
 * Update only `autoTradeEnabled` for an account without wiping broker credentials/tokens.
 */
export async function setPersistentAutoTradeEnabled(
  accountKey: string,
  enabled: boolean
): Promise<void> {
  const db = safeGetDb();
  if (!db) return;
  try {
    await db
      .collection(BROKER_PERSISTENT_SESSIONS_COLLECTION)
      .doc(accountKey)
      .set(
        {
          accountKey,
          autoTradeEnabled: Boolean(enabled),
          updatedAt: new Date().toISOString(),
          firestoreUpdatedAt: FieldValue.serverTimestamp(),
        },
        { merge: true }
      );
  } catch {
    // Non-fatal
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
  const db = safeGetDb();
  if (!db) return;
  const nowIso = new Date().toISOString();
  try {
    await db
      .collection(BROKER_PERSISTENT_SESSIONS_COLLECTION)
      .doc(accountKey)
      .set(
        {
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
          firestoreUpdatedAt: FieldValue.serverTimestamp(),
        },
        { merge: true }
      );
    console.log(
      `[SESSION_PERSIST][DISCONNECTED] accountKey=${accountKey} reason=${reason}`
    );
  } catch (err: any) {
    console.warn(
      `[SESSION_PERSIST][FAILED] accountKey=${accountKey} reason=Disconnect persist error: ${err?.message || String(err)}`
    );
  }
}

export async function getDecryptedPersistentSession(
  accountKey: string
): Promise<DecryptedPersistentBrokerSession | null> {
  const db = safeGetDb();
  if (!db) return null;
  try {
    const snap = await db
      .collection(BROKER_PERSISTENT_SESSIONS_COLLECTION)
      .doc(accountKey)
      .get();
    if (!snap.exists) return null;
    return decodeDoc(snap.data() as Record<string, any>);
  } catch {
    return null;
  }
}

export async function listActivePersistentSessions(): Promise<DecryptedPersistentBrokerSession[]> {
  const db = safeGetDb();
  if (!db) return [];
  try {
    const snap = await db
      .collection(BROKER_PERSISTENT_SESSIONS_COLLECTION)
      .limit(100)
      .get();
    const results: DecryptedPersistentBrokerSession[] = [];
    for (const doc of snap.docs) {
      const decoded = decodeDoc(doc.data() as Record<string, any>);
      if (!decoded) continue;
      if (decoded.keepAliveOnLogout && (decoded.isConnected || decoded.autoTradeEnabled)) {
        results.push(decoded);
      }
    }
    return results;
  } catch (err: any) {
    console.warn(
      `[SESSION_PERSIST][FAILED] accountKey=ALL reason=Firestore list error: ${err?.message || String(err)}`
    );
    return [];
  }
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
