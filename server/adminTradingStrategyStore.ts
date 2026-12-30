// ============================================================================
// SERVER-SIDE SINGLE SOURCE OF TRUTH FOR UNIFIED GLOBAL STRATEGY & RISK
// Mirrors Firestore `admin_config/trading_strategy` via live onSnapshot listener
// + durable SQLite backup so EVERY execution engine (NIFTY, BANKNIFTY, SENSEX,
// NATURALGAS1!) stays synchronized across logouts and Cloud Run restarts.
// ============================================================================

import { getDb } from './db';
import { getAdminFirestore } from './firebaseAdminFirestore';
import {
  AdminStrategyInputs,
  AdminTradingStrategyDocument,
  computeAutoStrategyParameters,
  DEFAULT_ADMIN_STRATEGY_INPUTS,
  DEFAULT_GLOBAL_STRATEGY_CONFIG,
  GlobalStrategyConfig,
  resolveRiskUnitInr,
  sanitizeAdminStrategyInputs,
  sanitizeGlobalStrategyConfig,
  syncAdminInputsFromGlobalStrategy,
  validateAdminStrategyInputs,
  validateGlobalStrategyConfig,
} from '../src/types/adminTradingStrategy';

export interface DailyGlobalRiskState {
  tradeDate: string;
  peakNetMtmInr: number;
  profitLockArmed: boolean;
  lockedProfitFloorInr: number;
  consecutiveSls: number;
  cooldownUntilMs: number;
  lastOutcomeAt: string | null;
}

class AdminTradingStrategyStore {
  private current: AdminTradingStrategyDocument;
  private tableReady = false;
  private hasLoadedPersistedConfig = false;
  private lastConfigSource: 'firestore_live' | 'firestore_fetch' | 'sqlite_mirror' | 'defaults' =
    'defaults';
  private lastSyncedAtMs = 0;
  private unsubscribeFirestore: (() => void) | null = null;
  private dailyStateCache = new Map<string, DailyGlobalRiskState>();

  constructor() {
    const defaults = sanitizeAdminStrategyInputs(DEFAULT_ADMIN_STRATEGY_INPUTS);
    const globalDefaults = sanitizeGlobalStrategyConfig(DEFAULT_GLOBAL_STRATEGY_CONFIG);
    this.current = {
      configKey: 'trading_strategy',
      admin_inputs: defaults,
      auto_computed: computeAutoStrategyParameters(defaults),
      global_strategy: globalDefaults,
      updated_by: 'system',
      created_at: null,
      updated_at: null,
    };
  }

