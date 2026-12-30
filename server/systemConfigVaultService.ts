import { getDb } from './db';
import { decryptSensitivePayload, encryptSensitivePayload } from './security';
import { systemTradingConfigService } from './systemTradingConfigService';
import type {
  BrokerStaticIpVaultInput,
  BrokerStaticIpVaultPublic,
  SystemTradingConfig,
} from '../src/types/scanner';

const IPV4_REGEX =
  /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/;

interface SystemConfigRow {
  id: string;
  strategy_config_json: string;
  auto_algo_enabled: number;
  broker_client_id: string;
  broker_api_key_enc: string | null;
  broker_mpin_enc: string | null;
  broker_totp_secret_enc: string | null;
  verified_static_ipv4: string;
  static_ip_verified: number;
  verified_at: string | null;
  jwt_token_enc: string | null;
  refresh_token_enc: string | null;
  feed_token_enc: string | null;
  session_updated_at: string | null;
  last_auto_login_at: string | null;
  last_auto_login_status: string | null;
  last_auto_login_error: string | null;
  version: number;
  updated_by: string;
  updated_at: string;
}

export interface DecryptedBrokerVault {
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
}

function maskSecret(secret: string): string {
  const clean = secret.trim();
  if (!clean) return '';
  if (clean.length <= 4) return '••••';
  return `${clean.slice(0, 2)}${'•'.repeat(Math.min(8, Math.max(4, clean.length - 4)))}${clean.slice(-2)}`;
}

function safeDecrypt(cipher: string | null | undefined): string {
  if (!cipher || !cipher.trim()) return '';
  try {
    return decryptSensitivePayload(cipher).trim();
  } catch {
    return '';
  }
}

class SystemConfigVaultService {
  private schemaReady = false;

  public ensureSchema(): void {
    if (this.schemaReady) return;
    const db = getDb();
    db.exec(`
      CREATE TABLE IF NOT EXISTS system_config (
        id TEXT PRIMARY KEY,
        strategy_config_json TEXT NOT NULL,
        auto_algo_enabled INTEGER NOT NULL DEFAULT 1,
        broker_client_id TEXT NOT NULL DEFAULT '',
        broker_api_key_enc TEXT,
        broker_mpin_enc TEXT,
        broker_totp_secret_enc TEXT,
        verified_static_ipv4 TEXT NOT NULL DEFAULT '',
        static_ip_verified INTEGER NOT NULL DEFAULT 0,
        verified_at TEXT,
        jwt_token_enc TEXT,
        refresh_token_enc TEXT,
        feed_token_enc TEXT,
        session_updated_at TEXT,
        last_auto_login_at TEXT,
        last_auto_login_status TEXT DEFAULT 'IDLE',
        last_auto_login_error TEXT,
        version INTEGER NOT NULL DEFAULT 1,
        updated_by TEXT NOT NULL DEFAULT 'system',
        updated_at TEXT NOT NULL
      );
    `);

    const existing = db
      .prepare(`SELECT id FROM system_config WHERE id = 'global' LIMIT 1`)
      .get() as { id: string } | undefined;

    if (!existing) {
      const nowIso = new Date().toISOString();
      const baseStrategy = systemTradingConfigService.getConfig();
      const envClientId = String(process.env.ANGEL_CLIENT_CODE || '').trim().toUpperCase();
      const envApiKey = String(process.env.ANGEL_API_KEY || '').trim();
      const envMpin = String(process.env.ANGEL_PIN || '').trim();
      const envTotp = String(process.env.ANGEL_TOTP_KEY || '').trim();
      const envStaticIp = String(
        process.env.EXPECTED_STATIC_IP ||
          process.env.ANGEL_RESERVED_STATIC_IP ||
          process.env.ANGEL_REGISTERED_STATIC_IP ||
          process.env.ANGEL_PUBLIC_IP ||
          ''
      ).trim();

      db.prepare(
        `INSERT INTO system_config (
          id, strategy_config_json, auto_algo_enabled,
          broker_client_id, broker_api_key_enc, broker_mpin_enc, broker_totp_secret_enc,
          verified_static_ipv4, static_ip_verified, verified_at,
          last_auto_login_status, version, updated_by, updated_at
        ) VALUES ('global', ?, ?, ?, ?, ?, ?, ?, 0, NULL, 'IDLE', 1, 'system', ?)`
      ).run(
        JSON.stringify(baseStrategy),
        baseStrategy.auto_trading_enabled ? 1 : 0,
        envClientId,
        envApiKey ? encryptSensitivePayload(envApiKey) : null,
        envMpin ? encryptSensitivePayload(envMpin) : null,
        envTotp ? encryptSensitivePayload(envTotp) : null,
        IPV4_REGEX.test(envStaticIp) ? envStaticIp : '',
        nowIso
      );
    }

    this.schemaReady = true;
  }

