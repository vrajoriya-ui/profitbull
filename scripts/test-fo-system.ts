import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { normalizeMobileNumber } from '../server/subscriptionService';
import { angelBrokerService } from '../server/angelBrokerService';
import { foTradingEngine } from '../server/foTradingEngine';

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
  const text = await res.text();
  let body: any = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  return { status: res.status, body };
}

function cleanupSubscribers(mobiles: string[]) {
  const db = new DatabaseSync(DB_PATH);
  db.exec('PRAGMA foreign_keys = OFF;');
  for (const raw of mobiles) {
    const normalizedMobile = normalizeMobileNumber(raw);
    const digits = normalizedMobile.replace(/\D/g, '');
    const syntheticEmail = `${digits}@mobile.profitbull.local`;

    const userRow = db
      .prepare('SELECT id FROM Users WHERE email = ? OR phone = ?')
      .get(syntheticEmail, normalizedMobile) as { id?: string } | undefined;

    if (userRow?.id) {
      db.prepare('DELETE FROM Daily_Trading_Sessions WHERE subscriber_id = ?').run(userRow.id);
      db.prepare('DELETE FROM Broker_Position_Alerts WHERE subscriber_id = ?').run(userRow.id);
      db.prepare('DELETE FROM FO_Signal_Execution_Dedup WHERE subscriber_id = ?').run(userRow.id);
      db.prepare('DELETE FROM FO_Strategy_Config WHERE id = ?').run(`sub:${userRow.id}`);
      db.prepare('DELETE FROM Subscriber_Trade_History WHERE subscriber_id = ?').run(userRow.id);
    }

    db.prepare('DELETE FROM User_Subscriptions WHERE email = ? OR mobile_number = ?').run(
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
    db.prepare('DELETE FROM Disclaimer_Acceptances WHERE email = ? OR mobile_number = ?').run(
      syntheticEmail,
      normalizedMobile
    );
  }
  db.exec('PRAGMA foreign_keys = ON;');
  db.close();
}

async function provisionAndLoginSubscriber(params: {
  adminHeaders: Record<string, string>;
  mobileTenDigit: string;
  fullName: string;
  deviceId: string;
}) {
  const addRes = await jsonFetch('/api/admin/approved-emails', {
    method: 'POST',
    headers: params.adminHeaders,
    body: JSON.stringify({
      mobileNumber: params.mobileTenDigit,
      fullName: params.fullName,
      status: 'APPROVED',
      isActive: true,
      planCode: 'MONTHLY',
    }),
  });
  assert.equal(addRes.status, 201, `Failed creating subscriber ${params.fullName}`);

  const loginRes = await jsonFetch('/api/auth/mobile-login', {
    method: 'POST',
    headers: { 'X-Device-Id': params.deviceId },
    body: JSON.stringify({
      mobileNumber: params.mobileTenDigit,
      deviceId: params.deviceId,
      deviceLabel: `Test Device (${params.fullName})`,
    }),
  });
  assert.equal(loginRes.status, 200, `Failed logging in ${params.fullName}`);

  const headers = {
    Authorization: `Bearer ${loginRes.body.token}`,
    'X-Device-Id': params.deviceId,
  };

  const acceptRes = await jsonFetch('/api/disclaimer/accept', {
    method: 'POST',
    headers,
    body: JSON.stringify({ version: 'v1.0', agreed: true }),
  });
  assert.equal(acceptRes.status, 200, 'Failed accepting disclaimer');

  return {
    subscriberId: loginRes.body.session.subscriberId as string,
    headers,
  };
}

async function runFOTests() {
  const suffix = String(Date.now()).slice(-7);
  const sub1Mobile = `961${suffix}`;
  const sub2Mobile = `962${suffix}`;
  const sub3Mobile = `963${suffix}`;

  console.log('Running Automated NSE F&O Trading System end-to-end tests...');

  // Snapshot global FO_Strategy_Config so we can restore it reliably
  const dbSnap = new DatabaseSync(DB_PATH);
  const originalGlobalConfig = dbSnap
    .prepare('SELECT * FROM FO_Strategy_Config WHERE id = ?')
    .get('global') as any;
  dbSnap.close();

  let adminHeaders: Record<string, string> = {};

  try {
    // 1. Admin authentication
    const adminLogin = await jsonFetch('/api/auth/admin-login', {
      method: 'POST',
      headers: { 'X-Device-Id': `admin_fo_test_${suffix}` },
      body: JSON.stringify({
        email: ADMIN_EMAIL,
        passcode: ADMIN_PASSCODE,
        deviceId: `admin_fo_test_${suffix}`,
        deviceLabel: 'Admin F&O Test Runner',
      }),
    });
    assert.equal(adminLogin.status, 200);
    adminHeaders = {
      Authorization: `Bearer ${adminLogin.body.token}`,
      'X-Device-Id': `admin_fo_test_${suffix}`,
    };

    // Configure deterministic test F&O rules (1:2 R:R, 1 lot, 15% SL, 3:15 PM IST, higher loss cap first)
    const cfgRes = await jsonFetch('/api/admin/fo/config', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({
        isAutoEnabled: true,
        executionMode: 'PAPER_TRADING',
        instruments: { NIFTY: true, BANKNIFTY: true, FO_STOCKS: true },
        riskRewardRatio: 2.0,
        fixedLots: 1,
        stopLossPct: 15,
        targetPct: 30,
        dailyLossLimitInr: 15000,
        maxNormalTrades: 2,
        maxRecoveryTrades: 2,
        squareOffTime: '15:15',
      }),
    });
    assert.equal(cfgRes.status, 200);
    assert.equal(cfgRes.body.config.riskRewardRatio, 2);
    assert.equal(cfgRes.body.config.targetPct, 30);
    assert.equal(cfgRes.body.config.fixedLots, 1);
    assert.equal(cfgRes.body.config.squareOffTime, '15:15');

    // Verify Admin Monitor Overview endpoint works cleanly with real Subscriber_Broker_APIs join
    const overviewInit = await jsonFetch('/api/admin/fo/overview', { headers: adminHeaders });
    assert.equal(overviewInit.status, 200);
    assert.ok(Array.isArray(overviewInit.body.overview.subscribers));
    console.log('  [PASS] Admin F&O global config & monitor overview loaded');

    // Provision 3 test subscribers
    const sub1 = await provisionAndLoginSubscriber({
      adminHeaders,
      mobileTenDigit: sub1Mobile,
      fullName: 'FO Trader Scenario A',
      deviceId: `dev_fo1_${suffix}`,
    });
    const sub2 = await provisionAndLoginSubscriber({
      adminHeaders,
      mobileTenDigit: sub2Mobile,
      fullName: 'FO Trader Recovery',
      deviceId: `dev_fo2_${suffix}`,
    });
    const sub3 = await provisionAndLoginSubscriber({
      adminHeaders,
      mobileTenDigit: sub3Mobile,
      fullName: 'FO Trader LossLimit',
      deviceId: `dev_fo3_${suffix}`,
    });

    // RBAC check: subscriber cannot call /api/admin/fo/overview or /api/admin/fo/config
    const subHitsAdminOverview = await jsonFetch('/api/admin/fo/overview', { headers: sub1.headers });
    assert.equal(subHitsAdminOverview.status, 403);
    const subHitsAdminConfig = await jsonFetch('/api/admin/fo/config', {
      method: 'POST',
      headers: sub1.headers,
      body: JSON.stringify({ fixedLots: 5 }),
    });
    assert.equal(subHitsAdminConfig.status, 403);

    // 2. Subscriber dashboard & signal generation (NIFTY, BANKNIFTY, FO_STOCK) + hidden pipeline check
    const sub1Dash = await jsonFetch('/api/fo/dashboard', { headers: sub1.headers });
    assert.equal(sub1Dash.status, 200);
    assert.equal(sub1Dash.body.dashboard.session.status, 'READY');
    assert.equal(sub1Dash.body.dashboard.session.remainingTrades, 2);
    const signals = sub1Dash.body.dashboard.signals as any[];
    assert.ok(signals.some((s) => s.category === 'NIFTY' && s.optionType === 'CE'));
    assert.ok(signals.some((s) => s.category === 'NIFTY' && s.optionType === 'PE'));
    assert.ok(signals.some((s) => s.category === 'BANKNIFTY'));
    for (const s of signals) {
      assert.equal(s.riskRewardRatio, 2);
      assert.ok(s.stopLossPrice < s.entryPrice && s.targetPrice > s.entryPrice);
      const risk = s.entryPrice - s.stopLossPrice;
      const reward = s.targetPrice - s.entryPrice;
      assert.ok(Math.abs(reward / risk - 2.0) < 0.05, `Expected 1:2 R:R on ${s.optionSymbol}`);
    }

    const sub1Market = await jsonFetch('/api/market-data', { headers: sub1.headers });
    assert.equal(sub1Market.status, 200);
    assert.deepEqual(sub1Market.body.step1Gainers, []);
    assert.deepEqual(sub1Market.body.step2QualifiedGainers, []);
    assert.deepEqual(sub1Market.body.step3QualifiedList, []);
    assert.ok(sub1Market.body.algoEngine.foDashboard, 'Subscriber market-data must include scoped foDashboard');
    console.log('  [PASS] F&O CE/PE signals generated for NIFTY, BANKNIFTY, F&O stocks (1:2 R:R) & pipeline hidden');

    // 3. Risk Protections: Anti-Martingale, Invalid Signal Rejection, Duplicate Prevention
    const invalidSigRes = await jsonFetch('/api/fo/execute-signal', {
      method: 'POST',
      headers: sub1.headers,
      body: JSON.stringify({
        signalId: `sig-invalid-${suffix}`,
        symbol: 'NIFTY',
        optionType: 'CE',
        entryPrice: 200,
        isValidSignal: false,
      }),
    });
    assert.equal(invalidSigRes.status, 400);
    assert.equal(invalidSigRes.body.errorCode, 'INVALID_STRATEGY_SIGNAL');

    const martingaleAttempt = await jsonFetch('/api/fo/execute-signal', {
      method: 'POST',
      headers: sub1.headers,
      body: JSON.stringify({
        signalId: `sig-mart-${suffix}`,
        symbol: 'NIFTY',
        optionType: 'CE',
        entryPrice: 200,
        lots: 2,
        isValidSignal: true,
      }),
    });
    assert.equal(martingaleAttempt.status, 400);
    assert.equal(martingaleAttempt.body.errorCode, 'MARTINGALE_BLOCKED');

    // Scenario A - Trade 1 (Target Hit -> Allow 2nd trade)
    const sub1Trade1 = await jsonFetch('/api/fo/execute-signal', {
      method: 'POST',
      headers: sub1.headers,
      body: JSON.stringify({
        signalId: `sig-a1-${suffix}`,
        symbol: 'NIFTY',
        optionType: 'CE',
        entryPrice: 200,
        lots: 1,
        isValidSignal: true,
      }),
    });
    assert.equal(sub1Trade1.status, 201);
    assert.equal(sub1Trade1.body.trade.metadata.productType, 'INTRADAY');
    assert.equal(sub1Trade1.body.trade.metadata.riskRewardRatio, 2);
    assert.equal(sub1Trade1.body.trade.metadata.stopLossPrice, 170);
    assert.equal(sub1Trade1.body.trade.metadata.targetPrice, 260);
    assert.equal(sub1Trade1.body.session.status, 'ACTIVE');

    // Concurrent duplicate open order on NIFTY blocked
    const dupConcurrent = await jsonFetch('/api/fo/execute-signal', {
      method: 'POST',
      headers: sub1.headers,
      body: JSON.stringify({
        signalId: `sig-a1-dup-${suffix}`,
        symbol: 'NIFTY',
        optionType: 'CE',
        entryPrice: 200,
        lots: 1,
        isValidSignal: true,
      }),
    });
    assert.equal(dupConcurrent.status, 409);
    assert.equal(dupConcurrent.body.errorCode, 'DUPLICATE_ORDER_PREVENTED');

    const closeA1 = await jsonFetch('/api/fo/close-position', {
      method: 'POST',
      headers: sub1.headers,
      body: JSON.stringify({ tradeId: sub1Trade1.body.trade.id, exitPrice: 260, status: 'TARGET_HIT' }),
    });
    assert.equal(closeA1.status, 200);
    assert.equal(closeA1.body.session.status, 'ACTIVE');
    assert.equal(closeA1.body.session.targetHits, 1);
    assert.equal(closeA1.body.session.remainingTrades, 1);

    // Atomic signalId dedup check even after closing Trade 1
    const dupSignalAfterClose = await jsonFetch('/api/fo/execute-signal', {
      method: 'POST',
      headers: sub1.headers,
      body: JSON.stringify({
        signalId: `sig-a1-${suffix}`,
        symbol: 'NIFTY',
        optionType: 'CE',
        entryPrice: 200,
        lots: 1,
        isValidSignal: true,
      }),
    });
    assert.equal(dupSignalAfterClose.status, 409);
    assert.equal(dupSignalAfterClose.body.errorCode, 'DUPLICATE_ORDER_PREVENTED');

    // Scenario A - Trade 2 (2nd Target Hit -> PROFIT LOCKED, trading locked)
    const sub1Trade2 = await jsonFetch('/api/fo/execute-signal', {
      method: 'POST',
      headers: sub1.headers,
      body: JSON.stringify({
        signalId: `sig-a2-${suffix}`,
        symbol: 'BANKNIFTY',
        optionType: 'PE',
        entryPrice: 300,
        lots: 1,
        isValidSignal: true,
      }),
    });
    assert.equal(sub1Trade2.status, 201);

    const closeA2 = await jsonFetch('/api/fo/close-position', {
      method: 'POST',
      headers: sub1.headers,
      body: JSON.stringify({ tradeId: sub1Trade2.body.trade.id, exitPrice: 390, status: 'TARGET_HIT' }),
    });
    assert.equal(closeA2.status, 200);
    assert.equal(closeA2.body.session.status, 'PROFIT LOCKED');
    assert.equal(closeA2.body.session.targetHits, 2);
    assert.equal(closeA2.body.session.tradingLocked, true);
    assert.equal(closeA2.body.session.remainingTrades, 0);

    // 3rd trade rejected cleanly
    const sub1Trade3Blocked = await jsonFetch('/api/fo/execute-signal', {
      method: 'POST',
      headers: sub1.headers,
      body: JSON.stringify({
        signalId: `sig-a3-${suffix}`,
        symbol: 'RELIANCE',
        optionType: 'CE',
        entryPrice: 50,
        lots: 1,
        isValidSignal: true,
      }),
    });
    assert.equal(sub1Trade3Blocked.status, 409);
    assert.equal(sub1Trade3Blocked.body.errorCode, 'DAILY_TRADING_LOCKED');
    console.log('  [PASS] Scenario A (2 Target Hits -> PROFIT LOCKED) + anti-martingale + dedup + signal gate');

    // 4. Scenario B1: First SL Hit -> RECOVERY MODE -> Net-after-charges recovery check
    const sub2Trade1 = await jsonFetch('/api/fo/execute-signal', {
      method: 'POST',
      headers: sub2.headers,
      body: JSON.stringify({
        signalId: `sig-b1-${suffix}`,
        symbol: 'NIFTY',
        optionType: 'CE',
        entryPrice: 200,
        lots: 1,
        isValidSignal: true,
      }),
    });
    assert.equal(sub2Trade1.status, 201);

    const closeB1 = await jsonFetch('/api/fo/close-position', {
      method: 'POST',
      headers: sub2.headers,
      body: JSON.stringify({ tradeId: sub2Trade1.body.trade.id, exitPrice: 170, status: 'SL_HIT' }),
    });
    assert.equal(closeB1.status, 200);
    assert.equal(closeB1.body.session.status, 'RECOVERY MODE');
    assert.equal(closeB1.body.session.recoveryModeActive, true);
    assert.equal(closeB1.body.session.slHits, 1);
    assert.equal(closeB1.body.session.remainingTrades, 2);
    assert.ok(closeB1.body.session.realizedCharges > 0);
    assert.equal(
      closeB1.body.session.recoveryTargetInr,
      Math.abs(closeB1.body.session.realizedNetPnl),
      'Recovery target must include all statutory & brokerage charges'
    );

    // Recovery trade 1 with tiny gross profit smaller than charges -> stays in RECOVERY MODE
    const sub2Rec1 = await jsonFetch('/api/fo/execute-signal', {
      method: 'POST',
      headers: sub2.headers,
      body: JSON.stringify({
        signalId: `sig-b2-${suffix}`,
        symbol: 'BANKNIFTY',
        optionType: 'CE',
        entryPrice: 100,
        lots: 1,
        isValidSignal: true,
      }),
    });
    assert.equal(sub2Rec1.status, 201);
    assert.equal(sub2Rec1.body.trade.metadata.isRecoveryTrade, true);

    const closeB2Small = await jsonFetch('/api/fo/close-position', {
      method: 'POST',
      headers: sub2.headers,
      body: JSON.stringify({ tradeId: sub2Rec1.body.trade.id, exitPrice: 101 }),
    });
    assert.equal(closeB2Small.status, 200);
    assert.equal(closeB2Small.body.session.status, 'RECOVERY MODE');
    assert.equal(closeB2Small.body.session.recoveryTradesUsed, 1);
    assert.equal(closeB2Small.body.session.remainingTrades, 1);

    // Recovery trade 2 recovers full initial net loss + charges -> LOSS RECOVERED & locked
    const sub2Rec2 = await jsonFetch('/api/fo/execute-signal', {
      method: 'POST',
      headers: sub2.headers,
      body: JSON.stringify({
        signalId: `sig-b3-${suffix}`,
        symbol: 'NIFTY',
        optionType: 'PE',
        entryPrice: 200,
        lots: 1,
        isValidSignal: true,
      }),
    });
    assert.equal(sub2Rec2.status, 201);

    // Privacy check while sub2Rec2 is OPEN: sub1 MUST NOT be able to close sub2's trade
    const crossClose = await jsonFetch('/api/fo/close-position', {
      method: 'POST',
      headers: sub1.headers,
      body: JSON.stringify({ tradeId: sub2Rec2.body.trade.id, exitPrice: 260 }),
    });
    assert.equal(crossClose.status, 403);

    const closeB2Win = await jsonFetch('/api/fo/close-position', {
      method: 'POST',
      headers: sub2.headers,
      body: JSON.stringify({ tradeId: sub2Rec2.body.trade.id, exitPrice: 260, status: 'TARGET_HIT' }),
    });
    assert.equal(closeB2Win.status, 200);
    assert.equal(closeB2Win.body.session.status, 'LOSS RECOVERED');
    assert.equal(closeB2Win.body.session.tradingLocked, true);
    assert.equal(closeB2Win.body.session.remainingTrades, 0);
    assert.ok(closeB2Win.body.session.realizedNetPnl > 0);
    console.log('  [PASS] Scenario B1 (SL -> Recovery Mode -> Net-after-charges Loss Recovered & locked) + privacy');

    // 5. Scenario B2: Recovery fails after 2 recovery trades -> DAILY LOSS LIMIT
    const s3t1 = await jsonFetch('/api/fo/execute-signal', {
      method: 'POST',
      headers: sub3.headers,
      body: JSON.stringify({
        signalId: `sig-c1-${suffix}`,
        symbol: 'NIFTY',
        optionType: 'CE',
        entryPrice: 200,
        isValidSignal: true,
      }),
    });
    await jsonFetch('/api/fo/close-position', {
      method: 'POST',
      headers: sub3.headers,
      body: JSON.stringify({ tradeId: s3t1.body.trade.id, exitPrice: 170, status: 'SL_HIT' }),
    });

    const s3r1 = await jsonFetch('/api/fo/execute-signal', {
      method: 'POST',
      headers: sub3.headers,
      body: JSON.stringify({
        signalId: `sig-c2-${suffix}`,
        symbol: 'BANKNIFTY',
        optionType: 'CE',
        entryPrice: 200,
        isValidSignal: true,
      }),
    });
    await jsonFetch('/api/fo/close-position', {
      method: 'POST',
      headers: sub3.headers,
      body: JSON.stringify({ tradeId: s3r1.body.trade.id, exitPrice: 170, status: 'SL_HIT' }),
    });

    const s3r2 = await jsonFetch('/api/fo/execute-signal', {
      method: 'POST',
      headers: sub3.headers,
      body: JSON.stringify({
        signalId: `sig-c3-${suffix}`,
        symbol: 'NIFTY',
        optionType: 'PE',
        entryPrice: 200,
        isValidSignal: true,
      }),
    });
    const closeS3R2 = await jsonFetch('/api/fo/close-position', {
      method: 'POST',
      headers: sub3.headers,
      body: JSON.stringify({ tradeId: s3r2.body.trade.id, exitPrice: 170, status: 'SL_HIT' }),
    });
    assert.equal(closeS3R2.status, 200);
    assert.equal(closeS3R2.body.session.status, 'DAILY LOSS LIMIT');
    assert.equal(closeS3R2.body.session.tradingLocked, true);
    assert.equal(closeS3R2.body.session.remainingTrades, 0);
    console.log('  [PASS] Scenario B2 (2 failed recovery trades -> DAILY LOSS LIMIT & lock)');

    // 6. Broker square-off verification & Admin alert check
    const adminOverviewAfter = await jsonFetch('/api/admin/fo/overview', { headers: adminHeaders });
    assert.equal(adminOverviewAfter.status, 200);
    const sub1Monitor = adminOverviewAfter.body.overview.subscribers.find(
      (s: any) => s.subscriberId === sub1.subscriberId
    );
    const sub2Monitor = adminOverviewAfter.body.overview.subscribers.find(
      (s: any) => s.subscriberId === sub2.subscriberId
    );
    const sub3Monitor = adminOverviewAfter.body.overview.subscribers.find(
      (s: any) => s.subscriberId === sub3.subscriberId
    );
    assert.equal(sub1Monitor?.session.status, 'PROFIT LOCKED');
    assert.equal(sub2Monitor?.session.status, 'LOSS RECOVERED');
    assert.equal(sub3Monitor?.session.status, 'DAILY LOSS LIMIT');

    const sqRes = await jsonFetch('/api/fo/square-off', {
      method: 'POST',
      headers: sub1.headers,
    });
    assert.equal(sqRes.status, 200);
    assert.equal(sqRes.body.verification.verified, true);
    assert.equal(sqRes.body.verification.remainingCount, 0);

    // Direct engine + angelBrokerService verification for residual broker open position alerting
    angelBrokerService.setSimulatedOpenBrokerPosition({
      symbol: 'NIFTY',
      tradingsymbol: 'NIFTY 24500 CE',
      exchange: 'NFO',
      producttype: 'INTRADAY',
      netqty: 75,
      averagePrice: 210,
      ltp: 205,
      pnl: -375,
    });
    const alertVerify = await foTradingEngine.verifySquareOffWithBroker(
      sub3.subscriberId,
      undefined,
      'FO Trader LossLimit'
    );
    assert.equal(alertVerify.verified, false);
    assert.equal(alertVerify.remainingCount, 1);
    assert.ok(alertVerify.alerts.length >= 1);
    assert.equal(alertVerify.session.adminAlertSent, true);
    assert.equal(alertVerify.session.status, 'SQUARE-OFF');

    // Admin sees alert over HTTP & resolves it cleanly
    const adminOverviewWithAlert = await jsonFetch('/api/admin/fo/overview', { headers: adminHeaders });
    assert.equal(adminOverviewWithAlert.status, 200);
    const createdAlert = adminOverviewWithAlert.body.overview.unresolvedAlerts.find(
      (a: any) => a.subscriberId === sub3.subscriberId
    );
    assert.ok(createdAlert, 'Admin F&O monitor overview must expose unresolved broker alert');

    const resolveRes = await jsonFetch('/api/admin/fo/subscriber-action', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ action: 'RESOLVE_ALERT', alertId: createdAlert.id }),
    });
    assert.equal(resolveRes.status, 200);
    assert.equal(
      resolveRes.body.overview.unresolvedAlerts.some((a: any) => a.id === createdAlert.id),
      false
    );
    angelBrokerService.clearSimulatedOpenBrokerPositions();
    console.log('  [PASS] Broker square-off verification & Admin open-position alert workflow');

    // 7. Step 11: Next Trading Day Rule Reset & Step 10: No Overnight/Carry-Forward & Step 1: SELL CE/PE 1:2 R:R + Auto-Execute
    const resetSub1 = await jsonFetch('/api/fo/reset-next-day', {
      method: 'POST',
      headers: sub1.headers,
      body: JSON.stringify({}),
    });
    assert.equal(resetSub1.status, 200);
    assert.equal(resetSub1.body.session.status, 'READY');
    assert.equal(resetSub1.body.session.totalTrades, 0);
    assert.equal(resetSub1.body.session.targetHits, 0);
    assert.equal(resetSub1.body.session.slHits, 0);
    assert.equal(resetSub1.body.session.tradingLocked, false);
    assert.equal(resetSub1.body.session.remainingTrades, 2);

    // Reject overnight / carry-forward productType explicitly
    const overnightAttempt = await jsonFetch('/api/fo/execute-signal', {
      method: 'POST',
      headers: sub1.headers,
      body: JSON.stringify({
        signalId: `sig-overnight-${suffix}`,
        symbol: 'NIFTY',
        optionType: 'CE',
        tradeSide: 'BUY',
        productType: 'CARRYFORWARD',
        entryPrice: 200,
        isValidSignal: true,
      }),
    });
    assert.equal(overnightAttempt.status, 400);
    assert.equal(overnightAttempt.body.errorCode, 'OVERNIGHT_CARRYFORWARD_FORBIDDEN');

    // Verify SELL signal 1:2 R:R execution & Auto-Execute Next Signal
    const autoSellExec = await jsonFetch('/api/fo/auto-execute', {
      method: 'POST',
      headers: sub1.headers,
      body: JSON.stringify({ tradeSide: 'SELL', category: 'NIFTY' }),
    });
    assert.equal(autoSellExec.status, 201);
    assert.equal(autoSellExec.body.trade.tradeType, 'SELL');
    assert.equal(autoSellExec.body.trade.metadata.riskRewardRatio, 2);
    assert.ok(
      autoSellExec.body.trade.metadata.stopLossPrice > autoSellExec.body.trade.entryPrice &&
        autoSellExec.body.trade.metadata.targetPrice < autoSellExec.body.trade.entryPrice,
      'SELL CE/PE signal must enforce 1:2 Risk-Reward (SL above entry, Target below entry)'
    );
    await jsonFetch('/api/fo/square-off', { method: 'POST', headers: sub1.headers });
    console.log('  [PASS] Next-day rule reset, no-overnight enforcement, and SELL CE/PE 1:2 R:R auto-execution');

    console.log('\nALL AUTOMATED NSE F&O TRADING SYSTEM TESTS PASSED!');
  } finally {
    angelBrokerService.clearSimulatedOpenBrokerPositions();
    if (originalGlobalConfig) {
      const dbRestore = new DatabaseSync(DB_PATH);
      dbRestore
        .prepare(
          `UPDATE FO_Strategy_Config
           SET is_auto_enabled = ?, execution_mode = ?, instruments_json = ?, risk_reward_ratio = ?,
               fixed_lots = ?, stop_loss_pct = ?, target_pct = ?, daily_loss_limit_inr = ?,
               max_normal_trades = ?, max_recovery_trades = ?, square_off_time = ?,
               trailing_sl_enabled = ?, updated_by = ?, updated_at = ?
           WHERE id = 'global'`
        )
        .run(
          originalGlobalConfig.is_auto_enabled,
          originalGlobalConfig.execution_mode,
          originalGlobalConfig.instruments_json,
          originalGlobalConfig.risk_reward_ratio,
          originalGlobalConfig.fixed_lots,
          originalGlobalConfig.stop_loss_pct,
          originalGlobalConfig.target_pct,
          originalGlobalConfig.daily_loss_limit_inr,
          originalGlobalConfig.max_normal_trades,
          originalGlobalConfig.max_recovery_trades,
          originalGlobalConfig.square_off_time,
          originalGlobalConfig.trailing_sl_enabled,
          originalGlobalConfig.updated_by,
          originalGlobalConfig.updated_at
        );
      dbRestore.close();
    }
    cleanupSubscribers([sub1Mobile, sub2Mobile, sub3Mobile]);
  }
}

runFOTests()
  .then(() => {
    process.exit(0);
  })
  .catch((err) => {
    console.error('F&O test failure:', err);
    process.exit(1);
  });
