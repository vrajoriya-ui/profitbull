import crypto from 'crypto';
import { getDb } from './db';
import { liveMarketFetcher } from './liveMarketFetcher';
import { marketEngine } from './marketEngine';
import { foTradingEngine } from './foTradingEngine';
import { sensexOptionsEngine } from './sensexOptionsEngine';
import { highVolumeOptionsEngine } from './highVolumeOptionsEngine';
import { directionalMomentumEngine } from './directionalMomentumEngine';
import { precisionTradingEngine } from './precisionTradingEngine';
import { angelBrokerService } from './angelBrokerService';
import type {
  AutonomousDaemonExecutionMode,
  AutonomousDaemonStateLabel,
  AutonomousExecutionLogEntry,
  AutonomousSafetyGateItem,
  AutonomousTradingDaemonStatus,
} from '../src/types/scanner';

const DEFAULT_SCAN_INTERVAL_SEC = 10;
const MAX_LOG_ROWS = 200;
const STALE_HEARTBEAT_RECOVERY_MS = 120_000;

interface DaemonStateRow {
  id: number;
  enabled: number;
  paused: number;
  emergency_stop_active: number;
  emergency_stopped_at: string | null;
  emergency_stopped_by: string | null;
  emergency_stop_reason: string | null;
  execution_mode: string;
  paper_verified_at: string | null;
  paper_verified_cycles: number;
  scan_interval_sec: number;
  last_heartbeat_at: string | null;
  last_scan_at: string | null;
  last_reconciliation_at: string | null;
  last_recovery_at: string | null;
  total_cycles: number;
  total_orders_placed: number;
  total_errors: number;
  consecutive_errors: number;
  last_cycle_summary: string | null;
  last_error: string | null;
  updated_by: string;
  updated_at: string;
}

