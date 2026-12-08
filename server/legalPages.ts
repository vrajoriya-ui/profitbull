function escapeHtml(str: string): string {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const APP_NAME = 'Profit Bull';
const SUPPORT_EMAIL = process.env.SUPPORT_EMAIL || 'support@profitbull.in';
const PRIVACY_CONTACT = 'Profit Bull Support';

export function renderPrivacyPolicyHtml(): string {
  const safeEmail = escapeHtml(SUPPORT_EMAIL);
  const safeAppName = escapeHtml(APP_NAME);
  const safeContact = escapeHtml(PRIVACY_CONTACT);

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
    <div class="meta">Platform: <strong>${safeAppName}</strong></div>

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
}

export function renderAccountDeletionHtml(): string {
  const safeEmail = escapeHtml(SUPPORT_EMAIL);
  const safeAppName = escapeHtml(APP_NAME);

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
    <p style="color:#94a3b8;font-size:0.88rem;">Platform: <strong>${safeAppName}</strong></p>

    <div class="card">
      <p>Subscribers of <strong>${safeAppName}</strong> can request complete deletion of their account profile, encrypted broker API credentials, and stored trade records at any time.</p>
    </div>

    <h2>How to Request Deletion</h2>
    <ol>
      <li>Send an email to <a href="mailto:${safeEmail}?subject=Account%20Deletion%20Request%20-%20${encodeURIComponent(APP_NAME)}">${safeEmail}</a> with the subject line <code>Account Deletion Request</code>.</li>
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
}
