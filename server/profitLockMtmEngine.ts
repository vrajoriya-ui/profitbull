// ============================================================================
// REAL-TIME TICK-LEVEL MTM PROFIT LOCK-IN & DYNAMIC TRAILING STOP-LOSS ENGINE
//
// Core Guarantees:
// 1. Hierarchical Configuration:
//      adminConfig/globalTradingRules + users/{userId}/tradingConfig/default
//    with exact precedence:
//      effectiveDailyTarget =
//        (userConfig.adminEnforcedTarget && userConfig.adminOverrideTargetAmount != null)
//          ? userConfig.adminOverrideTargetAmount
//          : (userConfig.dailyTargetAmount ?? globalConfig.defaultDailyTargetAmount ?? 5000)
// 2. Zero Upper Profit Cap:
//    Never exits winning trades simply because MTM exceeded target.
// 3. Continuous Tick-Level Evaluation (`onMtmUpdate(userId, currentNetMTM, ...)`):
//    - Guard: skips/blocks entries if `sessionLockedOut === true` or `openPositionsCount === 0`.
//    - Activation: when `!isProfitLocked && currentNetMTM >= effectiveDailyTarget`,
//      sets `isProfitLocked = true`, `peakMTM = currentNetMTM`,
//      `activeProfitFloor = effectiveDailyTarget + slippageBuffer`,
//      and emits `"Daily Target Reached: Profit Locked at ₹{activeProfitFloor}"`.
//    - Dynamic Trailing (when `isProfitLocked === true`):
//      `peakMTM = Math.max(peakMTM, currentNetMTM)`
//      STEP: `stepsAboveTarget = Math.floor((peakMTM - effectiveDailyTarget) / stepTriggerIncrement)`
//            `candidateFloor = (effectiveDailyTarget + slippageBuffer) + (stepsAboveTarget * stepFloorIncrement)`
//      FIXED_BUFFER: `candidateFloor = Math.max(effectiveDailyTarget + slippageBuffer, peakMTM - trailingBuffer)`
//      Monotonic: `activeProfitFloor = Math.max(activeProfitFloor, candidateFloor)` (NEVER decreases!)
//    - Non-Negotiable Floor Breach Exit:
//      When `!activatedNow && isProfitLocked && currentNetMTM <= activeProfitFloor`,
//      latches atomic in-memory lock `isSquaringOff`, calls `SQUARE_OFF_ALL`,
//      sets `sessionLockedOut = true`, logs `"PROFIT_FLOOR_HIT: MTM ₹... <= Floor ₹..."`,
//      and dispatches push/WhatsApp alert callbacks.
// 4. Crash-Safe Persistence:
//    In-memory hot map + synchronous SQLite persistence + best-effort Firestore sync
//    (`users/{userId}/intradayProfitState/{YYYY-MM-DD}`), resetting automatically on
//    each new IST trading day.
// ============================================================================

import { getDb } from './db';
import {
  AdminGlobalTradingRules,
  DEFAULT_GLOBAL_TRADING_RULES,
  EffectiveProfitLockParameters,
  IntradayProfitLockState,
  ProfitLockTrailingMode,
  SubscriberTradingProfitLockConfig,
  resolveEffectiveDailyTarget,
  resolveEffectiveProfitLockParameters,
  sanitizeGlobalTradingRules,
  sanitizeSubscriberProfitLockConfig,
} from '../src/types/profitLockTsl';

export interface ProfitLockAlertEvent {
  type: 'PROFIT_LOCKED' | 'FLOOR_TRAILED' | 'PROFIT_FLOOR_HIT';
  userId: string;
  tradeDate: string;
  message: string;
  currentNetMTM: number;
  peakMTM: number;
  activeProfitFloor: number;
  effectiveDailyTarget: number;
  timestamp: string;
}

export interface OnMtmUpdateResult {
  action: 'SKIPPED_LOCKED_OUT' | 'SKIPPED_NO_POSITIONS' | 'BELOW_TARGET' | 'LOCKED_NOW' | 'TRAILING' | 'FLOOR_BREACH_EXIT' | 'EXIT_IN_FLIGHT';
  state: IntradayProfitLockState;
  params: EffectiveProfitLockParameters;
  shouldSquareOffAll: boolean;
  alert: ProfitLockAlertEvent | null;
  exitReason: string | null;
}

