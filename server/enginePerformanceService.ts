import { getDb } from './db';
import {
  clearEngineCooldown,
  getEngineCooldownStatus,
  getGlobalRiskProtectionConfig,
  recordEngineTradeOutcome,
  updateGlobalRiskProtectionConfig,
} from './globalRiskProtectionService';

// ============================================================================
// PART B — Engine-by-Engine Performance History Dashboard + Auto-Pause Weak Engines
// Computes real closed-trade metrics directly from SQLite tables (zero mock data)
// and automatically switches underperforming engines from LIVE to PAPER mode.
// ============================================================================

export type EngineRecommendationStatus =
  | 'Recommended / Profitable'
  | 'Monitor'
  | 'Pause / Low Performance';

export type EngineKey =
  | 'qualified_stocks_options'
  | 'sensex_options_scalping'
  | 'precision_rules_engine'
  | 'directional_momentum'
  | 'high_vol_options_trail_sl'
  | 'nifty50_sector_options'
  | 'algo_engine'
  | 'tradingview_jay_ganesh_v3'
  | 'gamma_blast_engine';

export interface EnginePerformanceRow {
  engineKey: EngineKey;
  displayName: string;
  segment: string;
  totalTrades: number;
  totalWins: number;
  totalLosses: number;
  winRatePct: number; // [Wins / Total Trades] * 100
  netPnl: number;
  last20TradesCount: number;
  last20WinRatePct: number;
  last20ProfitFactor: number | null;
  recommendationStatus: EngineRecommendationStatus;
  isTopPerformer: boolean;
  executionMode: 'LIVE' | 'PAPER';
  autoPaused: boolean;
  autoPausedReason: string | null;
  cooldownActive: boolean;
  cooldownRemainingMin: number;
  consecutiveLosses: number;
  lastTradeAt: string | null;
}

export interface EnginePerformanceSummaryResponse {
  updatedAt: string;
  autoPauseWeakEngines: boolean;
  totalTradesAll: number;
  totalWinsAll: number;
  totalLossesAll: number;
  overallWinRatePct: number;
  overallNetPnl: number;
  recommendedCount: number;
  pausedCount: number;
  engines: EnginePerformanceRow[];
}

interface RawClosedTrade {
  pnl: number;
  tsMs: number;
  tsLabel: string | null;
}

interface EngineDescriptor {
  key: EngineKey;
  displayName: string;
  segment: string;
}

const ENGINE_DESCRIPTORS: EngineDescriptor[] = [
  {
    key: 'sensex_options_scalping',
    displayName: 'BSE SENSEX Options Scalping',
    segment: 'BFO',
  },
  {
    key: 'precision_rules_engine',
    displayName: 'Precision Rules Engine (VWAP/S-R/BOS)',
    segment: 'NFO / BFO',
  },
  {
    key: 'qualified_stocks_options',
    displayName: 'Qualified Stocks & F&O Options',
    segment: 'NFO / MCX',
  },
  {
    key: 'directional_momentum',
    displayName: 'Directional Momentum Engine',
    segment: 'NFO / EQ',
  },
  {
    key: 'high_vol_options_trail_sl',
    displayName: 'High-Volume Options Trail SL',
    segment: 'NFO',
  },
  {
    key: 'nifty50_sector_options',
    displayName: 'Nifty 50 Sector Options',
    segment: 'NFO',
  },
  {
    key: 'algo_engine',
    displayName: 'Core Algo Breakout Engine',
    segment: 'NFO',
  },
  {
    key: 'tradingview_jay_ganesh_v3',
    displayName: 'TradingView Jay-Ganesh V3 Webhook',
    segment: 'BFO / NFO / MCX',
  },
  {
    key: 'gamma_blast_engine',
    displayName: 'Gamma Blast Engine',
    segment: 'NFO / BFO',
  },
];

let perfTablesReady = false;
let algoHistoryGetter: (() => RawClosedTrade[]) | null = null;

export function registerAlgoEngineHistoryGetter(fn: () => RawClosedTrade[]): void {
  algoHistoryGetter = fn;
}

function ensurePerformanceTables(): void {
  if (perfTablesReady) return;
  try {
    const db = getDb();
    db.exec(`
      CREATE TABLE IF NOT EXISTS Engine_Auto_Pause_State (
        engine_key TEXT PRIMARY KEY,
        execution_mode TEXT NOT NULL DEFAULT 'LIVE',
        auto_paused INTEGER NOT NULL DEFAULT 0,
        auto_paused_reason TEXT,
        updated_by TEXT NOT NULL DEFAULT 'system',
        updated_at TEXT NOT NULL
      );
    `);
    perfTablesReady = true;
  } catch (err: any) {
    console.error(`[ENGINE_PERF][SQLITE_INIT] ${err?.message || err}`);
  }
}