  private getRow(): SystemConfigRow {
    this.ensureSchema();
    const db = getDb();
    return db
      .prepare(`SELECT * FROM system_config WHERE id = 'global' LIMIT 1`)
      .get() as unknown as SystemConfigRow;
  }

  public isAutoAlgoEnabled(): boolean {
    const row = this.getRow();
    return Number(row?.auto_algo_enabled ?? 0) === 1;
  }

  public setAutoAlgoEnabled(enabled: boolean, actorEmail = 'admin'): void {
    this.ensureSchema();
    const db = getDb();
    const nowIso = new Date().toISOString();
    db.prepare(
      `UPDATE system_config
       SET auto_algo_enabled = ?, version = version + 1, updated_by = ?, updated_at = ?
       WHERE id = 'global'`
    ).run(enabled ? 1 : 0, actorEmail, nowIso);
  }

  public getDecryptedVault(): DecryptedBrokerVault {
    const row = this.getRow();
    return {
      clientId: String(row.broker_client_id || '').trim().toUpperCase(),
      apiKey: safeDecrypt(row.broker_api_key_enc),
      mpin: safeDecrypt(row.broker_mpin_enc),
      totpSecret: safeDecrypt(row.broker_totp_secret_enc),
      verifiedStaticIpv4: String(row.verified_static_ipv4 || '').trim(),
      staticIpVerified: Number(row.static_ip_verified || 0) === 1,
      verifiedAt: row.verified_at || null,
      jwtToken: safeDecrypt(row.jwt_token_enc) || null,
      refreshToken: safeDecrypt(row.refresh_token_enc) || null,
      feedToken: safeDecrypt(row.feed_token_enc) || null,
      sessionUpdatedAt: row.session_updated_at || null,
    };
  }

  public getPublicVault(): BrokerStaticIpVaultPublic {
    const row = this.getRow();
    const apiKey = safeDecrypt(row.broker_api_key_enc);
    const mpin = safeDecrypt(row.broker_mpin_enc);
    const totpSecret = safeDecrypt(row.broker_totp_secret_enc);
    const jwtToken = safeDecrypt(row.jwt_token_enc);
    const rawStatus = String(row.last_auto_login_status || 'IDLE').toUpperCase();
    const lastAutoLoginStatus: 'IDLE' | 'SUCCESS' | 'FAILED' =
      rawStatus === 'SUCCESS' || rawStatus === 'FAILED' ? rawStatus : 'IDLE';

    return {
      clientId: String(row.broker_client_id || '').trim().toUpperCase(),
      hasApiKey: apiKey.length > 0,
      apiKeyMasked: maskSecret(apiKey),
      hasMpin: mpin.length > 0,
      hasTotpSecret: totpSecret.length > 0,
      totpSecretMasked: maskSecret(totpSecret),
      verifiedStaticIpv4: String(row.verified_static_ipv4 || '').trim(),
      staticIpVerified: Number(row.static_ip_verified || 0) === 1,
      verifiedAt: row.verified_at || null,
      hasActiveSessionTokens: jwtToken.length > 20,
      sessionUpdatedAt: row.session_updated_at || null,
      lastAutoLoginAt: row.last_auto_login_at || null,
      lastAutoLoginStatus,
      lastAutoLoginError: row.last_auto_login_error || null,
      autoLoginScheduleIst: '08:55 IST (Mon–Fri)',
      updatedBy: row.updated_by || 'system',
      updatedAt: row.updated_at || null,
    };
  }