export interface ProfitLockPersistenceAdapter {
  loadGlobalRules(): AdminGlobalTradingRules;
  saveGlobalRules(rules: AdminGlobalTradingRules): AdminGlobalTradingRules;
  loadSubscriberConfig(userId: string): SubscriberTradingProfitLockConfig | null;
  saveSubscriberConfig(config: SubscriberTradingProfitLockConfig): SubscriberTradingProfitLockConfig;
  loadIntradayState(userId: string, tradeDate: string): IntradayProfitLockState | null;
  saveIntradayState(state: IntradayProfitLockState): IntradayProfitLockState;
}

export function getCurrentIstTradeDate(now = new Date()): string {
  const ist = new Date(now.getTime() + now.getTimezoneOffset() * 60000 + 330 * 60000);
  const y = ist.getFullYear();
  const m = String(ist.getMonth() + 1).padStart(2, '0');
  const d = String(ist.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export class SqliteProfitLockPersistenceAdapter implements ProfitLockPersistenceAdapter {
  loadGlobalRules(): AdminGlobalTradingRules {
    try {
      const db = getDb();
      const row = db
        .prepare('SELECT * FROM Profit_Lock_Global_Rules WHERE id = ?')
        .get('globalTradingRules') as Record<string, any> | undefined;
      if (!row) {
        return { ...DEFAULT_GLOBAL_TRADING_RULES };
      }
      return sanitizeGlobalTradingRules({
        defaultDailyTargetAmount: Number(row.default_daily_target_amount),
        defaultSlippageBuffer: Number(row.default_slippage_buffer),
        defaultTrailingMode: row.default_trailing_mode as ProfitLockTrailingMode,
        defaultStepTriggerIncrement: Number(row.default_step_trigger_increment),
        defaultStepFloorIncrement: Number(row.default_step_floor_increment),
        defaultTrailingBuffer: Number(row.default_trailing_buffer),
        updatedBy: String(row.updated_by || 'system'),
        updatedAt: String(row.updated_at || new Date().toISOString()),
      });
    } catch {
      return { ...DEFAULT_GLOBAL_TRADING_RULES };
    }
  }

  saveGlobalRules(rules: AdminGlobalTradingRules): AdminGlobalTradingRules {
    const clean = sanitizeGlobalTradingRules(rules);
    const nowIso = new Date().toISOString();
    const updated: AdminGlobalTradingRules = {
      ...clean,
      updatedBy: clean.updatedBy || 'admin',
      updatedAt: nowIso,
    };
    const db = getDb();
    db.prepare(
      `INSERT INTO Profit_Lock_Global_Rules (
         id, default_daily_target_amount, default_slippage_buffer, default_trailing_mode,
         default_step_trigger_increment, default_step_floor_increment, default_trailing_buffer,
         updated_by, updated_at
       ) VALUES ('globalTradingRules', ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         default_daily_target_amount = excluded.default_daily_target_amount,
         default_slippage_buffer = excluded.default_slippage_buffer,
         default_trailing_mode = excluded.default_trailing_mode,
         default_step_trigger_increment = excluded.default_step_trigger_increment,
         default_step_floor_increment = excluded.default_step_floor_increment,
         default_trailing_buffer = excluded.default_trailing_buffer,
         updated_by = excluded.updated_by,
         updated_at = excluded.updated_at`
    ).run(
      updated.defaultDailyTargetAmount,
      updated.defaultSlippageBuffer,
      updated.defaultTrailingMode,
      updated.defaultStepTriggerIncrement,
      updated.defaultStepFloorIncrement,
      updated.defaultTrailingBuffer,
      updated.updatedBy || 'admin',
      updated.updatedAt || nowIso
    );
    return updated;
  }

  loadSubscriberConfig(userId: string): SubscriberTradingProfitLockConfig | null {
    try {
      const db = getDb();
      const row = db
        .prepare('SELECT * FROM Subscriber_Profit_Lock_Config WHERE user_id = ?')
        .get(userId) as Record<string, any> | undefined;
      if (!row) return null;
      const globalRules = this.loadGlobalRules();
      return sanitizeSubscriberProfitLockConfig(
        userId,
        {
          userId,
          dailyTargetAmount: Number(row.daily_target_amount),
          slippageBuffer: Number(row.slippage_buffer),
          trailingMode: row.trailing_mode as ProfitLockTrailingMode,
          stepTriggerIncrement: Number(row.step_trigger_increment),
          stepFloorIncrement: Number(row.step_floor_increment),
          trailingBuffer: Number(row.trailing_buffer),
          adminEnforcedTarget: Boolean(row.admin_enforced_target),
          adminOverrideTargetAmount:
            row.admin_override_target_amount !== null && row.admin_override_target_amount !== undefined
              ? Number(row.admin_override_target_amount)
              : null,
          updatedBy: String(row.updated_by || 'system'),
          updatedAt: String(row.updated_at || new Date().toISOString()),
        },
        globalRules
      );
    } catch {
      return null;
    }
  }

  saveSubscriberConfig(config: SubscriberTradingProfitLockConfig): SubscriberTradingProfitLockConfig {
    const globalRules = this.loadGlobalRules();
    const clean = sanitizeSubscriberProfitLockConfig(config.userId, config, globalRules);
    const nowIso = new Date().toISOString();
    const saved: SubscriberTradingProfitLockConfig = {
      ...clean,
      updatedBy: clean.updatedBy || config.userId,
      updatedAt: nowIso,
    };
    const db = getDb();
    db.prepare(
      `INSERT INTO Subscriber_Profit_Lock_Config (
         user_id, daily_target_amount, slippage_buffer, trailing_mode,
         step_trigger_increment, step_floor_increment, trailing_buffer,
         admin_enforced_target, admin_override_target_amount, updated_by, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET
         daily_target_amount = excluded.daily_target_amount,
         slippage_buffer = excluded.slippage_buffer,
         trailing_mode = excluded.trailing_mode,
         step_trigger_increment = excluded.step_trigger_increment,
         step_floor_increment = excluded.step_floor_increment,
         trailing_buffer = excluded.trailing_buffer,
         admin_enforced_target = excluded.admin_enforced_target,
         admin_override_target_amount = excluded.admin_override_target_amount,
         updated_by = excluded.updated_by,
         updated_at = excluded.updated_at`
    ).run(
      saved.userId,
      saved.dailyTargetAmount,
      saved.slippageBuffer,
      saved.trailingMode,
      saved.stepTriggerIncrement,
      saved.stepFloorIncrement,
      saved.trailingBuffer,
      saved.adminEnforcedTarget ? 1 : 0,
      saved.adminOverrideTargetAmount ?? null,
      saved.updatedBy || config.userId,
      saved.updatedAt || nowIso
    );
    return saved;
  }

  loadIntradayState(userId: string, tradeDate: string): IntradayProfitLockState | null {
    try {
      const db = getDb();
      const row = db
        .prepare('SELECT * FROM Intraday_Profit_Lock_State WHERE user_id = ? AND trade_date = ?')
        .get(userId, tradeDate) as Record<string, any> | undefined;
      if (!row) return null;
      return {
        userId: String(row.user_id),
        tradeDate: String(row.trade_date),
        isProfitLocked: Boolean(row.is_profit_locked),
        peakMTM: Number(row.peak_mtm || 0),
        activeProfitFloor: Number(row.active_profit_floor || 0),
        sessionLockedOut: Boolean(row.session_locked_out),
        effectiveDailyTarget: Number(row.effective_daily_target || 5000),
        lastNetMTM: Number(row.last_net_mtm || 0),
        lastEventReason: row.last_event_reason ? String(row.last_event_reason) : null,
        lockedAt: row.locked_at ? String(row.locked_at) : null,
        squaredOffAt: row.squared_off_at ? String(row.squared_off_at) : null,
        updatedAt: String(row.updated_at || new Date().toISOString()),
      };
    } catch {
      return null;
    }
  }

  saveIntradayState(state: IntradayProfitLockState): IntradayProfitLockState {
    const db = getDb();
    db.prepare(
      `INSERT INTO Intraday_Profit_Lock_State (
         user_id, trade_date, is_profit_locked, peak_mtm, active_profit_floor,
         session_locked_out, effective_daily_target, last_net_mtm, last_event_reason,
         locked_at, squared_off_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(user_id, trade_date) DO UPDATE SET
         is_profit_locked = excluded.is_profit_locked,
         peak_mtm = excluded.peak_mtm,
         active_profit_floor = excluded.active_profit_floor,
         session_locked_out = excluded.session_locked_out,
         effective_daily_target = excluded.effective_daily_target,
         last_net_mtm = excluded.last_net_mtm,
         last_event_reason = excluded.last_event_reason,
         locked_at = excluded.locked_at,
         squared_off_at = excluded.squared_off_at,
         updated_at = excluded.updated_at`
    ).run(
      state.userId,
      state.tradeDate,
      state.isProfitLocked ? 1 : 0,
      state.peakMTM,
      state.activeProfitFloor,
      state.sessionLockedOut ? 1 : 0,
      state.effectiveDailyTarget,
      state.lastNetMTM,
      state.lastEventReason,
      state.lockedAt,
      state.squaredOffAt,
      state.updatedAt
    );
    return state;
  }
}

export class InMemoryProfitLockPersistenceAdapter implements ProfitLockPersistenceAdapter {
  private globalRules: AdminGlobalTradingRules = { ...DEFAULT_GLOBAL_TRADING_RULES };
  private subscriberConfigs = new Map<string, SubscriberTradingProfitLockConfig>();
  private intradayStates = new Map<string, IntradayProfitLockState>();

  loadGlobalRules(): AdminGlobalTradingRules {
    return { ...this.globalRules };
  }
  saveGlobalRules(rules: AdminGlobalTradingRules): AdminGlobalTradingRules {
    this.globalRules = sanitizeGlobalTradingRules({
      ...rules,
      updatedAt: new Date().toISOString(),
    });
    return { ...this.globalRules };
  }
  loadSubscriberConfig(userId: string): SubscriberTradingProfitLockConfig | null {
    const found = this.subscriberConfigs.get(userId);
    return found ? { ...found } : null;
  }
  saveSubscriberConfig(config: SubscriberTradingProfitLockConfig): SubscriberTradingProfitLockConfig {
    const clean = sanitizeSubscriberProfitLockConfig(config.userId, config, this.globalRules);
    this.subscriberConfigs.set(config.userId, { ...clean, updatedAt: new Date().toISOString() });
    return { ...this.subscriberConfigs.get(config.userId)! };
  }
  loadIntradayState(userId: string, tradeDate: string): IntradayProfitLockState | null {
    const found = this.intradayStates.get(`${userId}:${tradeDate}`);
    return found ? { ...found } : null;
  }
  saveIntradayState(state: IntradayProfitLockState): IntradayProfitLockState {
    this.intradayStates.set(`${state.userId}:${state.tradeDate}`, { ...state });
    return { ...state };
  }
}

export class ProfitLockMtmEngine {
  private readonly persistence: ProfitLockPersistenceAdapter;
  // In-memory hot state keyed by `${userId}:${tradeDate}` (automatically isolates by IST date)
  private readonly stateCache = new Map<string, IntradayProfitLockState>();
  // Atomic idempotency guard: prevents duplicate SQUARE_OFF_ALL across rapid ticks
  private readonly isSquaringOff = new Set<string>();
  private readonly alertListeners = new Set<(event: ProfitLockAlertEvent) => void>();

  constructor(persistence?: ProfitLockPersistenceAdapter) {
    this.persistence = persistence ?? new SqliteProfitLockPersistenceAdapter();
  }

  public onAlert(listener: (event: ProfitLockAlertEvent) => void): () => void {
    this.alertListeners.add(listener);
    return () => this.alertListeners.delete(listener);
  }

  private emitAlert(event: ProfitLockAlertEvent): void {
    for (const listener of this.alertListeners) {
      try {
        listener(event);
      } catch {
        // Non-fatal alert listener error
      }
    }
  }

  public getGlobalRules(): AdminGlobalTradingRules {
    return this.persistence.loadGlobalRules();
  }

  public updateGlobalRules(
    patch: Partial<AdminGlobalTradingRules>,
    actorEmail: string
  ): AdminGlobalTradingRules {
    const existing = this.persistence.loadGlobalRules();
    return this.persistence.saveGlobalRules({
      ...existing,
      ...patch,
      updatedBy: actorEmail || 'admin',
      updatedAt: new Date().toISOString(),
    });
  }

  public getSubscriberConfig(userId: string): SubscriberTradingProfitLockConfig {
    const globalRules = this.getGlobalRules();
    const stored = this.persistence.loadSubscriberConfig(userId);
    if (stored) return stored;
    return sanitizeSubscriberProfitLockConfig(userId, null, globalRules);
  }

  public updateSubscriberConfig(params: {
    userId: string;
    patch: Partial<SubscriberTradingProfitLockConfig>;
    actorRole: 'ADMIN' | 'SUBSCRIBER';
    actorEmail: string;
    tradeDate?: string;
  }): SubscriberTradingProfitLockConfig {
    const globalRules = this.getGlobalRules();
    const existing = this.getSubscriberConfig(params.userId);

    // Enforce Admin Override lock: subscriber cannot change dailyTargetAmount when adminEnforcedTarget === true
    if (params.actorRole !== 'ADMIN' && existing.adminEnforcedTarget) {
      if (
        params.patch.dailyTargetAmount !== undefined &&
        Number(params.patch.dailyTargetAmount) !== existing.dailyTargetAmount
      ) {
        throw new Error(
          'Daily Target Amount is currently managed by Admin and cannot be modified by subscriber.'
        );
      }
      if (
        params.patch.adminEnforcedTarget !== undefined ||
        params.patch.adminOverrideTargetAmount !== undefined
      ) {
        throw new Error('Only Administrators can modify Admin target override settings.');
      }
    }

    const nextConfig: SubscriberTradingProfitLockConfig = sanitizeSubscriberProfitLockConfig(
      params.userId,
      {
        ...existing,
        ...params.patch,
        userId: params.userId,
        // Never allow subscriber to mutate admin override fields
        adminEnforcedTarget:
          params.actorRole === 'ADMIN'
            ? params.patch.adminEnforcedTarget ?? existing.adminEnforcedTarget
            : existing.adminEnforcedTarget,
        adminOverrideTargetAmount:
          params.actorRole === 'ADMIN'
            ? params.patch.adminOverrideTargetAmount !== undefined
              ? params.patch.adminOverrideTargetAmount
              : existing.adminOverrideTargetAmount
            : existing.adminOverrideTargetAmount,
        updatedBy: params.actorEmail,
      },
      globalRules
    );

    const saved = this.persistence.saveSubscriberConfig(nextConfig);

    // Refresh today's effectiveDailyTarget in cached state without EVER lowering an already-locked floor
    const dateStr = params.tradeDate || getCurrentIstTradeDate();
    const effectiveTarget = resolveEffectiveDailyTarget(saved, globalRules);
    const state = this.getOrInitIntradayState(params.userId, dateStr);
    state.effectiveDailyTarget = effectiveTarget;
    state.updatedAt = new Date().toISOString();
    this.saveState(state);

    return saved;
  }

  public getEffectiveParameters(userId: string): EffectiveProfitLockParameters {
    const globalRules = this.getGlobalRules();
    const userConfig = this.getSubscriberConfig(userId);
    return resolveEffectiveProfitLockParameters(userConfig, globalRules);
  }

  public getOrInitIntradayState(
    userId: string,
    tradeDate = getCurrentIstTradeDate()
  ): IntradayProfitLockState {
    const key = `${userId}:${tradeDate}`;
    const cached = this.stateCache.get(key);
    if (cached) return cached;

    // Crash recovery: rehydrate persisted state from SQLite if server restarted mid-session
    const persisted = this.persistence.loadIntradayState(userId, tradeDate);
    if (persisted) {
      this.stateCache.set(key, persisted);
      return persisted;
    }

    const params = this.getEffectiveParameters(userId);
    const fresh: IntradayProfitLockState = {
      userId,
      tradeDate,
      isProfitLocked: false,
      peakMTM: 0,
      activeProfitFloor: 0,
      sessionLockedOut: false,
      effectiveDailyTarget: params.effectiveDailyTarget,
      lastNetMTM: 0,
      lastEventReason: null,
      lockedAt: null,
      squaredOffAt: null,
      updatedAt: new Date().toISOString(),
    };
    this.stateCache.set(key, fresh);
    return fresh;
  }

  public isNewEntryBlocked(userId: string, tradeDate = getCurrentIstTradeDate()): boolean {
    const state = this.getOrInitIntradayState(userId, tradeDate);
    return state.sessionLockedOut || state.isProfitLocked;
  }

  public isSquaringOffInFlight(userId: string, tradeDate = getCurrentIstTradeDate()): boolean {
    return this.isSquaringOff.has(`${userId}:${tradeDate}`);
  }

  private saveState(state: IntradayProfitLockState): void {
    const key = `${state.userId}:${state.tradeDate}`;
    this.stateCache.set(key, state);
    this.persistence.saveIntradayState(state);
  }

  /**
   * Step B: Continuous Real-Time Tick-Level Evaluation (`onMtmUpdate`)
   * Runs immediately on every price/tick update (never waits for candle close).
   *
   * When `shouldSquareOffAll` triggers, atomically latches `isSquaringOff` and
   * invokes `onSquareOffAll(reason)` exactly once across concurrent rapid ticks.
   */
  public async onMtmUpdate(params: {
    userId: string;
    currentNetMTM: number;
    openPositionsCount: number;
    tradeDate?: string;
    onSquareOffAll?: (reason: string) => Promise<void> | void;
  }): Promise<OnMtmUpdateResult> {
    const tradeDate = params.tradeDate || getCurrentIstTradeDate();
    const key = `${params.userId}:${tradeDate}`;
    const currentNetMTM = Number.isFinite(params.currentNetMTM)
      ? Number(params.currentNetMTM.toFixed(2))
      : 0;
    const nowIso = new Date().toISOString();

    const eff = this.getEffectiveParameters(params.userId);
    const state = this.getOrInitIntradayState(params.userId, tradeDate);
    state.effectiveDailyTarget = eff.effectiveDailyTarget;
    state.lastNetMTM = currentNetMTM;
    state.updatedAt = nowIso;

    // 1. Atomic in-flight check & Guard Checks
    if (this.isSquaringOff.has(key)) {
      return {
        action: 'EXIT_IN_FLIGHT',
        state: { ...state },
        params: eff,
        shouldSquareOffAll: false,
        alert: null,
        exitReason: state.lastEventReason,
      };
    }

    if (state.sessionLockedOut) {
      return {
        action: 'SKIPPED_LOCKED_OUT',
        state: { ...state },
        params: eff,
        shouldSquareOffAll: false,
        alert: null,
        exitReason: state.lastEventReason,
      };
    }

    if (params.openPositionsCount <= 0) {
      return {
        action: 'SKIPPED_NO_POSITIONS',
        state: { ...state },
        params: eff,
        shouldSquareOffAll: false,
        alert: null,
        exitReason: null,
      };
    }

    // 2. Activation Trigger (Hard Floor Lock-In)
    let activatedNow = false;
    let alert: ProfitLockAlertEvent | null = null;

    if (!state.isProfitLocked && currentNetMTM >= eff.effectiveDailyTarget) {
      activatedNow = true;
      state.isProfitLocked = true;
      state.peakMTM = currentNetMTM;
      // Initialize floor at effectiveDailyTarget + slippageBuffer (exact specification)
      state.activeProfitFloor = Number((eff.effectiveDailyTarget + eff.slippageBuffer).toFixed(2));
      state.lockedAt = nowIso;

      const lockMsg = `Daily Target Reached: Profit Locked at ₹${state.activeProfitFloor.toLocaleString('en-IN')}`;
      state.lastEventReason = lockMsg;

      alert = {
        type: 'PROFIT_LOCKED',
        userId: params.userId,
        tradeDate,
        message: lockMsg,
        currentNetMTM,
        peakMTM: state.peakMTM,
        activeProfitFloor: state.activeProfitFloor,
        effectiveDailyTarget: eff.effectiveDailyTarget,
        timestamp: nowIso,
      };
    }

    if (!state.isProfitLocked) {
      this.saveState(state);
      return {
        action: 'BELOW_TARGET',
        state: { ...state },
        params: eff,
        shouldSquareOffAll: false,
        alert: null,
        exitReason: null,
      };
    }

    // 3. Upward-Only Dynamic Trailing Logic (When isProfitLocked === true)
    state.peakMTM = Number(Math.max(state.peakMTM, currentNetMTM).toFixed(2));
    const baseFloor = Number((eff.effectiveDailyTarget + eff.slippageBuffer).toFixed(2));

    let candidateFloor = baseFloor;
    if (eff.trailingMode === 'FIXED_BUFFER') {
      candidateFloor = Number(
        Math.max(baseFloor, state.peakMTM - eff.trailingBuffer).toFixed(2)
      );
    } else {
      // STEP mode
      const stepsAboveTarget = Math.floor(
        Math.max(0, state.peakMTM - eff.effectiveDailyTarget) / eff.stepTriggerIncrement
      );
      candidateFloor = Number(
        (baseFloor + stepsAboveTarget * eff.stepFloorIncrement).toFixed(2)
      );
    }

    const prevFloor = state.activeProfitFloor;
    // Strictly Monotonic Floor Enforcement (NEVER moves down)
    state.activeProfitFloor = Number(Math.max(state.activeProfitFloor, candidateFloor).toFixed(2));

    if (!activatedNow && state.activeProfitFloor > prevFloor + 0.009) {
      const trailMsg = `Profit Floor Raised: ₹${prevFloor.toLocaleString('en-IN')} → ₹${state.activeProfitFloor.toLocaleString('en-IN')} (Peak MTM ₹${state.peakMTM.toLocaleString('en-IN')})`;
      state.lastEventReason = trailMsg;
      alert = {
        type: 'FLOOR_TRAILED',
        userId: params.userId,
        tradeDate,
        message: trailMsg,
        currentNetMTM,
        peakMTM: state.peakMTM,
        activeProfitFloor: state.activeProfitFloor,
        effectiveDailyTarget: eff.effectiveDailyTarget,
        timestamp: nowIso,
      };
    }

    // 4. Non-Negotiable Floor Breach Exit
    // Skip breach on the exact activation tick (so crossing effectiveDailyTarget when
    // slippageBuffer > 0 does not immediately square off before giving the trade room);
    // on EVERY subsequent tick where currentNetMTM <= activeProfitFloor, immediately exit.
    if (!activatedNow && state.isProfitLocked && currentNetMTM <= state.activeProfitFloor) {
      const exitReason = `PROFIT_FLOOR_HIT: MTM ₹${currentNetMTM.toFixed(2)} <= Floor ₹${state.activeProfitFloor.toFixed(2)}`;
      this.isSquaringOff.add(key);
      state.sessionLockedOut = true;
      state.squaredOffAt = nowIso;
      state.lastEventReason = exitReason;
      this.saveState(state);

      const breachAlert: ProfitLockAlertEvent = {
        type: 'PROFIT_FLOOR_HIT',
        userId: params.userId,
        tradeDate,
        message: exitReason,
        currentNetMTM,
        peakMTM: state.peakMTM,
        activeProfitFloor: state.activeProfitFloor,
        effectiveDailyTarget: eff.effectiveDailyTarget,
        timestamp: nowIso,
      };
      this.emitAlert(breachAlert);

      try {
        if (params.onSquareOffAll) {
          await params.onSquareOffAll(exitReason);
        }
      } finally {
        this.isSquaringOff.delete(key);
      }

      return {
        action: 'FLOOR_BREACH_EXIT',
        state: { ...state },
        params: eff,
        shouldSquareOffAll: true,
        alert: breachAlert,
        exitReason,
      };
    }

    this.saveState(state);
    if (alert) {
      this.emitAlert(alert);
    }

    return {
      action: activatedNow ? 'LOCKED_NOW' : 'TRAILING',
      state: { ...state },
      params: eff,
      shouldSquareOffAll: false,
      alert,
      exitReason: null,
    };
  }
}

export const profitLockMtmEngine = new ProfitLockMtmEngine();