function toTimestampMs(val: unknown): number {
  if (!val) return 0;
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  const parsed = Date.parse(String(val));
  return Number.isFinite(parsed) ? parsed : 0;
}

function safeQueryClosedTrades(sql: string, params: any[] = []): RawClosedTrade[] {
  try {
    const db = getDb();
    const rows = db.prepare(sql).all(...params) as Array<{ pnl?: any; ts?: any }>;
    return rows
      .map((r) => ({
        pnl: Number(r.pnl ?? 0),
        tsMs: toTimestampMs(r.ts),
        tsLabel: r.ts ? String(r.ts) : null,
      }))
      .filter((r) => Number.isFinite(r.pnl));
  } catch {
    return [];
  }
}

function loadClosedTradesForEngine(engineKey: EngineKey): RawClosedTrade[] {
  switch (engineKey) {
    case 'qualified_stocks_options':
      return safeQueryClosedTrades(
        `SELECT pnl, COALESCE(updated_at, created_at) AS ts
         FROM Subscriber_Trade_History
         WHERE COALESCE(is_archived_pre_reset, 0) = 0
           AND UPPER(COALESCE(trade_status, '')) NOT IN ('OPEN', 'PENDING', 'PENDING_BROKER', 'SKIPPED', 'REJECTED', '')
         ORDER BY COALESCE(updated_at, created_at) DESC
         LIMIT 500`
      );
    case 'sensex_options_scalping':
      return safeQueryClosedTrades(
        `SELECT net_pnl AS pnl, COALESCE(exit_time, entry_time, trade_date) AS ts
         FROM Sensex_Options_Trades
         WHERE UPPER(COALESCE(status, '')) IN ('CLOSED', 'TARGET_HIT', 'SL_HIT', 'TRAILING_SL_HIT', 'SQUARED_OFF', 'MANUAL_EXIT')
         ORDER BY COALESCE(exit_time, entry_time) DESC
         LIMIT 500`
      );
    case 'precision_rules_engine':
      return safeQueryClosedTrades(
        `SELECT total_pnl AS pnl, COALESCE(exit_time, entry_time, trade_date) AS ts
         FROM Precision_Engine_Trades
         WHERE UPPER(COALESCE(status, '')) NOT IN ('OPEN', 'PENDING', 'PENDING_BROKER', '')
         ORDER BY COALESCE(exit_time, entry_time) DESC
         LIMIT 500`
      );
    case 'directional_momentum':
      return safeQueryClosedTrades(
        `SELECT net_pnl AS pnl, COALESCE(exit_time, entry_time, trade_date) AS ts
         FROM Directional_Momentum_Trades
         WHERE UPPER(COALESCE(status, '')) NOT IN ('OPEN', 'PENDING', 'PENDING_BROKER', '')
         ORDER BY COALESCE(exit_time, entry_time) DESC
         LIMIT 500`
      );
    case 'high_vol_options_trail_sl':
      return safeQueryClosedTrades(
        `SELECT net_pnl AS pnl, COALESCE(exit_time, entry_time, trade_date) AS ts
         FROM High_Volume_Options_Trades
         WHERE UPPER(COALESCE(status, '')) NOT IN ('OPEN', 'PENDING', 'PENDING_BROKER', '')
         ORDER BY COALESCE(exit_time, entry_time) DESC
         LIMIT 500`
      );
    case 'nifty50_sector_options': {
      try {
        const db = getDb();
        const rows = db
          .prepare(
            `SELECT payload_json, updated_at
             FROM Nifty50_Sector_Options_Positions
             WHERE UPPER(COALESCE(status, '')) NOT IN ('OPEN', 'PENDING', '')
             ORDER BY updated_at DESC
             LIMIT 300`
          )
          .all() as Array<{ payload_json?: string; updated_at?: string }>;
        return rows
          .map((r) => {
            try {
              const p = JSON.parse(r.payload_json || '{}');
              const pnl = Number(p.netPnl ?? p.realizedPnl ?? p.pnl ?? 0);
              return {
                pnl: Number.isFinite(pnl) ? pnl : 0,
                tsMs: toTimestampMs(p.exitTime || r.updated_at),
                tsLabel: p.exitTime || r.updated_at || null,
              };
            } catch {
              return null;
            }
          })
          .filter((x): x is RawClosedTrade => Boolean(x));
      } catch {
        return [];
      }
    }
    case 'algo_engine':
      try {
        if (algoHistoryGetter) {
          return algoHistoryGetter().slice().sort((a, b) => b.tsMs - a.tsMs);
        }
      } catch {
        // Fallback empty
      }
      return [];
    case 'tradingview_jay_ganesh_v3': {
      // Closed webhook-attributed trades from Sensex/FO tables if tagged, else empty until broker fills settle
      const fromSensex = safeQueryClosedTrades(
        `SELECT net_pnl AS pnl, COALESCE(exit_time, entry_time, trade_date) AS ts
         FROM Sensex_Options_Trades
         WHERE UPPER(COALESCE(status, '')) IN ('CLOSED', 'TARGET_HIT', 'SL_HIT', 'TRAILING_SL_HIT', 'SQUARED_OFF', 'MANUAL_EXIT')
           AND LOWER(COALESCE(exit_reason, '') || ' ' || COALESCE(entry_reason, '')) LIKE '%webhook%'
         ORDER BY COALESCE(exit_time, entry_time) DESC
         LIMIT 200`
      );
      return fromSensex;
    }
    case 'gamma_blast_engine': {
      const fromTable = safeQueryClosedTrades(
        `SELECT realized_pnl AS pnl, COALESCE(exit_time, entry_time, closed_at) AS ts
         FROM Gamma_Blast_Closed_Trades
         WHERE engine_id = 'gamma_blast_engine'
         ORDER BY COALESCE(closed_at, exit_time, entry_time) DESC
         LIMIT 500`
      );
      if (fromTable.length > 0) return fromTable;
      // Fallback read from gamma_blast_state mirror if closed positions exist before dedicated table writes
      try {
        const db = getDb();
        const row = db
          .prepare(`SELECT value FROM gamma_blast_state WHERE key = 'positions' LIMIT 1`)
          .get() as { value?: string } | undefined;
        if (!row?.value) return [];
        const parsed = JSON.parse(row.value) as Array<Record<string, any>>;
        if (!Array.isArray(parsed)) return [];
        return parsed
          .filter(
            (p) =>
              p &&
              String(p.strategyTag || '').toUpperCase() === 'GAMMA_BLAST' &&
              String(p.status || '').toUpperCase() === 'CLOSED'
          )
          .map((p) => ({
            pnl: Number(p.pnl ?? 0),
            tsMs: toTimestampMs(p.closedAt || p.updatedAt || p.openedAt),
            tsLabel: String(p.closedAt || p.updatedAt || p.openedAt || '') || null,
          }))
          .filter((r) => Number.isFinite(r.pnl))
          .sort((a, b) => b.tsMs - a.tsMs);
      } catch {
        return [];
      }
    }
    default:
      return [];
  }
}