  private ensureTable(): void {
    if (this.tableReady) return;
    try {
      const db = getDb();
      db.exec(`
        CREATE TABLE IF NOT EXISTS Admin_Trading_Strategy_Config (
          id TEXT PRIMARY KEY,
          inputs_json TEXT NOT NULL,
          computed_json TEXT NOT NULL,
          global_strategy_json TEXT,
          updated_by TEXT NOT NULL DEFAULT 'system',
          created_at TEXT,
          updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS Global_Strategy_Daily_Risk_State (
          trade_date TEXT PRIMARY KEY,
          peak_net_mtm_inr REAL NOT NULL DEFAULT 0,
          profit_lock_armed INTEGER NOT NULL DEFAULT 0,
          locked_profit_floor_inr REAL NOT NULL DEFAULT 0,
          consecutive_sls INTEGER NOT NULL DEFAULT 0,
          cooldown_until_ms INTEGER NOT NULL DEFAULT 0,
          last_outcome_at TEXT,
          updated_at TEXT NOT NULL
        );
      `);

      // Safe migration for pre-existing tables without global_strategy_json column
      try {
        db.exec(`ALTER TABLE Admin_Trading_Strategy_Config ADD COLUMN global_strategy_json TEXT;`);
      } catch {
        // Column already exists
      }

      this.tableReady = true;

      const row = db
        .prepare(
          `SELECT inputs_json, global_strategy_json, updated_by, created_at, updated_at
             FROM Admin_Trading_Strategy_Config
            WHERE id = 'trading_strategy'
            LIMIT 1`
        )
        .get() as
        | {
            inputs_json: string;
            global_strategy_json?: string | null;
            updated_by: string;
            created_at: string | null;
            updated_at: string;
          }
        | undefined;

      if (row?.inputs_json) {
        const parsed = JSON.parse(row.inputs_json) as Partial<AdminStrategyInputs>;
        const sanitized = sanitizeAdminStrategyInputs(parsed);
        const computed = computeAutoStrategyParameters(sanitized);
        const parsedGlobal = row.global_strategy_json
          ? (JSON.parse(row.global_strategy_json) as Partial<GlobalStrategyConfig>)
          : {
              ...DEFAULT_GLOBAL_STRATEGY_CONFIG,
              disableDailyTargetCap: !sanitized.pause_after_target,
              enforceDailyLossLimit: sanitized.pause_after_max_loss,
              dailyLossLimitInr: computed.max_daily_loss,
              estimatedChargesBufferPct: sanitized.charges_buffer_pct,
            };
        const sanitizedGlobal = sanitizeGlobalStrategyConfig(parsedGlobal);

        this.current = {
          configKey: 'trading_strategy',
          admin_inputs: sanitized,
          auto_computed: computed,
          global_strategy: sanitizedGlobal,
          updated_by: row.updated_by || 'Admin',
          created_at: row.created_at || row.updated_at,
          updated_at: row.updated_at,
        };
        this.hasLoadedPersistedConfig = true;
        if (this.lastConfigSource === 'defaults') {
          this.lastConfigSource = 'sqlite_mirror';
        }
      }
    } catch {
      // Non-fatal during early boot; will retry on next call
    }
  }

  private persistToSqlite(doc: AdminTradingStrategyDocument): void {
    try {
      this.ensureTable();
      const db = getDb();
      const nowIso = doc.updated_at || new Date().toISOString();
      db.prepare(
        `INSERT INTO Admin_Trading_Strategy_Config (
           id, inputs_json, computed_json, global_strategy_json, updated_by, created_at, updated_at
         ) VALUES ('trading_strategy', ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           inputs_json = excluded.inputs_json,
           computed_json = excluded.computed_json,
           global_strategy_json = excluded.global_strategy_json,
           updated_by = excluded.updated_by,
           created_at = COALESCE(Admin_Trading_Strategy_Config.created_at, excluded.created_at),
           updated_at = excluded.updated_at`
      ).run(
        JSON.stringify(doc.admin_inputs),
        JSON.stringify(doc.auto_computed),
        JSON.stringify(doc.global_strategy || DEFAULT_GLOBAL_STRATEGY_CONFIG),
        doc.updated_by,
        doc.created_at || nowIso,
        nowIso
      );

      // Safely mirror CRUDEOIL1! rule override into SQLite system_config fallback
      // without overwriting any existing keys inside strategy_config_json
      try {
        const sysRow = db
          .prepare(`SELECT strategy_config_json FROM system_config WHERE id = 'global' LIMIT 1`)
          .get() as { strategy_config_json?: string } | undefined;
        if (sysRow?.strategy_config_json) {
          const parsedSys = JSON.parse(sysRow.strategy_config_json) as Record<string, any>;
          const existingOverrides =
            parsedSys.trading_strategy_symbol_overrides &&
            typeof parsedSys.trading_strategy_symbol_overrides === 'object'
              ? parsedSys.trading_strategy_symbol_overrides
              : {};
          const crudeRule =
            doc.global_strategy?.symbolOverrides?.['CRUDEOIL1!'] ||
            DEFAULT_GLOBAL_STRATEGY_CONFIG.symbolOverrides['CRUDEOIL1!'];
          const mergedSys = {
            ...parsedSys,
            trading_strategy_symbol_overrides: {
              ...existingOverrides,
              'CRUDEOIL1!': crudeRule,
            },
          };
          db.prepare(
            `UPDATE system_config SET strategy_config_json = ?, updated_at = ? WHERE id = 'global'`
          ).run(JSON.stringify(mergedSys), nowIso);
        }
      } catch {
        // Non-fatal if system_config table has not initialized yet
      }
    } catch {
      // Non-fatal
    }
  }