  public saveVaultCredentials(
    input: BrokerStaticIpVaultInput,
    actorEmail = 'admin'
  ): BrokerStaticIpVaultPublic {
    this.ensureSchema();
    const db = getDb();
    const existing = this.getRow();
    const nowIso = new Date().toISOString();

    const nextClientId =
      typeof input.clientId === 'string' && input.clientId.trim().length > 0
        ? input.clientId.trim().toUpperCase().slice(0, 40)
        : existing.broker_client_id;

    const nextApiKeyEnc =
      typeof input.apiKey === 'string' && input.apiKey.trim().length > 0
        ? encryptSensitivePayload(input.apiKey.trim())
        : existing.broker_api_key_enc;

    const nextMpinEnc =
      typeof input.mpin === 'string' && input.mpin.trim().length > 0
        ? encryptSensitivePayload(input.mpin.trim())
        : existing.broker_mpin_enc;

    let nextTotpEnc = existing.broker_totp_secret_enc;
    if (typeof input.totpSecret === 'string' && input.totpSecret.trim().length > 0) {
      const cleanedBase32 = input.totpSecret.trim().toUpperCase().replace(/[\s-]/g, '');
      if (!/^[A-Z2-7]+=*$/.test(cleanedBase32) || cleanedBase32.length < 16) {
        throw new Error('TOTP Secret Key must be a valid Base32 string (at least 16 Base32 characters).');
      }
      nextTotpEnc = encryptSensitivePayload(cleanedBase32);
    }

    let nextStaticIp = existing.verified_static_ipv4;
    let nextStaticIpVerified = Number(existing.static_ip_verified || 0);
    let nextVerifiedAt = existing.verified_at;

    if (typeof input.verifiedStaticIpv4 === 'string') {
      const trimmedIp = input.verifiedStaticIpv4.trim();
      if (trimmedIp.length > 0) {
        if (!IPV4_REGEX.test(trimmedIp)) {
          throw new Error('Verified Static IPv4 must be a valid IPv4 address (e.g. 34.93.120.45).');
        }
        const ipChanged = trimmedIp !== existing.verified_static_ipv4;
        nextStaticIp = trimmedIp;
        if (input.markStaticIpVerified !== false) {
          nextStaticIpVerified = 1;
          nextVerifiedAt = ipChanged || !existing.verified_at ? nowIso : existing.verified_at;
        }
      }
    } else if (input.markStaticIpVerified === true && nextStaticIp) {
      nextStaticIpVerified = 1;
      nextVerifiedAt = existing.verified_at || nowIso;
    }

    db.prepare(
      `UPDATE system_config
       SET broker_client_id = ?,
           broker_api_key_enc = ?,
           broker_mpin_enc = ?,
           broker_totp_secret_enc = ?,
           verified_static_ipv4 = ?,
           static_ip_verified = ?,
           verified_at = ?,
           version = version + 1,
           updated_by = ?,
           updated_at = ?
       WHERE id = 'global'`
    ).run(
      nextClientId,
      nextApiKeyEnc,
      nextMpinEnc,
      nextTotpEnc,
      nextStaticIp,
      nextStaticIpVerified,
      nextVerifiedAt,
      actorEmail,
      nowIso
    );

    return this.getPublicVault();
  }

  public markStaticIpVerified(ipv4: string, actorEmail = 'system'): BrokerStaticIpVaultPublic {
    this.ensureSchema();
    const trimmed = String(ipv4 || '').trim();
    if (!IPV4_REGEX.test(trimmed)) {
      throw new Error('Cannot verify an invalid IPv4 address.');
    }
    const db = getDb();
    const existing = this.getRow();
    const nowIso = new Date().toISOString();
    const verifiedAt =
      existing.verified_static_ipv4 === trimmed && existing.verified_at
        ? existing.verified_at
        : nowIso;

    db.prepare(
      `UPDATE system_config
       SET verified_static_ipv4 = ?,
           static_ip_verified = 1,
           verified_at = ?,
           version = version + 1,
           updated_by = ?,
           updated_at = ?
       WHERE id = 'global'`
    ).run(trimmed, verifiedAt, actorEmail, nowIso);

    return this.getPublicVault();
  }