function getStoredModeRow(engineKey: EngineKey): {
  executionMode: 'LIVE' | 'PAPER';
  autoPaused: boolean;
  autoPausedReason: string | null;
} {
  ensurePerformanceTables();
  try {
    const db = getDb();
    const row = db
      .prepare(
        `SELECT execution_mode, auto_paused, auto_paused_reason FROM Engine_Auto_Pause_State WHERE engine_key = ? LIMIT 1`
      )
      .get(engineKey) as
      | { execution_mode?: string; auto_paused?: number; auto_paused_reason?: string | null }
      | undefined;
    if (row) {
      return {
        executionMode: row.execution_mode === 'PAPER' ? 'PAPER' : 'LIVE',
        autoPaused: Boolean(row.auto_paused),
        autoPausedReason: row.auto_paused_reason || null,
      };
    }
  } catch {
    // Default LIVE
  }
  return { executionMode: 'LIVE', autoPaused: false, autoPausedReason: null };
}

function saveEngineModeState(
  engineKey: EngineKey,
  executionMode: 'LIVE' | 'PAPER',
  autoPaused: boolean,
  reason: string | null,
  updatedBy: string
): void {
  ensurePerformanceTables();
  try {
    getDb()
      .prepare(
        `INSERT INTO Engine_Auto_Pause_State (engine_key, execution_mode, auto_paused, auto_paused_reason, updated_by, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(engine_key) DO UPDATE SET
           execution_mode = excluded.execution_mode,
           auto_paused = excluded.auto_paused,
           auto_paused_reason = excluded.auto_paused_reason,
           updated_by = excluded.updated_by,
           updated_at = excluded.updated_at`
      )
      .run(engineKey, executionMode, autoPaused ? 1 : 0, reason, updatedBy, new Date().toISOString());
  } catch (err: any) {
    console.error(`[ENGINE_PERF][SAVE_MODE_ERR] ${err?.message || err}`);
  }
}

