import { getDb } from './db';
import { angelBrokerService } from './angelBrokerService';
import { algoEngine } from './algoEngine';
import { foTradingEngine } from './foTradingEngine';
import { sensexOptionsEngine } from './sensexOptionsEngine';
import { highVolumeOptionsEngine } from './highVolumeOptionsEngine';
import { directionalMomentumEngine } from './directionalMomentumEngine';
import { precisionTradingEngine } from './precisionTradingEngine';
import { autonomousTradingDaemon } from './autonomousTradingDaemon';
import { systemTradingConfigService } from './systemTradingConfigService';
import {
  mergeAdminConsoleStateInFirestore,
  readAdminConsoleStateFromFirestore,
  readGlobalAdminSettingsFromFirestore,
  writeGlobalAdminSettingsToFirestore,
  type FirestoreAdminConsoleTradingModeState,
} from './firebaseAdminFirestore';
import type { GlobalTradingMode, GlobalTradingModeStatus } from '../src/types/scanner';

const MODE_SWITCH_GUARD_MS = 2_500;

interface GlobalTradingModeRow {
  id: string;
  trading_mode: string;
  previous_mode: string | null;
  updated_by: string | null;
  updated_at: string | null;
  switch_count: number;
  last_switch_reason: string | null;
}

class TradingModeService {
  private schemaReady = false;
  private switchingInProgress = false;
  private lastSwitchCompletedAtMs = 0;

  private ensureSchema(): void {
    if (this.schemaReady) return;
    const db = getDb();
    db.exec(`
      CREATE TABLE IF NOT EXISTS Global_Trading_Mode (
        id TEXT PRIMARY KEY,
        trading_mode TEXT NOT NULL DEFAULT 'PAPER',
        previous_mode TEXT,
        updated_by TEXT,
        updated_at TEXT,
        switch_count INTEGER NOT NULL DEFAULT 0,
        last_switch_reason TEXT
      );
    `);

    const existing = db
      .prepare(`SELECT id FROM Global_Trading_Mode WHERE id = 'global'`)
      .get() as { id: string } | undefined;

    if (!existing) {
      // Seed safely in PAPER mode (or honor existing FO_Strategy_Config only if already explicitly live)
      let initialMode: GlobalTradingMode = 'PAPER';
      try {
        const foRow = db
          .prepare(`SELECT execution_mode FROM FO_Strategy_Config WHERE id = 'global' LIMIT 1`)
          .get() as { execution_mode?: string } | undefined;
        if (foRow?.execution_mode === 'BROKER_LIVE') {
          // Only preserve LIVE on first migration if live readiness is actually valid; otherwise safe PAPER
          if (angelBrokerService.hasVerifiedLiveSession() && angelBrokerService.isStaticIpVerified()) {
            initialMode = 'LIVE';
          }
        }
      } catch {
        initialMode = 'PAPER';
      }

      db.prepare(
        `INSERT INTO Global_Trading_Mode (
          id, trading_mode, previous_mode, updated_by, updated_at, switch_count, last_switch_reason
        ) VALUES ('global', ?, NULL, 'system', ?, 0, 'Initial centralized trading mode')`
      ).run(initialMode, new Date().toISOString());
    }

    this.schemaReady = true;
  }

  private getRow(): GlobalTradingModeRow {
    this.ensureSchema();
    const db = getDb();
    const row = db
      .prepare(`SELECT * FROM Global_Trading_Mode WHERE id = 'global' LIMIT 1`)
      .get() as GlobalTradingModeRow | undefined;

    if (!row) {
      return {
        id: 'global',
        trading_mode: 'PAPER',
        previous_mode: null,
        updated_by: 'system',
        updated_at: new Date().toISOString(),
        switch_count: 0,
        last_switch_reason: null,
      };
    }
    return row;
  }

  public getMode(): GlobalTradingMode {
    const row = this.getRow();
    return row.trading_mode === 'LIVE' ? 'LIVE' : 'PAPER';
  }

  public getFoExecutionMode(): 'PAPER_TRADING' | 'BROKER_LIVE' {
    return this.getMode() === 'LIVE' ? 'BROKER_LIVE' : 'PAPER_TRADING';
  }

  public getSimpleExecutionMode(): 'PAPER_TRADING' | 'LIVE' {
    return this.getMode() === 'LIVE' ? 'LIVE' : 'PAPER_TRADING';
  }