  private applyFirestoreData(
    data: Record<string, unknown>,
    source: 'firestore_live' | 'firestore_fetch'
  ): boolean {
    if (!data || !data.admin_inputs || typeof data.admin_inputs !== 'object') {
      return false;
    }
    const sanitized = sanitizeAdminStrategyInputs(
      data.admin_inputs as Partial<AdminStrategyInputs>
    );
    const computed = computeAutoStrategyParameters(sanitized);
    const globalCfg = sanitizeGlobalStrategyConfig(
      data.global_strategy && typeof data.global_strategy === 'object'
        ? (data.global_strategy as Partial<GlobalStrategyConfig>)
        : {
            ...DEFAULT_GLOBAL_STRATEGY_CONFIG,
            disableDailyTargetCap: !sanitized.pause_after_target,
            enforceDailyLossLimit: sanitized.pause_after_max_loss,
            dailyLossLimitInr: computed.max_daily_loss,
            estimatedChargesBufferPct: sanitized.charges_buffer_pct,
          }
    );
    const updatedAt =
      typeof (data.updated_at as any)?.toDate === 'function'
        ? (data.updated_at as any).toDate().toISOString()
        : typeof data.updated_at === 'string'
        ? data.updated_at
        : new Date().toISOString();
    const createdAt =
      typeof (data.created_at as any)?.toDate === 'function'
        ? (data.created_at as any).toDate().toISOString()
        : typeof data.created_at === 'string'
        ? data.created_at
        : updatedAt;

    this.current = {
      configKey: 'trading_strategy',
      admin_inputs: sanitized,
      auto_computed: computed,
      global_strategy: globalCfg,
      updated_by: String(data.updated_by || 'Admin').slice(0, 160),
      created_at: createdAt,
      updated_at: updatedAt,
    };
    this.hasLoadedPersistedConfig = true;
    this.lastConfigSource = source;
    this.lastSyncedAtMs = Date.now();
    this.persistToSqlite(this.current);
    return true;
  }

  /**
   * Attempts to hydrate `admin_config/trading_strategy` directly from Firestore
   * on server startup or cache refresh.
   */
  public async hydrateFromFirestore(): Promise<boolean> {
    this.ensureTable();
    try {
      const db = getAdminFirestore();
      const snap = await db.collection('admin_config').doc('trading_strategy').get();
      if (!snap.exists) return false;
      const data = snap.data() as Record<string, unknown> | undefined;
      if (!data) return false;
      return this.applyFirestoreData(data, 'firestore_fetch');
    } catch {
      return false;
    }
  }

  /**
   * Starts a live Firestore `onSnapshot` listener on `admin_config/trading_strategy`
   * so Admin Settings changes apply instantaneously across all engines with zero restart.
   */
  public startFirestoreLiveSync(): void {
    this.ensureTable();
    if (this.unsubscribeFirestore) return;
    try {
      const db = getAdminFirestore();
      this.unsubscribeFirestore = db
        .collection('admin_config')
        .doc('trading_strategy')
        .onSnapshot(
          (snap) => {
            if (!snap.exists) return;
            const data = snap.data() as Record<string, unknown> | undefined;
            if (data) {
              const applied = this.applyFirestoreData(data, 'firestore_live');
              if (applied) {
                console.log(
                  `[GLOBAL_STRATEGY][SYNCED] source=firestore_live applyAll=${this.current.global_strategy?.applyToAllEngines} disableTargetCap=${this.current.global_strategy?.disableDailyTargetCap} enforceLossLimit=${this.current.global_strategy?.enforceDailyLossLimit}`
                );
              }
            }
          },
          (err) => {
            console.warn(
              `[GLOBAL_STRATEGY][LISTENER_WARN] falling back to cached/SQLite mirror: ${err?.message || String(err)}`
            );
          }
        );
    } catch (err: any) {
      console.warn(
        `[GLOBAL_STRATEGY][LISTENER_INIT_WARN] ${err?.message || String(err)}`
      );
    }
  }

