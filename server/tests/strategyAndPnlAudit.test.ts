/**
 * Automated Verification Suite for Quantitative Strategy Rules & Dashboard P&L Reconciliation
 * Run with: npx tsx server/tests/strategyAndPnlAudit.test.ts
 */
import assert from 'node:assert/strict';
import { getDb } from '../db';
import { combinedPnlService } from '../combinedPnlService';
import { foTradingEngine } from '../foTradingEngine';
import { tradeHistoryService } from '../tradeHistoryService';
import {
  computeAdx14,
  getIstDateMeta,
  PRECISION_UNIVERSE,
  precisionTradingEngine,
} from '../precisionTradingEngine';
import { calculateFOCharges } from '../../src/utils/optionUtils';
import { profitLockMtmEngine } from '../profitLockMtmEngine';

let passed = 0;
let failed = 0;

async function runTest(name: string, fn: () => Promise<void> | void) {
  try {
    await fn();
    passed += 1;
    console.log(`  PASS  ${name}`);
  } catch (err: any) {
    failed += 1;
    console.error(`  FAIL  ${name}`);
    console.error(`        ${err?.message || err}`);
  }
}

async function main() {
  console.log('\nRunning Strategy & Dashboard P&L Audit Verification Tests...\n');
  const db = getDb();
  const testSubId = 'sub-audit-verify-999';
  const testDate = getIstDateMeta().dateStr;

  // Clean up any leftover test rows before starting
  const cleanup = () => {
    const safeDel = (sql: string) => {
      try {
        db.prepare(sql).run(testSubId);
      } catch {
        // table may not be lazily initialized yet
      }
    };
    safeDel('DELETE FROM Subscriber_Trade_History WHERE subscriber_id = ?');
    safeDel('DELETE FROM Daily_Trading_Sessions WHERE subscriber_id = ?');
    safeDel('DELETE FROM Profit_Lock_User_Configs WHERE user_id = ?');
    safeDel('DELETE FROM Profit_Lock_Intraday_State WHERE user_id = ?');
    safeDel('DELETE FROM Precision_Engine_Trades WHERE subscriber_id = ?');
  };
  cleanup();

  try {
    await runTest('1. CombinedPnlService queries Subscriber_Trade_History with exact columns & excludes archived rows', () => {
      // Trade 1: Closed Winning BUY 1 Lot (75 qty) NIFTY CE: Entry 100, Exit 160 -> Gross +4500
      const c1 = calculateFOCharges({ entryPrice: 100, exitPrice: 160, quantity: 75, side: 'BUY', isClosed: true, exchange: 'NFO', contractType: 'OPTION' });
      const net1 = Number((4500 - c1.total).toFixed(2));

      // Trade 2: Closed Losing BUY 1 Lot (75 qty) NIFTY PE: Entry 120, Exit 100 -> Gross -1500
      const c2 = calculateFOCharges({ entryPrice: 120, exitPrice: 100, quantity: 75, side: 'BUY', isClosed: true, exchange: 'NFO', contractType: 'OPTION' });
      const net2 = Number((-1500 - c2.total).toFixed(2));

      // Trade 3: Open BUY 1 Lot (75 qty) BANKNIFTY CE: Entry 200, Live 220 -> Gross +1500
      const c3 = calculateFOCharges({ entryPrice: 200, exitPrice: 220, quantity: 75, side: 'BUY', isClosed: true, exchange: 'NFO', contractType: 'OPTION' });
      const net3 = Number((1500 - c3.total).toFixed(2));

      // Trade 4: Archived pre-reset trade (MUST BE IGNORED!)
      const insertStmt = db.prepare(`
        INSERT INTO Subscriber_Trade_History (
          id, subscriber_id, subscriber_name, subscriber_email, subscriber_mobile,
          symbol, stock_name, option_symbol, trade_type, quantity,
          entry_price, exit_price, pnl, pnl_percent, trade_date, trade_time,
          trade_status, execution_mode, broker_order_id, instrument_type, option_type,
          is_archived_pre_reset, metadata_json, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      const nowIso = new Date().toISOString();

      insertStmt.run(
        'audit-t1', testSubId, 'Audit User', 'audit@test.local', '9999999999',
        'NIFTY', 'NIFTY 50', 'NIFTY 24000 CE', 'BUY', 75,
        100, 160, net1, 60, testDate, '09:35:00 → 10:15:00',
        'TARGET_HIT', 'BROKER_LIVE', 'AO-TEST-1001', 'ATM_OPTION', 'CE',
        0, JSON.stringify({ grossPnl: 4500, chargesTotal: c1.total, netPnl: net1, lotSize: 75, numberOfLots: 1 }), nowIso, nowIso
      );
      insertStmt.run(
        'audit-t2', testSubId, 'Audit User', 'audit@test.local', '9999999999',
        'NIFTY', 'NIFTY 50', 'NIFTY 24000 PE', 'BUY', 75,
        120, 100, net2, -16.67, testDate, '10:30:00 → 10:50:00',
        'SL_HIT', 'BROKER_LIVE', 'AO-TEST-1002', 'ATM_OPTION', 'PE',
        0, JSON.stringify({ grossPnl: -1500, chargesTotal: c2.total, netPnl: net2, lotSize: 75, numberOfLots: 1 }), nowIso, nowIso
      );
      insertStmt.run(
        'audit-t3', testSubId, 'Audit User', 'audit@test.local', '9999999999',
        'BANKNIFTY', 'BANK NIFTY', 'BANKNIFTY 52000 CE', 'BUY', 75,
        200, null, net3, 10, testDate, '11:05:00',
        'OPEN', 'BROKER_LIVE', 'AO-TEST-1003', 'ATM_OPTION', 'CE',
        0, JSON.stringify({
          currentOptionPremium: 220,
          livePremiumOverride: 220,
          grossPnl: 1500,
          chargesTotal: c3.total,
          netPnl: net3,
          lotSize: 75,
          numberOfLots: 1,
        }), nowIso, nowIso
      );
      insertStmt.run(
        'audit-t4-archived', testSubId, 'Audit User', 'audit@test.local', '9999999999',
        'NIFTY', 'NIFTY 50', 'NIFTY 23900 CE', 'BUY', 75,
        100, 300, 14900, 200, testDate, '09:16:00 → 09:20:00',
        'TARGET_HIT', 'BROKER_LIVE', 'AO-TEST-1004', 'ATM_OPTION', 'CE',
        1, JSON.stringify({ grossPnl: 15000, chargesTotal: 100, netPnl: 14900 }), nowIso, nowIso
      );

      // Set subscriber-specific daily target to ₹7500
      profitLockMtmEngine.updateSubscriberConfig({
        userId: testSubId,
        patch: { dailyTargetAmount: 7500 },
        actorRole: 'SUBSCRIBER',
        actorEmail: 'audit@test.local',
        tradeDate: testDate,
      });

      const combined = combinedPnlService.getCombinedSummary({
        scope: 'SUBSCRIBER',
        subscriberId: testSubId,
        tradingDate: testDate,
      });

      const foEng = combined.engines.find((e) => e.engineId === 'fo_daily');
      assert.ok(foEng, 'fo_daily engine row must exist');
      assert.notEqual(foEng.statusNote, 'Unavailable', 'fo_daily must not fail SQL');
      assert.equal(foEng.openPositionsCount, 1);
      assert.equal(foEng.closedTradesCount, 2);
      const expectedRealized = Number((net1 + net2).toFixed(2));
      const expectedUnrealized = net3;
      const expectedNet = Number((expectedRealized + expectedUnrealized).toFixed(2));
      assert.equal(foEng.realizedPnl, expectedRealized);
      assert.equal(foEng.unrealizedPnl, expectedUnrealized);
      assert.equal(foEng.netPnl, expectedNet);
      assert.equal(combined.totalRealizedPnl, expectedRealized);
      assert.equal(combined.totalUnrealizedPnl, expectedUnrealized);
      assert.equal(combined.totalCombinedPnl, expectedNet);
      assert.equal(combined.dailyProfitTargetInr, 7500);
    });

    await runTest('2. foTradingEngine.recalculateSessionState reconciles identically with tradeHistoryService.getSubscriberAlgoProjection & Performance Summary', () => {
      const foSession = foTradingEngine.recalculateSessionState(testSubId, testDate);
      const proj = tradeHistoryService.getSubscriberAlgoProjection(testSubId, undefined, undefined);

      assert.equal(proj.totalRealizedPnl, foSession.realizedNetPnl, 'Realized net P&L must match to exact paisa');
      assert.equal(proj.totalUnrealizedPnl, foSession.unrealizedNetPnl, 'Unrealized net P&L (after charges) must match to exact paisa');

      const perf = tradeHistoryService.getPerformanceDashboardData({
        session: {
          authenticated: true,
          role: 'SUBSCRIBER',
          email: 'audit@test.local',
          fullName: 'Audit User',
          subscriberId: testSubId,
        } as any,
        period: 'DAILY',
        date: testDate,
        includeArchived: false,
      });

      const s = perf.periodSummary;
      assert.equal(s.totalTrades, 3);
      assert.equal(s.closedTrades, 2);
      assert.equal(s.openTrades, 1);
      assert.equal(s.winningTrades, 1);
      assert.equal(s.losingTrades, 1);
      assert.equal(s.winRatePct, 50.0);
      assert.equal(
        Number((s.totalProfit - s.totalLoss).toFixed(2)),
        s.realizedPnl,
        'totalProfit - totalLoss must strictly equal realizedPnl'
      );
      assert.equal(
        Number(((s.realizedPnl ?? 0) + (s.unrealizedPnl ?? 0)).toFixed(2)),
        s.netPnl,
        'realizedPnl + unrealizedPnl must strictly equal netPnl'
      );
      assert.equal(s.realizedPnl, foSession.realizedNetPnl);
      assert.equal(s.unrealizedPnl, foSession.unrealizedNetPnl);
      assert.equal(s.netPnl, foSession.liveNetPnl);
    });

    await runTest('3. Wilder ADX(14) computes exact trending value on monotonic uptrend (no off-by-one)', () => {
      // 35 candles stepping up monotonically by +10 each bar:
      // upMove = 10, TR = max(9, 1008 - 997 = 11, 2) = 11 -> +DI = (10/11)*100 = 90.91, -DI = 0, DX = 100 -> ADX = 100
      const baseTs = Date.UTC(2026, 0, 1, 3, 45, 0);
      const uptrend = Array.from({ length: 35 }, (_, i) => ({
        timestamp: baseTs + i * 5 * 60 * 1000,
        open: 1000 + i * 10,
        high: 1008 + i * 10,
        low: 999 + i * 10,
        close: 1007 + i * 10,
        volume: 10000,
      }));
      const res = computeAdx14(uptrend, 14);
      assert.equal(res.adx, 100);
      assert.equal(res.plusDi, 90.91);
      assert.equal(res.minusDi, 0);
    });

    await runTest('4. Precision Engine excludes actively forming (unclosed) 5m candle to prevent repainting', () => {
      const now = new Date('2026-06-10T05:02:00.000Z'); // 10:32 IST (2 min into the 10:30-10:35 bar)
      const currentBarOpenMs = Date.parse('2026-06-10T05:00:00.000Z');
      // 75 closed 5m candles (= 25 closed 15m candles) plus 1 actively forming candle at 05:00Z with bogus close 99999
      const candles5m = Array.from({ length: 76 }, (_, idx) => {
        const ts = currentBarOpenMs - (75 - idx) * 5 * 60 * 1000;
        const isForming = idx === 75;
        return {
          timestamp: ts,
          open: isForming ? 24500 : 24000 + idx * 5,
          high: isForming ? 99999 : 24010 + idx * 5,
          low: isForming ? 24500 : 23995 + idx * 5,
          close: isForming ? 99999 : 24008 + idx * 5,
          volume: isForming ? 1 : 50000,
        };
      });

      const evalRes = precisionTradingEngine.evaluateSymbolSetup({
        item: PRECISION_UNIVERSE[0],
        spotPrice: 24380,
        spotChangePercent: 0.8,
        candles5m,
        candles15m: [],
        optionChain: null,
        dataSource: 'TEST',
        now,
      });

      // Must evaluate the last CLOSED bar (idx 74 -> close = 24008 + 74*5 = 24378), NOT the forming bar (99999)
      assert.equal(evalRes.indicators.close5m, 24378);
      assert.equal(evalRes.indicators.candleCount5m, 75);
    });

    await runTest('5. Precision Engine target-protection trailing does NOT exit prematurely on exact target activation tick, and exits on subsequent pullback below floor', async () => {
      const tradeId = 'audit-prec-t1';
      const nowIso = new Date().toISOString();
      db.prepare(`
        INSERT INTO Precision_Engine_Trades (
          id, subscriber_id, subscriber_email, trade_date, trading_mode,
          symbol, exchange, tradingsymbol, symboltoken, option_type, strike_price,
          moneyness, expiry_date, lot_size, initial_lots, initial_quantity,
          remaining_lots, remaining_quantity, booked_partial_lots, booked_partial_quantity,
          entry_price, current_premium, highest_premium, atr14_at_entry,
          initial_stop_loss, initial_risk_per_unit, active_stop_loss,
          stage1_trigger_price, stage2_trigger_price, exit_stage,
          signal_score, unrealized_pnl, total_pnl, pnl_percent,
          status, entry_time, is_simulation, target_price, trailing_sl_enabled
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        tradeId, testSubId, 'audit@test.local', testDate, 'PAPER',
        'NIFTY', 'NFO', 'NIFTY24000CE', '12345', 'CE', 24000,
        'ATM', '2099-01-20', 75, 1, 75,
        1, 75, 0, 0,
        100, 100, 100, 10,
        85, 15, 85,
        115, 122.5, 'INITIAL_ATR_SL',
        90, 0, 0, 0,
        'OPEN', nowIso, 1, 130, 1
      );

      const trades = precisionTradingEngine.getTradesForSubscriber(testSubId, testDate, 'OPEN', true);
      const t0 = trades.find((t) => t.id === tradeId)!;
      assert.ok(t0, 'test precision trade must load');

      // Tick 1: Price hits exact targetPrice = 130 -> must ARM trailing floor at 130 and STAY OPEN!
      const tick1 = await precisionTradingEngine.processPositionTick({
        trade: t0,
        currentPremium: 130,
      });
      assert.equal(tick1.trade.status, 'OPEN', 'Must NOT exit prematurely on exact target-hit activation tick');
      assert.equal(tick1.trade.activeStopLoss, 130, 'Hard SL floor must lock at targetPrice = 130');

      // Tick 2: Price rallies to 160 -> trailing floor rises monotonically above 130
      const tick2 = await precisionTradingEngine.processPositionTick({
        trade: tick1.trade,
        currentPremium: 160,
      });
      assert.equal(tick2.trade.status, 'OPEN');
      assert.ok(tick2.trade.activeStopLoss > 130, `Trailing SL should rise above 130, got ${tick2.trade.activeStopLoss}`);

      // Tick 3: Price pulls back to activeStopLoss -> MUST exit cleanly and lock profit!
      const pullBackPrice = tick2.trade.activeStopLoss;
      const tick3 = await precisionTradingEngine.processPositionTick({
        trade: tick2.trade,
        currentPremium: pullBackPrice,
      });
      assert.notEqual(tick3.trade.status, 'OPEN', 'Must exit when price touches raised trailing SL on subsequent tick');
      assert.ok(tick3.trade.totalPnl > 0, `Expected locked positive PnL, got ${tick3.trade.totalPnl}`);
    });
  } finally {
    cleanup();
  }

  console.log(`\nSummary: ${passed} passed, ${failed} failed.\n`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