  /**
   * True while a mode transition is in progress or within the 2.5s cooldown guard
   * to prevent accidental duplicate orders during mode switching.
   */
  public isModeTransitionGuardActive(): boolean {
    if (this.switchingInProgress) return true;
    return Date.now() - this.lastSwitchCompletedAtMs < MODE_SWITCH_GUARD_MS;
  }

  /**
   * Atomically synchronizes every trading module across Profit Bull to the single
   * centralized Trading Mode persisted in Global_Trading_Mode.
   */
  public syncAllEngines(actorEmail = 'system'): GlobalTradingMode {
    const mode = this.getMode();
    const foMode: 'PAPER_TRADING' | 'BROKER_LIVE' = mode === 'LIVE' ? 'BROKER_LIVE' : 'PAPER_TRADING';
    const simpleMode: 'PAPER_TRADING' | 'LIVE' = mode === 'LIVE' ? 'LIVE' : 'PAPER_TRADING';

    try {
      algoEngine.setExecutionMode(foMode);
    } catch {
      // Non-fatal
    }
    try {
      foTradingEngine.applyGlobalExecutionMode(foMode, actorEmail);
    } catch {
      // Non-fatal
    }
    try {
      sensexOptionsEngine.applyGlobalExecutionMode(simpleMode, actorEmail);
    } catch {
      // Non-fatal
    }
    try {
      highVolumeOptionsEngine.applyGlobalExecutionMode(simpleMode, actorEmail);
    } catch {
      // Non-fatal
    }
    try {
      directionalMomentumEngine.applyGlobalExecutionMode(simpleMode, actorEmail);
    } catch {
      // Non-fatal
    }
    try {
      precisionTradingEngine.applyGlobalExecutionMode(simpleMode, actorEmail);
    } catch {
      // Non-fatal
    }
    try {
      autonomousTradingDaemon.applyGlobalExecutionMode(simpleMode, actorEmail);
    } catch {
      // Non-fatal
    }

    return mode;
  }

  public evaluateLiveReadiness(): GlobalTradingModeStatus['liveReadiness'] {
    const brokerStatus = angelBrokerService.getStatus();
    const conn = angelBrokerService.getConnectivityStatus();
    const angelConnected = Boolean(brokerStatus.isConnected);
    const angelAuthenticated = Boolean(brokerStatus.isConnected && brokerStatus.isRealSessionAuthenticated);
    const staticIpVerified = Boolean(
      !conn.liveOrdersBlocked && conn.staticIpVerificationStatus === 'VERIFIED'
    );

    const blockingReasons: string[] = [];
    if (!angelAuthenticated) {
      blockingReasons.push(
        'Angel One SmartAPI is not connected and authenticated. Authenticate SmartAPI credentials first.'
      );
    }
    if (!staticIpVerified) {
      blockingReasons.push(
        conn.ipMismatchErrorDetails ||
          `Approved Static Outbound IP verification is required before Live Trading (Actual: ${
            conn.actualOutgoingIp || 'unknown'
          } vs Configured: ${conn.reservedStaticIp || conn.registeredStaticIp || 'not set'}).`
      );
    }

    return {
      canEnableLive: blockingReasons.length === 0,
      angelConnected,
      angelAuthenticated,
      staticIpVerified,
      liveOrdersBlocked: Boolean(conn.liveOrdersBlocked),
      actualOutgoingIp: conn.actualOutgoingIp || null,
      configuredStaticIp: conn.reservedStaticIp || conn.registeredStaticIp || null,
      blockingReasons,
    };
  }

  public applyPersistedModeFromFirestore(
    modeState: Partial<FirestoreAdminConsoleTradingModeState> & { tradingMode: GlobalTradingMode }
  ): GlobalTradingMode {
    this.ensureSchema();
    const targetMode: GlobalTradingMode = modeState.tradingMode === 'LIVE' ? 'LIVE' : 'PAPER';
    const currentRow = this.getRow();
    const nowIso = modeState.updatedAt || new Date().toISOString();
    const db = getDb();
    db.prepare(
      `INSERT INTO Global_Trading_Mode (
        id, trading_mode, previous_mode, updated_by, updated_at, switch_count, last_switch_reason
      ) VALUES ('global', ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        trading_mode = excluded.trading_mode,
        previous_mode = excluded.previous_mode,
        updated_by = excluded.updated_by,
        updated_at = excluded.updated_at,
        switch_count = excluded.switch_count,
        last_switch_reason = excluded.last_switch_reason`
    ).run(
      targetMode,
      modeState.previousMode ?? currentRow.previous_mode,
      modeState.updatedBy || currentRow.updated_by || 'firestore-sync',
      nowIso,
      Number.isFinite(Number(modeState.switchCount))
        ? Math.max(0, Math.round(Number(modeState.switchCount)))
        : Number(currentRow.switch_count || 0),
      modeState.lastSwitchReason ?? currentRow.last_switch_reason
    );
    return this.syncAllEngines(modeState.updatedBy || 'firestore-sync');
  }

