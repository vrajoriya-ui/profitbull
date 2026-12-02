import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import {
  addCalendarMonthsUtc,
  normalizeMobileNumber,
  UNAUTHORIZED_MOBILE_MSG,
  EXPIRED_SUBSCRIPTION_MSG,
  SESSION_REPLACED_MSG,
} from '../server/subscriptionService';

const BASE_URL = process.env.TEST_BASE_URL || 'http://localhost:3000';
const ADMIN_EMAIL = (process.env.ADMIN_EMAIL || 'vrajoriya@gmail.com').trim().toLowerCase();
const ADMIN_PASSCODE = process.env.ADMIN_PASSCODE || 'Vinod@11130107';
const DB_PATH = path.resolve(process.cwd(), 'data', 'subscriptions.db');

async function jsonFetch(urlPath: string, options: RequestInit = {}) {
  const res = await fetch(`${BASE_URL}${urlPath}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    },
  });
  let body: any = null;
  const text = await res.text();
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  return { status: res.status, body };
}

function cleanupTestData(mobileRaw: string) {
  const normalizedMobile = normalizeMobileNumber(mobileRaw);
  const digits = normalizedMobile.replace(/\D/g, '');
  const syntheticEmail = `${digits}@mobile.profitbull.local`;

  const db = new DatabaseSync(DB_PATH);
  db.exec('PRAGMA foreign_keys = OFF;');
  db.prepare('DELETE FROM Subscription_Notifications WHERE email = ?').run(syntheticEmail);
  db.prepare('DELETE FROM Subscription_Requests WHERE mobile_number = ?').run(normalizedMobile);
  db.prepare('DELETE FROM Subscription_Activity_Log WHERE mobile_number = ?').run(normalizedMobile);
  db.prepare('DELETE FROM User_Subscriptions WHERE email = ? OR mobile_number = ?').run(
    syntheticEmail,
    normalizedMobile
  );
  db.prepare('DELETE FROM Payments WHERE email = ?').run(syntheticEmail);
  db.prepare('DELETE FROM email_otps WHERE email = ? OR mobile_number = ?').run(
    syntheticEmail,
    normalizedMobile
  );
  db.prepare('DELETE FROM Users WHERE email = ? OR phone = ?').run(
    syntheticEmail,
    normalizedMobile
  );
  db.prepare('DELETE FROM Approved_Emails WHERE email = ? OR mobile_number = ?').run(
    syntheticEmail,
    normalizedMobile
  );
  db.prepare('DELETE FROM Subscriber_Broker_APIs WHERE email = ? OR mobile_number = ?').run(
    syntheticEmail,
    normalizedMobile
  );
  db.prepare('DELETE FROM Disclaimer_Acceptances WHERE email = ? OR mobile_number = ?').run(
    syntheticEmail,
    normalizedMobile
  );
  db.prepare('DELETE FROM Audit_Logs WHERE target_email = ? OR target_email = ? OR actor_email = ?').run(
    syntheticEmail,
    normalizedMobile,
    mobileRaw
  );
  db.prepare(
    'DELETE FROM Subscriber_Trade_History WHERE is_archived_pre_reset = 0 AND (subscriber_mobile = ? OR subscriber_email = ?)'
  ).run(normalizedMobile, syntheticEmail);
  db.prepare('DELETE FROM Subscriber_Invite_Links WHERE campaign_name LIKE ?').run('Test Audience%');
  db.exec('PRAGMA foreign_keys = ON;');
  db.close();
}

async function runTests() {
  const suffix = String(Date.now()).slice(-8);
  const approvedTenDigit = `91${suffix}`;
  const subBTenDigit = `94${suffix}`;
  const unapprovedTenDigit = `92${suffix}`;
  const realtimeTenDigit = `93${suffix}`;
  const requestFlowTenDigit = `95${suffix}`;
  const rejectFlowTenDigit = `96${suffix}`;

  const approvedMobile = normalizeMobileNumber(approvedTenDigit);
  const subBMobile = normalizeMobileNumber(subBTenDigit);
  const unapprovedMobile = normalizeMobileNumber(unapprovedTenDigit);
  const realtimeMobile = normalizeMobileNumber(realtimeTenDigit);
  const requestFlowMobile = normalizeMobileNumber(requestFlowTenDigit);
  const rejectFlowMobile = normalizeMobileNumber(rejectFlowTenDigit);

  const deviceAId = `dev_alpha_${suffix}`;
  const deviceALabel = 'Chrome Desktop · Windows';
  const deviceBId = `dev_beta_${suffix}`;
  const deviceBLabel = 'Safari Mobile · iOS';

  console.log('Running Admin-Only Approval & Single-Device Session Restriction verification tests...');

  try {
    // 1. Calendar-month math checks (server-side UTC safety)
    assert.equal(
      addCalendarMonthsUtc('2026-01-31T10:00:00.000Z', 1),
      '2026-02-28T10:00:00.000Z',
      '1 calendar month from Jan 31 should clamp cleanly to Feb 28 (non-leap year)'
    );
    assert.equal(
      addCalendarMonthsUtc('2024-01-31T10:00:00.000Z', 1),
      '2024-02-29T10:00:00.000Z',
      '1 calendar month from Jan 31 leap year should clamp to Feb 29'
    );
    assert.equal(
      addCalendarMonthsUtc('2026-11-30T10:00:00.000Z', 3),
      '2027-02-28T10:00:00.000Z',
      '3 calendar months from Nov 30 should clamp cleanly to Feb 28'
    );
    console.log('  [PASS] Calendar month validity date math');

    // 2. Public endpoints
    const health = await jsonFetch('/api/health');
    assert.equal(health.status, 200);
    assert.equal(health.body.status, 'OK');

    const plansRes = await jsonFetch('/api/subscriptions/plans');
    assert.equal(plansRes.status, 200);
    assert.equal(plansRes.body.plans.length, 2);
    const monthly = plansRes.body.plans.find((p: any) => p.code === 'MONTHLY');
    const quarterly = plansRes.body.plans.find((p: any) => p.code === 'QUARTERLY');
    assert.equal(monthly?.priceInr, 10000);
    assert.equal(quarterly?.priceInr, 25000);
    console.log('  [PASS] Public /api/health and /api/subscriptions/plans (1 Month / 3 Months)');

    // 3. Obsolete OTP endpoints permanently disabled (410 Gone)
    const reqOtpRes = await jsonFetch('/api/auth/request-otp', {
      method: 'POST',
      body: JSON.stringify({ mobileNumber: approvedTenDigit }),
    });
    assert.equal(reqOtpRes.status, 410);
    assert.equal(reqOtpRes.body.errorCode, 'OTP_DISABLED');

    const verifyOtpRes = await jsonFetch('/api/auth/verify-otp', {
      method: 'POST',
      body: JSON.stringify({ mobileNumber: approvedTenDigit, otp: '123456' }),
    });
    assert.equal(verifyOtpRes.status, 410);
    assert.equal(verifyOtpRes.body.errorCode, 'OTP_DISABLED');
    console.log('  [PASS] Obsolete subscriber OTP endpoints return 410 Gone (OTP_DISABLED)');

    // 4. Unauthenticated protection checks
    const unauthMarket = await jsonFetch('/api/market-data');
    assert.equal(unauthMarket.status, 401);
    const unauthAdmin = await jsonFetch('/api/admin/subscriptions');
    assert.equal(unauthAdmin.status, 401);
    const unauthBrokerApi = await jsonFetch('/api/subscriber/broker-api');
    assert.equal(unauthBrokerApi.status, 401);
    const unauthSession = await jsonFetch('/api/auth/session');
    assert.equal(unauthSession.status, 401);
    console.log('  [PASS] Protected scanner, session, broker API & admin routes reject unauthenticated requests');

    // 5. Scenario 2: Unapproved mobile number login & self-registration strictly blocked (no DB record created)
    const unapprovedLogin = await jsonFetch('/api/auth/mobile-login', {
      method: 'POST',
      headers: { 'X-Device-Id': deviceAId },
      body: JSON.stringify({
        mobileNumber: unapprovedTenDigit,
        fullName: 'Self Reg Intruder',
        deviceId: deviceAId,
        deviceLabel: deviceALabel,
      }),
    });
    assert.equal(unapprovedLogin.status, 403);
    assert.equal(unapprovedLogin.body.errorCode, 'MOBILE_NOT_APPROVED');
    assert.equal(unapprovedLogin.body.error, UNAUTHORIZED_MOBILE_MSG);
    assert.equal(unapprovedLogin.body.token, undefined);

    const statusAfterAttempt = await jsonFetch('/api/auth/mobile-status', {
      method: 'POST',
      body: JSON.stringify({ mobileNumber: unapprovedTenDigit }),
    });
    assert.equal(statusAfterAttempt.status, 200);
    assert.equal(
      statusAfterAttempt.body.approvalStatus,
      'NOT_LISTED',
      'Unapproved mobile login must NOT create a self-registered record'
    );

    const selfRegBlocked = await jsonFetch('/api/auth/request-approval', {
      method: 'POST',
      body: JSON.stringify({ mobileNumber: unapprovedTenDigit, fullName: 'Self Reg' }),
    });
    assert.equal(selfRegBlocked.status, 403);
    assert.equal(selfRegBlocked.body.errorCode, 'SELF_REGISTRATION_DISABLED');
    assert.equal(selfRegBlocked.body.error, UNAUTHORIZED_MOBILE_MSG);
    console.log('  [PASS] Scenario 2: Unapproved login & self-registration denied without creating records');

    // 6. Admin login & RBAC verification
    const oldAdminLogin = await jsonFetch('/api/auth/admin-login', {
      method: 'POST',
      body: JSON.stringify({ email: ADMIN_EMAIL, passcode: 'PROFITBULL@ADMIN' }),
    });
    assert.equal(oldAdminLogin.status, 401);

    const adminLogin = await jsonFetch('/api/auth/admin-login', {
      method: 'POST',
      headers: { 'X-Device-Id': 'admin_dev_1' },
      body: JSON.stringify({
        email: ADMIN_EMAIL,
        passcode: ADMIN_PASSCODE,
        deviceId: 'admin_dev_1',
        deviceLabel: 'Admin Workstation',
      }),
    });
    assert.equal(adminLogin.status, 200);
    assert.equal(adminLogin.body.session.accessLevel, 'ADMIN_FULL');
    const adminToken = adminLogin.body.token as string;
    const adminAuthHeaders = {
      Authorization: `Bearer ${adminToken}`,
      'X-Device-Id': 'admin_dev_1',
    };

    // Admin adds unapprovedTenDigit as APPROVED without subscription -> blocked with EXPIRED/NO SUB
    const approveNoPlan = await jsonFetch('/api/admin/approved-emails', {
      method: 'POST',
      headers: adminAuthHeaders,
      body: JSON.stringify({
        mobileNumber: unapprovedTenDigit,
        fullName: 'Approved No Sub Yet',
        status: 'APPROVED',
        isActive: true,
      }),
    });
    assert.equal(approveNoPlan.status, 201);

    const loginNoSub = await jsonFetch('/api/auth/mobile-login', {
      method: 'POST',
      headers: { 'X-Device-Id': deviceAId },
      body: JSON.stringify({ mobileNumber: unapprovedTenDigit, deviceId: deviceAId }),
    });
    assert.equal(loginNoSub.status, 403);
    assert.equal(loginNoSub.body.errorCode, 'SUBSCRIPTION_REQUIRED');
    assert.equal(loginNoSub.body.error, EXPIRED_SUBSCRIPTION_MSG);

    // 7. Scenario 1 & 4: Admin approves mobile WITH 1M plan -> Device A logs in & accesses app
    const startTodayIso = new Date().toISOString().slice(0, 10);
    const expectedExpiryIso = addCalendarMonthsUtc(`${startTodayIso}T00:00:00.000Z`, 1);
    const addWithPlan = await jsonFetch('/api/admin/approved-emails', {
      method: 'POST',
      headers: adminAuthHeaders,
      body: JSON.stringify({
        mobileNumber: approvedTenDigit,
        fullName: 'Single Device Trader',
        status: 'APPROVED',
        isActive: true,
        planCode: 'MONTHLY',
        startDate: startTodayIso,
        notes: 'Verified single-device subscriber',
      }),
    });
    assert.equal(addWithPlan.status, 201);
    assert.equal(addWithPlan.body.subscription.expiryDate.slice(0, 10), expectedExpiryIso.slice(0, 10));
    const approvedRecordId = addWithPlan.body.record.id as string;

    const loginDeviceA = await jsonFetch('/api/auth/mobile-login', {
      method: 'POST',
      headers: { 'X-Device-Id': deviceAId },
      body: JSON.stringify({
        mobileNumber: approvedTenDigit,
        deviceId: deviceAId,
        deviceLabel: deviceALabel,
      }),
    });
    assert.equal(loginDeviceA.status, 200);
    assert.equal(loginDeviceA.body.session.accessLevel, 'ACTIVE_FULL');
    assert.equal(loginDeviceA.body.session.deviceId, deviceAId);
    assert.equal(loginDeviceA.body.session.deviceLabel, deviceALabel);
    assert.ok(loginDeviceA.body.session.sessionId);
    const tokenDeviceA = loginDeviceA.body.token as string;
    const sessionIdA = loginDeviceA.body.session.sessionId as string;
    assert.equal(loginDeviceA.body.session.disclaimerAccepted, false, 'Fresh subscriber must accept disclaimer first');
    assert.equal(loginDeviceA.body.session.latestDisclaimerVersion, 'v1.0');
    assert.equal(loginDeviceA.body.session.preferredLanguage, 'en', 'Default subscriber language must be en');

    // Before disclaimer acceptance, protected market & trade endpoints must deny access (403 DISCLAIMER_REQUIRED)
    const blockedBeforeDisclaimer = await jsonFetch('/api/market-data', {
      headers: { Authorization: `Bearer ${tokenDeviceA}`, 'X-Device-Id': deviceAId },
    });
    assert.equal(blockedBeforeDisclaimer.status, 403);
    assert.equal(blockedBeforeDisclaimer.body.errorCode, 'DISCLAIMER_REQUIRED');

    // Fetch current disclaimer text & verify all 10 mandatory sections + footer
    const currentDisclaimerRes = await jsonFetch('/api/disclaimer/current', {
      headers: { Authorization: `Bearer ${tokenDeviceA}`, 'X-Device-Id': deviceAId },
    });
    assert.equal(currentDisclaimerRes.status, 200);
    assert.equal(currentDisclaimerRes.body.accepted, false);
    assert.equal(currentDisclaimerRes.body.disclaimer.title, 'DISCLAIMER – SHARE MARKET TRADING');
    assert.equal(currentDisclaimerRes.body.disclaimer.sections.length, 10);
    assert.equal(currentDisclaimerRes.body.disclaimer.footerNote, 'TRADE RESPONSIBLY. PROTECT YOUR CAPITAL.');

    // Reject unagreed or stale-version acceptance attempts
    const unagreedReject = await jsonFetch('/api/disclaimer/accept', {
      method: 'POST',
      headers: { Authorization: `Bearer ${tokenDeviceA}`, 'X-Device-Id': deviceAId },
      body: JSON.stringify({ version: 'v1.0', agreed: false }),
    });
    assert.equal(unagreedReject.status, 400);

    const staleVersionReject = await jsonFetch('/api/disclaimer/accept', {
      method: 'POST',
      headers: { Authorization: `Bearer ${tokenDeviceA}`, 'X-Device-Id': deviceAId },
      body: JSON.stringify({ version: 'v0.9', agreed: true }),
    });
    assert.equal(staleVersionReject.status, 409);
    assert.equal(staleVersionReject.body.errorCode, 'DISCLAIMER_VERSION_CHANGED');

    // Accept v1.0 disclaimer -> persisted in DB & returned updated session unlocks dashboard
    const acceptDisclaimerA = await jsonFetch('/api/disclaimer/accept', {
      method: 'POST',
      headers: { Authorization: `Bearer ${tokenDeviceA}`, 'X-Device-Id': deviceAId },
      body: JSON.stringify({ version: 'v1.0', agreed: true }),
    });
    assert.equal(acceptDisclaimerA.status, 200);
    assert.equal(acceptDisclaimerA.body.session.disclaimerAccepted, true);
    assert.equal(acceptDisclaimerA.body.session.acceptedDisclaimerVersion, 'v1.0');

    // Verify DB does NOT store plaintext JWT token (only active_token_hash + active_device_id + active_session_id)
    const dbCheck = new DatabaseSync(DB_PATH);
    const storedUser = dbCheck
      .prepare('SELECT active_session_id, active_device_id, active_token_hash FROM Users WHERE phone = ?')
      .get(approvedMobile) as any;
    const storedAcceptance = dbCheck
      .prepare('SELECT disclaimer_version, status FROM Disclaimer_Acceptances WHERE mobile_number = ?')
      .get(approvedMobile) as any;
    dbCheck.close();
    assert.equal(storedUser.active_session_id, sessionIdA);
    assert.equal(storedUser.active_device_id, deviceAId);
    assert.ok(storedUser.active_token_hash && storedUser.active_token_hash.length === 64);
    assert.notEqual(storedUser.active_token_hash, tokenDeviceA, 'Auth token must NEVER be stored in plaintext');
    assert.equal(storedAcceptance?.disclaimer_version, 'v1.0');
    assert.equal(storedAcceptance?.status, 'ACCEPTED');

    // Device A accesses protected market-data & RBAC guard blocks admin route
    const deviceAMarket = await jsonFetch('/api/market-data', {
      headers: { Authorization: `Bearer ${tokenDeviceA}`, 'X-Device-Id': deviceAId },
    });
    assert.equal(deviceAMarket.status, 200);

    const userHitsAdmin = await jsonFetch('/api/admin/subscriptions', {
      headers: { Authorization: `Bearer ${tokenDeviceA}`, 'X-Device-Id': deviceAId },
    });
    assert.equal(userHitsAdmin.status, 403);
    console.log('  [PASS] Scenarios 1 & 4: Approved subscriber gated on Disclaimer v1.0 -> accepts -> unlocks protected endpoints');

    // 8. Scenarios 5 & 6: Device A listens to real-time /api/auth/session-events; Device B logs in -> Device A terminated immediately
    const sseAbortA = new AbortController();
    const sseResA = await fetch(
      `${BASE_URL}/api/auth/session-events?token=${encodeURIComponent(tokenDeviceA)}`,
      { signal: sseAbortA.signal }
    );
    assert.equal(sseResA.status, 200);
    const readerA = sseResA.body!.getReader();
    const decoder = new TextDecoder();
    let sseBufA = '';

    const readUntilA = async (needle: string, timeoutMs = 4000): Promise<string> => {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        if (sseBufA.includes(needle)) return sseBufA;
        const { value, done } = await Promise.race([
          readerA.read(),
          new Promise<never>((_, reject) => setTimeout(() => reject(new Error(`SSE A timeout: ${needle}`)), 1500)),
        ]);
        if (done) break;
        sseBufA += decoder.decode(value, { stream: true });
        if (sseBufA.includes(needle)) return sseBufA;
      }
      throw new Error(`Device A session stream did not emit "${needle}" (buf=${sseBufA})`);
    };

    await readUntilA('event: connected');

    // Same subscriber logs in on Device B
    const loginDeviceB = await jsonFetch('/api/auth/mobile-login', {
      method: 'POST',
      headers: { 'X-Device-Id': deviceBId },
      body: JSON.stringify({
        mobileNumber: approvedTenDigit,
        deviceId: deviceBId,
        deviceLabel: deviceBLabel,
      }),
    });
    assert.equal(loginDeviceB.status, 200);
    assert.equal(loginDeviceB.body.previousDeviceTerminated, true);
    assert.equal(loginDeviceB.body.session.deviceId, deviceBId);
    assert.equal(
      loginDeviceB.body.session.disclaimerAccepted,
      true,
      'Subscriber who already accepted v1.0 opens dashboard directly without re-accepting'
    );
    assert.notEqual(loginDeviceB.body.session.sessionId, sessionIdA);
    const tokenDeviceB = loginDeviceB.body.token as string;

    // Device A receives real-time SSE 'terminated' event with exact message
    const termEventText = await readUntilA('event: terminated');
    assert.ok(termEventText.includes('SESSION_REPLACED'));
    assert.ok(termEventText.includes(SESSION_REPLACED_MSG));
    sseAbortA.abort();

    // Device A subsequent API requests are denied with 401 SESSION_REPLACED
    const deviceARetrySession = await jsonFetch('/api/auth/session', {
      headers: { Authorization: `Bearer ${tokenDeviceA}`, 'X-Device-Id': deviceAId },
    });
    assert.equal(deviceARetrySession.status, 401);
    assert.equal(deviceARetrySession.body.errorCode, 'SESSION_REPLACED');
    assert.equal(deviceARetrySession.body.error, SESSION_REPLACED_MSG);

    const deviceARetryMarket = await jsonFetch('/api/market-data', {
      headers: { Authorization: `Bearer ${tokenDeviceA}`, 'X-Device-Id': deviceAId },
    });
    assert.equal(deviceARetryMarket.status, 401);
    assert.equal(deviceARetryMarket.body.error, SESSION_REPLACED_MSG);

    // Mismatched X-Device-Id header even with Device B token is rejected
    const spoofedHeaderAttempt = await jsonFetch('/api/market-data', {
      headers: { Authorization: `Bearer ${tokenDeviceB}`, 'X-Device-Id': 'spoofed_device_xyz' },
    });
    assert.equal(spoofedHeaderAttempt.status, 401);

    // Device B succeeds normally
    const deviceBMarket = await jsonFetch('/api/market-data', {
      headers: { Authorization: `Bearer ${tokenDeviceB}`, 'X-Device-Id': deviceBId },
    });
    assert.equal(deviceBMarket.status, 200);
    console.log('  [PASS] Scenarios 5 & 6: Device B login immediately terminated Device A via SSE & backend validation');

    // 9. Scenario 3: Admin Blocks Subscriber -> Active session terminated & blocked login denied -> Unblocks restores access
    const blockRes = await jsonFetch(`/api/admin/approved-emails/${approvedRecordId}`, {
      method: 'PATCH',
      headers: adminAuthHeaders,
      body: JSON.stringify({ status: 'BLOCKED', isActive: false }),
    });
    assert.equal(blockRes.status, 200);
    assert.equal(blockRes.body.record.status, 'BLOCKED');

    const deviceBAfterBlock = await jsonFetch('/api/market-data', {
      headers: { Authorization: `Bearer ${tokenDeviceB}`, 'X-Device-Id': deviceBId },
    });
    assert.equal(deviceBAfterBlock.status, 403);
    assert.equal(deviceBAfterBlock.body.error, UNAUTHORIZED_MOBILE_MSG);

    const blockedLoginAttempt = await jsonFetch('/api/auth/mobile-login', {
      method: 'POST',
      headers: { 'X-Device-Id': deviceBId },
      body: JSON.stringify({ mobileNumber: approvedTenDigit, deviceId: deviceBId }),
    });
    assert.equal(blockedLoginAttempt.status, 403);
    assert.equal(blockedLoginAttempt.body.errorCode, 'MOBILE_BLOCKED');
    assert.equal(blockedLoginAttempt.body.error, UNAUTHORIZED_MOBILE_MSG);

    const unblockRes = await jsonFetch(`/api/admin/approved-emails/${approvedRecordId}`, {
      method: 'PATCH',
      headers: adminAuthHeaders,
      body: JSON.stringify({ status: 'APPROVED', isActive: true }),
    });
    assert.equal(unblockRes.status, 200);
    assert.equal(unblockRes.body.record.status, 'APPROVED');

    // Re-login after unblock
    const reLoginAfterUnblock = await jsonFetch('/api/auth/mobile-login', {
      method: 'POST',
      headers: { 'X-Device-Id': deviceBId },
      body: JSON.stringify({
        mobileNumber: approvedTenDigit,
        deviceId: deviceBId,
        deviceLabel: deviceBLabel,
      }),
    });
    assert.equal(reLoginAfterUnblock.status, 200);
    const tokenDeviceB2 = reLoginAfterUnblock.body.token as string;
    console.log('  [PASS] Scenario 3: Blocked subscriber denied access immediately & Admin Unblock restores subscription');

    // 10. Scenario 7: Admin Force Logout per subscriber + Terminate All Active Sessions
    const adminDashLive = await jsonFetch('/api/admin/subscriptions', { headers: adminAuthHeaders });
    assert.equal(adminDashLive.status, 200);
    const liveEntry = adminDashLive.body.approvedEmails.find((r: any) => r.id === approvedRecordId);
    assert.equal(liveEntry.sessionInfo.isOnline, true);
    assert.equal(liveEntry.sessionInfo.activeDeviceId, deviceBId);
    assert.equal(liveEntry.sessionInfo.activeDeviceLabel, deviceBLabel);
    assert.ok(liveEntry.sessionInfo.lastLoginAt);
    assert.ok(liveEntry.sessionInfo.activeSessionId);

    const forceLogoutRes = await jsonFetch('/api/admin/subscribers/logout', {
      method: 'POST',
      headers: adminAuthHeaders,
      body: JSON.stringify({ approvedId: approvedRecordId }),
    });
    assert.equal(forceLogoutRes.status, 200);
    assert.equal(forceLogoutRes.body.loggedOutCount, 1);

    const checkAfterForceLogout = await jsonFetch('/api/auth/session', {
      headers: { Authorization: `Bearer ${tokenDeviceB2}`, 'X-Device-Id': deviceBId },
    });
    assert.equal(checkAfterForceLogout.status, 401);
    assert.equal(checkAfterForceLogout.body.errorCode, 'SESSION_TERMINATED');

    // Log in two subscribers and verify Terminate All Active Sessions
    const subAOnline = await jsonFetch('/api/auth/mobile-login', {
      method: 'POST',
      headers: { 'X-Device-Id': deviceAId },
      body: JSON.stringify({ mobileNumber: approvedTenDigit, deviceId: deviceAId, deviceLabel: deviceALabel }),
    });
    assert.equal(subAOnline.status, 200);
    const tokenSubAOnline = subAOnline.body.token as string;

    const addRealtime = await jsonFetch('/api/admin/approved-emails', {
      method: 'POST',
      headers: adminAuthHeaders,
      body: JSON.stringify({
        mobileNumber: realtimeTenDigit,
        fullName: 'Online User Two',
        status: 'APPROVED',
        isActive: true,
        planCode: 'MONTHLY',
      }),
    });
    assert.equal(addRealtime.status, 201);
    const rtOnline = await jsonFetch('/api/auth/mobile-login', {
      method: 'POST',
      headers: { 'X-Device-Id': 'dev_rt_2' },
      body: JSON.stringify({ mobileNumber: realtimeTenDigit, deviceId: 'dev_rt_2', deviceLabel: 'Android Chrome' }),
    });
    assert.equal(rtOnline.status, 200);
    const tokenRtOnline = rtOnline.body.token as string;

    const terminateAllRes = await jsonFetch('/api/admin/subscribers/logout', {
      method: 'POST',
      headers: adminAuthHeaders,
      body: JSON.stringify({ all: true }),
    });
    assert.equal(terminateAllRes.status, 200);
    assert.ok(terminateAllRes.body.loggedOutCount >= 2);

    const checkSubAAfterAll = await jsonFetch('/api/market-data', {
      headers: { Authorization: `Bearer ${tokenSubAOnline}`, 'X-Device-Id': deviceAId },
    });
    assert.equal(checkSubAAfterAll.status, 401);
    const checkRtAfterAll = await jsonFetch('/api/market-data', {
      headers: { Authorization: `Bearer ${tokenRtOnline}`, 'X-Device-Id': 'dev_rt_2' },
    });
    assert.equal(checkRtAfterAll.status, 401);
    console.log('  [PASS] Scenario 7: Admin Force Logout & Terminate All Active Sessions revoke sessions immediately');

    // 11. Scenario 8: Tampered/expired tokens rejected; backdated expired DB session rejected cleanly
    const tamperedTokenRes = await jsonFetch('/api/auth/session', {
      headers: { Authorization: `Bearer ${tokenDeviceB2}tampered` },
    });
    assert.equal(tamperedTokenRes.status, 401);

    const subAExpiredSess = await jsonFetch('/api/auth/mobile-login', {
      method: 'POST',
      headers: { 'X-Device-Id': deviceAId },
      body: JSON.stringify({ mobileNumber: approvedTenDigit, deviceId: deviceAId }),
    });
    assert.equal(subAExpiredSess.status, 200);
    const expToken = subAExpiredSess.body.token as string;

    const dbExp = new DatabaseSync(DB_PATH);
    dbExp
      .prepare('UPDATE Users SET session_expires_at = ? WHERE phone = ?')
      .run(new Date(Date.now() - 60_000).toISOString(), approvedMobile);
    dbExp.close();

    const expiredSessCheck = await jsonFetch('/api/auth/session', {
      headers: { Authorization: `Bearer ${expToken}`, 'X-Device-Id': deviceAId },
    });
    assert.equal(expiredSessCheck.status, 401);
    assert.equal(expiredSessCheck.body.errorCode, 'TOKEN_INVALID');
    console.log('  [PASS] Scenario 8: Revoked, tampered, and expired tokens rejected by backend');

    // 12. Subscription Expiry, Renewal, Extend, Deactivate/Reactivate, Audit Logs & Broker API isolation
    const fourMonthsAgo = new Date();
    fourMonthsAgo.setUTCMonth(fourMonthsAgo.getUTCMonth() - 4);
    const assignExpiredRes = await jsonFetch('/api/admin/subscriptions/assign', {
      method: 'POST',
      headers: adminAuthHeaders,
      body: JSON.stringify({
        mobileNumber: approvedTenDigit,
        planCode: 'MONTHLY',
        startDate: fourMonthsAgo.toISOString().slice(0, 10),
        amountPaid: 10000,
      }),
    });
    assert.equal(assignExpiredRes.status, 201);
    assert.equal(assignExpiredRes.body.subscription.status, 'EXPIRED');
    const expiredSubId = assignExpiredRes.body.subscription.id as string;

    const expiredLogin = await jsonFetch('/api/auth/mobile-login', {
      method: 'POST',
      headers: { 'X-Device-Id': deviceAId },
      body: JSON.stringify({ mobileNumber: approvedTenDigit, deviceId: deviceAId }),
    });
    assert.equal(expiredLogin.status, 403);
    assert.equal(expiredLogin.body.error, EXPIRED_SUBSCRIPTION_MSG);

    const renewRes = await jsonFetch(`/api/admin/subscriptions/${expiredSubId}`, {
      method: 'PATCH',
      headers: adminAuthHeaders,
      body: JSON.stringify({ action: 'RENEW_3M' }),
    });
    assert.equal(renewRes.status, 200);
    assert.equal(renewRes.body.subscription.planCode, 'QUARTERLY');

    const finalSubLogin = await jsonFetch('/api/auth/mobile-login', {
      method: 'POST',
      headers: { 'X-Device-Id': deviceAId },
      body: JSON.stringify({ mobileNumber: approvedTenDigit, deviceId: deviceAId }),
    });
    assert.equal(finalSubLogin.status, 200);
    const finalSubToken = finalSubLogin.body.token as string;

    // Per-subscriber Broker API isolation
    const saveBrokerRes = await jsonFetch('/api/subscriber/broker-api', {
      method: 'POST',
      headers: { Authorization: `Bearer ${finalSubToken}`, 'X-Device-Id': deviceAId },
      body: JSON.stringify({
        brokerName: 'Angel One SmartAPI',
        clientCode: 'subc901',
        apiKey: 'SUBSMARTKEY987654',
        mpin: '4829',
        totpSecret: 'JBSWY3DPEHPK3PXP',
      }),
    });
    assert.equal(saveBrokerRes.status, 200);

    await jsonFetch('/api/admin/approved-emails', {
      method: 'POST',
      headers: adminAuthHeaders,
      body: JSON.stringify({
        mobileNumber: subBTenDigit,
        fullName: 'Isolated Trader B',
        status: 'APPROVED',
        isActive: true,
        planCode: 'MONTHLY',
      }),
    });
    const loginSubB = await jsonFetch('/api/auth/mobile-login', {
      method: 'POST',
      headers: { 'X-Device-Id': 'dev_subb_1' },
      body: JSON.stringify({ mobileNumber: subBTenDigit, deviceId: 'dev_subb_1' }),
    });
    assert.equal(loginSubB.status, 200);
    assert.equal(loginSubB.body.session.disclaimerAccepted, false);
    const acceptDisclaimerB = await jsonFetch('/api/disclaimer/accept', {
      method: 'POST',
      headers: { Authorization: `Bearer ${loginSubB.body.token}`, 'X-Device-Id': 'dev_subb_1' },
      body: JSON.stringify({ version: 'v1.0', agreed: true }),
    });
    assert.equal(acceptDisclaimerB.status, 200);
    assert.equal(acceptDisclaimerB.body.session.disclaimerAccepted, true);
    const subBBroker = await jsonFetch('/api/subscriber/broker-api', {
      headers: { Authorization: `Bearer ${loginSubB.body.token}`, 'X-Device-Id': 'dev_subb_1' },
    });
    assert.equal(subBBroker.body.config, null);

    // 13. Subscriber-Wise Private Trading History & Admin All Trading History Verification
    const subAId = (finalSubLogin.body.session?.subscriberId || finalSubLogin.body.subscriberId) as string;
    const subBId = (loginSubB.body.session?.subscriberId || loginSubB.body.subscriberId) as string;
    assert.ok(subAId && subBId && subAId !== subBId, 'Each subscriber must have a distinct subscriberId');

    const subAHeaders = { Authorization: `Bearer ${finalSubToken}`, 'X-Device-Id': deviceAId };
    const subBHeaders = { Authorization: `Bearer ${loginSubB.body.token}`, 'X-Device-Id': 'dev_subb_1' };

    // 13a. All old/pre-update trading history (perf-1..perf-5) is CLEARED from subscriber views
    const subAInitialPerf = await jsonFetch('/api/performance', { headers: subAHeaders });
    assert.equal(subAInitialPerf.status, 200);
    assert.equal(subAInitialPerf.body.records.length, 0, 'Pre-update history must be cleared for Subscriber A');

    const subAInitialTrades = await jsonFetch('/api/trades', { headers: subAHeaders });
    assert.equal(subAInitialTrades.status, 200);
    assert.equal(subAInitialTrades.body.trades.length, 0, 'Fresh subscriber must start with 0 trades');

    const subAMarketInit = await jsonFetch('/api/market-data', { headers: subAHeaders });
    assert.equal(subAMarketInit.status, 200);
    assert.equal(subAMarketInit.body.algoEngine.tradeHistory.length, 0);
    assert.equal(subAMarketInit.body.algoEngine.activePositions.length, 0);

    // Yet Admin database PERMANENTLY preserves pre-update historical archive (perf-1..perf-5)
    const adminPerfRes = await jsonFetch('/api/performance', { headers: adminAuthHeaders });
    assert.equal(adminPerfRes.status, 200);
    assert.ok(
      adminPerfRes.body.records.some((r: any) => String(r.id).startsWith('perf-')),
      'Admin database must still retain permanent historical trade records'
    );

    const adminAllInitRes = await jsonFetch('/api/admin/trades', { headers: adminAuthHeaders });
    assert.equal(adminAllInitRes.status, 200);
    assert.ok(
      adminAllInitRes.body.trades.some((t: any) => t.isArchivedPreReset === true && String(t.id).startsWith('perf-')),
      'Admin All Trading History must retain archived pre-reset records permanently'
    );

    // 13b. Record isolated trades for Subscriber A and Subscriber B
    const createSubAClosedWin = await jsonFetch('/api/trades', {
      method: 'POST',
      headers: subAHeaders,
      body: JSON.stringify({
        symbol: 'INFY',
        stockName: 'Infosys Limited',
        tradeType: 'BUY',
        quantity: 40,
        entryPrice: 1500,
        exitPrice: 1550,
        tradeStatus: 'TARGET_HIT',
        tradeDate: '2026-11-16',
        tradeTime: '09:42:00',
      }),
    });
    assert.equal(createSubAClosedWin.status, 201);
    const subAClosedId = createSubAClosedWin.body.trade.id as string;
    assert.equal(createSubAClosedWin.body.trade.subscriberId, subAId);
    assert.equal(createSubAClosedWin.body.trade.pnl, 2000);

    const createSubAOpen = await jsonFetch('/api/algo/place-trade', {
      method: 'POST',
      headers: subAHeaders,
      body: JSON.stringify({
        symbol: 'TCS',
        stockName: 'Tata Consultancy Services',
        tradeType: 'BUY',
        quantity: 20,
        entryPrice: 4000,
        tradeDate: '2026-11-16',
        tradeTime: '10:05:00',
      }),
    });
    assert.equal(createSubAOpen.status, 201);
    const subAOpenId = createSubAOpen.body.trade.id as string;
    assert.equal(createSubAOpen.body.trade.tradeStatus, 'OPEN');

    const createSubBLoss = await jsonFetch('/api/trades', {
      method: 'POST',
      headers: subBHeaders,
      body: JSON.stringify({
        symbol: 'RELIANCE',
        stockName: 'Reliance Industries',
        tradeType: 'SELL',
        quantity: 30,
        entryPrice: 2500,
        exitPrice: 2560,
        tradeStatus: 'SL_HIT',
        tradeDate: '2026-11-15',
        tradeTime: '11:15:00',
      }),
    });
    assert.equal(createSubBLoss.status, 201);
    const subBLossId = createSubBLoss.body.trade.id as string;
    assert.equal(createSubBLoss.body.trade.subscriberId, subBId);
    assert.equal(createSubBLoss.body.trade.pnl, -1800);

    const createSubBOpen = await jsonFetch('/api/trades', {
      method: 'POST',
      headers: subBHeaders,
      body: JSON.stringify({
        symbol: 'HDFCBANK',
        stockName: 'HDFC Bank Ltd',
        tradeType: 'BUY',
        quantity: 25,
        entryPrice: 1700,
        tradeDate: '2026-11-16',
        tradeTime: '10:20:00',
      }),
    });
    assert.equal(createSubBOpen.status, 201);
    const subBOpenId = createSubBOpen.body.trade.id as string;

    // 13c. Strict Subscriber A <-> B data isolation checks (APIs, URLs, queries, CSV export)
    const subATradesRes = await jsonFetch('/api/trades', { headers: subAHeaders });
    assert.equal(subATradesRes.status, 200);
    assert.equal(subATradesRes.body.trades.length, 2);
    assert.ok(subATradesRes.body.trades.every((t: any) => t.subscriberId === subAId));
    assert.ok(!subATradesRes.body.trades.some((t: any) => t.id === subBLossId || t.id === subBOpenId));

    const subBTradesRes = await jsonFetch('/api/trades', { headers: subBHeaders });
    assert.equal(subBTradesRes.status, 200);
    assert.equal(subBTradesRes.body.trades.length, 2);
    assert.ok(subBTradesRes.body.trades.every((t: any) => t.subscriberId === subBId));
    assert.ok(!subBTradesRes.body.trades.some((t: any) => t.id === subAClosedId || t.id === subAOpenId));

    const subAPerfAfter = await jsonFetch('/api/performance', { headers: subAHeaders });
    assert.equal(subAPerfAfter.body.records.length, 1);
    assert.equal(subAPerfAfter.body.records[0].symbol, 'INFY');

    const subBMarketRes = await jsonFetch('/api/market-data', { headers: subBHeaders });
    assert.equal(subBMarketRes.body.algoEngine.tradeHistory.length, 1);
    assert.equal(subBMarketRes.body.algoEngine.tradeHistory[0].symbol, 'RELIANCE');
    assert.equal(subBMarketRes.body.algoEngine.activePositions.length, 1);
    assert.equal(subBMarketRes.body.algoEngine.activePositions[0].symbol, 'HDFCBANK');

    // Subscriber A CSV export only contains Subscriber A trades
    const subAExportRaw = await fetch(`${BASE_URL}/api/trades/export`, { headers: subAHeaders });
    assert.equal(subAExportRaw.status, 200);
    const subACsv = await subAExportRaw.text();
    assert.ok(subACsv.includes('INFY') && subACsv.includes('TCS'));
    assert.ok(!subACsv.includes('RELIANCE') && !subACsv.includes('HDFCBANK'));

    // Cross-subscriber & privilege escalation attempts MUST be rejected (403)
    const crossById = await jsonFetch(`/api/trades/${subBLossId}`, { headers: subAHeaders });
    assert.equal(crossById.status, 403);
    assert.equal(crossById.body.errorCode, 'TRADE_ACCESS_DENIED');

    const crossArchiveById = await jsonFetch('/api/trades/perf-1', { headers: subAHeaders });
    assert.equal(crossArchiveById.status, 403);

    const spoofQuery = await jsonFetch(`/api/trades?subscriberId=${encodeURIComponent(subBId)}`, {
      headers: subAHeaders,
    });
    assert.equal(spoofQuery.status, 403);

    const spoofBodyPost = await jsonFetch('/api/trades', {
      method: 'POST',
      headers: subAHeaders,
      body: JSON.stringify({
        subscriberId: subBId,
        symbol: 'SBIN',
        tradeType: 'BUY',
        quantity: 10,
        entryPrice: 800,
      }),
    });
    assert.equal(spoofBodyPost.status, 403);

    const crossCloseAttempt = await jsonFetch('/api/algo/close-position', {
      method: 'POST',
      headers: subAHeaders,
      body: JSON.stringify({ positionId: subBOpenId }),
    });
    assert.equal(crossCloseAttempt.status, 403);

    const subTryAdminTrades = await jsonFetch('/api/admin/trades', { headers: subAHeaders });
    assert.equal(subTryAdminTrades.status, 403);

    // Subscriber A closes own open trade -> Sub B's open trade remains OPEN
    const subACloseOwn = await jsonFetch('/api/algo/close-position', {
      method: 'POST',
      headers: subAHeaders,
      body: JSON.stringify({ positionId: subAOpenId, exitPrice: 4050 }),
    });
    assert.equal(subACloseOwn.status, 200);
    assert.equal(subACloseOwn.body.trade.tradeStatus, 'MANUAL_EXIT');
    const subAClosedFetched = await jsonFetch(`/api/trades/${subAOpenId}`, { headers: subAHeaders });
    assert.equal(subAClosedFetched.status, 200);
    assert.equal(subAClosedFetched.body.trade.tradeStatus, 'MANUAL_EXIT');

    const subBStillOpen = await jsonFetch(`/api/trades/${subBOpenId}`, { headers: subBHeaders });
    assert.equal(subBStillOpen.status, 200);
    assert.equal(subBStillOpen.body.trade.tradeStatus, 'OPEN');

    // 13d. Admin Dashboard All Trading History & All Filter/Search Dimensions
    const adminAllTrades = await jsonFetch('/api/admin/trades', { headers: adminAuthHeaders });
    assert.equal(adminAllTrades.status, 200);
    const adminTradeIds = new Set(adminAllTrades.body.trades.map((t: any) => t.id));
    assert.ok(adminTradeIds.has(subAClosedId) && adminTradeIds.has(subAOpenId));
    assert.ok(adminTradeIds.has(subBLossId) && adminTradeIds.has(subBOpenId));
    assert.ok(adminTradeIds.has('perf-1'), 'Admin must see pre-reset permanent records alongside live subscriber trades');

    // Verify required 11 fields on Admin trade records
    const sampleAdminTrade = adminAllTrades.body.trades.find((t: any) => t.id === subBLossId);
    assert.ok(sampleAdminTrade.subscriberName);
    assert.equal(sampleAdminTrade.subscriberId, subBId);
    assert.equal(sampleAdminTrade.symbol, 'RELIANCE');
    assert.equal(sampleAdminTrade.tradeType, 'SELL');
    assert.equal(sampleAdminTrade.entryPrice, 2500);
    assert.equal(sampleAdminTrade.exitPrice, 2560);
    assert.equal(sampleAdminTrade.quantity, 30);
    assert.equal(sampleAdminTrade.pnl, -1800);
    assert.equal(sampleAdminTrade.tradeDate, '2026-11-15');
    assert.equal(sampleAdminTrade.tradeTime, '11:15:00');
    assert.equal(sampleAdminTrade.tradeStatus, 'SL_HIT');

    // Admin filters: Search by Subscriber Name & Subscriber ID
    const filterByName = await jsonFetch('/api/admin/trades?search=Isolated%20Trader%20B', {
      headers: adminAuthHeaders,
    });
    assert.equal(filterByName.status, 200);
    assert.equal(filterByName.body.trades.length, 2);
    assert.ok(filterByName.body.trades.every((t: any) => t.subscriberId === subBId));

    const filterBySubIdQuery = await jsonFetch(
      `/api/admin/trades?search=${encodeURIComponent(subAId)}`,
      { headers: adminAuthHeaders }
    );
    assert.equal(filterBySubIdQuery.status, 200);
    assert.equal(filterBySubIdQuery.body.trades.length, 2);
    assert.ok(filterBySubIdQuery.body.trades.every((t: any) => t.subscriberId === subAId));

    // Filter by individual subscriber, stock symbol, BUY/SELL, date range, Profit/Loss
    const filterBySubscriberParam = await jsonFetch(
      `/api/admin/trades?subscriberId=${encodeURIComponent(subBId)}`,
      { headers: adminAuthHeaders }
    );
    assert.equal(filterBySubscriberParam.body.trades.length, 2);

    const filterBySymbol = await jsonFetch('/api/admin/trades?symbol=INFY', {
      headers: adminAuthHeaders,
    });
    assert.ok(filterBySymbol.body.trades.some((t: any) => t.id === subAClosedId));
    assert.ok(filterBySymbol.body.trades.every((t: any) => t.symbol.includes('INFY')));

    const filterBySell = await jsonFetch(
      `/api/admin/trades?subscriberId=${encodeURIComponent(subBId)}&tradeType=SELL`,
      { headers: adminAuthHeaders }
    );
    assert.equal(filterBySell.body.trades.length, 1);
    assert.equal(filterBySell.body.trades[0].id, subBLossId);

    const filterByDateRange = await jsonFetch(
      `/api/admin/trades?subscriberId=${encodeURIComponent(subBId)}&dateFrom=2026-11-15&dateTo=2026-11-15`,
      { headers: adminAuthHeaders }
    );
    assert.equal(filterByDateRange.body.trades.length, 1);
    assert.equal(filterByDateRange.body.trades[0].id, subBLossId);

    const filterByLoss = await jsonFetch(
      `/api/admin/trades?subscriberId=${encodeURIComponent(subBId)}&pnlFilter=LOSS`,
      { headers: adminAuthHeaders }
    );
    assert.equal(filterByLoss.body.trades.length, 1);
    assert.equal(filterByLoss.body.trades[0].id, subBLossId);

    const filterByProfit = await jsonFetch(
      `/api/admin/trades?subscriberId=${encodeURIComponent(subAId)}&pnlFilter=PROFIT`,
      { headers: adminAuthHeaders }
    );
    assert.equal(filterByProfit.body.trades.length, 2);

    // Admin CSV Export includes subscriber columns
    const adminCsvRes = await fetch(`${BASE_URL}/api/admin/trades/export`, {
      headers: adminAuthHeaders,
    });
    assert.equal(adminCsvRes.status, 200);
    const adminCsv = await adminCsvRes.text();
    assert.ok(adminCsv.includes('Subscriber ID') && adminCsv.includes(subAId) && adminCsv.includes(subBId));
    console.log('  [PASS] Cleared pre-update subscriber history, strict private isolation & Admin All Trading History filters');

    // 14. Subscriber Language Preference API & persistence checks
    const invalidLangRes = await jsonFetch('/api/subscriber/language', {
      method: 'PATCH',
      headers: subAHeaders,
      body: JSON.stringify({ language: 'xx' }),
    });
    assert.equal(invalidLangRes.status, 400);

    const updateLangHiRes = await jsonFetch('/api/subscriber/language', {
      method: 'PATCH',
      headers: subAHeaders,
      body: JSON.stringify({ language: 'hi' }),
    });
    assert.equal(updateLangHiRes.status, 200);
    assert.equal(updateLangHiRes.body.preferredLanguage, 'hi');
    assert.equal(updateLangHiRes.body.session.preferredLanguage, 'hi');

    const sessionAfterLang = await jsonFetch('/api/auth/session', {
      headers: subAHeaders,
    });
    assert.equal(sessionAfterLang.status, 200);
    assert.equal(sessionAfterLang.body.session.preferredLanguage, 'hi');

    // Re-login without passing preferredLanguage retains saved language 'hi'
    const reloginKeepLang = await jsonFetch('/api/auth/mobile-login', {
      method: 'POST',
      headers: { 'X-Device-Id': deviceAId },
      body: JSON.stringify({
        mobileNumber: approvedTenDigit,
        deviceId: deviceAId,
        deviceLabel: deviceALabel,
      }),
    });
    assert.equal(reloginKeepLang.status, 200);
    assert.equal(reloginKeepLang.body.session.preferredLanguage, 'hi');

    // Re-login passing preferredLanguage: 'mr' updates saved language to 'mr'
    const reloginChangeLang = await jsonFetch('/api/auth/mobile-login', {
      method: 'POST',
      headers: { 'X-Device-Id': deviceAId },
      body: JSON.stringify({
        mobileNumber: approvedTenDigit,
        deviceId: deviceAId,
        deviceLabel: deviceALabel,
        preferredLanguage: 'mr',
      }),
    });
    assert.equal(reloginChangeLang.status, 200);
    assert.equal(reloginChangeLang.body.session.preferredLanguage, 'mr');
    console.log('  [PASS] Subscriber language preference API, validation & persistence');

    // Check Audit Logs & Admin Disclaimer overview
    const adminDisclaimerOverview = await jsonFetch('/api/admin/disclaimer', { headers: adminAuthHeaders });
    assert.equal(adminDisclaimerOverview.status, 200);
    assert.equal(adminDisclaimerOverview.body.activeDisclaimer.version, 'v1.0');
    assert.ok(
      adminDisclaimerOverview.body.acceptances.some((a: any) => a.mobileNumber === approvedMobile),
      'Admin disclaimer overview must record subscriber acceptance audit'
    );

    const auditDash = await jsonFetch('/api/admin/subscriptions', { headers: adminAuthHeaders });
    assert.equal(auditDash.status, 200);
    const actions = new Set(auditDash.body.auditLogs.map((l: any) => l.action));
    for (const expectedAction of [
      'SUBSCRIBER_MOBILE_LOGIN',
      'PREVIOUS_DEVICE_SESSION_TERMINATED',
      'ADMIN_MOBILE_BLOCKED',
      'ADMIN_MOBILE_UNBLOCKED',
      'ADMIN_FORCE_LOGOUT_USER',
      'ADMIN_FORCE_LOGOUT_ALL_SUBSCRIBERS',
      'SELF_REGISTRATION_ATTEMPT_BLOCKED',
      'DISCLAIMER_ACCEPTED',
      'SUBSCRIBER_LANGUAGE_UPDATED',
    ]) {
      assert.ok(actions.has(expectedAction), `Audit log missing required event: ${expectedAction}`);
    }
    console.log('  [PASS] Subscription lifecycle, Disclaimer audit, per-subscriber Broker API isolation & Audit Logs');

    // 15. Complete Subscription Request & Admin Approval Workflow (Profit Bull)
    // 15a. Invalid mobile rejected before saving
    const invalidSubReq = await jsonFetch('/api/subscriptions/request', {
      method: 'POST',
      body: JSON.stringify({ mobileNumber: '12345' }),
    });
    assert.equal(invalidSubReq.status, 400);
    assert.equal(invalidSubReq.body.errorCode, 'INVALID_MOBILE_NUMBER');

    // 15b. Valid request submission -> 201 PENDING + exact confirmation message
    const validSubReq = await jsonFetch('/api/subscriptions/request', {
      method: 'POST',
      body: JSON.stringify({
        mobileNumber: requestFlowTenDigit,
        fullName: 'Workflow Subscriber',
      }),
    });
    assert.equal(validSubReq.status, 201);
    assert.equal(
      validSubReq.body.message,
      'Your subscription request has been submitted successfully. Please wait for admin approval.'
    );
    assert.equal(validSubReq.body.request.status, 'PENDING');
    assert.equal(validSubReq.body.request.mobileNumber, requestFlowMobile);
    const reqId = validSubReq.body.request.id as string;

    // 15c. Duplicate pending request prevented -> 409 DUPLICATE_PENDING_REQUEST
    const dupSubReq = await jsonFetch('/api/subscriptions/request', {
      method: 'POST',
      body: JSON.stringify({ mobileNumber: requestFlowTenDigit }),
    });
    assert.equal(dupSubReq.status, 409);
    assert.equal(dupSubReq.body.errorCode, 'DUPLICATE_PENDING_REQUEST');

    // 15d. Pending subscriber MUST NOT access dashboard
    const pendingLoginAttempt = await jsonFetch('/api/auth/mobile-login', {
      method: 'POST',
      headers: { 'X-Device-Id': 'dev_req_flow_1' },
      body: JSON.stringify({ mobileNumber: requestFlowTenDigit, deviceId: 'dev_req_flow_1' }),
    });
    assert.equal(pendingLoginAttempt.status, 403);
    assert.ok(
      pendingLoginAttempt.body.errorCode === 'MOBILE_INACTIVE' ||
        pendingLoginAttempt.body.errorCode === 'MOBILE_NOT_APPROVED'
    );

    const pendingStatus = await jsonFetch('/api/auth/mobile-status', {
      method: 'POST',
      body: JSON.stringify({ mobileNumber: requestFlowTenDigit }),
    });
    assert.equal(pendingStatus.status, 200);
    assert.equal(pendingStatus.body.canAccess, false);
    assert.ok(pendingStatus.body.pendingRequest);
    assert.equal(pendingStatus.body.approvalPopup, null);

    // 15e. Admin lists pending requests & approves with 3 Months plan
    const adminPendingList = await jsonFetch('/api/admin/subscription-requests?status=PENDING', {
      headers: adminAuthHeaders,
    });
    assert.equal(adminPendingList.status, 200);
    assert.ok(adminPendingList.body.requests.some((r: any) => r.id === reqId && r.status === 'PENDING'));

    const approveReqRes = await jsonFetch(`/api/admin/subscription-requests/${reqId}/approve`, {
      method: 'POST',
      headers: adminAuthHeaders,
      body: JSON.stringify({
        planCode: 'QUARTERLY',
        startDate: startTodayIso,
        notes: 'Verified workflow approval',
      }),
    });
    assert.equal(approveReqRes.status, 200);
    assert.equal(approveReqRes.body.request.status, 'APPROVED');
    assert.equal(approveReqRes.body.request.selectedPlanCode, 'QUARTERLY');
    assert.ok(approveReqRes.body.request.reviewedByAdminId, 'Approving admin ID must be recorded');
    assert.ok(approveReqRes.body.request.approvalDate);
    assert.ok(approveReqRes.body.request.startDate);
    assert.ok(approveReqRes.body.request.expiryDate);
    assert.equal(approveReqRes.body.subscription.status, 'ACTIVE');
    assert.equal(approveReqRes.body.subscription.planCode, 'QUARTERLY');

    // 15f. Respective subscriber receives approval popup; unrelated mobile does NOT
    const approvedStatus = await jsonFetch('/api/auth/mobile-status', {
      method: 'POST',
      body: JSON.stringify({ mobileNumber: requestFlowTenDigit }),
    });
    assert.equal(approvedStatus.status, 200);
    assert.equal(approvedStatus.body.canAccess, true);
    assert.ok(approvedStatus.body.approvalPopup, 'Approved subscriber must receive approval popup');
    assert.equal(approvedStatus.body.approvalPopup.mobileNumber, requestFlowMobile);
    assert.equal(approvedStatus.body.approvalPopup.planLabel, '3 Months');
    assert.equal(approvedStatus.body.approvalPopup.status, 'Active');

    const otherStatus = await jsonFetch('/api/auth/mobile-status', {
      method: 'POST',
      body: JSON.stringify({ mobileNumber: subBTenDigit }),
    });
    assert.equal(otherStatus.status, 200);
    assert.equal(otherStatus.body.approvalPopup, null, 'Other subscribers must NOT see approval popup');

    // 15g. Subscriber logs in, sees pendingApprovalPopup in session, and acknowledges it
    const reqFlowLogin = await jsonFetch('/api/auth/mobile-login', {
      method: 'POST',
      headers: { 'X-Device-Id': 'dev_req_flow_1' },
      body: JSON.stringify({ mobileNumber: requestFlowTenDigit, deviceId: 'dev_req_flow_1' }),
    });
    assert.equal(reqFlowLogin.status, 200);
    assert.equal(reqFlowLogin.body.session.accessLevel, 'ACTIVE_FULL');
    assert.ok(reqFlowLogin.body.session.pendingApprovalPopup);
    const reqFlowToken = reqFlowLogin.body.token as string;

    const ackRes = await jsonFetch('/api/subscriptions/acknowledge-approval', {
      method: 'POST',
      body: JSON.stringify({ mobileNumber: requestFlowMobile, requestId: reqId }),
    });
    assert.equal(ackRes.status, 200);

    const statusAfterAck = await jsonFetch('/api/auth/mobile-status', {
      method: 'POST',
      body: JSON.stringify({ mobileNumber: requestFlowTenDigit }),
    });
    assert.equal(statusAfterAck.body.approvalPopup, null, 'Popup must clear after acknowledgement');

    // 15h. Reject flow & activity log check
    const reqRejectSubmit = await jsonFetch('/api/subscriptions/request', {
      method: 'POST',
      body: JSON.stringify({ mobileNumber: rejectFlowTenDigit, fullName: 'Reject Target' }),
    });
    assert.equal(reqRejectSubmit.status, 201);
    const rejectReqId = reqRejectSubmit.body.request.id as string;

    const rejectRes = await jsonFetch(`/api/admin/subscription-requests/${rejectReqId}/reject`, {
      method: 'POST',
      headers: adminAuthHeaders,
      body: JSON.stringify({ reason: 'Incomplete payment proof' }),
    });
    assert.equal(rejectRes.status, 200);
    assert.equal(rejectRes.body.request.status, 'REJECTED');
    assert.equal(rejectRes.body.request.rejectionReason, 'Incomplete payment proof');

    // 15i. Auto-expiry check: backdate expiry_date in DB and confirm automatic expiry on session check
    const dbAutoExp = new DatabaseSync(DB_PATH);
    dbAutoExp
      .prepare('UPDATE User_Subscriptions SET expiry_date = ? WHERE mobile_number = ?')
      .run(new Date(Date.now() - 60_000).toISOString(), requestFlowMobile);
    dbAutoExp.close();

    const sessionAfterExpiry = await jsonFetch('/api/auth/session', {
      headers: { Authorization: `Bearer ${reqFlowToken}`, 'X-Device-Id': 'dev_req_flow_1' },
    });
    assert.equal(sessionAfterExpiry.status, 200);
    assert.equal(
      sessionAfterExpiry.body.session.accessLevel,
      'APPROVED_EXPIRED',
      'Expired subscriber session must be downgraded automatically to APPROVED_EXPIRED'
    );

    const renewReqAfterExpiry = await jsonFetch('/api/subscriptions/request', {
      method: 'POST',
      body: JSON.stringify({ mobileNumber: requestFlowTenDigit, fullName: 'Workflow Subscriber' }),
    });
    assert.equal(renewReqAfterExpiry.status, 201, 'Expired subscriber must be able to submit a new subscription request');
    assert.equal(renewReqAfterExpiry.body.request.status, 'PENDING');

    const adminDashAfterWorkflow = await jsonFetch('/api/admin/subscriptions', {
      headers: adminAuthHeaders,
    });
    assert.equal(adminDashAfterWorkflow.status, 200);
    const activityActions = new Set(
      (adminDashAfterWorkflow.body.subscriptionActivityLog || []).map((a: any) => a.action)
    );
    for (const act of [
      'REQUEST_SUBMITTED',
      'REQUEST_APPROVED',
      'APPROVAL_POPUP_ACKNOWLEDGED',
      'REQUEST_REJECTED',
      'SUBSCRIPTION_AUTO_EXPIRED',
    ]) {
      assert.ok(activityActions.has(act), `Subscription_Activity_Log missing expected action: ${act}`);
    }
    console.log('  [PASS] Subscription Request, Admin Approval & 1M/3M Plan Assignment, Popup Isolation, Rejection, Activity Log & Auto-Expiry');

    console.log('\nAll Admin-Only Approval, Subscription Request Workflow, Single-Device Session, Disclaimer Gate, Language Preference & Private Trading History tests PASSED.');
  } finally {
    cleanupTestData(approvedMobile);
    cleanupTestData(subBMobile);
    cleanupTestData(unapprovedMobile);
    cleanupTestData(realtimeMobile);
    cleanupTestData(requestFlowMobile);
    cleanupTestData(rejectFlowMobile);
  }
}

runTests().catch((err) => {
  console.error('\nSubscription System test FAILED:', err);
  process.exit(1);
});