  public saveSessionTokens(params: {
    jwtToken?: string | null;
    refreshToken?: string | null;
    feedToken?: string | null;
    status: 'SUCCESS' | 'FAILED';
    error?: string | null;
    actor?: string;
  }): BrokerStaticIpVaultPublic {
    this.ensureSchema();
    const db = getDb();
    const existing = this.getRow();
    const nowIso = new Date().toISOString();

    const nextJwtEnc =
      params.jwtToken && params.jwtToken.trim().length > 20
        ? encryptSensitivePayload(params.jwtToken.trim())
        : existing.jwt_token_enc;
    const nextRefreshEnc =
      params.refreshToken && params.refreshToken.trim().length > 10
        ? encryptSensitivePayload(params.refreshToken.trim())
        : existing.refresh_token_enc;
    const nextFeedEnc =
      params.feedToken && params.feedToken.trim().length > 5
        ? encryptSensitivePayload(params.feedToken.trim())
        : existing.feed_token_enc;

    db.prepare(
      `UPDATE system_config
       SET jwt_token_enc = ?,
           refresh_token_enc = ?,
           feed_token_enc = ?,
           session_updated_at = CASE WHEN ? = 'SUCCESS' THEN ? ELSE session_updated_at END,
           last_auto_login_at = ?,
           last_auto_login_status = ?,
           last_auto_login_error = ?,
           updated_by = ?,
           updated_at = ?
       WHERE id = 'global'`
    ).run(
      nextJwtEnc,
      nextRefreshEnc,
      nextFeedEnc,
      params.status,
      nowIso,
      nowIso,
      params.status,
      params.error ? String(params.error).slice(0, 500) : null,
      params.actor || 'auto-session-manager',
      nowIso
    );

    return this.getPublicVault();
  }

  public syncStrategyConfigSnapshot(strategyConfig: SystemTradingConfig, actorEmail = 'admin'): void {
    this.ensureSchema();
    const db = getDb();
    const nowIso = new Date().toISOString();
    let payloadToStore: Record<string, any> = { ...strategyConfig };
    try {
      const existingRow = db
        .prepare(`SELECT strategy_config_json FROM system_config WHERE id = 'global' LIMIT 1`)
        .get() as { strategy_config_json?: string } | undefined;
      if (existingRow?.strategy_config_json) {
        const parsed = JSON.parse(existingRow.strategy_config_json) as Record<string, any>;
        if (
          parsed?.trading_strategy_symbol_overrides &&
          typeof parsed.trading_strategy_symbol_overrides === 'object'
        ) {
          payloadToStore = {
            ...payloadToStore,
            trading_strategy_symbol_overrides: parsed.trading_strategy_symbol_overrides,
          };
        }
      }
    } catch {
      // Keep base snapshot
    }
    db.prepare(
      `UPDATE system_config
       SET strategy_config_json = ?,
           auto_algo_enabled = ?,
           version = version + 1,
           updated_by = ?,
           updated_at = ?
       WHERE id = 'global'`
    ).run(
      JSON.stringify(payloadToStore),
      strategyConfig.auto_trading_enabled ? 1 : 0,
      actorEmail,
      nowIso
    );
  }

  public getPublicHydrationSummary(): {
    auto_algo_enabled: boolean;
    static_ip_verified: boolean;
    verified_at: string | null;
    broker_session_active: boolean;
    version: number;
    updatedAt: string;
  } {
    const row = this.getRow();
    const jwt = safeDecrypt(row.jwt_token_enc);
    return {
      auto_algo_enabled: Number(row.auto_algo_enabled || 0) === 1,
      static_ip_verified: Number(row.static_ip_verified || 0) === 1,
      verified_at: row.verified_at || null,
      broker_session_active: jwt.length > 20,
      version: Number(row.version || 1),
      updatedAt: row.updated_at || new Date().toISOString(),
    };
  }

  public getUnifiedAdminConfig(): {
    config: SystemTradingConfig;
    auto_algo_enabled: boolean;
    brokerVault: BrokerStaticIpVaultPublic;
    static_ip_verified: boolean;
    verified_at: string | null;
    version: number;
    updatedBy: string;
    updatedAt: string;
  } {
    const row = this.getRow();
    const strategyConfig = systemTradingConfigService.getConfig();
    const brokerVault = this.getPublicVault();
    return {
      config: strategyConfig,
      auto_algo_enabled: Number(row.auto_algo_enabled || 0) === 1,
      brokerVault,
      static_ip_verified: brokerVault.staticIpVerified,
      verified_at: brokerVault.verifiedAt,
      version: Math.max(Number(row.version || 1), Number(strategyConfig.version || 1)),
      updatedBy: row.updated_by || strategyConfig.updatedBy,
      updatedAt: row.updated_at || strategyConfig.updatedAt,
    };
  }
}

export const systemConfigVaultService = new SystemConfigVaultService();