  /**
   * Returns current strategy & metadata for webhook fail-closed gating.
   * Refreshes from Firestore if cached snapshot is stale (>30s), falls back
   * to last known valid config (Firestore or SQLite mirror). Returns `ok: false`
   * if Firestore cannot be read AND no valid config has ever been persisted.
   */
  public async getConfigForWebhookExecution(): Promise<{
    ok: boolean;
    strategy: AdminTradingStrategyDocument;
    globalStrategy: GlobalStrategyConfig;
    source: 'firestore_live' | 'firestore_fetch' | 'sqlite_mirror' | 'defaults';
    error?: string;
  }> {
    this.ensureTable();
    const isFresh =
      this.hasLoadedPersistedConfig &&
      Date.now() - this.lastSyncedAtMs < 30_000 &&
      (this.lastConfigSource === 'firestore_live' || this.lastConfigSource === 'firestore_fetch');

    if (!isFresh) {
      await this.hydrateFromFirestore();
    }

    const globalStrategy = this.getGlobalStrategy();
    if (!this.hasLoadedPersistedConfig) {
      return {
        ok: false,
        strategy: this.getStrategy(),
        globalStrategy,
        source: this.lastConfigSource,
        error:
          'Unable to read admin_config/trading_strategy from Firestore and no last known valid configuration exists. Order execution halted fail-closed.',
      };
    }

    return {
      ok: true,
      strategy: this.getStrategy(),
      globalStrategy,
      source: this.lastConfigSource,
    };
  }

  public getStrategy(): AdminTradingStrategyDocument {
    this.ensureTable();
    return {
      ...this.current,
      admin_inputs: { ...this.current.admin_inputs },
      auto_computed: { ...this.current.auto_computed },
      global_strategy: this.getGlobalStrategy(),
    };
  }

  public getGlobalStrategy(): GlobalStrategyConfig {
    this.ensureTable();
    return sanitizeGlobalStrategyConfig(
      this.current.global_strategy || DEFAULT_GLOBAL_STRATEGY_CONFIG
    );
  }

  /**
   * Single source of truth for base trade lots across engines.
   */
  public getCalculatedLots(): number {
    this.ensureTable();
    const globalCfg = this.getGlobalStrategy();
    if (globalCfg.applyToAllEngines && globalCfg.lotSizingMode === 'FIXED_LOTS') {
      return Math.max(1, Math.floor(globalCfg.baseLots));
    }
    const lots = Number(this.current.auto_computed?.calculated_lots);
    if (!Number.isFinite(lots) || lots < 1) return 1;
    return Math.max(1, Math.floor(lots));
  }

  public applyStrategy(
    rawInputs: Partial<AdminStrategyInputs>,
    actor: string,
    updatedAtIso?: string | null,
    rawGlobalStrategy?: Partial<GlobalStrategyConfig> | null
  ): AdminTradingStrategyDocument {
    this.ensureTable();

    let sanitizedGlobal = this.getGlobalStrategy();
    if (rawGlobalStrategy && typeof rawGlobalStrategy === 'object') {
      const mergedGlobal = sanitizeGlobalStrategyConfig({
        ...sanitizedGlobal,
        ...rawGlobalStrategy,
      });
      const gValidation = validateGlobalStrategyConfig(mergedGlobal);
      if (!gValidation.valid) {
        const firstGErr =
          Object.values(gValidation.errors)[0] || 'Invalid global strategy parameters.';
        throw new Error(firstGErr);
      }
      sanitizedGlobal = mergedGlobal;
    }

    const baseInputs = sanitizeAdminStrategyInputs({
      ...this.current.admin_inputs,
      ...(rawInputs || {}),
    });
    const syncedInputs = rawGlobalStrategy
      ? syncAdminInputsFromGlobalStrategy(baseInputs, sanitizedGlobal)
      : baseInputs;

    const validation = validateAdminStrategyInputs(syncedInputs);
    if (!validation.valid) {
      const firstErr = Object.values(validation.errors)[0] || 'Invalid strategy parameters.';
      throw new Error(firstErr);
    }

    const autoComputed = computeAutoStrategyParameters(syncedInputs);
    const ts = updatedAtIso || new Date().toISOString();

    this.current = {
      configKey: 'trading_strategy',
      admin_inputs: syncedInputs,
      auto_computed: autoComputed,
      global_strategy: sanitizedGlobal,
      updated_by: String(actor || 'Admin').slice(0, 160),
      created_at: this.current.created_at || ts,
      updated_at: ts,
    };
    this.hasLoadedPersistedConfig = true;
    this.lastConfigSource = 'firestore_fetch';
    this.lastSyncedAtMs = Date.now();

    this.persistToSqlite(this.current);
    return this.getStrategy();
  }