export function isEnginePausedToPaper(engineKey: EngineKey): boolean {
  const row = getStoredModeRow(engineKey);
  return row.executionMode === 'PAPER';
}

export function setEngineModeByAdmin(
  engineKey: EngineKey,
  executionMode: 'LIVE' | 'PAPER',
  actorEmail: string
): EnginePerformanceSummaryResponse {
  const reason =
    executionMode === 'LIVE'
      ? null
      : `Manually switched to PAPER by ${actorEmail || 'admin'}.`;
  saveEngineModeState(engineKey, executionMode, false, reason, actorEmail || 'admin');
  if (executionMode === 'LIVE') {
    // Clearing consecutive loss cooldown when admin explicitly re-enables LIVE
    clearEngineCooldown(engineKey);
  }
  return getEnginePerformanceSummary({ applyAutoPause: false });
}

export function setAutoPauseWeakEnginesEnabled(
  enabled: boolean,
  actorEmail: string
): EnginePerformanceSummaryResponse {
  updateGlobalRiskProtectionConfig({ autoPauseWeakEngines: Boolean(enabled) }, actorEmail);
  return getEnginePerformanceSummary({ applyAutoPause: Boolean(enabled) });
}

/**
 * PART B.5: Called whenever ANY trade closes (including TSL exits, Breakeven exits, and 15:15 IST square-off).
 * Records consecutive loss cooldown (PART D.10) and re-evaluates weak engine auto-pause.
 */
export function notifyEngineTradeClosed(
  engineKey: EngineKey,
  pnl: number,
  isStopLoss: boolean
): void {
  try {
    recordEngineTradeOutcome(engineKey, pnl, isStopLoss);
    getEnginePerformanceSummary({ applyAutoPause: true });
  } catch (err: any) {
    console.error(`[ENGINE_PERF][ON_CLOSE_ERR] ${err?.message || err}`);
  }
}

