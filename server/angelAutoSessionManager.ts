import crypto from 'crypto';
import speakeasy from 'speakeasy';
import { systemConfigVaultService } from './systemConfigVaultService';
import { angelBrokerService } from './angelBrokerService';
import {
  ADMIN_PERSISTENT_SESSION_ID,
  getDecryptedPersistentSession,
  savePersistentBrokerSession,
} from './persistentBrokerSessionService';
import type { BrokerStaticIpVaultPublic } from '../src/types/scanner';

export interface AutoLoginExecutionResult {
  success: boolean;
  reason: string;
  message: string;
  clientId: string;
  sessionUpdatedAt: string | null;
  vault: BrokerStaticIpVaultPublic;
}

function fingerprintCredentials(
  clientId: string,
  apiKey: string,
  mpin: string,
  totpSecret: string
): string {
  return crypto
    .createHash('sha256')
    .update(`${clientId}|${apiKey}|${mpin}|${totpSecret}`)
    .digest('hex');
}

function isPermanentCredentialRejection(errorCode: string | null | undefined, message: string): boolean {
  const code = String(errorCode || '').trim().toUpperCase();
  const msg = String(message || '');
  if (
    code === 'AB1007' &&
    /invalid client|invalid mpin|invalid pin|invalid password|wrong pin|wrong mpin|invalid totp|invalid api/i.test(
      msg
    )
  ) {
    return true;
  }
  if (
    code === 'AB1004' ||
    code === 'AB1006' ||
    code === 'AB1010' ||
    code === 'AB1050'
  ) {
    return true;
  }
  return /invalid client id or mpin|invalid mpin|invalid totp|invalid api key|client.*blocked|account.*locked|account.*suspended/i.test(
    msg
  );
}

class AngelAutoSessionManager {
  private inFlightLogin: Promise<AutoLoginExecutionResult> | null = null;
  private initialized = false;
  private blockedCredentialFingerprint: string | null = null;
  private blockedCredentialReason: string | null = null;

  public clearCredentialBlock(): void {
    this.blockedCredentialFingerprint = null;
    this.blockedCredentialReason = null;
  }

  /**
   * Mirror a verified Angel One SmartAPI admin login into SQLite system_config so
   * background auto-relogin and boot hydration never revert to a stale MPIN/token.
   */
  public syncVerifiedAdminSession(params: {
    clientId?: string | null;
    apiKey?: string | null;
    mpin?: string | null;
    totpSecret?: string | null;
    jwtToken?: string | null;
    refreshToken?: string | null;
    feedToken?: string | null;
    actor?: string;
  }): BrokerStaticIpVaultPublic {
    this.clearCredentialBlock();
    const actor = params.actor || 'admin-connect';
    systemConfigVaultService.saveVaultCredentials(
      {
        clientId: params.clientId || undefined,
        apiKey: params.apiKey || undefined,
        mpin: params.mpin || undefined,
        totpSecret: params.totpSecret || undefined,
      },
      actor
    );
    return systemConfigVaultService.saveSessionTokens({
      jwtToken: params.jwtToken || null,
      refreshToken: params.refreshToken || null,
      feedToken: params.feedToken || null,
      status: 'SUCCESS',
      error: null,
      actor,
    });
  }

  /**
   * Generate a fresh RFC 6238 6-digit TOTP using speakeasy from the Base32 secret stored in system_config.
   */
  public generateTotpCode(base32Secret: string): string {
    const clean = String(base32Secret || '')
      .trim()
      .toUpperCase()
      .replace(/[\s-]/g, '');
    if (!clean) return '';
    return speakeasy.totp({
      secret: clean,
      encoding: 'base32',
      step: 30,
      digits: 6,
    });
  }