  // ==========================================================================
  // DAILY GLOBAL TRAILING PROFIT-LOCK & ANTI-WHIPSAW STATE (SQLITE DURABLE)
  // ==========================================================================

  private getOrLoadDailyState(tradeDate: string): DailyGlobalRiskState {
    this.ensureTable();
    const cached = this.dailyStateCache.get(tradeDate);
    if (cached) return cached;

    try {
      const db = getDb();
      const row = db
        .prepare(
          `SELECT trade_date, peak_net_mtm_inr, profit_lock_armed, locked_profit_floor_inr,
                  consecutive_sls, cooldown_until_ms, last_outcome_at
             FROM Global_Strategy_Daily_Risk_State
            WHERE trade_date = ?
            LIMIT 1`
        )
        .get(tradeDate) as
        | {
            trade_date: string;
            peak_net_mtm_inr: number;
            profit_lock_armed: number;
            locked_profit_floor_inr: number;
            consecutive_sls: number;
            cooldown_until_ms: number;
            last_outcome_at: string | null;
          }
        | undefined;
      if (row) {
        const loaded: DailyGlobalRiskState = {
          tradeDate: row.trade_date,
          peakNetMtmInr: Number(row.peak_net_mtm_inr || 0),
          profitLockArmed: Boolean(row.profit_lock_armed),
          lockedProfitFloorInr: Number(row.locked_profit_floor_inr || 0),
          consecutiveSls: Math.max(0, Math.floor(Number(row.consecutive_sls || 0))),
          cooldownUntilMs: Math.max(0, Number(row.cooldown_until_ms || 0)),
          lastOutcomeAt: row.last_outcome_at || null,
        };
        this.dailyStateCache.set(tradeDate, loaded);
        return loaded;
      }
    } catch {
      // Non-fatal
    }

    const fresh: DailyGlobalRiskState = {
      tradeDate,
      peakNetMtmInr: 0,
      profitLockArmed: false,
      lockedProfitFloorInr: 0,
      consecutiveSls: 0,
      cooldownUntilMs: 0,
      lastOutcomeAt: null,
    };
    this.dailyStateCache.set(tradeDate, fresh);
    return fresh;
  }

  private saveDailyState(state: DailyGlobalRiskState): void {
    this.dailyStateCache.set(state.tradeDate, state);
    try {
      this.ensureTable();
      const db = getDb();
      db.prepare(
        `INSERT INTO Global_Strategy_Daily_Risk_State (
           trade_date, peak_net_mtm_inr, profit_lock_armed, locked_profit_floor_inr,
           consecutive_sls, cooldown_until_ms, last_outcome_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(trade_date) DO UPDATE SET
           peak_net_mtm_inr = excluded.peak_net_mtm_inr,
           profit_lock_armed = excluded.profit_lock_armed,
           locked_profit_floor_inr = excluded.locked_profit_floor_inr,
           consecutive_sls = excluded.consecutive_sls,
           cooldown_until_ms = excluded.cooldown_until_ms,
           last_outcome_at = excluded.last_outcome_at,
           updated_at = excluded.updated_at`
      ).run(
        state.tradeDate,
        state.peakNetMtmInr,
        state.profitLockArmed ? 1 : 0,
        state.lockedProfitFloorInr,
        state.consecutiveSls,
        state.cooldownUntilMs,
        state.lastOutcomeAt,
        new Date().toISOString()
      );
    } catch {
      // Non-fatal
    }
  }

