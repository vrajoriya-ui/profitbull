import fs from 'fs';
import path from 'path';
import { getDb } from './db.ts';

export interface AndroidReleaseConfig {
  packageName: string;
  appName: string;
  shortName: string;
  hostDomain: string;
  versionName: string;
  versionCode: number;
  sha256CertFingerprints: string[];
  supportEmail: string;
  privacyContactName: string;
  updatedAt: string;
  updatedBy: string;
}

export interface AndroidReleaseReadiness {
  hasHttpsHost: boolean;
  hasValidPackageName: boolean;
  hasSha256Fingerprints: boolean;
  hasPwaIcons: boolean;
  hasAndroidProject: boolean;
  assetLinksUrl: string;
  privacyPolicyUrl: string;
  accountDeletionUrl: string;
  manifestUrl: string;
}

const PACKAGE_NAME_REGEX = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/;
const SHA256_REGEX = /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/;

function normalizeHostDomain(raw: string): string {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '';
  try {
    const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    const parsed = new URL(withProto);
    return parsed.host;
  } catch {
    return trimmed.replace(/^https?:\/\//i, '').replace(/\/.*$/, '').trim();
  }
}

export function normalizeSha256Fingerprint(raw: string): string | null {
  const cleaned = String(raw || '')
    .trim()
    .toUpperCase()
    .replace(/[^0-9A-F]/g, '');
  if (cleaned.length !== 64) return null;
  const formatted = cleaned.match(/.{1,2}/g)?.join(':') || '';
  return SHA256_REGEX.test(formatted) ? formatted : null;
}

function parseFingerprintsList(rawList: unknown): string[] {
  const items: string[] = [];
  if (Array.isArray(rawList)) {
    for (const entry of rawList) {
      const normalized = normalizeSha256Fingerprint(String(entry || ''));
      if (normalized && !items.includes(normalized)) items.push(normalized);
    }
  } else if (typeof rawList === 'string') {
    for (const part of rawList.split(/[\n,;]+/)) {
      const normalized = normalizeSha256Fingerprint(part);
      if (normalized && !items.includes(normalized)) items.push(normalized);
    }
  }
  return items;
}

function getEnvDefaultHost(): string {
  const raw =
    process.env.ANDROID_APP_HOST ||
    process.env.APP_URL ||
    'ais-pre-qhdvfrfie4of4ozgxid5q6-205588137573.asia-east1.run.app';
  return normalizeHostDomain(raw);
}

function getEnvDefaultFingerprints(): string[] {
  return parseFingerprintsList(process.env.ANDROID_SHA256_FINGERPRINTS || '');
}

function ensureRowExists(): void {
  const db = getDb();
  const existing = db.prepare('SELECT id FROM Android_Release_Config WHERE id = 1').get() as
    | { id: number }
    | undefined;
  if (existing) return;

  const defaultPkg = (process.env.ANDROID_PACKAGE_NAME || 'com.profitbull.app').trim();
  const defaultHost = getEnvDefaultHost();
  const defaultFingerprints = getEnvDefaultFingerprints();
  const now = new Date().toISOString();

  db.prepare(
    `INSERT INTO Android_Release_Config (
      id, package_name, app_name, short_name, host_domain,
      version_name, version_code, sha256_fingerprints_json,
      support_email, privacy_contact_name, updated_at, updated_by
    ) VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    PACKAGE_NAME_REGEX.test(defaultPkg) ? defaultPkg : 'com.profitbull.app',
    'Profit Bull',
    'Profit Bull',
    defaultHost,
    '1.0.0',
    1,
    JSON.stringify(defaultFingerprints),
    process.env.ADMIN_EMAIL || 'vrajoriya@gmail.com',
    'Profit Bull Compliance Team',
    now,
    'SYSTEM'
  );
}

export const androidReleaseService = {
  getConfig(requestHost?: string): AndroidReleaseConfig {
    ensureRowExists();
    const db = getDb();
    const row = db
      .prepare(
        `SELECT package_name, app_name, short_name, host_domain, version_name,
                version_code, sha256_fingerprints_json, support_email,
                privacy_contact_name, updated_at, updated_by
         FROM Android_Release_Config WHERE id = 1`
      )
      .get() as Record<string, unknown>;

    let savedFingerprints: string[] = [];
    try {
      savedFingerprints = parseFingerprintsList(JSON.parse(String(row.sha256_fingerprints_json || '[]')));
    } catch {
      savedFingerprints = [];
    }

    // Merge env-provided fingerprints without duplicating
    const envFingerprints = getEnvDefaultFingerprints();
    const mergedFingerprints = Array.from(new Set([...savedFingerprints, ...envFingerprints]));

    const hostDomain =
      normalizeHostDomain(String(row.host_domain || '')) ||
      normalizeHostDomain(requestHost || '') ||
      getEnvDefaultHost();

    return {
      packageName: String(row.package_name || 'com.profitbull.app'),
      appName: String(row.app_name || 'Profit Bull'),
      shortName: String(row.short_name || 'Profit Bull').slice(0, 12),
      hostDomain,
      versionName: String(row.version_name || '1.0.0'),
      versionCode: Math.max(1, Number(row.version_code) || 1),
      sha256CertFingerprints: mergedFingerprints,
      supportEmail: String(row.support_email || 'vrajoriya@gmail.com'),
      privacyContactName: String(row.privacy_contact_name || 'Profit Bull Support Team'),
      updatedAt: String(row.updated_at || new Date().toISOString()),
      updatedBy: String(row.updated_by || 'SYSTEM'),
    };
  },

  updateConfig(
    input: Partial<{
      packageName: string;
      appName: string;
      shortName: string;
      hostDomain: string;
      versionName: string;
      versionCode: number;
      sha256CertFingerprints: string[] | string;
      supportEmail: string;
      privacyContactName: string;
    }>,
    actorEmail: string
  ): AndroidReleaseConfig {
    const current = this.getConfig();

    const packageName =
      input.packageName !== undefined ? String(input.packageName).trim() : current.packageName;
    if (!PACKAGE_NAME_REGEX.test(packageName)) {
      const err: any = new Error(
        'Invalid Android Package Name. Use reverse-domain lowercase format such as com.profitbull.app.'
      );
      err.statusCode = 400;
      throw err;
    }

    const appName =
      input.appName !== undefined
        ? String(input.appName).trim().slice(0, 50) || 'Profit Bull'
        : current.appName;
    const shortName =
      input.shortName !== undefined
        ? String(input.shortName).trim().slice(0, 12) || 'Profit Bull'
        : current.shortName;

    const hostDomain =
      input.hostDomain !== undefined
        ? normalizeHostDomain(String(input.hostDomain))
        : current.hostDomain;

    const versionName =
      input.versionName !== undefined
        ? String(input.versionName).trim().slice(0, 24) || '1.0.0'
        : current.versionName;

    const versionCode =
      input.versionCode !== undefined
        ? Math.floor(Number(input.versionCode))
        : current.versionCode;
    if (!Number.isFinite(versionCode) || versionCode < 1 || versionCode > 2100000000) {
      const err: any = new Error('Version Code must be a positive integer (1 or higher).');
      err.statusCode = 400;
      throw err;
    }

    let fingerprints = current.sha256CertFingerprints;
    if (input.sha256CertFingerprints !== undefined) {
      const rawEntries = Array.isArray(input.sha256CertFingerprints)
        ? input.sha256CertFingerprints
        : String(input.sha256CertFingerprints || '')
            .split(/[\n,;]+/)
            .map((s) => s.trim())
            .filter(Boolean);

      const parsed: string[] = [];
      for (const raw of rawEntries) {
        const trimmed = String(raw || '').trim();
        if (!trimmed) continue;
        const normalized = normalizeSha256Fingerprint(trimmed);
        if (!normalized) {
          const err: any = new Error(
            `Invalid SHA-256 certificate fingerprint: "${trimmed}". Expected 64 hex characters (AA:BB:CC:...).`
          );
          err.statusCode = 400;
          throw err;
        }
        if (!parsed.includes(normalized)) parsed.push(normalized);
      }
      fingerprints = parsed;
    }

    const supportEmail =
      input.supportEmail !== undefined
        ? String(input.supportEmail).trim().slice(0, 120) || current.supportEmail
        : current.supportEmail;

    const privacyContactName =
      input.privacyContactName !== undefined
        ? String(input.privacyContactName).trim().slice(0, 80) || current.privacyContactName
        : current.privacyContactName;

    const now = new Date().toISOString();
    const db = getDb();
    db.prepare(
      `UPDATE Android_Release_Config
       SET package_name = ?,
           app_name = ?,
           short_name = ?,
           host_domain = ?,
           version_name = ?,
           version_code = ?,
           sha256_fingerprints_json = ?,
           support_email = ?,
           privacy_contact_name = ?,
           updated_at = ?,
           updated_by = ?
       WHERE id = 1`
    ).run(
      packageName,
      appName,
      shortName,
      hostDomain,
      versionName,
      versionCode,
      JSON.stringify(fingerprints),
      supportEmail,
      privacyContactName,
      now,
      actorEmail || 'ADMIN'
    );

    return this.getConfig();
  },

  buildAssetLinksPayload(requestHost?: string) {
    const config = this.getConfig(requestHost);
    if (config.sha256CertFingerprints.length === 0) {
      return [];
    }
    return [
      {
        relation: ['delegate_permission/common.handle_all_urls'],
        target: {
          namespace: 'android_app',
          package_name: config.packageName,
          sha256_cert_fingerprints: config.sha256CertFingerprints,
        },
      },
    ];
  },

  getReadiness(requestHost?: string): AndroidReleaseReadiness {
    const config = this.getConfig(requestHost);
    const effectiveHost = config.hostDomain || normalizeHostDomain(requestHost || '') || 'localhost:3000';
    const isLocal = effectiveHost.startsWith('localhost') || effectiveHost.startsWith('127.0.0.1');
    const baseUrl = `${isLocal ? 'http' : 'https'}://${effectiveHost}`;

    const publicDir = path.resolve(process.cwd(), 'public');
    const hasPwaIcons =
      fs.existsSync(path.join(publicDir, 'pwa-192x192.png')) &&
      fs.existsSync(path.join(publicDir, 'pwa-512x512.png')) &&
      fs.existsSync(path.join(publicDir, 'pwa-maskable-512x512.png')) &&
      fs.existsSync(path.join(publicDir, 'apple-touch-icon.png'));

    const androidManifestPath = path.resolve(
      process.cwd(),
      'android',
      'app',
      'src',
      'main',
      'AndroidManifest.xml'
    );
    const androidBuildGradlePath = path.resolve(process.cwd(), 'android', 'app', 'build.gradle');
    const hasAndroidProject =
      fs.existsSync(androidManifestPath) && fs.existsSync(androidBuildGradlePath);

    return {
      hasHttpsHost: Boolean(config.hostDomain && !isLocal),
      hasValidPackageName: PACKAGE_NAME_REGEX.test(config.packageName),
      hasSha256Fingerprints: config.sha256CertFingerprints.length > 0,
      hasPwaIcons,
      hasAndroidProject,
      assetLinksUrl: `${baseUrl}/.well-known/assetlinks.json`,
      privacyPolicyUrl: `${baseUrl}/privacy-policy`,
      accountDeletionUrl: `${baseUrl}/account-deletion`,
      manifestUrl: `${baseUrl}/manifest.webmanifest`,
    };
  },

  buildPwaManifest(requestHost?: string) {
    const config = this.getConfig(requestHost);
    return {
      id: '/',
      name: `${config.appName} — NSE Smart Intraday Scanner`,
      short_name: config.shortName,
      description:
        'Real-time NSE intraday stock & F&O scanner, breakout alert terminal, daily trading performance tracker, and Angel One SmartAPI automation.',
      theme_color: '#060b16',
      background_color: '#060b16',
      display: 'standalone',
      display_override: ['standalone', 'minimal-ui'],
      orientation: 'portrait',
      start_url: '/',
      scope: '/',
      lang: 'en-IN',
      categories: ['finance', 'business', 'utilities'],
      icons: [
        {
          src: '/pwa-192x192.png',
          sizes: '192x192',
          type: 'image/png',
          purpose: 'any',
        },
        {
          src: '/pwa-512x512.png',
          sizes: '512x512',
          type: 'image/png',
          purpose: 'any',
        },
        {
          src: '/pwa-maskable-512x512.png',
          sizes: '512x512',
          type: 'image/png',
          purpose: 'maskable',
        },
      ],
      shortcuts: [
        {
          name: 'Live Scanner',
          short_name: 'Scanner',
          url: '/?tab=dashboard',
          icons: [{ src: '/pwa-192x192.png', sizes: '192x192', type: 'image/png' }],
        },
        {
          name: 'Performance',
          short_name: 'Performance',
          url: '/?tab=performance',
          icons: [{ src: '/pwa-192x192.png', sizes: '192x192', type: 'image/png' }],
        },
      ],
    };
  },

  renderPrivacyPolicyHtml(requestHost?: string): string {
    const config = this.getConfig(requestHost);
    const updatedDate = config.updatedAt.slice(0, 10);
    const safeEmail = escapeHtml(config.supportEmail);
    const safeAppName = escapeHtml(config.appName);
    const safeContact = escapeHtml(config.privacyContactName);
    const safePkg = escapeHtml(config.packageName);

    return `<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Privacy Policy — ${safeAppName}</title>
  <style>
    body { margin: 0; font-family: system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; background: #060b16; color: #e2e8f0; line-height: 1.65; }
    main { max-width: 820px; margin: 0 auto; padding: 36px 20px 64px; }
    h1 { color: #ffffff; font-size: 1.85rem; margin-bottom: 6px; }
    h2 { color: #34d399; font-size: 1.15rem; margin-top: 28px; margin-bottom: 10px; }
    p, li { color: #cbd5e1; font-size: 0.96rem; }
    .meta { color: #94a3b8; font-size: 0.85rem; margin-bottom: 24px; }
    .card { background: #0c1426; border: 1px solid #1e293b; border-radius: 14px; padding: 20px 24px; margin-top: 18px; }
    a { color: #34d399; }
  </style>
</head>
<body>
  <main>
    <h1>Privacy Policy</h1>
    <div class="meta">Application: <strong>${safeAppName}</strong> (${safePkg}) · Last Updated: ${updatedDate}</div>

    <div class="card">
      <p>${safeAppName} provides real-time NSE intraday market screening, F&amp;O analytics, performance tracking, and optional user-configured broker API connectivity. We respect your privacy and collect only the minimum data necessary to authenticate subscribers, enforce single-device access security, and maintain your personal trade performance log.</p>
    </div>

    <h2>1. Information We Collect</h2>
    <ul>
      <li><strong>Account &amp; Subscription Details:</strong> Mobile number, full name, optional email address, subscription plan validity, and payment reference IDs submitted during subscription requests.</li>
      <li><strong>Device &amp; Session Security Data:</strong> A locally generated device identifier and active session timestamp used strictly to enforce single-device login security and prevent unauthorized account sharing.</li>
      <li><strong>Optional Broker API Credentials:</strong> If you choose to connect your personal Angel One SmartAPI account, your API Key, Client Code, MPIN, and TOTP Secret are encrypted at rest using <strong>AES-256-GCM</strong> authenticated encryption and used solely to authenticate with your broker on your behalf.</li>
      <li><strong>Trading &amp; Performance Logs:</strong> Your individual trade records, daily P&amp;L summaries, and broker execution audit logs, isolated to your subscriber account.</li>
    </ul>

    <h2>2. How We Use Information</h2>
    <ul>
      <li>Authenticate your approved subscriber account and manage active subscription periods.</li>
      <li>Display real-time market scanner insights and maintain your private Daily Trading Record and Performance metrics.</li>
      <li>Execute or monitor broker orders only when you have explicitly enabled and configured your own broker credentials.</li>
      <li>Maintain security audit trails and prevent fraudulent or duplicate order execution.</li>
    </ul>

    <h2>3. Data Sharing &amp; Third-Party Services</h2>
    <ul>
      <li>We <strong>do not sell, rent, or trade</strong> your personal data or trading history to advertisers or third-party data brokers.</li>
      <li>Broker API requests are transmitted over encrypted HTTPS directly to your chosen broker's official API endpoints (e.g., Angel One SmartAPI) only when configured by you.</li>
      <li>Payment verification links (e.g., Razorpay) are processed directly by the payment provider under their respective privacy policies.</li>
    </ul>

    <h2>4. Data Security &amp; Retention</h2>
    <p>All network traffic is protected over HTTPS/TLS. Sensitive broker credentials are encrypted using AES-256-GCM before storage. Account and performance records are retained while your subscription is active and can be deleted upon request.</p>

    <h2>5. Account &amp; Data Deletion</h2>
    <p>You may request permanent deletion of your account, stored broker credentials, and trading history at any time by visiting our <a href="/account-deletion">Account &amp; Data Deletion Page</a> or emailing <a href="mailto:${safeEmail}">${safeEmail}</a>.</p>

    <h2>6. Financial &amp; Market Risk Disclaimer</h2>
    <p>Equity and F&amp;O derivatives trading involves substantial market risk and may result in capital loss. ${safeAppName} is a market screening and analytical software tool and does not guarantee profits or investment returns. Users are solely responsible for their trading decisions, risk limits, and compliance with SEBI regulations.</p>

    <h2>7. Contact Information</h2>
    <p>${safeContact}<br/>Email: <a href="mailto:${safeEmail}">${safeEmail}</a></p>
  </main>
</body>
</html>`;
  },

  renderAccountDeletionHtml(requestHost?: string): string {
    const config = this.getConfig(requestHost);
    const safeEmail = escapeHtml(config.supportEmail);
    const safeAppName = escapeHtml(config.appName);
    const safePkg = escapeHtml(config.packageName);

    return `<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Account &amp; Data Deletion — ${safeAppName}</title>
  <style>
    body { margin: 0; font-family: system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; background: #060b16; color: #e2e8f0; line-height: 1.65; }
    main { max-width: 760px; margin: 0 auto; padding: 36px 20px 64px; }
    h1 { color: #ffffff; font-size: 1.8rem; margin-bottom: 8px; }
    h2 { color: #34d399; font-size: 1.1rem; margin-top: 26px; margin-bottom: 10px; }
    p, li { color: #cbd5e1; font-size: 0.96rem; }
    .card { background: #0c1426; border: 1px solid #1e293b; border-radius: 14px; padding: 20px 24px; margin-top: 16px; }
    a { color: #34d399; }
    code { background: #1e293b; padding: 2px 6px; border-radius: 6px; color: #f8fafc; }
  </style>
</head>
<body>
  <main>
    <h1>Account &amp; Data Deletion Request</h1>
    <p style="color:#94a3b8;font-size:0.88rem;">Application: <strong>${safeAppName}</strong> (${safePkg})</p>

    <div class="card">
      <p>Subscribers of <strong>${safeAppName}</strong> can request complete deletion of their account profile, encrypted broker API credentials, and stored trade records at any time.</p>
    </div>

    <h2>How to Request Deletion</h2>
    <ol>
      <li>Send an email to <a href="mailto:${safeEmail}?subject=Account%20Deletion%20Request%20-%20${encodeURIComponent(config.appName)}">${safeEmail}</a> with the subject line <code>Account Deletion Request</code>.</li>
      <li>Include your registered <strong>10-digit mobile number</strong> and full name so we can verify account ownership.</li>
      <li>We will confirm and permanently delete your account data within <strong>7 business days</strong>.</li>
    </ol>

    <h2>What Data Is Deleted</h2>
    <ul>
      <li>Subscriber mobile number, profile name, email address, and active session tokens.</li>
      <li>Any stored encrypted Angel One SmartAPI credentials (API Key, Client Code, MPIN, TOTP Secret).</li>
      <li>Personal trade performance history and device binding records.</li>
    </ul>

    <h2>What Data May Be Retained Briefly</h2>
    <p>Minimal payment invoice references required by Indian accounting or tax regulations may be retained in anonymized or legally mandated archive form for statutory compliance periods only.</p>

    <p style="margin-top:28px;"><a href="/privacy-policy">View Privacy Policy</a> · <a href="/">Return to ${safeAppName}</a></p>
  </main>
</body>
</html>`;
  },
};

function escapeHtml(str: string): string {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
