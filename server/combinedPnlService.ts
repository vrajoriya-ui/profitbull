import { getDb } from './db';
import { foTradingEngine } from './foTradingEngine';
import { precisionTradingEngine } from './precisionTradingEngine';
import { algoEngine } from './algoEngine';
import { sensexOptionsEngine } from './sensexOptionsEngine';
import { directionalMomentumEngine } from './directionalMomentumEngine';
import { highVolumeOptionsEngine } from './highVolumeOptionsEngine';
import { nifty50SectorOptionsEngine } from './nifty50SectorOptionsEngine';
import { systemTradingConfigService } from './systemTradingConfigService';
import { evaluateProfitLockTsl } from './profitLockTslRule';
import { profitLockMtmEngine } from './profitLockMtmEngine';
import type {
  CombinedPortfolioPnlSummary,
  EnginePnlBreakdownItem,
} from '../src/types/scanner';

function getISTDateString(now = new Date()): string {
  const ist = new Date(now.getTime() + now.getTimezoneOffset() * 60000 + 330 * 60000);
  const y = ist.getFullYear();
  const m = String(ist.getMonth() + 1).padStart(2, '0');
  const d = String(ist.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function round2(n: number): number {
  return Number((Number.isFinite(n) ? n : 0).toFixed(2));
}

function resolveExecutionMode(modes: string[]): 'PAPER' | 'LIVE' | 'MIXED' {
  let hasLive = false;
  let hasPaper = false;
  for (const raw of modes) {
    const m = String(raw || '').toUpperCase();
    if (m.includes('LIVE')) hasLive = true;
    else if (m) hasPaper = true;
  }
  if (hasLive && hasPaper) return 'MIXED';
  if (hasLive) return 'LIVE';
  return 'PAPER';
}

function tableExists(tableName: string): boolean {
  try {
    const db = getDb();
    const row = db
      .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = ? LIMIT 1`)
      .get(tableName) as { name?: string } | undefined;
    return Boolean(row?.name);
  } catch {
    return false;
  }
}

class CombinedPnlService {
  private peakCombinedByScopeDate = new Map<string, number>();

  public getCombinedSummary(params: {
    scope: 'ADMIN_ALL' | 'SUBSCRIBER';
    subscriberId?: string;
    tradingDate?: string;
  }): CombinedPortfolioPnlSummary {
    const tradingDate = params.tradingDate || getISTDateString();
    const isSubscriber = params.scope === 'SUBSCRIBER' && Boolean(params.subscriberId);
    const subId = params.subscriberId || '';
    const db = getDb();
    const sysCfg = systemTradingConfigService.getConfig();
    const configReadiness = systemTradingConfigService.getConfigReadiness();
    const subEffectiveParams = isSubscriber
      ? profitLockMtmEngine.getEffectiveParameters(subId)
      : null;
    const dailyProfitTargetInr = subEffectiveParams
      ? Number(subEffectiveParams.effectiveDailyTarget || sysCfg.daily_profit_target_inr || 5000)
      : Number(sysCfg.daily_profit_target_inr || 5000);
    const dailyMaxLossInr = Number(sysCfg.daily_max_loss_inr || 1500);

    const engines: EnginePnlBreakdownItem[] = [];

    // ------------------------------------------------------------------------
    // 1. F&O Daily Options Engine (Subscriber_Trade_History + Daily_Trading_Sessions)
    // ------------------------------------------------------------------------
    try {
      const foCfg = foTradingEngine.getStrategyConfig(isSubscriber ? subId : undefined);
      let realized = 0;
      let unrealized = 0;
      let openCount = 0;
      let closedCount = 0;
      let profitProtectionActive = false;
      let protectedFloor: number | null = null;
      const modes: string[] = [];

      if (tableExists('Subscriber_Trade_History')) {
        const rows = isSubscriber
          ? (db
              .prepare(
                `SELECT trade_status, pnl, execution_mode, instrument_type, metadata_json
                 FROM Subscriber_Trade_History
                 WHERE subscriber_id = ? AND trade_date = ? AND is_archived_pre_reset = 0`
              )
              .all(subId, tradingDate) as any[])
          : (db
              .prepare(
                `SELECT trade_status, pnl, execution_mode, instrument_type, metadata_json
                 FROM Subscriber_Trade_History
                 WHERE trade_date = ? AND is_archived_pre_reset = 0`
              )
              .all(tradingDate) as any[]);

        for (const r of rows) {
          let meta: Record<string, any> | null = null;
          if (r.metadata_json) {
            try {
              meta = JSON.parse(r.metadata_json);
            } catch {
              meta = null;
            }
          }
          const isOption = r.instrument_type === 'ATM_OPTION';
          const pnl =
            isOption && meta && typeof meta.netPnl === 'number' && Number.isFinite(meta.netPnl)
              ? Number(meta.netPnl)
              : Number(r.pnl || 0);
          modes.push(String(r.execution_mode || 'PAPER_TRADING'));
          if (r.trade_status === 'OPEN') {
            openCount += 1;
            unrealized += pnl;
            if (meta?.profitProtectionTrailing) {
              profitProtectionActive = true;
            }
          } else {
            closedCount += 1;
            realized += pnl;
          }
        }
      }

      if (tableExists('Daily_Trading_Sessions')) {
        const sessRows = isSubscriber
          ? (db
              .prepare(
                `SELECT profit_protection_active, is_profit_locked, protected_min_profit_inr, active_profit_floor_inr
                 FROM Daily_Trading_Sessions
                 WHERE subscriber_id = ? AND trading_date = ?`
              )
              .all(subId, tradingDate) as any[])
          : (db
              .prepare(
                `SELECT profit_protection_active, is_profit_locked, protected_min_profit_inr, active_profit_floor_inr
                 FROM Daily_Trading_Sessions
                 WHERE trading_date = ?`
              )
              .all(tradingDate) as any[]);
        for (const sr of sessRows) {
          if (Number(sr.profit_protection_active || 0) === 1 || Number(sr.is_profit_locked || 0) === 1) {
            profitProtectionActive = true;
            const floor = Number(
              sr.active_profit_floor_inr ?? sr.protected_min_profit_inr ?? dailyProfitTargetInr
            );
            protectedFloor = protectedFloor === null ? floor : Math.max(protectedFloor, floor);
          }
        }
      }

      engines.push({
        engineId: 'fo_daily',
        engineName: 'F&O Daily Options Engine',
        shortLabel: 'F&O Options',
        isActive: Boolean(foCfg.isAutoEnabled),
        executionMode: resolveExecutionMode(modes),
        openPositionsCount: openCount,
        closedTradesCount: closedCount,
        realizedPnl: round2(realized),
        unrealizedPnl: round2(unrealized),
        netPnl: round2(realized + unrealized),
        profitProtectionActive,
        protectedFloorInr: profitProtectionActive ? protectedFloor ?? dailyProfitTargetInr : null,
        statusNote: profitProtectionActive
          ? 'Profit-Protection Trailing Active'
          : foCfg.isAutoEnabled
          ? 'Auto-Trading Armed'
          : 'Inactive / Standby',
      });
    } catch {
      engines.push({
        engineId: 'fo_daily',
        engineName: 'F&O Daily Options Engine',
        shortLabel: 'F&O Options',
        isActive: false,
        executionMode: 'PAPER',
        openPositionsCount: 0,
        closedTradesCount: 0,
        realizedPnl: 0,
        unrealizedPnl: 0,
        netPnl: 0,
        profitProtectionActive: false,
        protectedFloorInr: null,
        statusNote: 'Unavailable',
      });
    }

    // ------------------------------------------------------------------------
    // 2. Precision Rules Engine (Precision_Engine_Trades + Precision_Engine_Daily_State)
    // ------------------------------------------------------------------------
    try {
      const pCfg = precisionTradingEngine.getConfig();
      let realized = 0;
      let unrealized = 0;
      let openCount = 0;
      let closedCount = 0;
      let profitProtectionActive = false;
      let protectedFloor: number | null = null;
      const modes: string[] = [];

      if (tableExists('Precision_Engine_Trades')) {
        const rows = isSubscriber
          ? (db
              .prepare(
                `SELECT status, trading_mode, realized_partial_pnl, unrealized_pnl, total_pnl
                 FROM Precision_Engine_Trades
                 WHERE subscriber_id = ? AND trade_date = ? AND is_simulation = 0`
              )
              .all(subId, tradingDate) as any[])
          : (db
              .prepare(
                `SELECT status, trading_mode, realized_partial_pnl, unrealized_pnl, total_pnl
                 FROM Precision_Engine_Trades
                 WHERE trade_date = ? AND is_simulation = 0`
              )
              .all(tradingDate) as any[]);

        for (const r of rows) {
          modes.push(String(r.trading_mode || 'PAPER'));
          if (r.status === 'OPEN') {
            openCount += 1;
            realized += Number(r.realized_partial_pnl || 0);
            unrealized += Number(r.unrealized_pnl || 0);
          } else {
            closedCount += 1;
            realized += Number(r.total_pnl || 0);
          }
        }
      }

      if (tableExists('Precision_Engine_Daily_State')) {
        const dRows = isSubscriber
          ? (db
              .prepare(
                `SELECT profit_lock_armed, profit_lock_peak_pnl FROM Precision_Engine_Daily_State
                 WHERE subscriber_id = ? AND trade_date = ?`
              )
              .all(subId, tradingDate) as any[])
          : (db
              .prepare(
                `SELECT profit_lock_armed, profit_lock_peak_pnl FROM Precision_Engine_Daily_State
                 WHERE trade_date = ?`
              )
              .all(tradingDate) as any[]);
        for (const dr of dRows) {
          if (Number(dr.profit_lock_armed || 0) === 1) {
            profitProtectionActive = true;
            const peak = Number(dr.profit_lock_peak_pnl || 0);
            const floor =
              peak > dailyProfitTargetInr
                ? round2(
                    dailyProfitTargetInr +
                      ((peak - dailyProfitTargetInr) * (sysCfg.daily_profit_lock_protect_pct || 50)) / 100
                  )
                : dailyProfitTargetInr;
            protectedFloor = protectedFloor === null ? floor : Math.max(protectedFloor, floor);
          }
        }
      }

      engines.push({
        engineId: 'precision',
        engineName: 'Precision Rules Engine',
        shortLabel: 'Precision Engine',
        isActive: Boolean(pCfg.auto_trading_enabled),
        executionMode: resolveExecutionMode(modes),
        openPositionsCount: openCount,
        closedTradesCount: closedCount,
        realizedPnl: round2(realized),
        unrealizedPnl: round2(unrealized),
        netPnl: round2(realized + unrealized),
        profitProtectionActive,
        protectedFloorInr: profitProtectionActive ? protectedFloor ?? dailyProfitTargetInr : null,
        statusNote: profitProtectionActive
          ? 'Profit-Protection Floor Locked'
          : pCfg.auto_trading_enabled
          ? 'Auto-Trading Armed'
          : 'Inactive / Standby',
      });
    } catch {
      engines.push({
        engineId: 'precision',
        engineName: 'Precision Rules Engine',
        shortLabel: 'Precision Engine',
        isActive: false,
        executionMode: 'PAPER',
        openPositionsCount: 0,
        closedTradesCount: 0,
        realizedPnl: 0,
        unrealizedPnl: 0,
        netPnl: 0,
        profitProtectionActive: false,
        protectedFloorInr: null,
        statusNote: 'Unavailable',
      });
    }

    // ------------------------------------------------------------------------
    // 3. Core Breakout Algo Engine (in-memory admin-level engine)
    // ------------------------------------------------------------------------
    try {
      const algoState = algoEngine.getState();
      const pp = algoEngine.getProfitProtectionStatus();
      // Core Algo Engine runs as the platform engine; include on Admin scope
      const includeAlgoNumbers = !isSubscriber;
      const realized = includeAlgoNumbers ? round2(algoState.totalRealizedPnl) : 0;
      const unrealized = includeAlgoNumbers ? round2(algoState.totalUnrealizedPnl) : 0;
      const openCount = includeAlgoNumbers ? algoState.activePositions.length : 0;
      const closedCount = includeAlgoNumbers ? algoState.tradeHistory.length : 0;

      engines.push({
        engineId: 'algo_core',
        engineName: 'Core Breakout Algo Engine',
        shortLabel: 'Core Algo',
        isActive: Boolean(algoState.isEnabled),
        executionMode: algoState.executionMode === 'BROKER_LIVE' ? 'LIVE' : 'PAPER',
        openPositionsCount: openCount,
        closedTradesCount: closedCount,
        realizedPnl: realized,
        unrealizedPnl: unrealized,
        netPnl: round2(realized + unrealized),
        profitProtectionActive: includeAlgoNumbers && pp.profitProtectionActive,
        protectedFloorInr:
          includeAlgoNumbers && pp.profitProtectionActive ? pp.protectedFloorInr : null,
        statusNote: pp.profitProtectionActive
          ? `Trailing Floor ₹${pp.protectedFloorInr.toLocaleString('en-IN')}`
          : algoState.isEnabled
          ? 'Auto-Trading Armed'
          : 'Inactive / Standby',
      });
    } catch {
      engines.push({
        engineId: 'algo_core',
        engineName: 'Core Breakout Algo Engine',
        shortLabel: 'Core Algo',
        isActive: false,
        executionMode: 'PAPER',
        openPositionsCount: 0,
        closedTradesCount: 0,
        realizedPnl: 0,
        unrealizedPnl: 0,
        netPnl: 0,
        profitProtectionActive: false,
        protectedFloorInr: null,
        statusNote: 'Unavailable',
      });
    }

    // ------------------------------------------------------------------------
    // 4. BSE SENSEX Options Engine (Sensex_Options_Trades)
    // ------------------------------------------------------------------------
    try {
      const sCfg = sensexOptionsEngine.getConfig();
      const sPp = sensexOptionsEngine.getProfitProtectionState(tradingDate);
      let realized = 0;
      let unrealized = 0;
      let openCount = 0;
      let closedCount = 0;
      const modes: string[] = [];

      if (tableExists('Sensex_Options_Trades')) {
        const rows = isSubscriber
          ? (db
              .prepare(
                `SELECT status, execution_mode, net_pnl FROM Sensex_Options_Trades
                 WHERE subscriber_id = ? AND trade_date = ?`
              )
              .all(subId, tradingDate) as any[])
          : (db
              .prepare(
                `SELECT status, execution_mode, net_pnl FROM Sensex_Options_Trades
                 WHERE trade_date = ?`
              )
              .all(tradingDate) as any[]);

        for (const r of rows) {
          modes.push(String(r.execution_mode || 'PAPER'));
          const pnl = Number(r.net_pnl || 0);
          if (r.status === 'OPEN') {
            openCount += 1;
            unrealized += pnl;
          } else {
            closedCount += 1;
            realized += pnl;
          }
        }
      }

      engines.push({
        engineId: 'sensex',
        engineName: 'BSE SENSEX Options Engine',
        shortLabel: 'SENSEX Options',
        isActive: Boolean(sCfg.enabled),
        executionMode: resolveExecutionMode(modes),
        openPositionsCount: openCount,
        closedTradesCount: closedCount,
        realizedPnl: round2(realized),
        unrealizedPnl: round2(unrealized),
        netPnl: round2(realized + unrealized),
        profitProtectionActive: sPp.active && openCount > 0,
        protectedFloorInr: sPp.active && openCount > 0 ? sPp.floorInr : null,
        statusNote: sPp.active && openCount > 0
          ? 'Profit-Protection Trailing Active'
          : sCfg.enabled
          ? 'Auto-Trading Armed'
          : 'Inactive / Standby',
      });
    } catch {
      engines.push({
        engineId: 'sensex',
        engineName: 'BSE SENSEX Options Engine',
        shortLabel: 'SENSEX Options',
        isActive: false,
        executionMode: 'PAPER',
        openPositionsCount: 0,
        closedTradesCount: 0,
        realizedPnl: 0,
        unrealizedPnl: 0,
        netPnl: 0,
        profitProtectionActive: false,
        protectedFloorInr: null,
        statusNote: 'Unavailable',
      });
    }

    // ------------------------------------------------------------------------
    // 5. Directional Momentum Engine (Directional_Momentum_Trades)
    // ------------------------------------------------------------------------
    try {
      const dmCfg = directionalMomentumEngine.getConfig();
      const dmPp = directionalMomentumEngine.getProfitProtectionState(tradingDate);
      let realized = 0;
      let unrealized = 0;
      let openCount = 0;
      let closedCount = 0;
      const modes: string[] = [];

      if (tableExists('Directional_Momentum_Trades')) {
        const rows = isSubscriber
          ? (db
              .prepare(
                `SELECT status, execution_mode, net_pnl FROM Directional_Momentum_Trades
                 WHERE subscriber_id = ? AND trade_date = ?`
              )
              .all(subId, tradingDate) as any[])
          : (db
              .prepare(
                `SELECT status, execution_mode, net_pnl FROM Directional_Momentum_Trades
                 WHERE trade_date = ?`
              )
              .all(tradingDate) as any[]);

        for (const r of rows) {
          modes.push(String(r.execution_mode || 'PAPER'));
          const pnl = Number(r.net_pnl || 0);
          if (r.status === 'OPEN') {
            openCount += 1;
            unrealized += pnl;
          } else {
            closedCount += 1;
            realized += pnl;
          }
        }
      }

      engines.push({
        engineId: 'directional_momentum',
        engineName: 'Directional Momentum Engine',
        shortLabel: 'Momentum',
        isActive: Boolean(dmCfg.enabled && dmCfg.autoExecuteEnabled),
        executionMode: resolveExecutionMode(modes),
        openPositionsCount: openCount,
        closedTradesCount: closedCount,
        realizedPnl: round2(realized),
        unrealizedPnl: round2(unrealized),
        netPnl: round2(realized + unrealized),
        profitProtectionActive: dmPp.active && openCount > 0,
        protectedFloorInr: dmPp.active && openCount > 0 ? dmPp.floorInr : null,
        statusNote: dmPp.active && openCount > 0
          ? 'Profit-Protection Trailing Active'
          : dmCfg.autoExecuteEnabled
          ? 'Auto-Trading Armed'
          : 'Inactive / Standby',
      });
    } catch {
      engines.push({
        engineId: 'directional_momentum',
        engineName: 'Directional Momentum Engine',
        shortLabel: 'Momentum',
        isActive: false,
        executionMode: 'PAPER',
        openPositionsCount: 0,
        closedTradesCount: 0,
        realizedPnl: 0,
        unrealizedPnl: 0,
        netPnl: 0,
        profitProtectionActive: false,
        protectedFloorInr: null,
        statusNote: 'Unavailable',
      });
    }

    // ------------------------------------------------------------------------
    // 6. High-Volume Options Engine (High_Volume_Options_Trades)
    // ------------------------------------------------------------------------
    try {
      const hvCfg = highVolumeOptionsEngine.getConfig();
      const hvPp = highVolumeOptionsEngine.getProfitProtectionState(tradingDate);
      let realized = 0;
      let unrealized = 0;
      let openCount = 0;
      let closedCount = 0;
      const modes: string[] = [];

      if (tableExists('High_Volume_Options_Trades')) {
        const rows = isSubscriber
          ? (db
              .prepare(
                `SELECT status, execution_mode, net_pnl FROM High_Volume_Options_Trades
                 WHERE subscriber_id = ? AND trade_date = ?`
              )
              .all(subId, tradingDate) as any[])
          : (db
              .prepare(
                `SELECT status, execution_mode, net_pnl FROM High_Volume_Options_Trades
                 WHERE trade_date = ?`
              )
              .all(tradingDate) as any[]);

        for (const r of rows) {
          modes.push(String(r.execution_mode || 'PAPER'));
          const pnl = Number(r.net_pnl || 0);
          if (r.status === 'OPEN') {
            openCount += 1;
            unrealized += pnl;
          } else {
            closedCount += 1;
            realized += pnl;
          }
        }
      }

      engines.push({
        engineId: 'high_volume',
        engineName: 'High-Volume Options Engine',
        shortLabel: 'High-Volume',
        isActive: Boolean(hvCfg.enabled && hvCfg.autoExecuteEnabled),
        executionMode: resolveExecutionMode(modes),
        openPositionsCount: openCount,
        closedTradesCount: closedCount,
        realizedPnl: round2(realized),
        unrealizedPnl: round2(unrealized),
        netPnl: round2(realized + unrealized),
        profitProtectionActive: hvPp.active && openCount > 0,
        protectedFloorInr: hvPp.active && openCount > 0 ? hvPp.floorInr : null,
        statusNote: hvPp.active && openCount > 0
          ? 'Profit-Protection Trailing Active'
          : hvCfg.autoExecuteEnabled
          ? 'Auto-Trading Armed'
          : 'Inactive / Standby',
      });
    } catch {
      engines.push({
        engineId: 'high_volume',
        engineName: 'High-Volume Options Engine',
        shortLabel: 'High-Volume',
        isActive: false,
        executionMode: 'PAPER',
        openPositionsCount: 0,
        closedTradesCount: 0,
        realizedPnl: 0,
        unrealizedPnl: 0,
        netPnl: 0,
        profitProtectionActive: false,
        protectedFloorInr: null,
        statusNote: 'Unavailable',
      });
    }

    // ------------------------------------------------------------------------
    // 7. Nifty 50 Sector Options Engine (Nifty50_Sector_Options_Positions)
    // ------------------------------------------------------------------------
    try {
      const n50Cfg = nifty50SectorOptionsEngine.getConfig();
      let realized = 0;
      let unrealized = 0;
      let openCount = 0;
      let closedCount = 0;
      let profitProtectionActive = false;
      const modes: string[] = [];

      if (!isSubscriber && tableExists('Nifty50_Sector_Options_Positions')) {
        const rows = db
          .prepare(
            `SELECT status, payload_json FROM Nifty50_Sector_Options_Positions
             WHERE trade_date = ?`
          )
          .all(tradingDate) as Array<{ status: string; payload_json: string }>;

        for (const r of rows) {
          try {
            const p = JSON.parse(r.payload_json || '{}');
            modes.push(String(p.executionMode || 'PAPER'));
            const rPnl = Number(p.realizedPnlInr || 0);
            const uPnl = Number(p.unrealizedPnlInr || 0);
            if (r.status === 'OPEN' || r.status === 'PARTIAL_BOOKED_BE') {
              openCount += 1;
              realized += rPnl;
              unrealized += uPnl;
              if (p.breakevenSlActive || p.partialBookedAt2R) {
                profitProtectionActive = true;
              }
            } else {
              closedCount += 1;
              realized += Number(p.netPnlInr ?? rPnl);
            }
          } catch {
            // ignore malformed JSON
          }
        }
      }

      engines.push({
        engineId: 'nifty50_sector',
        engineName: 'Nifty 50 Sector Options Engine',
        shortLabel: 'Nifty 50 Sector',
        isActive: Boolean(n50Cfg.enabled),
        executionMode: resolveExecutionMode(modes),
        openPositionsCount: openCount,
        closedTradesCount: closedCount,
        realizedPnl: round2(realized),
        unrealizedPnl: round2(unrealized),
        netPnl: round2(realized + unrealized),
        profitProtectionActive,
        protectedFloorInr: profitProtectionActive ? dailyProfitTargetInr : null,
        statusNote: profitProtectionActive
          ? '2R Runner Trailing Active'
          : n50Cfg.enabled
          ? 'Auto-Trading Armed'
          : 'Inactive / Standby',
      });
    } catch {
      engines.push({
        engineId: 'nifty50_sector',
        engineName: 'Nifty 50 Sector Options Engine',
        shortLabel: 'Nifty 50 Sector',
        isActive: false,
        executionMode: 'PAPER',
        openPositionsCount: 0,
        closedTradesCount: 0,
        realizedPnl: 0,
        unrealizedPnl: 0,
        netPnl: 0,
        profitProtectionActive: false,
        protectedFloorInr: null,
        statusNote: 'Unavailable',
      });
    }

    const totalRealizedPnl = round2(engines.reduce((s, e) => s + e.realizedPnl, 0));
    const totalUnrealizedPnl = round2(engines.reduce((s, e) => s + e.unrealizedPnl, 0));
    const totalCombinedPnl = round2(totalRealizedPnl + totalUnrealizedPnl);
    const totalOpenPositions = engines.reduce((s, e) => s + e.openPositionsCount, 0);
    const totalClosedTrades = engines.reduce((s, e) => s + e.closedTradesCount, 0);
    const activeEnginesCount = engines.filter((e) => e.isActive).length;
    const inactiveEnginesCount = engines.length - activeEnginesCount;

    const peakKey = `${params.scope}:${subId}:${tradingDate}`;
    const prevPeak = this.peakCombinedByScopeDate.get(peakKey) ?? 0;
    const peakCombinedPnlInr = round2(Math.max(prevPeak, totalCombinedPnl));
    this.peakCombinedByScopeDate.set(peakKey, peakCombinedPnlInr);

    const anyEngineProtection = engines.some((e) => e.profitProtectionActive);
    const combinedTargetReached = peakCombinedPnlInr >= dailyProfitTargetInr;
    const profitProtectionModeActive = anyEngineProtection || (combinedTargetReached && totalOpenPositions > 0);
    const combinedLockEval = combinedTargetReached
      ? evaluateProfitLockTsl({
          currentMTM: totalCombinedPnl,
          state: {
            isProfitLocked: true,
            peakMTM: peakCombinedPnlInr,
            activeProfitFloor: dailyProfitTargetInr,
            isExiting: false,
          },
          config: {
            dailyTargetAmount: dailyProfitTargetInr,
            trailingMode: sysCfg.profit_trail_mode || 'STEP_TRAIL',
            trailStepTriggerInr: sysCfg.trail_step_trigger_inr ?? 1000,
            trailStepRaiseInr: sysCfg.trail_step_raise_inr ?? 500,
            trailingBufferInr: sysCfg.trailing_buffer_inr ?? 500,
            slippageBufferInr: sysCfg.slippage_buffer_inr ?? 50,
          },
          hasOpenPositions: totalOpenPositions > 0,
        })
      : null;
    const dynamicCombinedFloor = combinedLockEval ? combinedLockEval.activeProfitFloor : null;

    return {
      scope: params.scope,
      tradingDate,
      totalRealizedPnl,
      totalUnrealizedPnl,
      totalCombinedPnl,
      totalOpenPositions,
      totalClosedTrades,
      activeEnginesCount,
      inactiveEnginesCount,
      dailyProfitTargetInr,
      dailyMaxLossInr,
      profitProtectionModeActive,
      profitProtectionFloorInr: profitProtectionModeActive
        ? dynamicCombinedFloor ?? dailyProfitTargetInr
        : null,
      peakCombinedPnlInr,
      configReadiness,
      engines,
      updatedAt: new Date().toISOString(),
    };
  }
}

export const combinedPnlService = new CombinedPnlService();