  /**
   * Hydrate AngelBrokerService from persisted system_config on startup and wire AG8001 recovery hook.
   */
  public bootstrapFromDatabase(): BrokerStaticIpVaultPublic {
    const decrypted = systemConfigVaultService.getDecryptedVault();
    angelBrokerService.hydrateFromVault(decrypted);

    if (!this.initialized) {
      angelBrokerService.setVaultAutoLoginCallback(async (reason: string) => {
        const res = await this.autoLoginFromVault(reason);
        return res.success;
      });
      this.initialized = true;
    }

    return systemConfigVaultService.getPublicVault();
  }

  /**
   * Automatically authenticate with Angel One SmartAPI using stored Vault credentials
   * (Client ID, API Key, MPIN, Base32 TOTP Secret Key) via /rest/auth/angelbroking/user/v1/loginByPassword,
   * and persist fresh jwtToken, refreshToken, and feedToken into system_config.
   */
  public async autoLoginFromVault(reason = 'MANUAL_TRIGGER'): Promise<AutoLoginExecutionResult> {
    if (this.inFlightLogin) {
      return this.inFlightLogin;
    }

    const task = (async (): Promise<AutoLoginExecutionResult> => {
      const vaultCreds = systemConfigVaultService.getDecryptedVault();
      let { clientId, apiKey, mpin, totpSecret, verifiedStaticIpv4 } = vaultCreds;

      // Sync newer or verified credentials from Persistent_Broker_Sessions if SQLite vault is empty OR holds a stale MPIN
      let syncedFromPersisted = false;
      const persisted = await getDecryptedPersistentSession(ADMIN_PERSISTENT_SESSION_ID);
      if (persisted && persisted.keepAliveOnLogout) {
        const persistedTime = Date.parse(persisted.updatedAt || '') || 0;
        const vaultPub = systemConfigVaultService.getPublicVault();
        const vaultTime = Date.parse(vaultPub.updatedAt || vaultCreds.sessionUpdatedAt || '') || 0;
        const vaultIsEmpty = !clientId || !apiKey || !mpin || !totpSecret;
        const vaultFailedLast = vaultPub.lastAutoLoginStatus === 'FAILED';
        const hasDifferentCreds =
          Boolean(persisted.mpin && persisted.mpin !== mpin) ||
          Boolean(persisted.clientCode && persisted.clientCode !== clientId) ||
          Boolean(persisted.apiKey && persisted.apiKey !== apiKey) ||
          Boolean(persisted.totpSecret && persisted.totpSecret !== totpSecret);
        const persistedLooksHealthy = Boolean(persisted.isConnected && !persisted.lastError);
        if (
          vaultIsEmpty ||
          (hasDifferentCreds && (persistedTime > vaultTime || (vaultFailedLast && persistedLooksHealthy)))
        ) {
          clientId = persisted.clientCode || clientId;
          apiKey = persisted.apiKey || apiKey;
          mpin = persisted.mpin || mpin;
          totpSecret = persisted.totpSecret || totpSecret;
          syncedFromPersisted = true;
          console.log(
            `[SESSION_PERSIST][VAULT_SYNC] role=ADMIN clientCode=${clientId} reason=Synced newer/verified credentials from Persistent_Broker_Sessions`
          );
        }
      }

      if (!clientId || !apiKey || !mpin || !totpSecret) {
        const missing: string[] = [];
        if (!clientId) missing.push('Client ID');
        if (!apiKey) missing.push('API Key');
        if (!mpin) missing.push('MPIN');
        if (!totpSecret) missing.push('TOTP Secret Key');
        const msg = `Auto-Session Manager skipped (${reason}): missing ${missing.join(', ')} in Broker & Static IP Vault.`;
        console.warn(`[SESSION_PERSIST][FAILED] role=ADMIN clientCode=${clientId || 'NONE'} reason=${msg}`);
        const updatedVault = systemConfigVaultService.saveSessionTokens({
          status: 'FAILED',
          error: msg,
          actor: `auto-session:${reason}`,
        });
        return {
          success: false,
          reason,
          message: msg,
          clientId: clientId || '',
          sessionUpdatedAt: updatedVault.sessionUpdatedAt,
          vault: updatedVault,
        };
      }

      const currentFingerprint = fingerprintCredentials(clientId, apiKey, mpin, totpSecret);
      const isManualTrigger = reason === 'MANUAL_TRIGGER' || reason === 'ADMIN_CONNECT';
      if (isManualTrigger) {
        this.clearCredentialBlock();
      } else if (
        this.blockedCredentialFingerprint &&
        this.blockedCredentialFingerprint === currentFingerprint
      ) {
        return {
          success: false,
          reason,
          message:
            this.blockedCredentialReason ||
            'Background auto-relogin paused after credential rejection. Update MPIN/Client ID in Admin Broker Vault or trigger manual reconnect.',
          clientId,
          sessionUpdatedAt: systemConfigVaultService.getPublicVault().sessionUpdatedAt,
          vault: systemConfigVaultService.getPublicVault(),
        };
      } else if (
        this.blockedCredentialFingerprint &&
        this.blockedCredentialFingerprint !== currentFingerprint
      ) {
        // Credentials were updated; lift previous block automatically
        this.clearCredentialBlock();
      }

      // Ensure AngelBrokerService has the merged (potentially synced) API key & static IP headers loaded before login
      angelBrokerService.hydrateFromVault({
        ...vaultCreds,
        clientId,
        apiKey,
        mpin,
        totpSecret,
      });

      const totp = this.generateTotpCode(totpSecret);
      if (!/^\d{6}$/.test(totp)) {
        const msg = `Invalid TOTP Secret Key in Broker Vault: unable to generate 6-digit TOTP (${reason}).`;
        const updatedVault = systemConfigVaultService.saveSessionTokens({
          status: 'FAILED',
          error: msg,
          actor: `auto-session:${reason}`,
        });
        return {
          success: false,
          reason,
          message: msg,
          clientId,
          sessionUpdatedAt: updatedVault.sessionUpdatedAt,
          vault: updatedVault,
        };
      }

      try {
        const loginRes = await angelBrokerService.performSmartApiLogin({
          apiKey,
          clientCode: clientId,
          mpin,
          totp,
          timeoutMs: 14_000,
        });

        const jwtToken =
          typeof loginRes.json?.data?.jwtToken === 'string'
            ? loginRes.json.data.jwtToken.trim()
            : '';
        const refreshToken =
          typeof loginRes.json?.data?.refreshToken === 'string'
            ? loginRes.json.data.refreshToken.trim()
            : '';
        const feedToken =
          typeof loginRes.json?.data?.feedToken === 'string'
            ? loginRes.json.data.feedToken.trim()
            : '';

        if (loginRes.json?.status === true && jwtToken.length > 20) {
          this.clearCredentialBlock();
          if (syncedFromPersisted) {
            systemConfigVaultService.saveVaultCredentials(
              { clientId, apiKey, mpin, totpSecret },
              `auto-session:${reason}`
            );
          }
          const updatedVault = systemConfigVaultService.saveSessionTokens({
            jwtToken,
            refreshToken: refreshToken || null,
            feedToken: feedToken || null,
            status: 'SUCCESS',
            error: null,
            actor: `auto-session:${reason}`,
          });

          // If a Verified Static IPv4 is configured and Angel One accepted the login, ensure one-time verification stays persisted
          if (verifiedStaticIpv4 && !vaultCreds.staticIpVerified) {
            try {
              systemConfigVaultService.markStaticIpVerified(verifiedStaticIpv4, `auto-session:${reason}`);
            } catch {
              // Non-fatal
            }
          }

          // Hydrate active in-memory broker service immediately so all market-data, GTT, and order calls use the fresh JWT
          const refreshedDecrypted = systemConfigVaultService.getDecryptedVault();
          angelBrokerService.hydrateFromVault({
            ...refreshedDecrypted,
            clientId,
            apiKey,
            mpin,
            totpSecret,
            jwtToken,
            refreshToken: refreshToken || null,
            feedToken: feedToken || null,
            sessionUpdatedAt: updatedVault.sessionUpdatedAt || new Date().toISOString(),
          });

          const nowIso = new Date().toISOString();
          await savePersistentBrokerSession({
            accountKey: ADMIN_PERSISTENT_SESSION_ID,
            role: 'ADMIN',
            email: process.env.ADMIN_EMAIL || 'vrajoriya@gmail.com',
            clientCode: clientId,
            apiKey,
            mpin,
            totpSecret,
            jwtToken,
            refreshToken: refreshToken || null,
            feedToken: feedToken || null,
            keepAliveOnLogout: true,
            isConnected: true,
            lastRefreshAt: nowIso,
            lastVerifiedAt: nowIso,
            lastError: null,
          });
          console.log(
            `[SESSION_PERSIST][AUTO_RELOGIN] role=ADMIN clientCode=${clientId} reason=${reason}`
          );

          return {
            success: true,
            reason,
            message: `Angel One SmartAPI session refreshed via TOTP (${reason}) for ${clientId}.`,
            clientId,
            sessionUpdatedAt: updatedVault.sessionUpdatedAt,
            vault: systemConfigVaultService.getPublicVault(),
          };
        }

        const rawBrokerMsg = String(loginRes.json?.message || '').trim();
        const errMsg =
          loginRes.formattedError ||
          rawBrokerMsg ||
          `SmartAPI loginByPassword failed (HTTP ${loginRes.status}).`;
        const updatedVault = systemConfigVaultService.saveSessionTokens({
          status: 'FAILED',
          error: errMsg,
          actor: `auto-session:${reason}`,
        });

        const isPermanentReject = isPermanentCredentialRejection(
          loginRes.errorCode,
          rawBrokerMsg || errMsg
        );
        if (isPermanentReject) {
          this.blockedCredentialFingerprint = currentFingerprint;
          this.blockedCredentialReason = errMsg;
          await savePersistentBrokerSession({
            accountKey: ADMIN_PERSISTENT_SESSION_ID,
            role: 'ADMIN',
            email: process.env.ADMIN_EMAIL || 'vrajoriya@gmail.com',
            clientCode: clientId,
            keepAliveOnLogout: true,
            isConnected: false,
            lastError: errMsg,
          }).catch(() => {});
          console.warn(
            `[SESSION_PERSIST][PAUSED] role=ADMIN clientCode=${clientId} errorCode=${loginRes.errorCode || 'NONE'} reason=Background auto-relogin paused until credentials are updated or manual login succeeds (${reason})`
          );
        } else {
          console.warn(
            `[SESSION_PERSIST][FAILED] role=ADMIN clientCode=${clientId} reason=${errMsg} (${reason})`
          );
        }
        return {
          success: false,
          reason,
          message: errMsg,
          clientId,
          sessionUpdatedAt: updatedVault.sessionUpdatedAt,
          vault: updatedVault,
        };
      } catch (err: any) {
        const errMsg = String(err?.message || 'Network error contacting Angel One SmartAPI loginByPassword.');
        console.warn(
          `[SESSION_PERSIST][FAILED] role=ADMIN clientCode=${clientId} reason=${errMsg} (${reason})`
        );
        const updatedVault = systemConfigVaultService.saveSessionTokens({
          status: 'FAILED',
          error: errMsg,
          actor: `auto-session:${reason}`,
        });
        return {
          success: false,
          reason,
          message: errMsg,
          clientId,
          sessionUpdatedAt: updatedVault.sessionUpdatedAt,
          vault: updatedVault,
        };
      }
    })();

    this.inFlightLogin = task;
    try {
      return await task;
    } finally {
      this.inFlightLogin = null;
    }
  }
}

export const angelAutoSessionManager = new AngelAutoSessionManager();