  public async getStatusFromFirestoreStrict(options?: {
    forceIpProbe?: boolean;
  }): Promise<GlobalTradingModeStatus> {
    const [globalDoc, consoleStateDoc] = await Promise.all([
      readGlobalAdminSettingsFromFirestore(),
      readAdminConsoleStateFromFirestore(),
    ]);

    const firestoreModeState = consoleStateDoc.data?.tradingMode;
    const resolvedMode: GlobalTradingMode =
      firestoreModeState?.tradingMode === 'LIVE' || globalDoc.globalTradingMode === 'LIVE'
        ? 'LIVE'
        : 'PAPER';

    this.applyPersistedModeFromFirestore({
      tradingMode: resolvedMode,
      previousMode: firestoreModeState?.previousMode ?? null,
      updatedBy:
        firestoreModeState?.updatedBy ||
        (typeof globalDoc.data?.updatedByUid === 'string'
          ? globalDoc.data.updatedByUid
          : 'firestore-sync'),
      updatedAt:
        firestoreModeState?.updatedAt ||
        globalDoc.updatedAt ||
        new Date().toISOString(),
      switchCount: firestoreModeState?.switchCount,
      lastSwitchReason: firestoreModeState?.lastSwitchReason ?? null,
    });

    return this.getStatus(options);
  }

  public async getStatus(options?: { forceIpProbe?: boolean }): Promise<GlobalTradingModeStatus> {
    if (options?.forceIpProbe) {
      try {
        await angelBrokerService.verifyStaticOutboundIp(true);
      } catch {
        // Non-fatal probe failure; evaluateLiveReadiness will stay fail-closed
      }
    }

    const row = this.getRow();
    const mode: GlobalTradingMode = row.trading_mode === 'LIVE' ? 'LIVE' : 'PAPER';

    return {
      tradingMode: mode,
      foExecutionMode: mode === 'LIVE' ? 'BROKER_LIVE' : 'PAPER_TRADING',
      simpleExecutionMode: mode === 'LIVE' ? 'LIVE' : 'PAPER_TRADING',
      updatedBy: row.updated_by || 'system',
      updatedAt: row.updated_at || new Date().toISOString(),
      switchCount: Number(row.switch_count || 0),
      switchingInProgress: this.switchingInProgress,
      liveReadiness: this.evaluateLiveReadiness(),
    };
  }