function getIstMeta(now = new Date()): {
  dateStr: string;
  timeStr: string;
  iso: string;
  minutesOfDay: number;
  dayOfWeek: number;
  isEquityMarketHours: boolean;
  isCommodityMarketHours: boolean;
  isAnyMarketHours: boolean;
} {
  const ist = new Date(now.getTime() + 330 * 60 * 1000);
  const yyyy = ist.getUTCFullYear();
  const mm = String(ist.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(ist.getUTCDate()).padStart(2, '0');
  const hh = String(ist.getUTCHours()).padStart(2, '0');
  const min = String(ist.getUTCMinutes()).padStart(2, '0');
  const sec = String(ist.getUTCSeconds()).padStart(2, '0');
  const minutesOfDay = ist.getUTCHours() * 60 + ist.getUTCMinutes();
  const dayOfWeek = ist.getUTCDay();
  const isWeekday = dayOfWeek >= 1 && dayOfWeek <= 5;
  // NSE/BSE 09:15 - 15:30 IST; MCX 09:00 - 23:30 IST
  const isEquityMarketHours = isWeekday && minutesOfDay >= 9 * 60 + 15 && minutesOfDay <= 15 * 60 + 30;
  const isCommodityMarketHours = isWeekday && minutesOfDay >= 9 * 60 && minutesOfDay <= 23 * 60 + 30;

  return {
    dateStr: `${yyyy}-${mm}-${dd}`,
    timeStr: `${hh}:${min}:${sec} IST`,
    iso: now.toISOString(),
    minutesOfDay,
    dayOfWeek,
    isEquityMarketHours,
    isCommodityMarketHours,
    isAnyMarketHours: isEquityMarketHours || isCommodityMarketHours,
  };
}

class AutonomousTradingDaemon {
  private schemaReady = false;
  private started = false;
  private startedAtIso = new Date().toISOString();
  private startedAtMs = Date.now();
  private timer: NodeJS.Timeout | null = null;
  private isRunningCycle = false;
  private lastCycleRunMs = 0;

  private ensureSchema(): void {
    if (this.schemaReady) return;
    const db = getDb();
    db.exec(`
      CREATE TABLE IF NOT EXISTS Autonomous_Trading_Daemon_State (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        enabled INTEGER NOT NULL DEFAULT 1,
        paused INTEGER NOT NULL DEFAULT 0,
        emergency_stop_active INTEGER NOT NULL DEFAULT 0,
        emergency_stopped_at TEXT,
        emergency_stopped_by TEXT,
        emergency_stop_reason TEXT,
        execution_mode TEXT NOT NULL DEFAULT 'PAPER_TRADING',
        paper_verified_at TEXT,
        paper_verified_cycles INTEGER NOT NULL DEFAULT 0,
        scan_interval_sec INTEGER NOT NULL DEFAULT 10,
        last_heartbeat_at TEXT,
        last_scan_at TEXT,
        last_reconciliation_at TEXT,
        last_recovery_at TEXT,
        total_cycles INTEGER NOT NULL DEFAULT 0,
        total_orders_placed INTEGER NOT NULL DEFAULT 0,
        total_errors INTEGER NOT NULL DEFAULT 0,
        consecutive_errors INTEGER NOT NULL DEFAULT 0,
        last_cycle_summary TEXT,
        last_error TEXT,
        updated_by TEXT NOT NULL DEFAULT 'system',
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS Autonomous_Trading_Execution_Log (
        id TEXT PRIMARY KEY,
        timestamp TEXT NOT NULL,
        trigger_source TEXT NOT NULL,
        event_type TEXT NOT NULL,
        mode TEXT NOT NULL,
        message TEXT NOT NULL,
        details TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_auto_daemon_log_ts
        ON Autonomous_Trading_Execution_Log (timestamp DESC);
    `);

    const existing = db
      .prepare('SELECT id FROM Autonomous_Trading_Daemon_State WHERE id = 1')
      .get() as { id: number } | undefined;

    if (!existing) {
      const nowIso = new Date().toISOString();
      // Preserve existing F&O emergency stop flag if already active; default execution mode safely to PAPER_TRADING
      let initialEmergency = 0;
      try {
        const foCfg = foTradingEngine.getStrategyConfig();
        initialEmergency = foCfg.emergencyStopActive ? 1 : 0;
      } catch {
        initialEmergency = 0;
      }

      db.prepare(
        `INSERT INTO Autonomous_Trading_Daemon_State (
          id, enabled, paused, emergency_stop_active, execution_mode,
          paper_verified_cycles, scan_interval_sec, total_cycles,
          total_orders_placed, total_errors, consecutive_errors,
          updated_by, updated_at
        ) VALUES (1, 1, 0, ?, 'PAPER_TRADING', 0, ?, 0, 0, 0, 0, 'system', ?)`
      ).run(initialEmergency, DEFAULT_SCAN_INTERVAL_SEC, nowIso);
    }

    this.schemaReady = true;
  }

  private getStateRow(): DaemonStateRow {
    this.ensureSchema();
    const db = getDb();
    const row = db
      .prepare('SELECT * FROM Autonomous_Trading_Daemon_State WHERE id = 1')
      .get() as unknown as DaemonStateRow;
    return row;
  }

  private appendLog(
    triggerSource: AutonomousExecutionLogEntry['triggerSource'],
    eventType: AutonomousExecutionLogEntry['eventType'],
    mode: AutonomousDaemonExecutionMode,
    message: string,
    details?: string | null
  ): void {
    this.ensureSchema();
    const db = getDb();
    const id = `AD-${crypto.randomUUID().slice(0, 10).toUpperCase()}`;
    db.prepare(
      `INSERT INTO Autonomous_Trading_Execution_Log (
        id, timestamp, trigger_source, event_type, mode, message, details
      ) VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      new Date().toISOString(),
      triggerSource,
      eventType,
      mode,
      String(message).slice(0, 500),
      details ? String(details).slice(0, 1200) : null
    );

    // Keep table bounded to latest MAX_LOG_ROWS rows
    db.prepare(
      `DELETE FROM Autonomous_Trading_Execution_Log
       WHERE id NOT IN (
         SELECT id FROM Autonomous_Trading_Execution_Log
         ORDER BY timestamp DESC
         LIMIT ?
       )`
    ).run(MAX_LOG_ROWS);
  }

  private getActiveDashboardSessionsCount(): number {
    try {
      const db = getDb();
      const row = db
        .prepare(
          `SELECT COUNT(*) AS cnt FROM Users
           WHERE active_session_id IS NOT NULL AND TRIM(active_session_id) != ''`
        )
        .get() as { cnt?: number } | undefined;
      return Number(row?.cnt || 0);
    } catch {
      return 0;
    }
  }

  private countOpenPositions(): { fo: number; sensex: number; highVolume: number } {
    const db = getDb();
    let fo = 0;
    let sensex = 0;
    let highVolume = 0;
    try {
      const r = db
        .prepare(
          `SELECT COUNT(*) AS cnt FROM Subscriber_Trade_History
           WHERE trade_status IN ('OPEN', 'PENDING_BROKER')
             AND is_archived_pre_reset = 0`
        )
        .get() as { cnt?: number } | undefined;
      fo = Number(r?.cnt || 0);
    } catch {
      fo = 0;
    }
    try {
      const r = db
        .prepare(`SELECT COUNT(*) AS cnt FROM Sensex_Options_Trades WHERE status = 'OPEN'`)
        .get() as { cnt?: number } | undefined;
      sensex = Number(r?.cnt || 0);
    } catch {
      sensex = 0;
    }
    try {
      const r = db
        .prepare(`SELECT COUNT(*) AS cnt FROM High_Volume_Options_Trades WHERE status = 'OPEN'`)
        .get() as { cnt?: number } | undefined;
      highVolume = Number(r?.cnt || 0);
    } catch {
      highVolume = 0;
    }
    return { fo, sensex, highVolume };
  }

  private hasSecretManagerOrServerCredentials(): boolean {
    const envHasCreds = Boolean(
      process.env.ANGEL_API_KEY &&
        process.env.ANGEL_CLIENT_CODE &&
        (process.env.ANGEL_PIN || process.env.ANGEL_PASSWORD) &&
        process.env.ANGEL_TOTP_SECRET
    );
    if (envHasCreds) return true;
    try {
      const brokerStatus = angelBrokerService.getStatus();
      return Boolean(
        (brokerStatus.apiKeyMasked && brokerStatus.apiKeyMasked !== 'Not Configured') ||
          brokerStatus.clientCode
      );
    } catch {
      return false;
    }
  }

  private evaluateSafetyGates(row: DaemonStateRow): {
    gates: AutonomousSafetyGateItem[];
    safetyBlockedReason: string | null;
  } {
    const mode: AutonomousDaemonExecutionMode =
      row.execution_mode === 'LIVE' ? 'LIVE' : 'PAPER_TRADING';

    const staticIpVerified = angelBrokerService.isStaticIpVerified();
    const connectivity = angelBrokerService.getConnectivityStatus();
    const brokerAuthenticated = angelBrokerService.hasVerifiedLiveSession();
    const credsPresent = this.hasSecretManagerOrServerCredentials();
    const foCfg = foTradingEngine.getStrategyConfig();
    const paperVerified = Boolean(row.paper_verified_at && Number(row.paper_verified_cycles || 0) >= 1);

    const gates: AutonomousSafetyGateItem[] = [
      {
        key: 'emergency_stop',
        label: 'Emergency Stop Clear',
        passed: !row.emergency_stop_active && !foCfg.emergencyStopActive,
        blockingLive: true,
        detail:
          row.emergency_stop_active || foCfg.emergencyStopActive
            ? `Emergency STOP ALL TRADING active${row.emergency_stop_reason ? `: ${row.emergency_stop_reason}` : ''}`
            : 'No emergency halt active; execution permitted.',
      },
      {
        key: 'static_ip',
        label: 'Google Cloud Static Outbound IP',
        passed: staticIpVerified,
        blockingLive: true,
        detail: staticIpVerified
          ? `Verified static IPv4: ${connectivity.actualOutgoingIp || connectivity.reservedStaticIp || connectivity.registeredStaticIp || 'Verified'}`
          : connectivity.ipMismatchErrorDetails ||
            'Static outbound IP not verified. Live orders stay blocked fail-closed.',
      },
      {
        key: 'broker_auth',
        label: 'Angel One SmartAPI Auth',
        passed: brokerAuthenticated,
        blockingLive: true,
        detail: brokerAuthenticated
          ? 'Backend SmartAPI session is authenticated and independent of dashboard logins.'
          : 'No live SmartAPI backend session authenticated yet.',
      },
      {
        key: 'secret_manager',
        label: 'Backend Credential Vault',
        passed: credsPresent,
        blockingLive: true,
        detail: credsPresent
          ? 'Angel One API credentials stored in backend environment/vault (never exposed to clients).'
          : 'Configure Angel One credentials in Google Secret Manager or Admin Broker Setup.',
      },
      {
        key: 'paper_verification',
        label: 'Paper Trading Verification',
        passed: paperVerified,
        blockingLive: true,
        detail: paperVerified
          ? `Verified via ${row.paper_verified_cycles} autonomous paper cycle(s) (last: ${row.paper_verified_at}).`
          : 'Run at least 1 autonomous PAPER TRADING cycle before enabling LIVE Auto Trading.',
      },
      {
        key: 'risk_limits',
        label: 'Daily Profit Target & Risk Guard',
        passed: true,
        blockingLive: false,
        detail: `Daily target ₹${Number(foCfg.dailyProfitTargetInr || 2000).toLocaleString('en-IN')}, max loss ₹${Number(foCfg.dailyLossLimitInr || 5000).toLocaleString('en-IN')}, strike trailing SL active.`,
      },
    ];

    let safetyBlockedReason: string | null = null;
    if (row.emergency_stop_active || foCfg.emergencyStopActive) {
      safetyBlockedReason = 'Emergency STOP ALL TRADING is active.';
    } else if (mode === 'LIVE') {
      const failedLiveGate = gates.find((g) => g.blockingLive && !g.passed);
      if (failedLiveGate) {
        safetyBlockedReason = `${failedLiveGate.label}: ${failedLiveGate.detail}`;
      }
    }

    return { gates, safetyBlockedReason };
  }

  public isNewOrderPlacementAllowed(): { allowed: boolean; reason?: string } {
    const row = this.getStateRow();
    if (row.emergency_stop_active) {
      return {
        allowed: false,
        reason: 'Emergency STOP ALL TRADING is active.',
      };
    }
    if (!row.enabled) {
      return {
        allowed: false,
        reason: '24/7 Autonomous Auto Trading is disabled by Admin.',
      };
    }
    if (row.paused) {
      return {
        allowed: false,
        reason: '24/7 Autonomous Auto Trading is paused by Admin.',
      };
    }
    const { safetyBlockedReason } = this.evaluateSafetyGates(row);
    if (safetyBlockedReason) {
      return { allowed: false, reason: safetyBlockedReason };
    }
    return { allowed: true };
  }

  /**
   * Starts the independent 24/7 backend execution loop.
   * Does NOT depend on any Admin or Subscriber login session, browser tab, or mobile app.
   */
  public start(): void {
    this.ensureSchema();
    if (this.started) return;
    this.started = true;
    this.startedAtMs = Date.now();
    this.startedAtIso = new Date().toISOString();

    const row = this.getStateRow();
    const mode: AutonomousDaemonExecutionMode =
      row.execution_mode === 'LIVE' ? 'LIVE' : 'PAPER_TRADING';

    this.appendLog(
      'STARTUP_RECOVERY',
      'RECOVERY',
      mode,
      '24/7 login-independent backend Auto Trading daemon started.',
      `Active dashboard logins: ${this.getActiveDashboardSessionsCount()}. Engine operates autonomously without user sessions.`
    );

    // Run non-blocking startup recovery & position reconciliation immediately
    void this.performStartupRecovery('STARTUP_RECOVERY').catch((err) => {
      console.warn('[AutonomousDaemon] Startup recovery warning:', err?.message || err);
    });

    const intervalMs = Math.max(5, Number(row.scan_interval_sec || DEFAULT_SCAN_INTERVAL_SEC)) * 1000;
    this.timer = setInterval(() => {
      void this.runCycle('INTERNAL_TIMER').catch((err) => {
        console.warn('[AutonomousDaemon] Interval cycle error:', err?.message || err);
      });
    }, intervalMs);

    if (typeof this.timer.unref === 'function') {
      this.timer.unref();
    }
  }

  public stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.started = false;
  }

  /**
   * Automatic recovery after service restart, deployment, or temporary interruption:
   * 1. Verifies Google Cloud Static Outbound IP.
   * 2. Restores Angel One SmartAPI connectivity if credentials exist.
   * 3. Reconciles pending broker orders & runs intraday/overnight position sweep.
   */
  public async performStartupRecovery(
    triggerSource: AutonomousExecutionLogEntry['triggerSource'] = 'STARTUP_RECOVERY',
    actorLabel = 'system'
  ): Promise<{
    staticIpVerified: boolean;
    brokerRecovered: boolean;
    reconciledOrders: number;
    openPositions: { fo: number; sensex: number; highVolume: number };
  }> {
    this.ensureSchema();
    const db = getDb();
    const row = this.getStateRow();
    const mode: AutonomousDaemonExecutionMode =
      row.execution_mode === 'LIVE' ? 'LIVE' : 'PAPER_TRADING';
    const nowIso = new Date().toISOString();

    let staticIpVerified = false;
    let brokerRecovered = false;
    let reconciledOrders = 0;

    try {
      const ipRes = await angelBrokerService.verifyStaticOutboundIp(true);
      staticIpVerified = ipRes?.staticIpVerificationStatus === 'VERIFIED' || angelBrokerService.isStaticIpVerified();
    } catch {
      staticIpVerified = angelBrokerService.isStaticIpVerified();
    }

    try {
      const recoverRes = await angelBrokerService.recoverSmartApiConnectivity('startup-recovery');
      brokerRecovered =
        recoverRes?.apiConnectionStatus === 'CONNECTED' || angelBrokerService.hasVerifiedLiveSession();
    } catch {
      brokerRecovered = angelBrokerService.hasVerifiedLiveSession();
    }

    // Reconcile pending F&O orders and sweep stale/overnight positions
    try {
      reconciledOrders = await foTradingEngine.reconcilePendingBrokerOrders();
    } catch {
      reconciledOrders = 0;
    }

    try {
      await foTradingEngine.runIntradayAndOvernightSweep();
    } catch {
      // Non-fatal; retried on next cycle
    }

    // Refresh subscriber SmartAPI sessions stored in DB (independent of subscriber web logins)
    try {
      const connectedSubs = db
        .prepare(
          `SELECT DISTINCT email FROM Subscriber_Broker_APIs WHERE connection_status = 'CONNECTED'`
        )
        .all() as Array<{ email?: string }>;
      for (const s of connectedSubs) {
        if (s.email) {
          await angelBrokerService.ensureSubscriberSessionLive(s.email).catch(() => {});
        }
      }
    } catch {
      // Non-fatal
    }

    const openPositions = this.countOpenPositions();

    db.prepare(
      `UPDATE Autonomous_Trading_Daemon_State
       SET last_recovery_at = ?, last_reconciliation_at = ?, last_heartbeat_at = ?, updated_at = ?
       WHERE id = 1`
    ).run(nowIso, nowIso, nowIso, nowIso);

    this.appendLog(
      triggerSource,
      'RECONCILIATION',
      mode,
      `Recovery & reconciliation complete by ${actorLabel}.`,
      `StaticIP=${staticIpVerified ? 'VERIFIED' : 'UNVERIFIED'}, SmartAPI=${brokerRecovered ? 'AUTHENTICATED' : 'STANDBY'}, ReconciledOrders=${reconciledOrders}, OpenPositions(FO=${openPositions.fo}, SENSEX=${openPositions.sensex}, HighVol=${openPositions.highVolume})`
    );

    return { staticIpVerified, brokerRecovered, reconciledOrders, openPositions };
  }

  /**
   * Executes one full autonomous backend scan + trade management cycle.
   * Triggered every 10s by internal backend timer AND every 1m by Google Cloud Scheduler.
   */
  public async runCycle(
    triggerSource: AutonomousExecutionLogEntry['triggerSource'],
    options?: { forcePaperTest?: boolean; actorEmail?: string }
  ): Promise<{
    executed: boolean;
    skippedReason?: string;
    summary: string;
    activeDashboardSessionsCount: number;
    openPositions: { fo: number; sensex: number; highVolume: number };
  }> {
    this.ensureSchema();
    const db = getDb();
    const nowIso = new Date().toISOString();
    const row = this.getStateRow();
    const mode: AutonomousDaemonExecutionMode =
      row.execution_mode === 'LIVE' ? 'LIVE' : 'PAPER_TRADING';
    const activeSessions = this.getActiveDashboardSessionsCount();

    // Always record heartbeat so Cloud Run / Scheduler / Admin know backend is alive
    db.prepare(
      `UPDATE Autonomous_Trading_Daemon_State SET last_heartbeat_at = ? WHERE id = 1`
    ).run(nowIso);

    if (this.isRunningCycle) {
      return {
        executed: false,
        skippedReason: 'Previous autonomous scan cycle is still running.',
        summary: row.last_cycle_summary || 'Cycle in progress',
        activeDashboardSessionsCount: activeSessions,
        openPositions: this.countOpenPositions(),
      };
    }

    // Automatic stale-heartbeat recovery when invoked by Cloud Scheduler after cold start / hiccup
    if (
      triggerSource === 'CLOUD_SCHEDULER' &&
      this.lastCycleRunMs > 0 &&
      Date.now() - this.lastCycleRunMs > STALE_HEARTBEAT_RECOVERY_MS
    ) {
      await this.performStartupRecovery('CLOUD_SCHEDULER', 'cloud-scheduler-recovery').catch(() => {});
    }

    // Hard stop if Emergency Stop, Disabled, or Paused (unless running explicit Admin Paper Test)
    if (row.emergency_stop_active) {
      return {
        executed: false,
        skippedReason: 'Emergency STOP ALL TRADING is active.',
        summary: 'Halted by Emergency STOP ALL TRADING.',
        activeDashboardSessionsCount: activeSessions,
        openPositions: this.countOpenPositions(),
      };
    }

    if (!row.enabled && !options?.forcePaperTest) {
      return {
        executed: false,
        skippedReason: 'Autonomous Auto Trading daemon is disabled.',
        summary: 'Daemon disabled by Admin.',
        activeDashboardSessionsCount: activeSessions,
        openPositions: this.countOpenPositions(),
      };
    }

    if (row.paused && !options?.forcePaperTest) {
      return {
        executed: false,
        skippedReason: 'Autonomous Auto Trading daemon is paused.',
        summary: 'Daemon paused by Admin.',
        activeDashboardSessionsCount: activeSessions,
        openPositions: this.countOpenPositions(),
      };
    }

    const ist = getIstMeta();
    const { safetyBlockedReason } = this.evaluateSafetyGates(row);

    // If LIVE mode safety gates fail, still manage/reconcile open positions, but log block & never place new live orders
    if (mode === 'LIVE' && safetyBlockedReason && !options?.forcePaperTest) {
      if (triggerSource === 'CLOUD_SCHEDULER' || triggerSource === 'ADMIN_MANUAL') {
        this.appendLog(triggerSource, 'SAFETY_BLOCK', mode, 'New live order placement blocked by safety gate.', safetyBlockedReason);
      }
      await foTradingEngine.runIntradayAndOvernightSweep().catch(() => {});
      return {
        executed: false,
        skippedReason: safetyBlockedReason,
        summary: `Safety halt: ${safetyBlockedReason}`,
        activeDashboardSessionsCount: activeSessions,
        openPositions: this.countOpenPositions(),
      };
    }

    // Outside market hours: still run reconciliation/square-off sweep on Cloud Scheduler ticks, skip heavy scan unless forcePaperTest
    if (!ist.isAnyMarketHours && !options?.forcePaperTest) {
      if (triggerSource === 'CLOUD_SCHEDULER') {
        await foTradingEngine.runIntradayAndOvernightSweep().catch(() => {});
      }
      const summary = `Standby outside IST market hours (${ist.timeStr}). Active logins: ${activeSessions}.`;
      db.prepare(
        `UPDATE Autonomous_Trading_Daemon_State
         SET last_cycle_summary = ?, updated_at = ?
         WHERE id = 1`
      ).run(summary, nowIso);
      return {
        executed: false,
        skippedReason: 'Outside IST market hours (09:00–23:30 IST Mon–Fri).',
        summary,
        activeDashboardSessionsCount: activeSessions,
        openPositions: this.countOpenPositions(),
      };
    }

    this.isRunningCycle = true;
    const cycleStartMs = Date.now();

    try {
      // 1. Warm live feed & run F&O + NIFTY + BANK NIFTY + F&O Stocks + MCX scanner & trade management
      await liveMarketFetcher.ensureWarmOrWait(1500).catch(() => {});
      const scannerState = marketEngine.refreshMarketData(true);
      await foTradingEngine.runIntradayAndOvernightSweep().catch(() => {});

      // 2. Refresh BSE SENSEX Options scanner, trailing SL, square-off & auto-execution
      if (ist.isEquityMarketHours || options?.forcePaperTest) {
        await sensexOptionsEngine.refreshMarketData(false).catch(() => {});
      }

      // 3. Refresh High Volume Options (NSE Option Chain) + strike trailing SL + auto-execution
      let hvOrdersPlaced = 0;
      if (ist.isEquityMarketHours || options?.forcePaperTest) {
        await highVolumeOptionsEngine.refreshAll({ forceRefresh: false }).catch(() => {});
        const hvExec = await highVolumeOptionsEngine.runAutonomousExecutionIfEligible().catch(() => ({
          placed: 0,
          symbols: [] as string[],
        }));
        hvOrdersPlaced = hvExec.placed;

        // 3b. Refresh Strict Directional Momentum Strategy (1m/5m VWAP + EMA 9/21 + HH/HL + RSI)
        await directionalMomentumEngine.refreshAll(false).catch(() => {});
        const dmExec = await directionalMomentumEngine.runAutonomousExecutionIfEligible().catch(() => ({
          placed: 0,
          symbols: [] as string[],
        }));
        hvOrdersPlaced += dmExec.placed;

        // 3c. Refresh & Monitor Precision Multi-Timeframe Strategy (15m/5m ADX/RSI/Supertrend + 3-Stage Exit + Circuit Breakers)
        await precisionTradingEngine.refreshAndMonitor(false).catch(() => {});
        const precExec = await precisionTradingEngine.runAutonomousExecutionIfEligible().catch(() => ({
          placed: 0,
          symbols: [] as string[],
        }));
        hvOrdersPlaced += precExec.placed;
      }

      // 4. Periodic broker order reconciliation
      let reconciledCount = 0;
      if (triggerSource === 'CLOUD_SCHEDULER' || triggerSource === 'ADMIN_MANUAL') {
        reconciledCount = await foTradingEngine.reconcilePendingBrokerOrders().catch(() => 0);
      }

      const openPositions = this.countOpenPositions();
      const durationMs = Date.now() - cycleStartMs;
      const foSignalsCount =
        (Array.isArray(scannerState?.step1Gainers) ? scannerState.step1Gainers.length : 0) +
        (Array.isArray(scannerState?.step1Losers) ? scannerState.step1Losers.length : 0);
      const summary = `Scan OK (${durationMs}ms) · Mode: ${mode} · Active Logins: ${activeSessions} · Scanned: ${foSignalsCount} instruments · Open Positions: F&O ${openPositions.fo}, SENSEX ${openPositions.sensex}, HighVol ${openPositions.highVolume}`;

      const isPaperCycle = mode === 'PAPER_TRADING' || Boolean(options?.forcePaperTest);

      db.prepare(
        `UPDATE Autonomous_Trading_Daemon_State
         SET last_scan_at = ?,
             last_heartbeat_at = ?,
             last_reconciliation_at = CASE WHEN ? > 0 THEN ? ELSE last_reconciliation_at END,
             total_cycles = total_cycles + 1,
             total_orders_placed = total_orders_placed + ?,
             consecutive_errors = 0,
             last_error = NULL,
             last_cycle_summary = ?,
             paper_verified_cycles = CASE WHEN ? = 1 THEN paper_verified_cycles + 1 ELSE paper_verified_cycles END,
             paper_verified_at = CASE WHEN ? = 1 THEN ? ELSE paper_verified_at END,
             updated_at = ?
         WHERE id = 1`
      ).run(
        nowIso,
        nowIso,
        reconciledCount,
        nowIso,
        hvOrdersPlaced,
        summary,
        isPaperCycle ? 1 : 0,
        isPaperCycle ? 1 : 0,
        nowIso,
        nowIso
      );

      this.lastCycleRunMs = Date.now();

      // Log Cloud Scheduler, Admin manual, Paper test, or order dispatch events (avoid flooding DB every 10s)
      if (
        triggerSource !== 'INTERNAL_TIMER' ||
        options?.forcePaperTest ||
        hvOrdersPlaced > 0 ||
        (row.total_cycles + 1) % 30 === 0
      ) {
        this.appendLog(
          triggerSource,
          hvOrdersPlaced > 0 ? 'ORDER_DISPATCH' : 'SCAN_CYCLE',
          mode,
          options?.forcePaperTest
            ? `Autonomous PAPER TRADING verification cycle passed (${options.actorEmail || 'system'}).`
            : summary,
          `Trigger=${triggerSource}, Duration=${durationMs}ms, ActiveDashboardLogins=${activeSessions}, Reconciled=${reconciledCount}`
        );
      }

      return {
        executed: true,
        summary,
        activeDashboardSessionsCount: activeSessions,
        openPositions,
      };
    } catch (err: any) {
      const errMsg = String(err?.message || err || 'Unknown autonomous cycle error');
      db.prepare(
        `UPDATE Autonomous_Trading_Daemon_State
         SET total_errors = total_errors + 1,
             consecutive_errors = consecutive_errors + 1,
             last_error = ?,
             updated_at = ?
         WHERE id = 1`
      ).run(errMsg.slice(0, 500), nowIso);

      this.appendLog(triggerSource, 'ERROR', mode, 'Autonomous scan cycle error (engine remains resilient).', errMsg);

      return {
        executed: false,
        skippedReason: errMsg,
        summary: `Cycle error: ${errMsg}`,
        activeDashboardSessionsCount: activeSessions,
        openPositions: this.countOpenPositions(),
      };
    } finally {
      this.isRunningCycle = false;
    }
  }

  // ============================================================================
  // REMOTE ADMIN CONTROLS (Enable / Disable / Pause / Resume / Mode / Emergency)
  // ============================================================================

  public enable(adminEmail: string): AutonomousTradingDaemonStatus {
    this.ensureSchema();
    const db = getDb();
    const row = this.getStateRow();
    const nowIso = new Date().toISOString();
    const mode: AutonomousDaemonExecutionMode =
      row.execution_mode === 'LIVE' ? 'LIVE' : 'PAPER_TRADING';

    if (row.emergency_stop_active) {
      throw new Error('Emergency STOP ALL TRADING is active. Clear Emergency Stop before enabling.');
    }

    db.prepare(
      `UPDATE Autonomous_Trading_Daemon_State
       SET enabled = 1, paused = 0, updated_by = ?, updated_at = ?
       WHERE id = 1`
    ).run(adminEmail, nowIso);

    this.appendLog(
      'ADMIN_MANUAL',
      'ADMIN_CONTROL',
      mode,
      `24/7 Autonomous Auto Trading ENABLED by ${adminEmail}.`,
      'Backend engine will continue scanning and managing trades even when all users log out.'
    );
    return this.getStatus();
  }

  public disable(adminEmail: string): AutonomousTradingDaemonStatus {
    this.ensureSchema();
    const db = getDb();
    const row = this.getStateRow();
    const nowIso = new Date().toISOString();
    const mode: AutonomousDaemonExecutionMode =
      row.execution_mode === 'LIVE' ? 'LIVE' : 'PAPER_TRADING';

    db.prepare(
      `UPDATE Autonomous_Trading_Daemon_State
       SET enabled = 0, paused = 0, updated_by = ?, updated_at = ?
       WHERE id = 1`
    ).run(adminEmail, nowIso);

    this.appendLog(
      'ADMIN_MANUAL',
      'ADMIN_CONTROL',
      mode,
      `24/7 Autonomous Auto Trading DISABLED by ${adminEmail}.`,
      null
    );
    return this.getStatus();
  }

  public pause(adminEmail: string): AutonomousTradingDaemonStatus {
    this.ensureSchema();
    const db = getDb();
    const row = this.getStateRow();
    const nowIso = new Date().toISOString();
    const mode: AutonomousDaemonExecutionMode =
      row.execution_mode === 'LIVE' ? 'LIVE' : 'PAPER_TRADING';

    db.prepare(
      `UPDATE Autonomous_Trading_Daemon_State
       SET paused = 1, updated_by = ?, updated_at = ?
       WHERE id = 1`
    ).run(adminEmail, nowIso);

    this.appendLog(
      'ADMIN_MANUAL',
      'ADMIN_CONTROL',
      mode,
      `24/7 Autonomous Auto Trading PAUSED by ${adminEmail}.`,
      'New autonomous order entries paused; open positions remain monitored.'
    );
    return this.getStatus();
  }

  public resume(adminEmail: string): AutonomousTradingDaemonStatus {
    this.ensureSchema();
    const db = getDb();
    const row = this.getStateRow();
    const nowIso = new Date().toISOString();
    const mode: AutonomousDaemonExecutionMode =
      row.execution_mode === 'LIVE' ? 'LIVE' : 'PAPER_TRADING';

    if (row.emergency_stop_active) {
      throw new Error('Emergency STOP ALL TRADING is active. Clear Emergency Stop before resuming.');
    }

    db.prepare(
      `UPDATE Autonomous_Trading_Daemon_State
       SET enabled = 1, paused = 0, updated_by = ?, updated_at = ?
       WHERE id = 1`
    ).run(adminEmail, nowIso);

    this.appendLog(
      'ADMIN_MANUAL',
      'ADMIN_CONTROL',
      mode,
      `24/7 Autonomous Auto Trading RESUMED by ${adminEmail}.`,
      null
    );
    return this.getStatus();
  }

  public applyGlobalExecutionMode(
    targetMode: AutonomousDaemonExecutionMode,
    adminEmail: string
  ): AutonomousTradingDaemonStatus {
    this.ensureSchema();
    const db = getDb();
    const nowIso = new Date().toISOString();
    db.prepare(
      `UPDATE Autonomous_Trading_Daemon_State
       SET execution_mode = ?, updated_by = ?, updated_at = ?
       WHERE id = 1`
    ).run(targetMode, adminEmail, nowIso);
    return this.getStatus();
  }

  public setExecutionMode(
    targetMode: AutonomousDaemonExecutionMode,
    adminEmail: string
  ): AutonomousTradingDaemonStatus {
    this.ensureSchema();
    const db = getDb();
    const row = this.getStateRow();
    const nowIso = new Date().toISOString();

    if (targetMode === 'LIVE') {
      const paperVerified = Boolean(row.paper_verified_at && Number(row.paper_verified_cycles || 0) >= 1);
      if (!paperVerified) {
        throw new Error(
          'PAPER TRADING verification required first. Run a Paper Trading Verification Cycle before switching to LIVE Auto Trading.'
        );
      }
      if (!angelBrokerService.isStaticIpVerified()) {
        throw new Error(
          'STATIC IP VERIFICATION FAILED: Cannot enable LIVE Auto Trading until fixed Google Cloud Static Outbound IP is verified.'
        );
      }
      if (!angelBrokerService.hasVerifiedLiveSession()) {
        throw new Error(
          'Angel One SmartAPI backend session is not authenticated. Authenticate SmartAPI first before enabling LIVE Auto Trading.'
        );
      }
    }

    db.prepare(
      `UPDATE Autonomous_Trading_Daemon_State
       SET execution_mode = ?, updated_by = ?, updated_at = ?
       WHERE id = 1`
    ).run(targetMode, adminEmail, nowIso);

    // Sync High Volume Options execution mode safely (without deleting existing rules)
    try {
      highVolumeOptionsEngine.updateConfig({ executionMode: targetMode }, adminEmail);
    } catch {
      // Non-fatal
    }

    this.appendLog(
      'ADMIN_MANUAL',
      'ADMIN_CONTROL',
      targetMode,
      `Autonomous execution mode switched to ${targetMode} by ${adminEmail}.`,
      targetMode === 'LIVE'
        ? 'Static IP, SmartAPI Auth, and Paper Verification confirmed.'
        : 'Running in safe PAPER TRADING mode.'
    );
    return this.getStatus();
  }

  /**
   * EMERGENCY STOP ALL TRADING:
   * Immediately halts the 24/7 daemon, F&O engine, SENSEX Options engine, and High Volume Options engine.
   * Optionally squares off all open positions across all three engines.
   */
  public async emergencyStopAll(
    adminEmail: string,
    reason = 'Admin triggered Emergency STOP ALL TRADING',
    squareOffOpenPositions = true
  ): Promise<{
    status: AutonomousTradingDaemonStatus;
    closedPositions: { fo: number; sensex: number; highVolume: number };
    cancelledPendingOrders: number;
  }> {
    this.ensureSchema();
    const db = getDb();
    const row = this.getStateRow();
    const nowIso = new Date().toISOString();
    const mode: AutonomousDaemonExecutionMode =
      row.execution_mode === 'LIVE' ? 'LIVE' : 'PAPER_TRADING';

    // 1. Lock daemon immediately in SQLite so no new cycle or engine can place orders
    db.prepare(
      `UPDATE Autonomous_Trading_Daemon_State
       SET enabled = 0,
           paused = 1,
           emergency_stop_active = 1,
           emergency_stopped_at = ?,
           emergency_stopped_by = ?,
           emergency_stop_reason = ?,
           updated_by = ?,
           updated_at = ?
       WHERE id = 1`
    ).run(nowIso, adminEmail, reason.slice(0, 300), adminEmail, nowIso);

    let foClosed = 0;
    let foCancelled = 0;
    let sensexClosed = 0;
    let hvClosed = 0;

    // 2. Halt F&O engine (+ square off & cancel pending orders if requested)
    if (squareOffOpenPositions) {
      const foRes = await foTradingEngine.triggerEmergencyStopAll(adminEmail).catch(() => ({
        closedPositionsCount: 0,
        cancelledPendingCount: 0,
      }));
      foClosed = foRes.closedPositionsCount;
      foCancelled = foRes.cancelledPendingCount;
    } else {
      foTradingEngine.updateStrategyConfig(
        { isAutoEnabled: false, scannerEnabled: false, emergencyStopActive: true },
        adminEmail
      );
    }

    // 3. Halt SENSEX Options auto-trading (+ square off open SENSEX positions if requested)
    try {
      sensexOptionsEngine.updateConfig({ autoTradingEnabled: false }, adminEmail);
      if (squareOffOpenPositions) {
        const sRes = await sensexOptionsEngine.squareOffOpenPositions(
          {
            subscriberId: 'ADMIN',
            email: adminEmail,
            fullName: 'Administrator',
            role: 'ADMIN',
          },
          'ALL_SUBSCRIBERS',
          `Emergency STOP ALL TRADING by ${adminEmail}: ${reason}`
        );
        sensexClosed = sRes.closedCount;
      }
    } catch {
      // Non-fatal
    }

    // 4. Halt High Volume Options auto-trading (+ square off open HV positions if requested)
    try {
      highVolumeOptionsEngine.updateConfig({ autoExecuteEnabled: false }, adminEmail);
      if (squareOffOpenPositions) {
        const hvRes = await highVolumeOptionsEngine.squareOffAllOpenPositions(
          adminEmail,
          `Emergency STOP ALL TRADING by ${adminEmail}: ${reason}`
        );
        hvClosed = hvRes.closedCount;
      }
    } catch {
      // Non-fatal
    }

    // 5. Halt Strict Directional Momentum auto-trading (+ square off open positions if requested)
    try {
      directionalMomentumEngine.updateConfig({ autoExecuteEnabled: false }, adminEmail);
      if (squareOffOpenPositions) {
        await directionalMomentumEngine.squareOffAllOpenPositions(
          adminEmail,
          `Emergency STOP ALL TRADING by ${adminEmail}: ${reason}`
        );
      }
    } catch {
      // Non-fatal
    }

    // 6. Halt Precision Auto-Trading Engine (+ square off open positions if requested)
    try {
      precisionTradingEngine.updateConfig({ auto_trading_enabled: false }, adminEmail);
      if (squareOffOpenPositions) {
        await precisionTradingEngine.squareOffAllOpenPositions(
          `Emergency STOP ALL TRADING by ${adminEmail}: ${reason}`
        );
      }
    } catch {
      // Non-fatal
    }

    this.appendLog(
      'ADMIN_MANUAL',
      'EMERGENCY_STOP',
      mode,
      `EMERGENCY STOP ALL TRADING activated by ${adminEmail}.`,
      `Reason="${reason}", SquareOff=${squareOffOpenPositions}, Closed(FO=${foClosed}, SENSEX=${sensexClosed}, HighVol=${hvClosed}), CancelledPending=${foCancelled}`
    );

    return {
      status: this.getStatus(),
      closedPositions: { fo: foClosed, sensex: sensexClosed, highVolume: hvClosed },
      cancelledPendingOrders: foCancelled,
    };
  }

  public clearEmergencyStop(adminEmail: string): AutonomousTradingDaemonStatus {
    this.ensureSchema();
    const db = getDb();
    const row = this.getStateRow();
    const nowIso = new Date().toISOString();
    const mode: AutonomousDaemonExecutionMode =
      row.execution_mode === 'LIVE' ? 'LIVE' : 'PAPER_TRADING';

    db.prepare(
      `UPDATE Autonomous_Trading_Daemon_State
       SET emergency_stop_active = 0,
           emergency_stopped_at = NULL,
           emergency_stopped_by = NULL,
           emergency_stop_reason = NULL,
           enabled = 1,
           paused = 1,
           updated_by = ?,
           updated_at = ?
       WHERE id = 1`
    ).run(adminEmail, nowIso);

    try {
      foTradingEngine.clearEmergencyStop(adminEmail);
    } catch {
      // Non-fatal
    }

    this.appendLog(
      'ADMIN_MANUAL',
      'ADMIN_CONTROL',
      mode,
      `Emergency STOP cleared by ${adminEmail}. Daemon remains PAUSED until explicitly resumed.`,
      null
    );

    return this.getStatus();
  }

  public getStatus(): AutonomousTradingDaemonStatus {
    const row = this.getStateRow();
    const db = getDb();
    const ist = getIstMeta();
    const mode: AutonomousDaemonExecutionMode =
      row.execution_mode === 'LIVE' ? 'LIVE' : 'PAPER_TRADING';
    const { gates, safetyBlockedReason } = this.evaluateSafetyGates(row);

    let state: AutonomousDaemonStateLabel = 'RUNNING';
    if (row.emergency_stop_active) {
      state = 'EMERGENCY_STOPPED';
    } else if (!row.enabled) {
      state = 'DISABLED';
    } else if (row.paused) {
      state = 'PAUSED';
    } else if (mode === 'LIVE' && safetyBlockedReason) {
      state = 'SAFETY_HALTED';
    }

    const foCfg = foTradingEngine.getStrategyConfig();
    const sensexCfg = sensexOptionsEngine.getConfig();
    const hvCfg = highVolumeOptionsEngine.getConfig();
    const openCounts = this.countOpenPositions();
    const activeSessions = this.getActiveDashboardSessionsCount();

    const logRows = db
      .prepare(
        `SELECT * FROM Autonomous_Trading_Execution_Log
         ORDER BY timestamp DESC
         LIMIT 30`
      )
      .all() as any[];

    const recentLogs: AutonomousExecutionLogEntry[] = logRows.map((r) => ({
      id: String(r.id),
      timestamp: String(r.timestamp),
      triggerSource: r.trigger_source as AutonomousExecutionLogEntry['triggerSource'],
      eventType: r.event_type as AutonomousExecutionLogEntry['eventType'],
      mode: r.mode === 'LIVE' ? 'LIVE' : 'PAPER_TRADING',
      message: String(r.message),
      details: r.details ? String(r.details) : null,
    }));

    const connectivity = angelBrokerService.getConnectivityStatus();

    return {
      state,
      enabled: Boolean(row.enabled),
      paused: Boolean(row.paused),
      emergencyStopActive: Boolean(row.emergency_stop_active),
      emergencyStoppedAt: row.emergency_stopped_at,
      emergencyStoppedBy: row.emergency_stopped_by,
      emergencyStopReason: row.emergency_stop_reason,
      executionMode: mode,
      paperVerified: Boolean(row.paper_verified_at && Number(row.paper_verified_cycles || 0) >= 1),
      paperVerifiedAt: row.paper_verified_at,
      paperVerifiedCycles: Number(row.paper_verified_cycles || 0),
      loginIndependent: true,
      activeDashboardSessionsCount: activeSessions,
      isMarketHours: ist.isAnyMarketHours,
      istTime: ist.timeStr,
      scanIntervalSec: Number(row.scan_interval_sec || DEFAULT_SCAN_INTERVAL_SEC),
      uptimeSeconds: Math.max(0, Math.floor((Date.now() - this.startedAtMs) / 1000)),
      startedAt: this.startedAtIso,
      lastHeartbeatAt: row.last_heartbeat_at,
      lastScanAt: row.last_scan_at,
      lastReconciliationAt: row.last_reconciliation_at,
      lastRecoveryAt: row.last_recovery_at,
      totalCycles: Number(row.total_cycles || 0),
      totalOrdersPlaced: Number(row.total_orders_placed || 0),
      totalErrors: Number(row.total_errors || 0),
      consecutiveErrors: Number(row.consecutive_errors || 0),
      lastCycleSummary: row.last_cycle_summary,
      lastError: row.last_error,
      safetyBlockedReason,
      safetyGates: gates,
      engines: {
        foAutoEnabled: Boolean(foCfg.isAutoEnabled),
        foExecutionMode: String(foCfg.executionMode || 'PAPER_TRADING'),
        foOpenPositions: openCounts.fo,
        foDailyProfitTargetInr: Number(foCfg.dailyProfitTargetInr || 2000),
        sensexAutoEnabled: Boolean(sensexCfg.autoTradingEnabled),
        sensexExecutionMode: String(sensexCfg.executionMode || 'PAPER_TRADING'),
        sensexOpenPositions: openCounts.sensex,
        highVolumeAutoEnabled: Boolean(hvCfg.autoExecuteEnabled),
        highVolumeExecutionMode: String(hvCfg.executionMode || 'PAPER_TRADING'),
        highVolumeOpenPositions: openCounts.highVolume,
      },
      cloudReadiness: {
        schedulerEndpointConfigured: Boolean(process.env.AUTONOMOUS_SCHEDULER_SECRET),
        staticIpConfigured: Boolean(connectivity.reservedStaticIp || connectivity.registeredStaticIp),
        staticIpVerified: angelBrokerService.isStaticIpVerified(),
        secretManagerCredentialsPresent: this.hasSecretManagerOrServerCredentials(),
        recommendedMinInstances: 1,
        cpuThrottlingDisabledRequired: true,
      },
      recentLogs,
      updatedBy: String(row.updated_by || 'system'),
      updatedAt: String(row.updated_at || new Date().toISOString()),
    };
  }

  /**
   * Compact non-sensitive health payload for GET /api/health (Cloud Run liveness/readiness).
   */
  public getPublicHealthSummary(): {
    state: AutonomousDaemonStateLabel;
    enabled: boolean;
    paused: boolean;
    emergencyStopActive: boolean;
    loginIndependent: true;
    lastHeartbeatAt: string | null;
    totalCycles: number;
    uptimeSeconds: number;
  } {
    const row = this.getStateRow();
    let state: AutonomousDaemonStateLabel = 'RUNNING';
    if (row.emergency_stop_active) state = 'EMERGENCY_STOPPED';
    else if (!row.enabled) state = 'DISABLED';
    else if (row.paused) state = 'PAUSED';

    return {
      state,
      enabled: Boolean(row.enabled),
      paused: Boolean(row.paused),
      emergencyStopActive: Boolean(row.emergency_stop_active),
      loginIndependent: true,
      lastHeartbeatAt: row.last_heartbeat_at,
      totalCycles: Number(row.total_cycles || 0),
      uptimeSeconds: Math.max(0, Math.floor((Date.now() - this.startedAtMs) / 1000)),
    };
  }
}

export const autonomousTradingDaemon = new AutonomousTradingDaemon();
