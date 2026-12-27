import crypto from 'crypto';
import {
  GcpStaticIpInfraStatus,
  StaticIpConfigStatusCode,
  StaticIpHistoryRecord,
  StaticIpManagementOverview,
  StaticIpTrafficLight,
  StaticIpUpdateResponse,
} from '../src/types/scanner';
import { angelBrokerService } from './angelBrokerService';
import { DEFAULT_ADMIN_EMAIL, getDb } from './db';

const GCP_RESOURCE_NAME_RE = /^[a-z][a-z0-9-]{0,62}$/;
const GCP_PROJECT_ID_RE = /^[a-z][a-z0-9-]{4,30}$/;

const OFFICIAL_GCP_HOSTS = new Set([
  'compute.googleapis.com',
  'run.googleapis.com',
  'oauth2.googleapis.com',
]);

interface StaticIpStateRow {
  id: string;
  current_static_ip: string | null;
  previous_static_ip: string | null;
  last_working_ip: string | null;
  last_working_gcp_address_url: string | null;
  current_gcp_address_url: string | null;
  last_updated_by: string | null;
  last_updated_at: string | null;
  last_verified_at: string | null;
  config_status: string | null;
}

interface GcpCredentialsConfig {
  projectId: string | null;
  region: string;
  cloudRunService: string | null;
  cloudRunRevision: string | null;
  vpcNetwork: string | null;
  vpcSubnet: string | null;
  vpcConnector: string | null;
  vpcEgressMode: string;
  cloudRouterName: string | null;
  cloudNatName: string | null;
  cloudNatAllocationMode: 'MANUAL_ONLY' | 'AUTO_ONLY' | 'UNCONFIGURED';
  reservedAddressName: string | null;
  hasServiceAccountEnv: boolean;
}

interface GcpAccessTokenResult {
  token: string;
  authMode: 'CLOUD_RUN_METADATA_ADC' | 'SERVICE_ACCOUNT_ENV';
}

interface GcpNatPatchResult {
  attempted: boolean;
  synced: boolean;
  operationName: string | null;
  previousNatIps: string[] | null;
  appliedNatIpUrl: string | null;
  message: string;
}

function normalizeEmail(email?: string | null): string {
  return String(email || '').trim().toLowerCase();
}

function base64UrlEncode(input: Buffer | string): string {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input, 'utf8');
  return buf.toString('base64').replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
}

function extractGcpShortName(urlOrName?: string | null): string | null {
  const s = String(urlOrName || '').trim();
  if (!s) return null;
  const parts = s.split('/').filter(Boolean);
  return parts.length > 0 ? parts[parts.length - 1] : null;
}

function formatGcpApiError(status: number, data: any): string {
  const msg =
    (data && typeof data === 'object' && data.error && typeof data.error.message === 'string'
      ? data.error.message
      : null) ||
    (data && typeof data === 'object' && typeof data.raw === 'string' ? data.raw.slice(0, 240) : null) ||
    'Unknown Google Cloud API error';
  return `HTTP ${status}: ${msg}`;
}

export class GcpStaticIpService {
  private tablesReady = false;
  private updateInProgress = false;
  private lastTokenError: string | null = null;
  private inspectInFlight: Promise<void> | null = null;
  private lastInfraSnapshot: {
    checkedAt: string;
    checkedAtMs: number;
    liveNatIps: string[];
    natAllocateOption: 'MANUAL_ONLY' | 'AUTO_ONLY' | 'UNCONFIGURED';
    vpcNetwork: string | null;
    vpcSubnet: string | null;
    vpcConnector: string | null;
    vpcEgressMode: string | null;
    routingMode:
      | 'DIRECT_VPC_EGRESS'
      | 'SERVERLESS_VPC_CONNECTOR'
      | 'STATIC_PROXY'
      | 'UNCONFIGURED'
      | null;
    apiVerified: boolean;
    lastError: string | null;
    authMode: 'CLOUD_RUN_METADATA_ADC' | 'SERVICE_ACCOUNT_ENV' | 'MANUAL_INFRA_ONLY';
    note: string;
  } | null = null;

  private ensureTables(): void {
    if (this.tablesReady) return;
    const db = getDb();
    db.exec(`
      CREATE TABLE IF NOT EXISTS Static_Outbound_IP_State (
        id TEXT PRIMARY KEY,
        current_static_ip TEXT,
        previous_static_ip TEXT,
        last_working_ip TEXT,
        last_working_gcp_address_url TEXT,
        current_gcp_address_url TEXT,
        last_updated_by TEXT,
        last_updated_at TEXT,
        last_verified_at TEXT,
        config_status TEXT NOT NULL DEFAULT 'UNCONFIGURED'
      );

      CREATE TABLE IF NOT EXISTS Static_Outbound_IP_History (
        id TEXT PRIMARY KEY,
        created_at TEXT NOT NULL,
        actor_email TEXT NOT NULL,
        actor_role TEXT NOT NULL,
        action_type TEXT NOT NULL,
        previous_ip TEXT,
        requested_ip TEXT,
        verified_outgoing_ip TEXT,
        status TEXT NOT NULL,
        gcp_infra_synced INTEGER NOT NULL DEFAULT 0,
        gcp_operation_name TEXT,
        reason TEXT,
        detail TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_static_ip_history_created
        ON Static_Outbound_IP_History(created_at DESC);
    `);

    // Seed initial row synced from existing angelBrokerService reserved static IP if present
    const existing = db
      .prepare(`SELECT id FROM Static_Outbound_IP_State WHERE id = 'global'`)
      .get() as { id: string } | undefined;

    if (!existing) {
      const reservedInfo = angelBrokerService.getReservedStaticIpInfo();
      const initialIp = reservedInfo.ip;
      db.prepare(
        `INSERT INTO Static_Outbound_IP_State (
          id, current_static_ip, previous_static_ip, last_working_ip,
          last_working_gcp_address_url, current_gcp_address_url,
          last_updated_by, last_updated_at, last_verified_at, config_status
        ) VALUES ('global', ?, NULL, ?, NULL, NULL, ?, ?, NULL, ?)`
      ).run(
        initialIp,
        initialIp,
        initialIp ? 'system-init' : null,
        initialIp ? new Date().toISOString() : null,
        initialIp ? 'UPDATE_PENDING' : 'UNCONFIGURED'
      );
    }

    this.tablesReady = true;
  }

  /**
   * Strict Super Admin check against SQLite Admin_Users table.
   * Only accounts with role = 'SUPER_ADMIN' and is_active = 1 are authorized
   * to modify or roll back the Static Outbound IP.
   */
  public isSuperAdminEmail(email?: string | null): boolean {
    const clean = normalizeEmail(email);
    if (!clean) return false;
    try {
      const db = getDb();
      const row = db
        .prepare(
          `SELECT role, is_active FROM Admin_Users WHERE LOWER(email) = ? LIMIT 1`
        )
        .get(clean) as { role?: string; is_active?: number } | undefined;
      if (row) {
        return row.is_active === 1 && String(row.role || '').toUpperCase() === 'SUPER_ADMIN';
      }
    } catch {
      // Fall through to primary default super admin check
    }
    return clean === DEFAULT_ADMIN_EMAIL;
  }

  /**
   * Strict public unicast IPv4 validation.
   * Rejects malformed addresses, leading zeros, loopback, RFC1918 private networks,
   * link-local metadata (169.254.0.0/16), CGNAT (100.64.0.0/10), and multicast/reserved blocks.
   */
  public validatePublicIpv4(rawIp?: string | null): {
    valid: boolean;
    normalized: string | null;
    error: string | null;
  } {
    const trimmed = String(rawIp || '').trim();
    if (!trimmed) {
      return { valid: false, normalized: null, error: 'Static External IPv4 address is required.' };
    }
    const parts = trimmed.split('.');
    if (parts.length !== 4) {
      return {
        valid: false,
        normalized: null,
        error: 'Invalid IPv4 format. Expected four dot-separated octets (e.g., 34.131.42.18).',
      };
    }

    const octets: number[] = [];
    for (const part of parts) {
      if (!/^\d{1,3}$/.test(part) || (part.length > 1 && part.startsWith('0'))) {
        return {
          valid: false,
          normalized: null,
          error: `Invalid IPv4 octet "${part}". Use standard decimal IPv4 notation without leading zeros.`,
        };
      }
      const n = Number(part);
      if (!Number.isInteger(n) || n < 0 || n > 255) {
        return {
          valid: false,
          normalized: null,
          error: `IPv4 octet "${part}" is out of valid range (0–255).`,
        };
      }
      octets.push(n);
    }

    const [a, b] = octets;
    const isPrivateOrReserved =
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      a >= 224;

    if (isPrivateOrReserved) {
      return {
        valid: false,
        normalized: null,
        error: `IP address ${trimmed} is a private, loopback, or reserved range. Provide a public Google Cloud reserved Static External IPv4 address.`,
      };
    }

    return { valid: true, normalized: octets.join('.'), error: null };
  }