  /**
   * Evaluates Global Trailing Profit-Lock on current net day MTM (after charges buffer).
   * Once net peak MTM >= profitLockTriggerR * R, trails & locks profitLockPct% of peak.
   */
  public evaluateGlobalProfitLock(
    tradeDate: string,
    netDayMtmInr: number,
    cfg?: GlobalStrategyConfig
  ): {
    armed: boolean;
    breached: boolean;
    triggerThresholdInr: number;
    peakNetMtmInr: number;
    lockedFloorInr: number;
  } {
    const activeCfg = cfg || this.getGlobalStrategy();
    const state = this.getOrLoadDailyState(tradeDate);
    const rValueInr = resolveRiskUnitInr(activeCfg);
    const triggerThresholdInr = Number((rValueInr * activeCfg.profitLockTriggerR).toFixed(2));

    let changed = false;
    if (netDayMtmInr > state.peakNetMtmInr) {
      state.peakNetMtmInr = Number(netDayMtmInr.toFixed(2));
      changed = true;
    }

    if (
      activeCfg.globalTrailingProfitLockEnabled &&
      state.peakNetMtmInr >= triggerThresholdInr
    ) {
      const candidateFloor = Number(
        ((state.peakNetMtmInr * activeCfg.profitLockPct) / 100).toFixed(2)
      );
      if (!state.profitLockArmed || candidateFloor > state.lockedProfitFloorInr) {
        state.profitLockArmed = true;
        state.lockedProfitFloorInr = Math.max(state.lockedProfitFloorInr, candidateFloor);
        changed = true;
      }
    }

    if (changed) {
      this.saveDailyState(state);
    }

    const breached =
      activeCfg.globalTrailingProfitLockEnabled &&
      state.profitLockArmed &&
      netDayMtmInr <= state.lockedProfitFloorInr;

    return {
      armed: state.profitLockArmed,
      breached,
      triggerThresholdInr,
      peakNetMtmInr: state.peakNetMtmInr,
      lockedFloorInr: state.lockedProfitFloorInr,
    };
  }

  public recordTradeOutcome(tradeDate: string, outcome: 'WIN' | 'SL' | 'BREAKEVEN'): void {
    const cfg = this.getGlobalStrategy();
    const state = this.getOrLoadDailyState(tradeDate);
    const nowIso = new Date().toISOString();
    state.lastOutcomeAt = nowIso;

    if (outcome === 'SL') {
      state.consecutiveSls += 1;
      if (
        cfg.reentryCooldownMinutes > 0 &&
        state.consecutiveSls >= cfg.maxConsecutiveSls
      ) {
        state.cooldownUntilMs = Date.now() + cfg.reentryCooldownMinutes * 60_000;
        console.log(
          `[ANTI_WHIPSAW][COOLDOWN_ARMED] date=${tradeDate} consecutiveSls=${state.consecutiveSls}/${cfg.maxConsecutiveSls} cooldownMin=${cfg.reentryCooldownMinutes}`
        );
      }
    } else if (outcome === 'WIN') {
      state.consecutiveSls = 0;
      state.cooldownUntilMs = 0;
    }

    this.saveDailyState(state);
  }

  public getAntiWhipsawStatus(tradeDate: string): {
    isCoolingDown: boolean;
    consecutiveSls: number;
    maxConsecutiveSls: number;
    remainingMinutes: number;
    cooldownMinutes: number;
  } {
    const cfg = this.getGlobalStrategy();
    const state = this.getOrLoadDailyState(tradeDate);
    const remainingMs = state.cooldownUntilMs - Date.now();
    const isCoolingDown = remainingMs > 0;
    return {
      isCoolingDown,
      consecutiveSls: state.consecutiveSls,
      maxConsecutiveSls: cfg.maxConsecutiveSls,
      remainingMinutes: isCoolingDown ? Math.max(1, Math.ceil(remainingMs / 60_000)) : 0,
      cooldownMinutes: cfg.reentryCooldownMinutes,
    };
  }
}

export const adminTradingStrategyStore = new AdminTradingStrategyStore();