export function getEnginePerformanceSummary(options?: {
  applyAutoPause?: boolean;
}): EnginePerformanceSummaryResponse {
  ensurePerformanceTables();
  const riskCfg = getGlobalRiskProtectionConfig();
  const shouldApplyAutoPause =
    options?.applyAutoPause !== undefined
      ? options.applyAutoPause && riskCfg.autoPauseWeakEngines
      : riskCfg.autoPauseWeakEngines;

  const rawRows: EnginePerformanceRow[] = [];
  let totalTradesAll = 0;
  let totalWinsAll = 0;
  let totalLossesAll = 0;
  let overallNetPnl = 0;

  for (const desc of ENGINE_DESCRIPTORS) {
    const trades = loadClosedTradesForEngine(desc.key);
    const totalTrades = trades.length;
    const totalWins = trades.filter((t) => t.pnl > 0).length;
    const totalLosses = trades.filter((t) => t.pnl <= 0).length;
    const winRatePct =
      totalTrades > 0 ? Number(((totalWins / totalTrades) * 100).toFixed(1)) : 0;
    const netPnl = Number(trades.reduce((acc, t) => acc + t.pnl, 0).toFixed(2));

    // Rolling last 20 trades for "Pause / Low Performance" check
    const last20 = trades.slice(0, 20);
    const last20Wins = last20.filter((t) => t.pnl > 0).length;
    const last20WinRatePct =
      last20.length > 0 ? Number(((last20Wins / last20.length) * 100).toFixed(1)) : 0;
    const grossProfit = last20.filter((t) => t.pnl > 0).reduce((s, t) => s + t.pnl, 0);
    const grossLossAbs = Math.abs(
      last20.filter((t) => t.pnl < 0).reduce((s, t) => s + t.pnl, 0)
    );
    const last20ProfitFactor =
      grossLossAbs > 0
        ? Number((grossProfit / grossLossAbs).toFixed(2))
        : grossProfit > 0
        ? 9.99
        : last20.length > 0
        ? 0
        : null;

    // PART B.4 Exact Recommendation Status Rules:
    // - "Recommended / Profitable" if Net P&L > 0 && Win Rate >= 65%
    // - "Pause / Low Performance" if >= 1 trade && (last20WinRate < 40% || last20ProfitFactor < 1.0)
    // - otherwise "Monitor"
    let recommendationStatus: EngineRecommendationStatus = 'Monitor';
    if (totalTrades > 0 && netPnl > 0 && winRatePct >= 65) {
      recommendationStatus = 'Recommended / Profitable';
    } else if (
      last20.length > 0 &&
      (last20WinRatePct < 40 || (last20ProfitFactor !== null && last20ProfitFactor < 1.0))
    ) {
      recommendationStatus = 'Pause / Low Performance';
    }

    let modeRow = getStoredModeRow(desc.key);

    // PART B.5: Auto-Pause Weak Engines from LIVE -> PAPER (until manually re-enabled by admin)
    if (
      shouldApplyAutoPause &&
      recommendationStatus === 'Pause / Low Performance' &&
      modeRow.executionMode === 'LIVE'
    ) {
      const pauseReason = `Auto-paused to PAPER: last ${last20.length} trades win rate ${last20WinRatePct}% / PF ${
        last20ProfitFactor ?? '0.00'
      }.`;
      saveEngineModeState(desc.key, 'PAPER', true, pauseReason, 'auto_pause_guard');
      modeRow = {
        executionMode: 'PAPER',
        autoPaused: true,
        autoPausedReason: pauseReason,
      };
    }

    const cooldown = getEngineCooldownStatus(desc.key);

    totalTradesAll += totalTrades;
    totalWinsAll += totalWins;
    totalLossesAll += totalLosses;
    overallNetPnl += netPnl;

    rawRows.push({
      engineKey: desc.key,
      displayName: desc.displayName,
      segment: desc.segment,
      totalTrades,
      totalWins,
      totalLosses,
      winRatePct,
      netPnl,
      last20TradesCount: last20.length,
      last20WinRatePct,
      last20ProfitFactor,
      recommendationStatus,
      isTopPerformer: false,
      executionMode: modeRow.executionMode,
      autoPaused: modeRow.autoPaused,
      autoPausedReason: modeRow.autoPausedReason,
      cooldownActive: cooldown.isCoolingDown,
      cooldownRemainingMin: cooldown.remainingMinutes,
      consecutiveLosses: cooldown.consecutiveLosses,
      lastTradeAt: trades[0]?.tsLabel || null,
    });
  }

  // Highlight top-performing / recommended engine(s)
  const positiveCandidates = rawRows.filter((e) => e.totalTrades > 0 && e.netPnl > 0);
  const topNetPnl =
    positiveCandidates.length > 0
      ? Math.max(...positiveCandidates.map((e) => e.netPnl))
      : 0;
  for (const row of rawRows) {
    if (
      row.recommendationStatus === 'Recommended / Profitable' ||
      (topNetPnl > 0 && row.netPnl === topNetPnl && row.winRatePct >= 50)
    ) {
      row.isTopPerformer = true;
    }
  }

  // Sort: Recommended first, then Monitor, then Pause, descending by netPnl
  const rankMap: Record<EngineRecommendationStatus, number> = {
    'Recommended / Profitable': 0,
    Monitor: 1,
    'Pause / Low Performance': 2,
  };
  rawRows.sort((a, b) => {
    if (rankMap[a.recommendationStatus] !== rankMap[b.recommendationStatus]) {
      return rankMap[a.recommendationStatus] - rankMap[b.recommendationStatus];
    }
    if (b.netPnl !== a.netPnl) return b.netPnl - a.netPnl;
    return b.winRatePct - a.winRatePct;
  });

  const overallWinRatePct =
    totalTradesAll > 0 ? Number(((totalWinsAll / totalTradesAll) * 100).toFixed(1)) : 0;

  return {
    updatedAt: new Date().toISOString(),
    autoPauseWeakEngines: riskCfg.autoPauseWeakEngines,
    totalTradesAll,
    totalWinsAll,
    totalLossesAll,
    overallWinRatePct,
    overallNetPnl: Number(overallNetPnl.toFixed(2)),
    recommendedCount: rawRows.filter((e) => e.recommendationStatus === 'Recommended / Profitable')
      .length,
    pausedCount: rawRows.filter((e) => e.executionMode === 'PAPER' || e.autoPaused).length,
    engines: rawRows,
  };
}