  /**
   * Centralized Admin-only mode switch.
   * Switching to LIVE requires explicit Admin confirmation AND verified Angel One API + Static Outbound IP.
   * Uses a mutex + cooldown guard to prevent accidental duplicate orders during mode transitions.
   */
  public async switchTradingMode(params: {
    targetMode: GlobalTradingMode;
    actorEmail: string;
    explicitAdminConfirmation?: boolean;
    reason?: string;
  }): Promise<{ status: GlobalTradingModeStatus; message: string; changed: boolean }> {
    this.ensureSchema();

    if (params.targetMode !== 'PAPER' && params.targetMode !== 'LIVE') {
      const err: any = new Error('Invalid trading mode. Expected PAPER or LIVE.');
      err.statusCode = 400;
      throw err;
    }

    if (this.switchingInProgress) {
      const err: any = new Error(
        'A Trading Mode switch is already in progress. Please wait a moment to prevent duplicate orders.'
      );
      err.statusCode = 409;
      throw err;
    }

    const currentMode = this.getMode();
    if (currentMode === params.targetMode) {
      this.syncAllEngines(params.actorEmail);
      const status = await this.getStatus({ forceIpProbe: false });
      return {
        status,
        changed: false,
        message:
          params.targetMode === 'LIVE'
            ? 'Profit Bull is already running in LIVE TRADING mode.'
            : 'Profit Bull is already running in PAPER TRADING mode.',
      };
    }

    this.switchingInProgress = true;
    try {
      if (params.targetMode === 'LIVE') {
        if (params.explicitAdminConfirmation !== true) {
          const err: any = new Error(
            'Admin confirmation is required before switching from Paper Trading to Live Trading.'
          );
          err.statusCode = 400;
          throw err;
        }

        // Verify Angel One API & approved Static Outbound IP live before enabling real orders
        try {
          await angelBrokerService.verifyStaticOutboundIp(true);
        } catch {
          // Handled fail-closed below
        }

        const readiness = this.evaluateLiveReadiness();
        if (!readiness.canEnableLive) {
          const err: any = new Error(
            `Live Trading blocked: ${readiness.blockingReasons.join(' ')}`
          );
          err.statusCode = 400;
          err.liveReadiness = readiness;
          throw err;
        }
      }

      const nowIso = new Date().toISOString();
      const row = this.getRow();
      const nextCount = Number(row.switch_count || 0) + 1;
      const reason =
        typeof params.reason === 'string' && params.reason.trim()
          ? params.reason.trim().slice(0, 240)
          : `Switched from ${currentMode} to ${params.targetMode} via Settings`;

      // Persist directly to Firestore app_config and await confirmation BEFORE updating local state
      const currentSysConfig = systemTradingConfigService.getConfig();
      await writeGlobalAdminSettingsToFirestore(
        currentSysConfig,
        params.targetMode,
        params.actorEmail
      );
      await mergeAdminConsoleStateInFirestore(
        {
          tradingMode: {
            tradingMode: params.targetMode,
            previousMode: currentMode,
            updatedBy: params.actorEmail,
            updatedAt: nowIso,
            switchCount: nextCount,
            lastSwitchReason: reason,
          },
        },
        params.actorEmail
      );

      const db = getDb();
      db.prepare(
        `INSERT INTO Global_Trading_Mode (
          id, trading_mode, previous_mode, updated_by, updated_at, switch_count, last_switch_reason
        ) VALUES ('global', ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          trading_mode = excluded.trading_mode,
          previous_mode = excluded.previous_mode,
          updated_by = excluded.updated_by,
          updated_at = excluded.updated_at,
          switch_count = excluded.switch_count,
          last_switch_reason = excluded.last_switch_reason`
      ).run(params.targetMode, currentMode, params.actorEmail, nowIso, nextCount, reason);

      // Synchronize every trading module globally
      this.syncAllEngines(params.actorEmail);
      this.lastSwitchCompletedAtMs = Date.now();

      const status = await this.getStatus({ forceIpProbe: false });
      return {
        status,
        changed: true,
        message:
          params.targetMode === 'LIVE'
            ? 'Global Trading Mode switched to LIVE TRADING. All modules are synchronized to Angel One SmartAPI.'
            : 'Global Trading Mode switched to PAPER TRADING. All modules are now executing simulated orders only.',
      };
    } finally {
      this.switchingInProgress = false;
    }
  }

  /**
   * Safety fallback when Admin disconnects/clears Angel One credentials while in LIVE mode.
   */
  public forceSafePaperFallback(actorEmail: string, reason: string): GlobalTradingMode {
    this.ensureSchema();
    const current = this.getMode();
    if (current !== 'PAPER') {
      const db = getDb();
      const row = this.getRow();
      db.prepare(
        `UPDATE Global_Trading_Mode
         SET trading_mode = 'PAPER',
             previous_mode = ?,
             updated_by = ?,
             updated_at = ?,
             switch_count = ?,
             last_switch_reason = ?
         WHERE id = 'global'`
      ).run(
        current,
        actorEmail,
        new Date().toISOString(),
        Number(row.switch_count || 0) + 1,
        reason.slice(0, 240)
      );
      this.lastSwitchCompletedAtMs = Date.now();
      const nowIso = new Date().toISOString();
      const nextCount = Number(row.switch_count || 0) + 1;
      const currentSysConfig = systemTradingConfigService.getConfig();
      writeGlobalAdminSettingsToFirestore(currentSysConfig, 'PAPER', actorEmail).catch((err) =>
        console.warn('[TradingMode] Background Firestore PAPER fallback sync failed:', err?.message || err)
      );
      mergeAdminConsoleStateInFirestore(
        {
          tradingMode: {
            tradingMode: 'PAPER',
            previousMode: current,
            updatedBy: actorEmail,
            updatedAt: nowIso,
            switchCount: nextCount,
            lastSwitchReason: reason.slice(0, 240),
          },
        },
        actorEmail
      ).catch(() => {});
    }
    return this.syncAllEngines(actorEmail);
  }
}

export const tradingModeService = new TradingModeService();
