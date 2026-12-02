import assert from 'node:assert/strict';

const BASE = 'http://localhost:3000';
const ADMIN_EMAIL = process.env.ADMIN_EMAIL || 'vrajoriya@gmail.com';
const ADMIN_PASSCODE = process.env.ADMIN_PASSCODE || 'Vinod@11130107';

async function api(
  path: string,
  options: { method?: string; token?: string; deviceId?: string; body?: any } = {}
): Promise<{ status: number; json: any; text: string }> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (options.token) headers.Authorization = `Bearer ${options.token}`;
  if (options.deviceId) headers['X-Device-Id'] = options.deviceId;
  const res = await fetch(`${BASE}${path}`, {
    method: options.method || 'GET',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  const text = await res.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { status: res.status, json, text };
}

async function main() {
  console.log('Running Daily Performance & High-Volume Top-2 Auto-Execution end-to-end tests...');

  // 1. Admin login
  const adminLogin = await api('/api/auth/admin-login', {
    method: 'POST',
    body: {
      email: ADMIN_EMAIL,
      passcode: ADMIN_PASSCODE,
      deviceId: 'dev_perf_admin_01',
      deviceLabel: 'Perf Test Admin',
    },
  });
  assert.equal(adminLogin.status, 200, 'Admin login must succeed');
  const adminToken = adminLogin.json.token as string;
  assert.ok(adminToken, 'Admin token must be returned');

  // Verify lightweight /api/admin/summary
  const adminSummary = await api('/api/admin/summary', {
    token: adminToken,
    deviceId: 'dev_perf_admin_01',
  });
  assert.equal(adminSummary.status, 200, '/api/admin/summary must return 200');
  assert.equal(adminSummary.json?.apiHealth?.status, 'CONNECTED', 'Market API health must be CONNECTED');
  console.log('  [PASS] Admin login & lightweight /api/admin/summary + API health check');

  // Provision two isolated test subscribers
  const suffix = String(Date.now()).slice(-6);
  const mobileA = `9822${suffix}`;
  const mobileB = `9833${suffix}`;

  const createSubA = await api('/api/admin/approved-emails', {
    method: 'POST',
    token: adminToken,
    deviceId: 'dev_perf_admin_01',
    body: {
      mobileNumber: mobileA,
      fullName: 'HighVol Trader A',
      status: 'APPROVED',
      isActive: true,
      planCode: 'MONTHLY',
    },
  });
  assert.equal(createSubA.status, 201, 'Create subscriber A');
  const approvedIdA = createSubA.json.record.id as string;

  const createSubB = await api('/api/admin/approved-emails', {
    method: 'POST',
    token: adminToken,
    deviceId: 'dev_perf_admin_01',
    body: {
      mobileNumber: mobileB,
      fullName: 'HighVol Trader B',
      status: 'APPROVED',
      isActive: true,
      planCode: 'MONTHLY',
    },
  });
  assert.equal(createSubB.status, 201, 'Create subscriber B');
  const approvedIdB = createSubB.json.record.id as string;

  try {
    // Login Subscriber A & accept disclaimer
    const loginA = await api('/api/auth/mobile-login', {
      method: 'POST',
      body: { mobileNumber: mobileA, deviceId: 'dev_hv_sub_a01', deviceLabel: 'Trader A Phone' },
    });
    assert.equal(loginA.status, 200, 'Subscriber A login must succeed');
    const tokenA = loginA.json.token as string;
    const discA = await api('/api/disclaimer/accept', {
      method: 'POST',
      token: tokenA,
      deviceId: 'dev_hv_sub_a01',
      body: { version: 'v1.0', agreed: true },
    });
    assert.equal(discA.status, 200, 'Subscriber A disclaimer accepted');

    // Login Subscriber B & accept disclaimer
    const loginB = await api('/api/auth/mobile-login', {
      method: 'POST',
      body: { mobileNumber: mobileB, deviceId: 'dev_hv_sub_b01', deviceLabel: 'Trader B Phone' },
    });
    assert.equal(loginB.status, 200, 'Subscriber B login must succeed');
    const tokenB = loginB.json.token as string;
    const discB = await api('/api/disclaimer/accept', {
      method: 'POST',
      token: tokenB,
      deviceId: 'dev_hv_sub_b01',
      body: { version: 'v1.0', agreed: true },
    });
    assert.equal(discB.status, 200, 'Subscriber B disclaimer accepted');

    // 2. Verify F&O Dashboard returns Top-2 High-Volume qualifying signals + API health
    const foDash = await api('/api/fo/dashboard', {
      token: tokenA,
      deviceId: 'dev_hv_sub_a01',
    });
    assert.equal(foDash.status, 200, '/api/fo/dashboard must succeed');
    const top2 = foDash.json.dashboard.top2HighVolumeSignals;
    assert.ok(Array.isArray(top2) && top2.length >= 1 && top2.length <= 2, 'Must identify strictly Top 1-2 high-volume qualifying trades');
    assert.equal(foDash.json.dashboard.maxActiveTrades, 2, 'Max active trades must be 2');
    for (const sig of top2) {
      assert.equal(sig.isTop2HighVolume, true, 'Top-2 signal must be flagged isTop2HighVolume');
      assert.ok(typeof sig.optionVolume === 'number' && sig.optionVolume > 0, 'Signal must have positive option volume');
      assert.ok(typeof sig.openInterest === 'number' && sig.openInterest > 0, 'Signal must have positive open interest');
      assert.ok(typeof sig.bidAskSpreadPct === 'number' && sig.bidAskSpreadPct <= 2.5, 'Signal must have tight bid-ask spread');
      assert.equal(sig.trendConfirmed, true, 'Signal must have trend confirmation');
      assert.equal(sig.abnormalSpikeRejected, false, 'Abnormal price spike must not qualify');
    }
    console.log(`  [PASS] API High-Volume scanner ranked Top ${top2.length} liquid contracts: ${top2.map((s: any) => s.optionSymbol).join(', ')}`);

    // 3. Auto-execute Top 2 High-Volume trades for Subscriber A
    const autoTop2 = await api('/api/fo/auto-execute-top2', {
      method: 'POST',
      token: tokenA,
      deviceId: 'dev_hv_sub_a01',
      body: { tradeSide: 'BUY' },
    });
    assert.equal(autoTop2.status, 201, 'POST /api/fo/auto-execute-top2 must succeed');
    const executed = autoTop2.json.executedTrades;
    assert.equal(executed.length, 2, 'Must auto-execute strictly 2 Top High-Volume trades');
    assert.equal(autoTop2.json.dashboard.openPositions.length, 2, 'Must have 2 active open positions');

    // Attempt 3rd concurrent active trade -> must be blocked by MAX_ACTIVE_TRADES_REACHED (409)
    const thirdSignal = foDash.json.dashboard.signals.find(
      (s: any) => !executed.some((e: any) => e.symbol === s.symbol)
    ) || top2[0];
    const thirdAttempt = await api('/api/fo/execute-signal', {
      method: 'POST',
      token: tokenA,
      deviceId: 'dev_hv_sub_a01',
      body: {
        signalId: `${thirdSignal.signalId}-EXTRA`,
        symbol: thirdSignal.symbol,
        name: thirdSignal.name,
        optionType: thirdSignal.optionType,
        tradeSide: 'BUY',
        strikePrice: thirdSignal.strikePrice,
        optionSymbol: `${thirdSignal.optionSymbol}X`,
        lotSize: thirdSignal.lotSize,
        underlyingSpot: thirdSignal.underlyingSpot,
        entryPrice: thirdSignal.entryPrice,
        isValidSignal: true,
        lots: 1,
      },
    });
    assert.equal(thirdAttempt.status, 409, '3rd concurrent active trade must be blocked with HTTP 409');
    assert.equal(thirdAttempt.json.errorCode, 'MAX_ACTIVE_TRADES_REACHED', 'Error code must be MAX_ACTIVE_TRADES_REACHED');
    console.log('  [PASS] Top-2 auto-execution opened 2 trades & blocked 3rd concurrent trade (MAX_ACTIVE_TRADES_REACHED)');

    // 4. Test API Failure Protection while open positions exist
    const offlineRes = await api('/api/admin/fo/api-health', {
      method: 'POST',
      token: adminToken,
      deviceId: 'dev_perf_admin_01',
      body: { simulateOffline: true, reason: 'Simulated live API outage' },
    });
    assert.equal(offlineRes.status, 200, 'Simulate API offline must succeed');
    assert.equal(offlineRes.json.apiHealth.status, 'DISCONNECTED', 'API health must report DISCONNECTED');
    assert.ok(offlineRes.json.apiHealth.protectiveOrdersActive >= 2, 'Existing open positions must receive broker protective SL orders');

    // Subscriber B attempts trade while API is disconnected -> must be blocked with 503 API_CONNECTION_FAILED
    const blockedOnOutage = await api('/api/fo/auto-execute-top2', {
      method: 'POST',
      token: tokenB,
      deviceId: 'dev_hv_sub_b01',
      body: { tradeSide: 'BUY' },
    });
    assert.equal(blockedOnOutage.status, 503, 'New trades must be blocked with HTTP 503 during API outage');
    assert.equal(blockedOnOutage.json.errorCode, 'API_CONNECTION_FAILED', 'Error code must be API_CONNECTION_FAILED');

    // Restore API online
    const restoreRes = await api('/api/admin/fo/api-health', {
      method: 'POST',
      token: adminToken,
      deviceId: 'dev_perf_admin_01',
      body: { simulateOffline: false },
    });
    assert.equal(restoreRes.status, 200, 'Restore API online must succeed');
    assert.equal(restoreRes.json.apiHealth.status, 'CONNECTED', 'API health restored to CONNECTED');
    console.log('  [PASS] API failure guard blocked new trades (503), protected open positions with SL, and alerted Admin');

    // 5. Close Trade #1 at Target Hit & Trade #2 at Stop Loss -> verify broker exit verification & Daily Performance auto-update
    const pos1 = autoTop2.json.dashboard.openPositions[0];
    const pos2 = autoTop2.json.dashboard.openPositions[1];

    const close1 = await api('/api/fo/close-position', {
      method: 'POST',
      token: tokenA,
      deviceId: 'dev_hv_sub_a01',
      body: { tradeId: pos1.id, status: 'TARGET_HIT', exitPrice: pos1.targetPrice },
    });
    assert.equal(close1.status, 200, 'Close Trade #1 at Target must succeed');

    const close2 = await api('/api/fo/close-position', {
      method: 'POST',
      token: tokenA,
      deviceId: 'dev_hv_sub_a01',
      body: { tradeId: pos2.id, status: 'SL_HIT', exitPrice: pos2.stopLossPrice },
    });
    assert.equal(close2.status, 200, 'Close Trade #2 at SL must succeed');

    // 6. Verify Subscriber A Daily Performance Dashboard (all 9 summary metrics + 14 record columns + broker exit verified)
    const perfA = await api('/api/performance/dashboard?period=DAILY', {
      token: tokenA,
      deviceId: 'dev_hv_sub_a01',
    });
    assert.equal(perfA.status, 200, 'Subscriber A /api/performance/dashboard must succeed');
    const sumA = perfA.json.todaySummary;
    assert.equal(sumA.totalTrades, 2, 'Total trades today must be 2');
    assert.equal(sumA.winningTrades, 1, 'Winning trades must be 1');
    assert.equal(sumA.losingTrades, 1, 'Losing trades must be 1');
    assert.equal(sumA.winRatePct, 50, 'Win rate % must be 50');
    assert.ok(sumA.totalProfit > 0, 'Total profit must be positive');
    assert.ok(sumA.totalLoss > 0, 'Total loss must be positive');
    assert.equal(
      Number((sumA.totalProfit - sumA.totalLoss).toFixed(2)),
      Number(sumA.netPnl.toFixed(2)),
      'Net P&L must equal Total Profit - Total Loss'
    );
    assert.ok(sumA.avgRiskRewardRatio >= 1.5, 'Avg R:R ratio must be tracked');
    assert.ok(sumA.totalTradedVolume > 0, 'Total traded volume must be positive');

    const recA = perfA.json.records;
    assert.equal(recA.length, 2, 'Daily trading record must contain 2 trades');
    for (const r of recA) {
      assert.ok(r.tradeDate && r.tradeTime, 'Date and trade time required');
      assert.ok(['NIFTY', 'BANK NIFTY', 'Stock F&O'].includes(r.instrumentCategory), 'Instrument category required');
      assert.ok(['CE', 'PE'].includes(r.optionType), 'Option type CE/PE required');
      assert.ok(['BUY', 'SELL'].includes(r.direction), 'BUY/SELL direction required');
      assert.ok(r.entryPrice > 0 && r.exitPrice > 0, 'Entry and exit prices required');
      assert.ok(r.quantity > 0 && r.lots >= 1, 'Quantity and lots required');
      assert.ok(r.tradeVolume > 0, 'Trade volume required');
      assert.ok(r.targetPrice !== null && r.stopLossPrice !== null, 'Target and SL prices required');
      assert.ok(['Open', 'Target Hit', 'Stop Loss', 'Closed'].includes(r.displayStatus), 'Display status required');
      assert.ok(typeof r.tradeDuration === 'string' && r.tradeDuration.length > 0, 'Trade duration required');
      assert.equal(r.exitBrokerVerified, true, 'Exit must be verified through broker order status');
    }
    console.log('  [PASS] Daily Performance Summary (all 9 metrics) & Daily Trading Record (all 14 columns + broker exit verified)');

    // 7. Verify strict Subscriber Isolation (Subscriber B must see 0 of Subscriber A's trades)
    const perfB = await api('/api/performance/dashboard?period=MONTHLY', {
      token: tokenB,
      deviceId: 'dev_hv_sub_b01',
    });
    assert.equal(perfB.status, 200, 'Subscriber B /api/performance/dashboard must succeed');
    assert.equal(perfB.json.records.length, 0, 'Subscriber B must not see Subscriber A trades');
    assert.equal(perfB.json.todaySummary.totalTrades, 0, 'Subscriber B todaySummary must be 0');
    console.log('  [PASS] Subscriber Performance privacy isolation verified (0 cross-account leakage)');

    // 8. Verify Weekly/Monthly filter, Subscriber CSV export & Admin Daily Report + CSV export
    const perfWeekly = await api('/api/performance/dashboard?period=WEEKLY', {
      token: tokenA,
      deviceId: 'dev_hv_sub_a01',
    });
    assert.equal(perfWeekly.status, 200, 'Weekly performance query must succeed');
    assert.equal(perfWeekly.json.records.length, 2, 'Weekly window must include today trades');

    const subCsv = await api('/api/performance/export?period=DAILY', {
      token: tokenA,
      deviceId: 'dev_hv_sub_a01',
    });
    assert.equal(subCsv.status, 200, 'Subscriber daily CSV export must succeed');
    assert.ok(subCsv.text.includes('Trade Duration') && subCsv.text.includes('Broker Exit Verified'), 'CSV must contain Daily Trading Record headers');

    const adminReport = await api('/api/admin/performance/daily-report?period=DAILY', {
      token: adminToken,
      deviceId: 'dev_perf_admin_01',
    });
    assert.equal(adminReport.status, 200, 'Admin daily performance report must succeed');
    assert.ok(adminReport.json.records.length >= 2, 'Admin daily report must include subscriber trades');

    const adminCsv = await api('/api/admin/performance/export?period=DAILY', {
      token: adminToken,
      deviceId: 'dev_perf_admin_01',
    });
    assert.equal(adminCsv.status, 200, 'Admin daily CSV export must succeed');
    assert.ok(
      adminCsv.text.includes('Subscriber Name') && adminCsv.text.includes('Mobile Number'),
      'Admin daily report CSV must include subscriber identity'
    );

    // Clean up any simulated API alert from unresolved alerts if present
    const ov = await api('/api/admin/fo/overview', {
      token: adminToken,
      deviceId: 'dev_perf_admin_01',
    });
    for (const al of ov.json?.overview?.unresolvedAlerts || []) {
      if (String(al.id).startsWith('api_health_alert_')) {
        await api('/api/admin/fo/subscriber-action', {
          method: 'POST',
          token: adminToken,
          deviceId: 'dev_perf_admin_01',
          body: { action: 'RESOLVE_ALERT', alertId: al.id },
        });
      }
    }

    console.log('  [PASS] Weekly/Monthly views, Subscriber CSV export & Admin Daily Performance Report/Export verified');
    console.log('ALL DAILY PERFORMANCE & HIGH-VOLUME TOP-2 AUTO-EXECUTION TESTS PASSED!');
  } finally {
    // Cleanup temporary test subscribers
    await api(`/api/admin/approved-emails/${approvedIdA}`, {
      method: 'DELETE',
      token: adminToken,
      deviceId: 'dev_perf_admin_01',
    });
    await api(`/api/admin/approved-emails/${approvedIdB}`, {
      method: 'DELETE',
      token: adminToken,
      deviceId: 'dev_perf_admin_01',
    });
  }
}

main().catch((err) => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});