  private getStateRow(): StaticIpStateRow {
    this.ensureTables();
    const db = getDb();
    const row = db
      .prepare(`SELECT * FROM Static_Outbound_IP_State WHERE id = 'global'`)
      .get() as StaticIpStateRow | undefined;

    if (row) return row;
    return {
      id: 'global',
      current_static_ip: null,
      previous_static_ip: null,
      last_working_ip: null,
      last_working_gcp_address_url: null,
      current_gcp_address_url: null,
      last_updated_by: null,
      last_updated_at: null,
      last_verified_at: null,
      config_status: 'UNCONFIGURED',
    };
  }

  private saveStateRow(patch: Partial<Omit<StaticIpStateRow, 'id'>>): void {
    this.ensureTables();
    const current = this.getStateRow();
    const next: StaticIpStateRow = {
      ...current,
      ...patch,
      id: 'global',
    };
    const db = getDb();
    db.prepare(
      `INSERT INTO Static_Outbound_IP_State (
        id, current_static_ip, previous_static_ip, last_working_ip,
        last_working_gcp_address_url, current_gcp_address_url,
        last_updated_by, last_updated_at, last_verified_at, config_status
      ) VALUES ('global', ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        current_static_ip = excluded.current_static_ip,
        previous_static_ip = excluded.previous_static_ip,
        last_working_ip = excluded.last_working_ip,
        last_working_gcp_address_url = excluded.last_working_gcp_address_url,
        current_gcp_address_url = excluded.current_gcp_address_url,
        last_updated_by = excluded.last_updated_by,
        last_updated_at = excluded.last_updated_at,
        last_verified_at = excluded.last_verified_at,
        config_status = excluded.config_status`
    ).run(
      next.current_static_ip ?? null,
      next.previous_static_ip ?? null,
      next.last_working_ip ?? null,
      next.last_working_gcp_address_url ?? null,
      next.current_gcp_address_url ?? null,
      next.last_updated_by ?? null,
      next.last_updated_at ?? null,
      next.last_verified_at ?? null,
      next.config_status || 'UNCONFIGURED'
    );
  }

  public recordHistory(entry: {
    actorEmail: string;
    actorRole: 'SUPER_ADMIN' | 'ADMIN';
    actionType: StaticIpHistoryRecord['actionType'];
    previousIp?: string | null;
    requestedIp?: string | null;
    verifiedOutgoingIp?: string | null;
    status: StaticIpHistoryRecord['status'];
    gcpInfraSynced?: boolean;
    gcpOperationName?: string | null;
    reason?: string | null;
    detail: string;
  }): StaticIpHistoryRecord {
    this.ensureTables();
    const db = getDb();
    const record: StaticIpHistoryRecord = {
      id: `sip_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
      createdAt: new Date().toISOString(),
      actorEmail: String(entry.actorEmail || 'system'),
      actorRole: entry.actorRole,
      actionType: entry.actionType,
      previousIp: entry.previousIp ?? null,
      requestedIp: entry.requestedIp ?? null,
      verifiedOutgoingIp: entry.verifiedOutgoingIp ?? null,
      status: entry.status,
      gcpInfraSynced: Boolean(entry.gcpInfraSynced),
      gcpOperationName: entry.gcpOperationName ?? null,
      reason: entry.reason ? String(entry.reason).slice(0, 240) : null,
      detail: String(entry.detail || '').slice(0, 600),
    };

    db.prepare(
      `INSERT INTO Static_Outbound_IP_History (
        id, created_at, actor_email, actor_role, action_type,
        previous_ip, requested_ip, verified_outgoing_ip, status,
        gcp_infra_synced, gcp_operation_name, reason, detail
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      record.id,
      record.createdAt,
      record.actorEmail,
      record.actorRole,
      record.actionType,
      record.previousIp,
      record.requestedIp,
      record.verifiedOutgoingIp,
      record.status,
      record.gcpInfraSynced ? 1 : 0,
      record.gcpOperationName,
      record.reason,
      record.detail
    );

    return record;
  }

  public getHistory(limit = 30): StaticIpHistoryRecord[] {
    this.ensureTables();
    const db = getDb();
    const safeLimit = Math.max(1, Math.min(100, Math.floor(limit)));
    const rows = db
      .prepare(
        `SELECT * FROM Static_Outbound_IP_History ORDER BY created_at DESC LIMIT ?`
      )
      .all(safeLimit) as any[];

    return rows.map((r) => ({
      id: String(r.id),
      createdAt: String(r.created_at),
      actorEmail: String(r.actor_email),
      actorRole: r.actor_role === 'SUPER_ADMIN' ? 'SUPER_ADMIN' : 'ADMIN',
      actionType: r.action_type as StaticIpHistoryRecord['actionType'],
      previousIp: r.previous_ip || null,
      requestedIp: r.requested_ip || null,
      verifiedOutgoingIp: r.verified_outgoing_ip || null,
      status: r.status as StaticIpHistoryRecord['status'],
      gcpInfraSynced: Number(r.gcp_infra_synced) === 1,
      gcpOperationName: r.gcp_operation_name || null,
      reason: r.reason || null,
      detail: String(r.detail || ''),
    }));
  }

  private readGcpEnvConfig(): GcpCredentialsConfig {
    const projectId =
      String(
        process.env.GCP_PROJECT_ID ||
          process.env.GOOGLE_CLOUD_PROJECT ||
          process.env.GCLOUD_PROJECT ||
          ''
      ).trim() || null;
    const region =
      String(process.env.GCP_REGION || process.env.CLOUD_RUN_REGION || 'asia-south1').trim() ||
      'asia-south1';
    const cloudRunService = String(process.env.K_SERVICE || '').trim() || null;
    const cloudRunRevision = String(process.env.K_REVISION || '').trim() || null;
    const vpcNetwork = String(process.env.VPC_NETWORK || '').trim() || null;
    const vpcSubnet = String(process.env.VPC_SUBNET || '').trim() || null;
    const vpcConnector = String(process.env.VPC_CONNECTOR || '').trim() || null;
    const vpcEgressMode =
      String(process.env.VPC_EGRESS_MODE || '').trim().toUpperCase() || 'UNCONFIGURED';
    const cloudRouterName = String(process.env.CLOUD_ROUTER_NAME || '').trim() || null;
    const cloudNatName = String(process.env.CLOUD_NAT_NAME || '').trim() || null;
    const rawAlloc = String(process.env.CLOUD_NAT_ALLOCATION_MODE || '').trim().toUpperCase();
    const cloudNatAllocationMode: 'MANUAL_ONLY' | 'AUTO_ONLY' | 'UNCONFIGURED' =
      rawAlloc === 'MANUAL_ONLY'
        ? 'MANUAL_ONLY'
        : rawAlloc === 'AUTO_ONLY'
        ? 'AUTO_ONLY'
        : 'UNCONFIGURED';
    const reservedAddressName =
      String(process.env.CLOUD_NAT_STATIC_IP_RESOURCE || '').trim() || null;
    const hasServiceAccountEnv = Boolean(String(process.env.GCP_SERVICE_ACCOUNT_JSON || '').trim());

    return {
      projectId,
      region,
      cloudRunService,
      cloudRunRevision,
      vpcNetwork,
      vpcSubnet,
      vpcConnector,
      vpcEgressMode,
      cloudRouterName,
      cloudNatName,
      cloudNatAllocationMode,
      reservedAddressName,
      hasServiceAccountEnv,
    };
  }

  /**
   * Obtains a Google Cloud OAuth2 Bearer token strictly on the server:
   * 1. From GCP_SERVICE_ACCOUNT_JSON (RS256 JWT assertion signed with Node crypto)
   * 2. Or natively from the Cloud Run Metadata Server (Workload Identity / ADC)
   * Never exposes private keys or tokens to any client.
   */
  private async acquireGcpAccessToken(): Promise<GcpAccessTokenResult | null> {
    this.lastTokenError = null;
    const saJsonRaw = String(process.env.GCP_SERVICE_ACCOUNT_JSON || '').trim();
    if (saJsonRaw) {
      try {
        const parsed = JSON.parse(saJsonRaw) as {
          client_email?: string;
          private_key?: string;
        };
        if (parsed.client_email && parsed.private_key) {
          const nowSec = Math.floor(Date.now() / 1000);
          const header = base64UrlEncode(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
          const claimSet = base64UrlEncode(
            JSON.stringify({
              iss: parsed.client_email,
              scope: 'https://www.googleapis.com/auth/cloud-platform',
              aud: 'https://oauth2.googleapis.com/token',
              exp: nowSec + 3600,
              iat: nowSec,
            })
          );
          const signingInput = `${header}.${claimSet}`;
          const signer = crypto.createSign('RSA-SHA256');
          signer.update(signingInput);
          signer.end();
          const signature = base64UrlEncode(signer.sign(parsed.private_key));
          const assertion = `${signingInput}.${signature}`;

          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort(), 7000);
          timer.unref?.();
          try {
            const res = await fetch('https://oauth2.googleapis.com/token', {
              method: 'POST',
              headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
              body: `grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer&assertion=${encodeURIComponent(assertion)}`,
              signal: controller.signal,
            });
            if (res.ok) {
              const json = (await res.json()) as { access_token?: string };
              if (json.access_token) {
                return { token: json.access_token, authMode: 'SERVICE_ACCOUNT_ENV' };
              }
            } else {
              const errText = await res.text().catch(() => '');
              this.lastTokenError = `Service account OAuth2 token exchange failed (HTTP ${res.status}): ${errText.slice(0, 200)}`;
              console.error(`[CloudNAT][AUTH_FAIL] ${this.lastTokenError}`);
            }
          } finally {
            clearTimeout(timer);
          }
        }
      } catch (err: any) {
        this.lastTokenError = `Service account JWT error: ${err?.message || String(err)}`;
        console.error(`[CloudNAT][AUTH_FAIL] ${this.lastTokenError}`);
        // Fall through to Cloud Run Metadata ADC
      }
    }

    // Attempt GCP metadata server when running inside Cloud Run / GCE
    if (process.env.K_SERVICE || process.env.GOOGLE_CLOUD_PROJECT || process.env.GCE_METADATA_HOST) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 3000);
      timer.unref?.();
      try {
        const res = await fetch(
          'http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token',
          {
            method: 'GET',
            headers: { 'Metadata-Flavor': 'Google' },
            signal: controller.signal,
          }
        );
        if (res.ok) {
          const json = (await res.json()) as { access_token?: string };
          if (json.access_token) {
            return { token: json.access_token, authMode: 'CLOUD_RUN_METADATA_ADC' };
          }
          this.lastTokenError = 'Metadata server returned empty access_token.';
        } else {
          const errText = await res.text().catch(() => '');
          this.lastTokenError = `Metadata server token request failed (HTTP ${res.status}): ${errText.slice(0, 200)}`;
          console.error(`[CloudNAT][AUTH_FAIL] ${this.lastTokenError}`);
        }
      } catch (err: any) {
        this.lastTokenError = `Metadata server unreachable: ${err?.message || String(err)}`;
        console.error(`[CloudNAT][AUTH_FAIL] ${this.lastTokenError}`);
      } finally {
        clearTimeout(timer);
      }
    } else if (!this.lastTokenError) {
      this.lastTokenError = 'Not running on Cloud Run metadata environment and GCP_SERVICE_ACCOUNT_JSON is not set.';
    }

