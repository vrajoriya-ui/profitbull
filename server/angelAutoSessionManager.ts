import speakeasy from 'speakeasy';
import { systemConfigVaultService } from './systemConfigVaultService';
import { angelBrokerService } from './angelBrokerService';
import type { BrokerStaticIpVaultPublic } from '../src/types/scanner';

export interface AutoLoginExecutionResult {
  success: boolean;
  reason: string;
  message: string;
  clientId: string;
  sessionUpdatedAt: string | null;
  vault: BrokerStaticIpVaultPublic;
}

class AngelAutoSessionManager {
  private inFlightLogin: Promise<AutoLoginExecutionResult> | null = null;
  private initialized = false;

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
      const { clientId, apiKey, mpin, totpSecret, verifiedStaticIpv4 } = vaultCreds;

      if (!clientId || !apiKey || !mpin || !totpSecret) {
        const missing: string[] = [];
        if (!clientId) missing.push('Client ID');
        if (!apiKey) missing.push('API Key');
        if (!mpin) missing.push('MPIN');
        if (!totpSecret) missing.push('TOTP Secret Key');
        const msg = `Auto-Session Manager skipped (${reason}): missing ${missing.join(', ')} in Broker & Static IP Vault.`;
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

      // Ensure AngelBrokerService has the persisted API key & static IP headers loaded before login
      angelBrokerService.hydrateFromVault(vaultCreds);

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
          angelBrokerService.hydrateFromVault(refreshedDecrypted);

          return {
            success: true,
            reason,
            message: `Angel One SmartAPI session refreshed via TOTP (${reason}) for ${clientId}.`,
            clientId,
            sessionUpdatedAt: updatedVault.sessionUpdatedAt,
            vault: systemConfigVaultService.getPublicVault(),
          };
        }

        const errMsg =
          loginRes.formattedError ||
          String(loginRes.json?.message || '').trim() ||
          `SmartAPI loginByPassword failed (HTTP ${loginRes.status}).`;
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
      } catch (err: any) {
        const errMsg = String(err?.message || 'Network error contacting Angel One SmartAPI loginByPassword.');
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
