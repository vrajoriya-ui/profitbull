import assert from 'node:assert/strict';
import {
  InMemoryProfitLockPersistenceAdapter,
  ProfitLockMtmEngine,
  SqliteProfitLockPersistenceAdapter,
} from '../profitLockMtmEngine';
import {
  DEFAULT_GLOBAL_TRADING_RULES,
  DEFAULT_SUBSCRIBER_PROFIT_LOCK_CONFIG,
  resolveEffectiveDailyTarget,
} from '../../src/types/profitLockTsl';
import { getDb } from '../db';

async function runTests() {
  let passed = 0;

  // -------------------------------------------------------------------------
  // TEST 1: Effective Daily Target Precedence & Admin Override Enforcement
  // -------------------------------------------------------------------------
  {
    assert.equal(
      resolveEffectiveDailyTarget(
        {
          ...DEFAULT_SUBSCRIBER_PROFIT_LOCK_CONFIG,
          userId: 'sub_a',
          dailyTargetAmount: 3000,
          adminEnforcedTarget: true,
          adminOverrideTargetAmount: 7500,
        },
        { ...DEFAULT_GLOBAL_TRADING_RULES, defaultDailyTargetAmount: 4000 }
      ),
      7500
    );

    assert.equal(
      resolveEffectiveDailyTarget(
        {
          ...DEFAULT_SUBSCRIBER_PROFIT_LOCK_CONFIG,
          userId: 'sub_b',
          dailyTargetAmount: 3500,
          adminEnforcedTarget: false,
          adminOverrideTargetAmount: 7500,
        },
        { ...DEFAULT_GLOBAL_TRADING_RULES, defaultDailyTargetAmount: 4000 }
      ),
      3500
    );

    assert.equal(
      resolveEffectiveDailyTarget(
        { adminEnforcedTarget: false, adminOverrideTargetAmount: null },
        { ...DEFAULT_GLOBAL_TRADING_RULES, defaultDailyTargetAmount: 6200 }
      ),
      6200
    );

    assert.equal(resolveEffectiveDailyTarget(null, null), 5000);

    // Subscriber cannot edit dailyTargetAmount when adminEnforcedTarget === true
    const engine = new ProfitLockMtmEngine(new InMemoryProfitLockPersistenceAdapter());
    engine.updateSubscriberConfig({
      userId: 'sub_override_test',
      patch: { adminEnforcedTarget: true, adminOverrideTargetAmount: 8000 },
      actorRole: 'ADMIN',
      actorEmail: 'admin@profitbull.in',
    });
    assert.throws(
      () =>
        engine.updateSubscriberConfig({
          userId: 'sub_override_test',
          patch: { dailyTargetAmount: 2000 },
          actorRole: 'SUBSCRIBER',
          actorEmail: 'sub@profitbull.in',
        }),
      /Managed by Admin/i
    );
    passed++;
    console.log('PASS [1/7]: Target precedence & Admin Override enforcement');
  }

  // -------------------------------------------------------------------------
  // TEST 2: Initial Lock-In at dailyTargetAmount + Slippage Buffer + Unlimited Upside
  // -------------------------------------------------------------------------
  {
    const engine = new ProfitLockMtmEngine(new InMemoryProfitLockPersistenceAdapter());
    const alerts: string[] = [];
    engine.onAlert((evt) => alerts.push(evt.message));

    engine.updateSubscriberConfig({
      userId: 'sub_step',
      patch: {
        dailyTargetAmount: 5000,
        slippageBuffer: 100,
        trailingMode: 'STEP',
        stepTriggerIncrement: 1000,
        stepFloorIncrement: 500,
      },
      actorRole: 'SUBSCRIBER',
      actorEmail: 'sub@profitbull.in',
    });

    let squareOffCalls = 0;
    const onSquareOffAll = async () => {
      squareOffCalls++;
    };

    // Below target -> standby
    const r0 = await engine.onMtmUpdate({
      userId: 'sub_step',
      currentNetMTM: 4999,
      openPositionsCount: 2,
      tradeDate: '2026-12-16',
      onSquareOffAll,
    });
    assert.equal(r0.action, 'BELOW_TARGET');
    assert.equal(r0.state.isProfitLocked, false);
    assert.equal(r0.state.activeProfitFloor, 0);
    assert.equal(squareOffCalls, 0);

    // Crosses target (₹5,000) -> locks floor at 5000 + 100 = ₹5,100; does NOT square off!
    const r1 = await engine.onMtmUpdate({
      userId: 'sub_step',
      currentNetMTM: 5000,
      openPositionsCount: 2,
      tradeDate: '2026-12-16',
      onSquareOffAll,
    });
    assert.equal(r1.action, 'LOCKED_NOW');
    assert.equal(r1.state.isProfitLocked, true);
    assert.equal(r1.state.peakMTM, 5000);
    assert.equal(r1.state.activeProfitFloor, 5100);
    assert.equal(r1.state.sessionLockedOut, false);
    assert.equal(squareOffCalls, 0);
    assert.ok(alerts.some((m) => m.includes('Daily Target Reached: Profit Locked at ₹5,100')));

    // Unlimited upside: rallies to ₹12,500 without any upper cap square-off
    const r2 = await engine.onMtmUpdate({
      userId: 'sub_step',
      currentNetMTM: 12500,
      openPositionsCount: 2,
      tradeDate: '2026-12-16',
      onSquareOffAll,
    });
    assert.equal(r2.action, 'TRAILING');
    assert.equal(r2.state.peakMTM, 12500);
    // stepsAboveTarget = floor((12500 - 5000)/1000) = 7 -> floor = 5100 + 7*500 = 8600
    assert.equal(r2.state.activeProfitFloor, 8600);
    assert.equal(squareOffCalls, 0);
    passed++;
    console.log('PASS [2/7]: Initial lock-in, slippage buffer, and unlimited upside');
  }

  // -------------------------------------------------------------------------
  // TEST 3: Step-Trail Upward Floor Movement & Non-Decreasing Pullback Discipline
  // -------------------------------------------------------------------------
  {
    const engine = new ProfitLockMtmEngine(new InMemoryProfitLockPersistenceAdapter());
    engine.updateSubscriberConfig({
      userId: 'sub_step_pullback',
      patch: {
        dailyTargetAmount: 5000,
        slippageBuffer: 100,
        trailingMode: 'STEP',
        stepTriggerIncrement: 1000,
        stepFloorIncrement: 500,
      },
      actorRole: 'SUBSCRIBER',
      actorEmail: 'sub@profitbull.in',
    });

    let squareOffCalls = 0;
    const onSquareOffAll = async () => {
      squareOffCalls++;
    };

    await engine.onMtmUpdate({
      userId: 'sub_step_pullback',
      currentNetMTM: 5200,
      openPositionsCount: 1,
      tradeDate: '2026-12-16',
      onSquareOffAll,
    });
    // +1 step (MTM 6000) -> floor 5100 + 500 = 5600
    const s1 = await engine.onMtmUpdate({
      userId: 'sub_step_pullback',
      currentNetMTM: 6000,
      openPositionsCount: 1,
      tradeDate: '2026-12-16',
      onSquareOffAll,
    });
    assert.equal(s1.state.activeProfitFloor, 5600);

    // +2 steps (MTM 7200) -> floor 5100 + 1000 = 6100
    const s2 = await engine.onMtmUpdate({
      userId: 'sub_step_pullback',
      currentNetMTM: 7200,
      openPositionsCount: 1,
      tradeDate: '2026-12-16',
      onSquareOffAll,
    });
    assert.equal(s2.state.activeProfitFloor, 6100);

    // Pullback to ₹6,300 (still above ₹6,100 floor) -> floor MUST NOT decrease!
    const s3 = await engine.onMtmUpdate({
      userId: 'sub_step_pullback',
      currentNetMTM: 6300,
      openPositionsCount: 1,
      tradeDate: '2026-12-16',
      onSquareOffAll,
    });
    assert.equal(s3.action, 'TRAILING');
    assert.equal(s3.state.peakMTM, 7200);
    assert.equal(s3.state.activeProfitFloor, 6100);
    assert.equal(squareOffCalls, 0);
    passed++;
    console.log('PASS [3/7]: Step-Trail upward movement & monotonic non-decreasing floor on pullbacks');
  }

  // -------------------------------------------------------------------------
  // TEST 4: Fixed-Buffer Trail Mode Upward Movement & Pullback Discipline
  // -------------------------------------------------------------------------
  {
    const engine = new ProfitLockMtmEngine(new InMemoryProfitLockPersistenceAdapter());
    engine.updateSubscriberConfig({
      userId: 'sub_fixed',
      patch: {
        dailyTargetAmount: 5000,
        slippageBuffer: 100,
        trailingMode: 'FIXED_BUFFER',
        trailingBuffer: 1000,
      },
      actorRole: 'SUBSCRIBER',
      actorEmail: 'sub@profitbull.in',
    });

    const onSquareOffAll = async () => {};

    // Activation at ₹5,400 -> initial floor = max(5100, 5400 - 1000) = 5100
    const f1 = await engine.onMtmUpdate({
      userId: 'sub_fixed',
      currentNetMTM: 5400,
      openPositionsCount: 1,
      tradeDate: '2026-12-16',
      onSquareOffAll,
    });
    assert.equal(f1.state.activeProfitFloor, 5100);

    // Rally to ₹7,800 -> candidateFloor = max(5100, 7800 - 1000) = 6800
    const f2 = await engine.onMtmUpdate({
      userId: 'sub_fixed',
      currentNetMTM: 7800,
      openPositionsCount: 1,
      tradeDate: '2026-12-16',
      onSquareOffAll,
    });
    assert.equal(f2.state.activeProfitFloor, 6800);

    // Pullback to ₹7,000 -> floor remains strictly 6800
    const f3 = await engine.onMtmUpdate({
      userId: 'sub_fixed',
      currentNetMTM: 7000,
      openPositionsCount: 1,
      tradeDate: '2026-12-16',
      onSquareOffAll,
    });
    assert.equal(f3.state.activeProfitFloor, 6800);
    assert.equal(f3.state.peakMTM, 7800);
    passed++;
    console.log('PASS [4/7]: Fixed-Buffer Trail upward movement & pullback monotonicity');
  }

  // -------------------------------------------------------------------------
  // TEST 5: Floor Breach Triggers Immediate SQUARE_OFF_ALL + Session Lockout
  // -------------------------------------------------------------------------
  {
    const engine = new ProfitLockMtmEngine(new InMemoryProfitLockPersistenceAdapter());
    const alerts: string[] = [];
    engine.onAlert((evt) => alerts.push(evt.message));

    engine.updateSubscriberConfig({
      userId: 'sub_breach',
      patch: {
        dailyTargetAmount: 5000,
        slippageBuffer: 100,
        trailingMode: 'STEP',
        stepTriggerIncrement: 1000,
        stepFloorIncrement: 500,
      },
      actorRole: 'SUBSCRIBER',
      actorEmail: 'sub@profitbull.in',
    });

    let squareOffReason = '';
    let squareOffCount = 0;
    const onSquareOffAll = async (reason: string) => {
      squareOffCount++;
      squareOffReason = reason;
    };

    // Lock at ₹6,200 -> floor = 5600
    await engine.onMtmUpdate({
      userId: 'sub_breach',
      currentNetMTM: 6200,
      openPositionsCount: 1,
      tradeDate: '2026-12-16',
      onSquareOffAll,
    });

    // Breach floor at ₹5,550 <= ₹5,600
    const breached = await engine.onMtmUpdate({
      userId: 'sub_breach',
      currentNetMTM: 5550,
      openPositionsCount: 1,
      tradeDate: '2026-12-16',
      onSquareOffAll,
    });

    assert.equal(breached.action, 'FLOOR_BREACH_EXIT');
    assert.equal(squareOffCount, 1);
    assert.ok(squareOffReason.includes('PROFIT_FLOOR_HIT'));
    assert.equal(breached.state.sessionLockedOut, true);
    assert.equal(engine.isNewEntryBlocked('sub_breach', '2026-12-16'), true);
    assert.ok(alerts.some((m) => m.includes('PROFIT_FLOOR_HIT')));

    // Subsequent ticks after lockout must be ignored (no duplicate square-off)
    const afterLock = await engine.onMtmUpdate({
      userId: 'sub_breach',
      currentNetMTM: 5000,
      openPositionsCount: 1,
      tradeDate: '2026-12-16',
      onSquareOffAll,
    });
    assert.equal(afterLock.action, 'SKIPPED_LOCKED_OUT');
    assert.equal(squareOffCount, 1);
    passed++;
    console.log('PASS [5/7]: Immediate SQUARE_OFF_ALL + session lockout on floor breach');
  }

  // -------------------------------------------------------------------------
  // TEST 6: Atomic isSquaringOff Idempotency Across Concurrent Rapid Ticks
  // -------------------------------------------------------------------------
  {
    const engine = new ProfitLockMtmEngine(new InMemoryProfitLockPersistenceAdapter());
    engine.updateSubscriberConfig({
      userId: 'sub_race',
      patch: {
        dailyTargetAmount: 5000,
        slippageBuffer: 100,
        trailingMode: 'FIXED_BUFFER',
        trailingBuffer: 500,
      },
      actorRole: 'SUBSCRIBER',
      actorEmail: 'sub@profitbull.in',
    });

    let calls = 0;
    let releaseSquareOff!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseSquareOff = resolve;
    });

    const slowSquareOff = async () => {
      calls++;
      await gate;
    };

    // Arm lock at ₹6,000 -> floor = 5500
    await engine.onMtmUpdate({
      userId: 'sub_race',
      currentNetMTM: 6000,
      openPositionsCount: 2,
      tradeDate: '2026-12-16',
      onSquareOffAll: slowSquareOff,
    });

    // Fire 5 simultaneous breaching ticks before slowSquareOff resolves
    const p1 = engine.onMtmUpdate({
      userId: 'sub_race',
      currentNetMTM: 5400,
      openPositionsCount: 2,
      tradeDate: '2026-12-16',
      onSquareOffAll: slowSquareOff,
    });
    const p2 = engine.onMtmUpdate({
      userId: 'sub_race',
      currentNetMTM: 5380,
      openPositionsCount: 2,
      tradeDate: '2026-12-16',
      onSquareOffAll: slowSquareOff,
    });
    const p3 = engine.onMtmUpdate({
      userId: 'sub_race',
      currentNetMTM: 5350,
      openPositionsCount: 2,
      tradeDate: '2026-12-16',
      onSquareOffAll: slowSquareOff,
    });
    const p4 = engine.onMtmUpdate({
      userId: 'sub_race',
      currentNetMTM: 5300,
      openPositionsCount: 2,
      tradeDate: '2026-12-16',
      onSquareOffAll: slowSquareOff,
    });
    const p5 = engine.onMtmUpdate({
      userId: 'sub_race',
      currentNetMTM: 5250,
      openPositionsCount: 2,
      tradeDate: '2026-12-16',
      onSquareOffAll: slowSquareOff,
    });

    releaseSquareOff();
    const results = await Promise.all([p1, p2, p3, p4, p5]);
    assert.equal(calls, 1, 'Expected exactly 1 atomic SQUARE_OFF_ALL across 5 concurrent ticks');
    assert.equal(results.filter((r) => r.action === 'FLOOR_BREACH_EXIT').length, 1);
    assert.equal(results.filter((r) => r.action === 'EXIT_IN_FLIGHT').length, 4);
    passed++;
    console.log('PASS [6/7]: Atomic isSquaringOff idempotency under rapid concurrent ticks');
  }

  // -------------------------------------------------------------------------
  // TEST 7: Crash Recovery Persistence Across Engine Restarts + Clean New-Day Reset
  // -------------------------------------------------------------------------
  {
    getDb();
    const uid = `sub_crash_${Date.now()}`;
    const tradeDate = '2026-12-16';
    const nextDay = '2026-12-17';

    const engineBeforeRestart = new ProfitLockMtmEngine(new SqliteProfitLockPersistenceAdapter());
    engineBeforeRestart.updateSubscriberConfig({
      userId: uid,
      patch: {
        dailyTargetAmount: 5000,
        slippageBuffer: 100,
        trailingMode: 'STEP',
        stepTriggerIncrement: 1000,
        stepFloorIncrement: 500,
      },
      actorRole: 'SUBSCRIBER',
      actorEmail: 'crash@profitbull.in',
    });

    await engineBeforeRestart.onMtmUpdate({
      userId: uid,
      currentNetMTM: 7500,
      openPositionsCount: 1,
      tradeDate,
      onSquareOffAll: async () => {},
    });

    // Simulate process restart with a brand new engine instance backed by SQLite
    const engineAfterRestart = new ProfitLockMtmEngine(new SqliteProfitLockPersistenceAdapter());
    const recovered = engineAfterRestart.getOrInitIntradayState(uid, tradeDate);
    assert.equal(recovered.isProfitLocked, true);
    assert.equal(recovered.peakMTM, 7500);
    // steps = floor((7500 - 5000)/1000) = 2 -> floor = 5100 + 2*500 = 6100
    assert.equal(recovered.activeProfitFloor, 6100);
    assert.equal(recovered.sessionLockedOut, false);

    // Next trading day resets cleanly
    const freshNextDay = engineAfterRestart.getOrInitIntradayState(uid, nextDay);
    assert.equal(freshNextDay.isProfitLocked, false);
    assert.equal(freshNextDay.peakMTM, 0);
    assert.equal(freshNextDay.activeProfitFloor, 0);
    assert.equal(freshNextDay.sessionLockedOut, false);
    passed++;
    console.log('PASS [7/7]: Crash recovery persistence & clean next-day IST reset');
  }

  console.log(`\nALL ${passed}/7 PROFIT-LOCK & DYNAMIC TSL UNIT TESTS PASSED!`);
}

runTests().catch((err) => {
  console.error('Unit test failed:', err);
  process.exit(1);
});