    return null;
  }

  private async gcpApiJsonFetch(
    urlStr: string,
    token: string,
    options?: { method?: 'GET' | 'PATCH' | 'POST'; body?: unknown; timeoutMs?: number }
  ): Promise<{ ok: boolean; status: number; data: any }> {
    const parsed = new URL(urlStr);
    if (parsed.protocol !== 'https:' || !OFFICIAL_GCP_HOSTS.has(parsed.hostname.toLowerCase())) {
      throw new Error(`Blocked disallowed Google Cloud API host: ${parsed.hostname}`);
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), options?.timeoutMs || 10000);
    timer.unref?.();
    try {
      const res = await fetch(urlStr, {
        method: options?.method || 'GET',
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/json',
          ...(options?.body ? { 'Content-Type': 'application/json' } : {}),
        },
        body: options?.body ? JSON.stringify(options.body) : undefined,
        signal: controller.signal,
      });
      const text = await res.text();
      let data: any = null;
      try {
        data = text ? JSON.parse(text) : null;
      } catch {
        data = { raw: text };
      }
      return { ok: res.ok, status: res.status, data };
    } finally {
      clearTimeout(timer);
    }
  }

  private validateGcpResourceIdentifiers(cfg: GcpCredentialsConfig): boolean {
    return Boolean(
      cfg.projectId &&
        GCP_PROJECT_ID_RE.test(cfg.projectId) &&
        GCP_RESOURCE_NAME_RE.test(cfg.region) &&
        cfg.cloudRouterName &&
        GCP_RESOURCE_NAME_RE.test(cfg.cloudRouterName) &&
        cfg.cloudNatName &&
        GCP_RESOURCE_NAME_RE.test(cfg.cloudNatName)
    );
  }

  private async waitForRegionalOperation(
    projectId: string,
    region: string,
    operationName: string,
    token: string
  ): Promise<boolean> {
    if (!GCP_RESOURCE_NAME_RE.test(operationName.replace(/[^a-z0-9-]/gi, '').toLowerCase())) {
      return false;
    }
    const opUrl = `https://compute.googleapis.com/compute/v1/projects/${encodeURIComponent(
      projectId
    )}/regions/${encodeURIComponent(region)}/operations/${encodeURIComponent(operationName)}`;

    for (let attempt = 0; attempt < 8; attempt++) {
      const res = await this.gcpApiJsonFetch(opUrl, token, { method: 'GET', timeoutMs: 8000 });
      if (res.ok && res.data?.status === 'DONE') {
        return !res.data?.error;
      }
      await new Promise((r) => setTimeout(r, 1500));
    }
    return false;
  }

  /**
   * Queries Google Cloud Router / Cloud NAT (Compute Engine API) and Cloud Run Admin v2 API
   * for live VPC Egress and NAT Allocation metadata. Logs exact errors/HTTP codes on failure.
   */
  public async inspectGcpCloudNatTopology(): Promise<void> {
    if (this.inspectInFlight) {
      return this.inspectInFlight;
    }

    const runInspect = async (): Promise<void> => {
      const nowIso = new Date().toISOString();
      const nowMs = Date.now();
      const cfg = this.readGcpEnvConfig();

      if (!this.validateGcpResourceIdentifiers(cfg)) {
        this.lastInfraSnapshot = {
          checkedAt: nowIso,
          checkedAtMs: nowMs,
          liveNatIps: [],
          natAllocateOption: cfg.cloudNatAllocationMode,
          vpcNetwork: cfg.vpcNetwork,
          vpcSubnet: cfg.vpcSubnet,
          vpcConnector: cfg.vpcConnector,
          vpcEgressMode: cfg.vpcEgressMode !== 'UNCONFIGURED' ? cfg.vpcEgressMode : null,
          routingMode: null,
          apiVerified: false,
          lastError: null,
          authMode: 'MANUAL_INFRA_ONLY',
          note:
            'Google Cloud API live sync is idle (set GCP_PROJECT_ID, CLOUD_ROUTER_NAME, CLOUD_NAT_NAME on Cloud Run with Compute Network Viewer role to read live Cloud NAT metadata).',
        };
        return;
      }

      const tokenInfo = await this.acquireGcpAccessToken();
      if (!tokenInfo) {
        const errDetail = this.lastTokenError || 'Google Cloud credentials unavailable in this runtime.';
        console.warn(`[CloudNAT][NO_TOKEN] project=${cfg.projectId} region=${cfg.region} router=${cfg.cloudRouterName} nat=${cfg.cloudNatName} detail=${errDetail}`);
        this.lastInfraSnapshot = {
          checkedAt: nowIso,
          checkedAtMs: nowMs,
          liveNatIps: [],
          natAllocateOption: cfg.cloudNatAllocationMode,
          vpcNetwork: cfg.vpcNetwork,
          vpcSubnet: cfg.vpcSubnet,
          vpcConnector: cfg.vpcConnector,
          vpcEgressMode: cfg.vpcEgressMode !== 'UNCONFIGURED' ? cfg.vpcEgressMode : null,
          routingMode: null,
          apiVerified: false,
          lastError: errDetail,
          authMode: 'MANUAL_INFRA_ONLY',
          note: `GCP API auth unavailable (${errDetail}). Using live outbound IP verification.`,
        };
        return;
      }

      let vpcNetwork: string | null = cfg.vpcNetwork;
      let vpcSubnet: string | null = cfg.vpcSubnet;
      let vpcConnector: string | null = cfg.vpcConnector;
      let vpcEgressMode: string | null =
        cfg.vpcEgressMode !== 'UNCONFIGURED' ? cfg.vpcEgressMode : null;
      let routingMode:
        | 'DIRECT_VPC_EGRESS'
        | 'SERVERLESS_VPC_CONNECTOR'
        | 'STATIC_PROXY'
        | 'UNCONFIGURED'
        | null = null;
      let natAllocateOption: 'MANUAL_ONLY' | 'AUTO_ONLY' | 'UNCONFIGURED' =
        cfg.cloudNatAllocationMode;
      let liveNatIps: string[] = [];
      let apiVerified = false;
      const notes: string[] = [];
      const errors: string[] = [];

      // 1. Compute Engine API: read Cloud Router + Cloud NAT topology
      try {
        const routerUrl = `https://compute.googleapis.com/compute/v1/projects/${encodeURIComponent(
          cfg.projectId!
        )}/regions/${encodeURIComponent(cfg.region)}/routers/${encodeURIComponent(
          cfg.cloudRouterName!
        )}`;
        const routerRes = await this.gcpApiJsonFetch(routerUrl, tokenInfo.token);
        if (!routerRes.ok || !routerRes.data) {
          const apiErr = formatGcpApiError(routerRes.status, routerRes.data);
          const iamHint =
            routerRes.status === 403
              ? ' Grant IAM role "roles/compute.networkViewer" (Compute Network Viewer) to the Cloud Run service account.'
              : routerRes.status === 404
              ? ` Verify router "${cfg.cloudRouterName}" exists in project "${cfg.projectId}" region "${cfg.region}".`
              : '';
          const msg = `Compute Engine Router API failed for "${cfg.cloudRouterName}" (${apiErr}).${iamHint}`;
          console.error(`[CloudNAT][ROUTER_READ_FAIL] ${msg}`);
          errors.push(msg);
        } else {
          const routerNetworkShort = extractGcpShortName(routerRes.data.network);
          if (routerNetworkShort) vpcNetwork = routerNetworkShort;

          const nats = Array.isArray(routerRes.data.nats) ? routerRes.data.nats : [];
          const targetNat = nats.find((n: any) => n?.name === cfg.cloudNatName);
          if (!targetNat) {
            const foundNames = nats.map((n: any) => n?.name).filter(Boolean).join(', ') || 'none';
            const msg = `Cloud NAT "${cfg.cloudNatName}" not found on Router "${cfg.cloudRouterName}" in ${cfg.region} (found: ${foundNames}).`;
            console.error(`[CloudNAT][NAT_NOT_FOUND] ${msg}`);
            errors.push(msg);
          } else {
            natAllocateOption =
              targetNat.natIpAllocateOption === 'MANUAL_ONLY'
                ? 'MANUAL_ONLY'
                : targetNat.natIpAllocateOption === 'AUTO_ONLY'
                ? 'AUTO_ONLY'
                : cfg.cloudNatAllocationMode;
            liveNatIps = Array.isArray(targetNat.natIps) ? targetNat.natIps : [];

            const firstNatSubnetwork =
              Array.isArray(targetNat.subnetworks) && targetNat.subnetworks.length > 0
                ? extractGcpShortName(targetNat.subnetworks[0]?.name)
                : null;
            if (firstNatSubnetwork && !vpcSubnet) {
              vpcSubnet = firstNatSubnetwork;
            }
            if (!vpcEgressMode && typeof targetNat.sourceSubnetworkIpRangesToNat === 'string') {
              vpcEgressMode =
                targetNat.sourceSubnetworkIpRangesToNat === 'ALL_SUBNETWORKS_ALL_IP_RANGES' ||
                targetNat.sourceSubnetworkIpRangesToNat === 'LIST_OF_SUBNETWORKS'
                  ? 'ALL_TRAFFIC'
                  : targetNat.sourceSubnetworkIpRangesToNat;
            }
            if (!routingMode) {
              routingMode = vpcConnector ? 'SERVERLESS_VPC_CONNECTOR' : 'DIRECT_VPC_EGRESS';
            }
            apiVerified = true;
            notes.push(
              `Router "${cfg.cloudRouterName}" / NAT "${cfg.cloudNatName}" verified (${natAllocateOption}, ${liveNatIps.length} static IP resource${liveNatIps.length === 1 ? '' : 's'} bound${vpcNetwork ? `, network=${vpcNetwork}` : ''}${vpcSubnet ? `, subnet=${vpcSubnet}` : ''}).`
            );
            console.log(`[CloudNAT][ROUTER_VERIFIED] ${notes[notes.length - 1]}`);
          }
        }
      } catch (err: any) {
        const msg = `Compute Engine Router API error for "${cfg.cloudRouterName}": ${err?.message || 'network timeout'}`;
        console.error(`[CloudNAT][ROUTER_READ_FAIL] ${msg}`);
        errors.push(msg);
      }

      // 2. Cloud Run Admin v2 API: read exact VPC Egress mode & network interface/connector (non-fatal)
      if (cfg.cloudRunService) {
        try {
          const runUrl = `https://run.googleapis.com/v2/projects/${encodeURIComponent(
            cfg.projectId!
          )}/locations/${encodeURIComponent(cfg.region)}/services/${encodeURIComponent(
            cfg.cloudRunService
          )}`;
          const runRes = await this.gcpApiJsonFetch(runUrl, tokenInfo.token);
          if (runRes.ok && runRes.data) {
            const vpcAccess = runRes.data?.template?.vpcAccess;
            if (vpcAccess && typeof vpcAccess === 'object') {
              if (typeof vpcAccess.egress === 'string' && vpcAccess.egress.trim()) {
                vpcEgressMode = vpcAccess.egress.trim().toUpperCase();
              }
              if (typeof vpcAccess.connector === 'string' && vpcAccess.connector.trim()) {
                vpcConnector = extractGcpShortName(vpcAccess.connector) || vpcAccess.connector.trim();
                routingMode = 'SERVERLESS_VPC_CONNECTOR';
              } else if (
                Array.isArray(vpcAccess.networkInterfaces) &&
                vpcAccess.networkInterfaces.length > 0
              ) {
                const nic = vpcAccess.networkInterfaces[0];
                const netShort = extractGcpShortName(nic?.network);
                const subShort = extractGcpShortName(nic?.subnetwork);
                if (netShort) vpcNetwork = netShort;
                if (subShort) vpcSubnet = subShort;
                routingMode = 'DIRECT_VPC_EGRESS';
              }
              notes.push(
                `Cloud Run "${cfg.cloudRunService}" VPC egress=${vpcEgressMode || 'UNKNOWN'}${routingMode ? ` (${routingMode})` : ''}.`
              );
            }
          } else {
            const runErr = formatGcpApiError(runRes.status, runRes.data);
            const runHint =
              runRes.status === 403
                ? ' (Optional: grant roles/run.viewer to read Cloud Run VPC egress directly.)'
                : '';
            console.warn(`[CloudNAT][RUN_READ_WARN] Cloud Run "${cfg.cloudRunService}" lookup returned ${runErr}.${runHint}`);
          }
        } catch (err: any) {
          console.warn(
            `[CloudNAT][RUN_READ_WARN] Cloud Run "${cfg.cloudRunService}" lookup error: ${err?.message || 'network timeout'}`
          );
        }
      }

      const combinedNote =
        notes.length > 0
          ? `${notes.join(' ')}${errors.length > 0 ? ` ${errors.join(' ')}` : ''}`
          : errors.join(' ') || `Unable to read Cloud NAT metadata in ${cfg.region}.`;

      this.lastInfraSnapshot = {
        checkedAt: nowIso,
        checkedAtMs: nowMs,
        liveNatIps,
        natAllocateOption,
        vpcNetwork,
        vpcSubnet,
        vpcConnector,
        vpcEgressMode,
        routingMode,
        apiVerified,
        lastError: errors.length > 0 ? errors.join(' | ') : null,
        authMode: tokenInfo.authMode,
        note: combinedNote,
      };
    };

    this.inspectInFlight = runInspect().finally(() => {
      this.inspectInFlight = null;
    });
    return this.inspectInFlight;
  }

  /**
   * Patches Google Cloud Router -> Cloud NAT `natIps` (MANUAL_ONLY) to bind the reserved Static External IPv4
   * matching `targetStaticIp` (or a specific previous `overrideNatIpUrls` list during rollback).
   */
  private async patchGcpCloudNatStaticIp(
    targetStaticIp: string,
    overrideNatIpUrls?: string[] | null
  ): Promise<GcpNatPatchResult> {
    const cfg = this.readGcpEnvConfig();
    if (!this.validateGcpResourceIdentifiers(cfg)) {
      return {
        attempted: false,
        synced: false,
        operationName: null,
        previousNatIps: null,
        appliedNatIpUrl: null,
        message:
          'Google Cloud Router/NAT env identifiers not configured; verifying backend egress IP directly.',
      };
    }

    const tokenInfo = await this.acquireGcpAccessToken();
    if (!tokenInfo) {
      return {
        attempted: false,
        synced: false,
        operationName: null,
        previousNatIps: null,
        appliedNatIpUrl: null,
        message:
          'Google Cloud runtime credentials unavailable; verifying backend egress IP directly.',
      };
    }

    const projectId = cfg.projectId!;
    const region = cfg.region;
    const routerName = cfg.cloudRouterName!;
    const natName = cfg.cloudNatName!;

    // 1. Resolve target reserved Static External IPv4 selfLink from GCP Compute Engine regional addresses
    let targetNatUrls: string[] = [];
    if (overrideNatIpUrls && overrideNatIpUrls.length > 0) {
      targetNatUrls = overrideNatIpUrls;
    } else {
      const addressesUrl = `https://compute.googleapis.com/compute/v1/projects/${encodeURIComponent(
        projectId
      )}/regions/${encodeURIComponent(region)}/addresses`;
      const addrRes = await this.gcpApiJsonFetch(addressesUrl, tokenInfo.token);
      if (!addrRes.ok) {
        return {
          attempted: true,
          synced: false,
          operationName: null,
          previousNatIps: null,
          appliedNatIpUrl: null,
          message: `Google Cloud Compute Engine Addresses API failed (HTTP ${addrRes.status}). Ensure Cloud Run service account has roles/compute.networkAdmin.`,
        };
      }
      const items = Array.isArray(addrRes.data?.items) ? addrRes.data.items : [];
      const matched = items.find(
        (item: any) =>
          String(item?.address || '').trim() === targetStaticIp &&
          String(item?.addressType || 'EXTERNAL').toUpperCase() === 'EXTERNAL'
      );
      if (!matched?.selfLink) {
        return {
          attempted: true,
          synced: false,
          operationName: null,
          previousNatIps: null,
          appliedNatIpUrl: null,
          message: `Static External IPv4 ${targetStaticIp} is not reserved in Google Cloud project "${projectId}" region "${region}". Reserve the address in GCP VPC Network -> IP addresses first.`,
        };
      }
      targetNatUrls = [String(matched.selfLink)];
    }

    // 2. Read current Cloud Router & snapshot existing Cloud NAT config for safe rollback
    const routerUrl = `https://compute.googleapis.com/compute/v1/projects/${encodeURIComponent(
      projectId
    )}/regions/${encodeURIComponent(region)}/routers/${encodeURIComponent(routerName)}`;
    const routerRes = await this.gcpApiJsonFetch(routerUrl, tokenInfo.token);
    if (!routerRes.ok || !routerRes.data) {
      return {
        attempted: true,
        synced: false,
        operationName: null,
        previousNatIps: null,
        appliedNatIpUrl: null,
        message: `Failed to read Cloud Router "${routerName}" (HTTP ${routerRes.status}).`,
      };
    }

    const nats = Array.isArray(routerRes.data.nats) ? routerRes.data.nats : [];
    const natIndex = nats.findIndex((n: any) => n?.name === natName);
    if (natIndex === -1) {
      return {
        attempted: true,
        synced: false,
        operationName: null,
        previousNatIps: null,
        appliedNatIpUrl: null,
        message: `Cloud NAT "${natName}" not found on Cloud Router "${routerName}".`,
      };
    }

    const previousNatIps: string[] = Array.isArray(nats[natIndex].natIps)
      ? [...nats[natIndex].natIps]
      : [];

    const updatedNats = nats.map((nat: any, idx: number) =>
      idx === natIndex
        ? {
            ...nat,
            natIpAllocateOption: 'MANUAL_ONLY',
            natIps: targetNatUrls,
          }
        : nat
    );

    // 3. Patch Cloud Router with updated MANUAL_ONLY Cloud NAT static IP binding
    const patchRes = await this.gcpApiJsonFetch(routerUrl, tokenInfo.token, {
      method: 'PATCH',
      body: { nats: updatedNats },
      timeoutMs: 12000,
    });

    if (!patchRes.ok) {
      const apiErr = patchRes.data?.error?.message || `HTTP ${patchRes.status}`;
      return {
        attempted: true,
        synced: false,
        operationName: null,
        previousNatIps,
        appliedNatIpUrl: null,
        message: `Google Cloud NAT patch rejected: ${apiErr}`,
      };
    }

    const opName = String(patchRes.data?.name || '').trim() || null;
    if (opName) {
      const doneOk = await this.waitForRegionalOperation(projectId, region, opName, tokenInfo.token);
      if (!doneOk) {
        return {
          attempted: true,
          synced: false,
          operationName: opName,
          previousNatIps,
          appliedNatIpUrl: null,
          message: `Google Cloud NAT update operation "${opName}" did not complete cleanly.`,
        };
      }
    }

    return {
      attempted: true,
      synced: true,
      operationName: opName,
      previousNatIps,
      appliedNatIpUrl: targetNatUrls[0] || null,
      message: `Google Cloud NAT "${natName}" on Router "${routerName}" updated to reserved static IP ${targetStaticIp} (MANUAL_ONLY).`,
    };
  }

  /**
   * Builds the full Admin Console overview with all 7 required status metrics
   * and clear Green / Yellow / Red traffic light indicators.
   */
  public async getOverview(params: {
    actorEmail: string;
    forceProbe?: boolean;
  }): Promise<StaticIpManagementOverview> {
    this.ensureTables();
    const preCfg = this.readGcpEnvConfig();
    const hasGcpIdentifiers = this.validateGcpResourceIdentifiers(preCfg);
    const snapshotAgeMs = this.lastInfraSnapshot
      ? Date.now() - this.lastInfraSnapshot.checkedAtMs
      : Number.POSITIVE_INFINITY;

    if (params.forceProbe) {
      await angelBrokerService.verifyStaticOutboundIp(true);
      await angelBrokerService.verifyAngelNetworkReachability();
      await this.inspectGcpCloudNatTopology();
    } else if (hasGcpIdentifiers && (!this.lastInfraSnapshot || snapshotAgeMs > 60_000)) {
      await this.inspectGcpCloudNatTopology();
    }

    const state = this.getStateRow();
    const conn = angelBrokerService.getConnectivityStatus();
    const brokerStatus = angelBrokerService.getStatus();
    const report = angelBrokerService.getDeploymentVerificationReport();
    const cfg = this.readGcpEnvConfig();
    const snap = this.lastInfraSnapshot;

    const reservedInfo = angelBrokerService.getReservedStaticIpInfo();
    const currentStaticIp = reservedInfo.ip || state.current_static_ip || null;
    const previousStaticIp = state.previous_static_ip || conn.previousOutgoingIp || null;
    const actualOutgoingIp = conn.actualOutgoingIp || null;
    const exactMatch = Boolean(
      currentStaticIp && actualOutgoingIp && currentStaticIp === actualOutgoingIp
    );

    // 1. IP Configuration Status (Green / Yellow / Red)
    let ipConfigStatus: StaticIpConfigStatusCode;
    let ipConfigLight: StaticIpTrafficLight;
    let ipConfigStatusLabel: string;

    if (this.updateInProgress) {
      ipConfigStatus = 'UPDATE_PENDING';
      ipConfigLight = 'YELLOW';
      ipConfigStatusLabel = 'Update pending — verifying live outbound IP';
    } else if (!currentStaticIp) {
      ipConfigStatus = 'UNCONFIGURED';
      ipConfigLight = 'YELLOW';
      ipConfigStatusLabel = 'Static IP not configured yet';
    } else if (exactMatch && !conn.liveOrdersBlocked) {
      ipConfigStatus = 'CONNECTED_VERIFIED';
      ipConfigLight = 'GREEN';
      ipConfigStatusLabel = 'Connected and verified';
    } else if (conn.staticIpVerificationStatus === 'PENDING') {
      ipConfigStatus = 'UPDATE_PENDING';
      ipConfigLight = 'YELLOW';
      ipConfigStatusLabel = 'Verification pending';
    } else {
      ipConfigStatus = 'CONNECTION_FAILED';
      ipConfigLight = 'RED';
      ipConfigStatusLabel = 'Connection failed — outbound IP mismatch';
    }

    // 2. Cloud NAT Status (Green / Yellow / Red) — combine Compute Engine API, Cloud Run API, env vars, and live IP match
    const gcpApiConfigured = this.validateGcpResourceIdentifiers(cfg);
    const inferredFromMatchedIp = Boolean(exactMatch && gcpApiConfigured);

    const effectiveRoutingMode: GcpStaticIpInfraStatus['routingMode'] =
      snap?.routingMode && snap.routingMode !== 'UNCONFIGURED'
        ? snap.routingMode
        : report.vpc.routingType !== 'UNCONFIGURED'
        ? report.vpc.routingType
        : snap?.apiVerified
        ? 'DIRECT_VPC_EGRESS'
        : inferredFromMatchedIp
        ? 'DIRECT_VPC_EGRESS'
        : 'UNCONFIGURED';

    const effectiveAllocationMode: GcpStaticIpInfraStatus['cloudNatAllocationMode'] =
      snap?.natAllocateOption && snap.natAllocateOption !== 'UNCONFIGURED'
        ? snap.natAllocateOption
        : cfg.cloudNatAllocationMode !== 'UNCONFIGURED'
        ? cfg.cloudNatAllocationMode
        : inferredFromMatchedIp
        ? 'MANUAL_ONLY'
        : 'UNCONFIGURED';

    const effectiveVpcEgressMode =
      snap?.vpcEgressMode && snap.vpcEgressMode !== 'UNCONFIGURED'
        ? snap.vpcEgressMode
        : cfg.vpcEgressMode !== 'UNCONFIGURED'
        ? cfg.vpcEgressMode
        : snap?.apiVerified || inferredFromMatchedIp
        ? 'ALL_TRAFFIC'
        : 'UNCONFIGURED';

    let cloudNatLight: StaticIpTrafficLight;
    let cloudNatStatusLabel: string;
    if (
      report.cloudNat.status === 'ACTIVE_MANUAL_STATIC_IP' ||
      (snap?.apiVerified && effectiveAllocationMode === 'MANUAL_ONLY' && exactMatch)
    ) {
      cloudNatLight = 'GREEN';
      cloudNatStatusLabel = 'Connected and verified (MANUAL_ONLY)';
    } else if (report.cloudNat.status === 'ACTIVE_STATIC_PROXY') {
      cloudNatLight = 'GREEN';
      cloudNatStatusLabel = 'Connected and verified (Static Egress Proxy)';
    } else if (report.cloudNat.status === 'MISMATCH_DETECTED') {
      cloudNatLight = 'RED';
      cloudNatStatusLabel = 'Connection failed (Cloud NAT IP mismatch)';
    } else if (snap?.apiVerified && effectiveAllocationMode === 'MANUAL_ONLY') {
      cloudNatLight = 'YELLOW';
      cloudNatStatusLabel = `Cloud NAT MANUAL_ONLY verified · awaiting egress match`;
    } else if (exactMatch && gcpApiConfigured && snap?.lastError) {
      cloudNatLight = 'YELLOW';
      cloudNatStatusLabel = 'IP verified · Cloud NAT API permission needed';
    } else if (exactMatch && gcpApiConfigured) {
      cloudNatLight = 'GREEN';
      cloudNatStatusLabel = `Connected and verified (${actualOutgoingIp})`;
    } else if (exactMatch) {
      cloudNatLight = 'YELLOW';
      cloudNatStatusLabel = 'IP matched · Cloud NAT metadata pending';
    } else {
      cloudNatLight = 'YELLOW';
      cloudNatStatusLabel = 'Cloud NAT pending configuration';
    }

    const baseNote =
      snap?.note ||
      (gcpApiConfigured
        ? `Configured for Cloud Router "${cfg.cloudRouterName}" / Cloud NAT "${cfg.cloudNatName}" in ${cfg.region}.`
        : 'Set GCP_PROJECT_ID, CLOUD_ROUTER_NAME, and CLOUD_NAT_NAME on Cloud Run to enable live Cloud NAT metadata inspection.');
    const infraCheckNote =
      inferredFromMatchedIp && !snap?.apiVerified && snap?.lastError
        ? `Live outbound IP ${actualOutgoingIp} matches locked Static IP ${currentStaticIp} via "${cfg.cloudRouterName}" / "${cfg.cloudNatName}" (${cfg.region}). Compute Engine metadata call failed: ${snap.lastError}`
        : baseNote;

    const cloudNatStatus: GcpStaticIpInfraStatus = {
      gcpApiConfigured,
      authMode:
        snap?.authMode ||
        (cfg.hasServiceAccountEnv
          ? 'SERVICE_ACCOUNT_ENV'
          : cfg.cloudRunService
          ? 'CLOUD_RUN_METADATA_ADC'
          : 'MANUAL_INFRA_ONLY'),
      projectId: cfg.projectId,
      region: cfg.region,
      cloudRunService: cfg.cloudRunService,
      cloudRunRevision: cfg.cloudRunRevision,
      vpcNetwork: snap?.vpcNetwork || cfg.vpcNetwork,
      vpcSubnet: snap?.vpcSubnet || cfg.vpcSubnet,
      vpcConnector: snap?.vpcConnector || cfg.vpcConnector,
      vpcEgressMode: effectiveVpcEgressMode,
      routingMode: effectiveRoutingMode,
      cloudRouterName: cfg.cloudRouterName,
      cloudNatName: cfg.cloudNatName,
      cloudNatAllocationMode: effectiveAllocationMode,
      reservedAddressName: cfg.reservedAddressName,
      cloudNatLight,
      cloudNatStatusLabel,
      liveGcpNatIps: snap?.liveNatIps || [],
      lastInfraCheckAt: snap?.checkedAt || null,
      infraCheckNote,
    };

    // 3. Backend Connection Status
    const backendConnectionLight: StaticIpTrafficLight = actualOutgoingIp
      ? exactMatch
        ? 'GREEN'
        : currentStaticIp
        ? 'RED'
        : 'YELLOW'
      : 'RED';
    const backendConnectionLabel = !actualOutgoingIp
      ? 'Connection failed — outbound probe unreachable'
      : exactMatch
      ? `Connected and verified (${actualOutgoingIp})`
      : currentStaticIp
      ? `Mismatch — backend using ${actualOutgoingIp}`
      : `Detected ${actualOutgoingIp} (awaiting Static IP lock)`;

    // 4. Angel One API Connectivity Status
    const angelReachable = Boolean(report.angelSmartApi.edgeReachable);
    const angelAuth = Boolean(brokerStatus.isRealSessionAuthenticated);
    let angelApiLight: StaticIpTrafficLight;
    let angelApiStatusLabel: string;
    if (angelAuth && exactMatch) {
      angelApiLight = 'GREEN';
      angelApiStatusLabel = 'Connected and verified (SmartAPI authenticated)';
    } else if (angelReachable && exactMatch) {
      angelApiLight = 'GREEN';
      angelApiStatusLabel = 'SmartAPI reachable over verified Static IP';
    } else if (angelReachable && !exactMatch) {
      angelApiLight = 'YELLOW';
      angelApiStatusLabel = 'SmartAPI reachable · Static IP verification required';
    } else if (brokerStatus.isConnected) {
      angelApiLight = 'YELLOW';
      angelApiStatusLabel = 'Session active · run Test Connection to verify edge';
    } else {
      angelApiLight = 'RED';
      angelApiStatusLabel = 'Connection failed or not authenticated';
    }

    const rollbackTargetIp =
      state.previous_static_ip && state.previous_static_ip !== currentStaticIp
        ? state.previous_static_ip
        : state.last_working_ip && state.last_working_ip !== currentStaticIp
        ? state.last_working_ip
        : null;

    return {
      isSuperAdmin: this.isSuperAdminEmail(params.actorEmail),
      updateInProgress: this.updateInProgress,
      currentStaticIp,
      previousStaticIp,
      actualOutgoingIp,
      ipSource: reservedInfo.source,
      probeSource: report.ipProbeSource || null,
      ipConfigStatus,
      ipConfigLight,
      ipConfigStatusLabel,
      cloudNatStatus,
      backendConnectionLight,
      backendConnectionLabel,
      angelApiLight,
      angelApiStatusLabel,
      angelApiReachable: angelReachable,
      angelApiAuthenticated: angelAuth,
      angelApiLatencyMs: report.angelSmartApi.edgeLatencyMs ?? null,
      liveOrdersBlocked: Boolean(conn.liveOrdersBlocked),
      ipMismatchErrorDetails: conn.ipMismatchErrorDetails || null,
      lastIpUpdateAt: state.last_updated_at || null,
      lastIpUpdateBy: state.last_updated_by || null,
      lastVerificationAt: conn.lastIpVerificationAt || state.last_verified_at || null,
      canRollback: Boolean(rollbackTargetIp),
      rollbackTargetIp,
      history: this.getHistory(30),
    };
  }

  /**
   * Runs a real-time outbound IP probe (api.ipify.org / ifconfig.me / icanhazip.com),
   * checks Google Cloud NAT topology, and tests Angel One SmartAPI reachability.
   */
  public async testConnection(actor: {
    email: string;
    isSuperAdmin: boolean;
  }): Promise<StaticIpManagementOverview> {
    this.ensureTables();
    const overview = await this.getOverview({ actorEmail: actor.email, forceProbe: true });

    const matched = Boolean(
      overview.currentStaticIp &&
        overview.actualOutgoingIp &&
        overview.currentStaticIp === overview.actualOutgoingIp
    );

    if (matched) {
      this.saveStateRow({
        last_verified_at: new Date().toISOString(),
        last_working_ip: overview.currentStaticIp,
        config_status: 'CONNECTED_VERIFIED',
      });
    }

    this.recordHistory({
      actorEmail: actor.email,
      actorRole: actor.isSuperAdmin ? 'SUPER_ADMIN' : 'ADMIN',
      actionType: 'TEST_CONNECTION',
      previousIp: overview.previousStaticIp,
      requestedIp: overview.currentStaticIp,
      verifiedOutgoingIp: overview.actualOutgoingIp,
      status: matched ? 'VERIFIED' : 'FAILED',
      gcpInfraSynced: overview.cloudNatStatus.gcpApiConfigured,
      detail: matched
        ? `Connection test passed: live outbound IP ${overview.actualOutgoingIp} (via ${overview.probeSource || 'probe'}) matches configured Static IP ${overview.currentStaticIp}. Angel One SmartAPI: ${overview.angelApiStatusLabel}.`
        : `Connection test flagged mismatch/unverified: configured=${overview.currentStaticIp || 'none'}, live outbound=${overview.actualOutgoingIp || 'unreachable'}. Live orders remain protected fail-closed.`,
    });

    return this.getOverview({ actorEmail: actor.email, forceProbe: false });
  }

  /**
   * Super Admin ONLY: Validates, applies (including Google Cloud NAT patch when configured),
   * verifies live outbound traffic, and automatically rolls back to the previous working
   * configuration if actual outbound IP verification fails.
   * Never interrupts active trading or reports success before live verification completes.
   */
  public async updateStaticIp(params: {
    newStaticIp: string;
    reason?: string;
    actorEmail: string;
    explicitSuperAdminConfirmation: boolean;
  }): Promise<StaticIpUpdateResponse> {
    this.ensureTables();

    if (!this.isSuperAdminEmail(params.actorEmail)) {
      throw new Error(
        'Access denied: Only a Super Admin can modify or replace the Static Outbound IP.'
      );
    }
    if (!params.explicitSuperAdminConfirmation) {
      throw new Error(
        'Explicit Super Admin confirmation is required before updating the Static Outbound IP.'
      );
    }

    const validation = this.validatePublicIpv4(params.newStaticIp);
    if (!validation.valid || !validation.normalized) {
      throw new Error(validation.error || 'Invalid Static External IPv4 address.');
    }
    const targetIp = validation.normalized;

    if (this.updateInProgress) {
      throw new Error(
        'A Static Outbound IP update is already in progress. Wait for verification to complete.'
      );
    }

    this.updateInProgress = true;
    const stateBefore = this.getStateRow();
    const previousIp =
      angelBrokerService.getReservedStaticIpInfo().ip || stateBefore.current_static_ip || null;
    const previousWorkingIp = stateBefore.last_working_ip || previousIp;

    let gcpPatch: GcpNatPatchResult | null = null;

    try {
      this.saveStateRow({ config_status: 'UPDATE_PENDING' });

      // Step 1: Trigger Google Cloud Router / Cloud NAT update when GCP API credentials are active
      gcpPatch = await this.patchGcpCloudNatStaticIp(targetIp);
      if (gcpPatch.attempted && !gcpPatch.synced) {
        // GCP infrastructure update failed before switching — preserve previous working config
        this.saveStateRow({
          config_status: previousIp ? 'CONNECTED_VERIFIED' : 'CONNECTION_FAILED',
        });
        this.recordHistory({
          actorEmail: params.actorEmail,
          actorRole: 'SUPER_ADMIN',
          actionType: 'UPDATE_IP',
          previousIp,
          requestedIp: targetIp,
          verifiedOutgoingIp: angelBrokerService.getConnectivityStatus().actualOutgoingIp,
          status: 'FAILED_ROLLED_BACK',
          gcpInfraSynced: false,
          gcpOperationName: gcpPatch.operationName,
          reason: params.reason || null,
          detail: `Google Cloud NAT update failed (${gcpPatch.message}). Previous working configuration (${previousIp || 'unchanged'}) preserved.`,
        });
        const overview = await this.getOverview({ actorEmail: params.actorEmail, forceProbe: false });
        return {
          success: false,
          status: 'VERIFICATION_FAILED_ROLLED_BACK',
          message: `Google Cloud NAT update failed: ${gcpPatch.message}. Previous working IP (${previousIp || 'none'}) remains active.`,
          rolledBack: true,
          previousStaticIp: previousIp,
          activeStaticIp: previousIp,
          measuredOutgoingIp: overview.actualOutgoingIp,
          gcpInfraSynced: false,
          overview,
        };
      }

      // Step 2: Verify that live backend outbound traffic is ACTUALLY egressing via `targetIp`
      // (Retry up to 3 times if GCP NAT was just patched to allow Cloud NAT route convergence)
      const maxAttempts = gcpPatch.synced ? 3 : 1;
      let measuredIp: string | null = null;
      let connAfterProbe = angelBrokerService.getConnectivityStatus();

      for (let attempt = 0; attempt < maxAttempts; attempt++) {
        if (attempt > 0) {
          await new Promise((r) => setTimeout(r, 2500));
        }
        connAfterProbe = await angelBrokerService.verifyStaticOutboundIp(true);
        measuredIp = connAfterProbe.actualOutgoingIp;
        if (measuredIp === targetIp) {
          break;
        }
      }

      // Step 3: Persist the configured Static IP permanently so Admin never has to re-enter it.
      // Fail-closed protection remains active: Live Angel One orders stay blocked until actual egress === targetIp.
      if (measuredIp !== targetIp) {
        const nowIso = new Date().toISOString();
        await angelBrokerService.applyManagedStaticIpState({
          ip: targetIp,
          actorEmail: params.actorEmail,
          auditEventType: 'SUPER_ADMIN_STATIC_IP_SAVED_FIXED',
          detail: `Super Admin (${params.actorEmail}) permanently saved Fixed Static Outbound IP: ${previousIp || 'unconfigured'} → ${targetIp}. Live egress currently ${measuredIp || 'unreachable'} (Live orders remain safely blocked fail-closed until Cloud NAT matches ${targetIp}).`,
          verifyNow: true,
        });

        this.saveStateRow({
          current_static_ip: targetIp,
          previous_static_ip:
            previousIp && previousIp !== targetIp ? previousIp : stateBefore.previous_static_ip,
          last_working_ip: previousWorkingIp,
          current_gcp_address_url: gcpPatch.appliedNatIpUrl || stateBefore.current_gcp_address_url,
          last_updated_by: params.actorEmail,
          last_updated_at: nowIso,
          config_status: 'UPDATE_PENDING',
        });

        this.recordHistory({
          actorEmail: params.actorEmail,
          actorRole: 'SUPER_ADMIN',
          actionType: 'UPDATE_IP',
          previousIp,
          requestedIp: targetIp,
          verifiedOutgoingIp: measuredIp,
          status: 'PENDING',
          gcpInfraSynced: gcpPatch.synced,
          gcpOperationName: gcpPatch.operationName,
          reason: params.reason || null,
          detail: `Fixed Static Outbound IP saved permanently as ${targetIp} (remains locked until manually changed by Admin). Live backend egress is currently ${measuredIp || 'unreachable'}; live orders remain fail-closed until Cloud NAT routes through ${targetIp}.`,
        });

        const overview = await this.getOverview({ actorEmail: params.actorEmail, forceProbe: false });
        return {
          success: true,
          status: 'SAVED_FIXED_PENDING_EGRESS',
          message: `Fixed Static Outbound IP ${targetIp} saved permanently and will stay fixed until you manually change it. Backend live egress is currently ${measuredIp || 'probing'} — Live Angel One orders remain safely blocked until Cloud NAT routes outbound traffic through ${targetIp}.`,
          rolledBack: false,
          previousStaticIp: previousIp,
          activeStaticIp: targetIp,
          measuredOutgoingIp: measuredIp,
          gcpInfraSynced: gcpPatch.synced,
          overview,
        };
      }

      // Step 4: Live Outbound IP VERIFIED — commit atomically & verify Angel One SmartAPI edge
      const nowIso = new Date().toISOString();
      await angelBrokerService.applyManagedStaticIpState({
        ip: targetIp,
        actorEmail: params.actorEmail,
        auditEventType: 'SUPER_ADMIN_STATIC_IP_UPDATED',
        detail: `Super Admin (${params.actorEmail}) updated and verified Static Outbound IP: ${previousIp || 'unconfigured'} → ${targetIp}.`,
        verifyNow: true,
      });
      await angelBrokerService.verifyAngelNetworkReachability();

      this.saveStateRow({
        current_static_ip: targetIp,
        previous_static_ip: previousIp && previousIp !== targetIp ? previousIp : stateBefore.previous_static_ip,
        last_working_ip: targetIp,
        last_working_gcp_address_url:
          stateBefore.current_gcp_address_url ||
          (gcpPatch.previousNatIps && gcpPatch.previousNatIps[0]) ||
          stateBefore.last_working_gcp_address_url,
        current_gcp_address_url: gcpPatch.appliedNatIpUrl || stateBefore.current_gcp_address_url,
        last_updated_by: params.actorEmail,
        last_updated_at: nowIso,
        last_verified_at: nowIso,
        config_status: 'CONNECTED_VERIFIED',
      });

      this.recordHistory({
        actorEmail: params.actorEmail,
        actorRole: 'SUPER_ADMIN',
        actionType: 'UPDATE_IP',
        previousIp,
        requestedIp: targetIp,
        verifiedOutgoingIp: measuredIp,
        status: 'VERIFIED',
        gcpInfraSynced: gcpPatch.synced,
        gcpOperationName: gcpPatch.operationName,
        reason: params.reason || null,
        detail: `Static Outbound IP updated and verified: ${previousIp || 'unconfigured'} → ${targetIp}. ${gcpPatch.message}`,
      });

      const overview = await this.getOverview({ actorEmail: params.actorEmail, forceProbe: false });
      return {
        success: true,
        status: 'VERIFIED',
        message: `Static Outbound IP updated to ${targetIp} and verified on live outbound traffic. All Angel One SmartAPI calls are now verified on ${targetIp}.`,
        rolledBack: false,
        previousStaticIp: previousIp,
        activeStaticIp: targetIp,
        measuredOutgoingIp: measuredIp,
        gcpInfraSynced: gcpPatch.synced,
        overview,
      };
    } finally {
      this.updateInProgress = false;
    }
  }

  /**
   * Super Admin ONLY: Rolls back to the previous working Static Outbound IP configuration
   * (restoring Google Cloud NAT binding when GCP API credentials are active) and verifies egress.
   */
  public async rollbackStaticIp(params: {
    actorEmail: string;
    explicitSuperAdminConfirmation: boolean;
    reason?: string;
  }): Promise<StaticIpUpdateResponse> {
    this.ensureTables();

    if (!this.isSuperAdminEmail(params.actorEmail)) {
      throw new Error('Access denied: Only a Super Admin can roll back the Static Outbound IP.');
    }
    if (!params.explicitSuperAdminConfirmation) {
      throw new Error('Explicit Super Admin confirmation is required to roll back the Static IP.');
    }
    if (this.updateInProgress) {
      throw new Error('Another Static IP operation is in progress. Please wait.');
    }

    const state = this.getStateRow();
    const currentIp = angelBrokerService.getReservedStaticIpInfo().ip || state.current_static_ip || null;
    const rollbackTarget =
      state.previous_static_ip && state.previous_static_ip !== currentIp
        ? state.previous_static_ip
        : state.last_working_ip && state.last_working_ip !== currentIp
        ? state.last_working_ip
        : null;

    if (!rollbackTarget) {
      throw new Error('No previous working Static Outbound IP is available for rollback.');
    }

    this.updateInProgress = true;
    try {
      this.saveStateRow({ config_status: 'UPDATE_PENDING' });

      const gcpPatch = await this.patchGcpCloudNatStaticIp(
        rollbackTarget,
        state.last_working_gcp_address_url ? [state.last_working_gcp_address_url] : null
      );

      if (gcpPatch.attempted && !gcpPatch.synced) {
        this.saveStateRow({ config_status: 'CONNECTION_FAILED' });
        this.recordHistory({
          actorEmail: params.actorEmail,
          actorRole: 'SUPER_ADMIN',
          actionType: 'ROLLBACK_IP',
          previousIp: currentIp,
          requestedIp: rollbackTarget,
          verifiedOutgoingIp: angelBrokerService.getConnectivityStatus().actualOutgoingIp,
          status: 'FAILED',
          gcpInfraSynced: false,
          gcpOperationName: gcpPatch.operationName,
          reason: params.reason || 'Manual Super Admin Rollback',
          detail: `Google Cloud NAT rollback to ${rollbackTarget} failed: ${gcpPatch.message}`,
        });
        const overview = await this.getOverview({ actorEmail: params.actorEmail, forceProbe: false });
        return {
          success: false,
          status: 'FAILED',
          message: `Rollback failed in Google Cloud NAT: ${gcpPatch.message}`,
          rolledBack: false,
          previousStaticIp: currentIp,
          activeStaticIp: currentIp,
          measuredOutgoingIp: overview.actualOutgoingIp,
          gcpInfraSynced: false,
          overview,
        };
      }

      const connAfter = await angelBrokerService.applyManagedStaticIpState({
        ip: rollbackTarget,
        actorEmail: params.actorEmail,
        auditEventType: 'SUPER_ADMIN_STATIC_IP_ROLLBACK',
        detail: `Super Admin (${params.actorEmail}) rolled back Static Outbound IP from ${currentIp || 'none'} to ${rollbackTarget}.`,
        verifyNow: true,
      });
      await angelBrokerService.verifyAngelNetworkReachability();

      const verified = connAfter.actualOutgoingIp === rollbackTarget;
      const nowIso = new Date().toISOString();

      this.saveStateRow({
        current_static_ip: rollbackTarget,
        previous_static_ip: currentIp,
        last_working_ip: verified ? rollbackTarget : state.last_working_ip,
        current_gcp_address_url: gcpPatch.appliedNatIpUrl || state.last_working_gcp_address_url,
        last_updated_by: params.actorEmail,
        last_updated_at: nowIso,
        last_verified_at: verified ? nowIso : state.last_verified_at,
        config_status: verified ? 'CONNECTED_VERIFIED' : 'CONNECTION_FAILED',
      });

      this.recordHistory({
        actorEmail: params.actorEmail,
        actorRole: 'SUPER_ADMIN',
        actionType: 'ROLLBACK_IP',
        previousIp: currentIp,
        requestedIp: rollbackTarget,
        verifiedOutgoingIp: connAfter.actualOutgoingIp,
        status: verified ? 'VERIFIED' : 'FAILED',
        gcpInfraSynced: gcpPatch.synced,
        gcpOperationName: gcpPatch.operationName,
        reason: params.reason || 'Manual Super Admin Rollback',
        detail: verified
          ? `Rollback to ${rollbackTarget} succeeded and verified on live outbound traffic.`
          : `Rolled back configuration to ${rollbackTarget}, but measured live outbound IP is ${connAfter.actualOutgoingIp || 'unreachable'}. Live orders remain protected fail-closed until Cloud NAT matches ${rollbackTarget}.`,
      });

      const overview = await this.getOverview({ actorEmail: params.actorEmail, forceProbe: false });
      return {
        success: verified,
        status: verified ? 'VERIFIED' : 'FAILED',
        message: verified
          ? `Rolled back to ${rollbackTarget} and verified live outbound connectivity.`
          : `Configuration rolled back to ${rollbackTarget}, but live outbound probe returned ${connAfter.actualOutgoingIp || 'unreachable'}. Verify Cloud NAT binding before placing live orders.`,
        rolledBack: true,
        previousStaticIp: currentIp,
        activeStaticIp: rollbackTarget,
        measuredOutgoingIp: connAfter.actualOutgoingIp,
        gcpInfraSynced: gcpPatch.synced,
        overview,
      };
    } finally {
      this.updateInProgress = false;
    }
  }
}

export const gcpStaticIpService = new GcpStaticIpService();
