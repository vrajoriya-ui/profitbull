import crypto from 'node:crypto';
import { FieldValue } from 'firebase-admin/firestore';
import { getDb } from './db';
import { getAdminFirestore } from './firebaseAdminFirestore';
import {
  GlobalRiskProtectionConfig,
  getGlobalRiskProtectionConfig,
  getIstClockParts,
  updateGlobalRiskProtectionConfig,
} from './globalRiskProtectionService';
import {
  EngineKey,
  getEnginePerformanceSummary,
  setEngineModeByAdmin,
} from './enginePerformanceService';
import {
  TRADE_HISTORY_COLLECTION,
  getIstDayBoundsMs,
  parseTimestampMs,
  readClosedTradesFromFirestore,
  toDateIst,
} from './tradeHistoryFirestoreStore';

// ============================================================================
// WEEKLY LOSS-TRADE SELF-ANALYSIS & RULE OPTIMIZATION
// STRICT NON-DESTRUCTIVE & HUMAN-IN-THE-LOOP:
//   - Analysis only: NEVER auto-modifies live trading rules.
//   - Every proposal starts as PENDING_APPROVAL in Firestore (`weekly_rule_proposals`).
//   - Immutable Global Protections can NEVER be proposed, weakened, or removed.
//   - Minimum sample guardrail: >= 3 closed trades per engine/symbol before proposing.
//   - One-click rollback via `previousRuleSnapshot`.
// ============================================================================

export const WEEKLY_RULE_PROPOSALS_COLLECTION = 'weekly_rule_proposals';
export const MIN_CLOSED_TRADES_FOR_PROPOSAL = 3;
export const INSUFFICIENT_DATA_MESSAGE =
  'Insufficient closed trade data for rule recommendations this week.';

export type ProposalConfidence = 'HIGH' | 'MEDIUM' | 'LOW';
export type ProposalItemStatus = 'PENDING' | 'APPROVED' | 'REJECTED';
export type ProposalParentStatus =
  | 'PENDING_APPROVAL'
  | 'APPROVED'
  | 'REJECTED'
  | 'PARTIALLY_APPROVED';

export interface ProposedRuleChange {
  changeId: string;
  ruleId: string;
  engineKey: EngineKey | 'GLOBAL_RISK';
  engineName: string;
  symbol: string;
  field:
    | 'blockOpeningEndIst'
    | 'blockLunchChopEnabled'
    | 'requireTrendConfirmation'
    | 'consecutiveLossCooldownCount'
    | 'consecutiveLossCooldownMin'
    | 'slippageGuardPct'
    | 'breakevenTriggerPct'
    | 'engineExecutionMode';
  oldValue: string | number | boolean;
  proposedValue: string | number | boolean;
  reason: string;
  confidenceLevel: ProposalConfidence;
  status: ProposalItemStatus;
  reviewedBy?: string | null;
  reviewedAt?: string | null;
}

export interface PreviousRuleSnapshot {
  capturedAt: string;
  capturedBy: string;
  globalRiskConfig: GlobalRiskProtectionConfig;
  engineModes: Record<string, 'LIVE' | 'PAPER'>;
}

export interface WeeklyProposalAuditEntry {
  at: string;
  actor: string;
  action: 'CREATED' | 'APPROVE' | 'REJECT' | 'ROLLBACK';
  changeId?: string | null;
  detail: string;
}

export interface WeeklyRuleProposal {
  id: string;
  weekStart: string; // YYYY-MM-DD (IST)
  weekEnd: string; // YYYY-MM-DD (IST)
  createdAt: string; // ISO string for UI sorting/display
  manualRun: boolean;
  triggeredBy: string;
  totalTrades: number;
  totalWins: number;
  totalLosses: number;
  winningTrades?: number;
  losingTrades?: number;
  netPnL: number;
  netPnl?: number;
  winRate: number;
  sourceCollection?: string;
  insufficientData: boolean;
  noticeMessage: string | null;
  topLossPatterns: string[];
  proposedChanges: ProposedRuleChange[];
  breakdownByEngine: Array<{
    engineKey: string;
    engineName: string;
    trades: number;
    wins: number;
    losses: number;
    winRate: number;
    netPnL: number;
    grossProfit?: number;
    grossLoss?: number;
    profitFactor?: number;
  }>;
  breakdownBySymbol: Array<{
    symbol: string;
    trades: number;
    losses: number;
    netPnL: number;
  }>;
  breakdownByTimeWindow: Array<{
    window: string;
    trades: number;
    losses: number;
    netPnL: number;
  }>;
  breakdownByExitReason: Array<{
    exitReason: string;
    losses: number;
    lossPnL: number;
  }>;
  webhookSignalsReviewed: number;
  status: ProposalParentStatus;
  previousRuleSnapshot: PreviousRuleSnapshot | null;
  reviewedBy: string | null;
  reviewedAt: string | null;
  appliedAt: string | null;
  rolledBack: boolean;
  rolledBackAt: string | null;
  rolledBackBy: string | null;
  auditLog: WeeklyProposalAuditEntry[];
  storageBackend: 'FIRESTORE' | 'LOCAL_MIRROR';
}

export interface WeeklyAnalysisSettings {
  weekendAutoAnalysisEnabled: boolean;
  lastScheduledRunDateIst: string | null;
  updatedBy: string;
  updatedAt: string;
}

interface NormalizedClosedTrade {
  id: string;
  engineKey: EngineKey;
  engineName: string;
  symbol: string;
  exchange: string;
  pnl: number;
  entryTimeRaw: string;
  exitTimeRaw: string;
  exitTsMs: number;
  entryWindow: string;
  exitReason: string;
  signalMeta: string;
}

// STRICT IMMUTABLE PROTECTIONS BLOCKLIST (Hard fail-closed safeguard)
const IMMUTABLE_PROTECTED_FIELDS = new Set<string>([
  'tslAtrMultiplier',
  'tslFallbackPct',
  'tslFallbackPoints',
  'uncappedWinnersEnabled',
  'hardSquareOffTimeIst',
  'dailyMaxLossKillSwitchPct',
  'defaultCapitalInr',
  'emergencyStopActive',
  'autoPauseWeakEngines',
  'monotonicTsl',
  'trailingStopLoss',
  'fixedProfitCap',
  'takeProfitCap',
  'maxProfitCap',
  'hardSquareOff',
]);

// STRICT OPTIMIZABLE ALLOWLIST
const ALLOWED_OPTIMIZABLE_FIELDS = new Set<ProposedRuleChange['field']>([
  'blockOpeningEndIst',
  'blockLunchChopEnabled',
  'requireTrendConfirmation',
  'consecutiveLossCooldownCount',
  'consecutiveLossCooldownMin',
  'slippageGuardPct',
  'breakevenTriggerPct',
  'engineExecutionMode',
]);

const ENGINE_DISPLAY_NAMES: Record<EngineKey, string> = {
  sensex_options_scalping: 'BSE SENSEX Options Scalping',
  precision_rules_engine: 'Precision Rules Engine (VWAP/S-R/BOS)',
  qualified_stocks_options: 'Qualified Stocks & F&O Options',
  directional_momentum: 'Directional Momentum Engine',
  high_vol_options_trail_sl: 'High-Volume Options Trail SL',
  nifty50_sector_options: 'Nifty 50 Sector Options',
  algo_engine: 'Core Algo Breakout Engine',
  tradingview_jay_ganesh_v3: 'TradingView Jay-Ganesh V3 Webhook',
  gamma_blast_engine: 'Gamma Blast Engine',
};

let tablesInitialized = false;
let schedulerTimer: NodeJS.Timeout | null = null;

function ensureWeeklyTables(): void {
  if (tablesInitialized) return;
  try {
    const db = getDb();
    db.exec(`
      CREATE TABLE IF NOT EXISTS Weekly_Rule_Proposals (
        id TEXT PRIMARY KEY,
        created_at TEXT NOT NULL,
        status TEXT NOT NULL,
        payload_json TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_wrp_created_at
        ON Weekly_Rule_Proposals(created_at DESC);

      CREATE TABLE IF NOT EXISTS Weekly_Analysis_Settings (
        id TEXT PRIMARY KEY,
        weekend_auto_enabled INTEGER NOT NULL DEFAULT 1,
        last_scheduled_run_date_ist TEXT,
        updated_by TEXT NOT NULL DEFAULT 'system',
        updated_at TEXT NOT NULL
      );
    `);
    tablesInitialized = true;
  } catch (err: any) {
    console.error(`[WEEKLY_ANALYSIS][SQLITE_INIT] ${err?.message || err}`);
  }
}

function toMs(raw: unknown): number {
  return parseTimestampMs(raw);
}

function shiftIstDateDaysLocal(baseDateStr: string, daysDelta: number): string {
  const [y, m, d] = baseDateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, (m || 1) - 1, d || 1));
  dt.setUTCDate(dt.getUTCDate() + daysDelta);
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(dt.getUTCDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

function mapEngineStringToEngineKey(rawEngine: string, symbol: string): EngineKey {
  const e = String(rawEngine || '').toUpperCase().trim();
  const s = String(symbol || '').toUpperCase().trim();
  if (e.includes('GAMMA_BLAST') || e.includes('GAMMA BLAST')) {
    return 'gamma_blast_engine';
  }
  if (e.includes('WEBHOOK') || e.includes('JAY_GANESH') || e.includes('TVW')) {
    return 'tradingview_jay_ganesh_v3';
  }
  if (e.includes('SENSEX') || s.includes('SENSEX')) {
    return 'sensex_options_scalping';
  }
  if (e.includes('HIGH_VOL') || e.includes('HVO')) {
    return 'high_vol_options_trail_sl';
  }
  if (e.includes('DIRECTIONAL') || e.includes('MOMENTUM')) {
    return 'directional_momentum';
  }
  if (e.includes('PRECISION')) {
    return 'precision_rules_engine';
  }
  if (e.includes('NIFTY50') || e.includes('SECTOR')) {
    return 'nifty50_sector_options';
  }
  if (e.includes('FO_ENGINE') || e.includes('QUALIFIED')) {
    return 'qualified_stocks_options';
  }
  return 'algo_engine';
}

function normalizeSymbolLabel(rawSymbol: string, exchange: string): string {
  const s = String(rawSymbol || '').toUpperCase().trim();
  const ex = String(exchange || '').toUpperCase().trim();
  if (s.includes('NATURALGAS')) return 'MCX:NATURALGAS1!';
  if (s.includes('SENSEX')) return 'BSE:SENSEX';
  if (s.includes('BANKNIFTY')) return 'NSE:BANKNIFTY';
  if (s.includes('FINNIFTY')) return 'NSE:FINNIFTY';
  if (s.includes('NIFTY')) return 'NSE:NIFTY';
  if (ex && s) return `${ex}:${s.split(/\s+/)[0]}`;
  return s || 'UNKNOWN';
}

function classifyIstEntryWindow(rawTime: string, fallbackMs: number, exchange: string): string {
  let minutes = -1;
  // First try extracting HH:mm from ISO or clock string
  const hhmmMatch = String(rawTime || '').match(/\b([01]\d|2[0-3]):([0-5]\d)\b/);
  const isIsoUtc = /T\d{2}:\d{2}.*Z$/i.test(String(rawTime || ''));
  if (isIsoUtc || (!hhmmMatch && fallbackMs > 0)) {
    const ms = toMs(rawTime) || fallbackMs;
    if (ms > 0) {
      const ist = getIstClockParts(new Date(ms));
      minutes = ist.minutesOfDay;
    }
  } else if (hhmmMatch) {
    minutes = Number(hhmmMatch[1]) * 60 + Number(hhmmMatch[2]);
  } else if (fallbackMs > 0) {
    minutes = getIstClockParts(new Date(fallbackMs)).minutesOfDay;
  }

  if (minutes < 0) return 'Unknown Window';
  if (exchange.toUpperCase() === 'MCX' && minutes >= 15 * 60 + 30) {
    return '15:30–23:30 (MCX Evening)';
  }
  if (minutes < 10 * 60) return '09:15–10:00';
  if (minutes < 11 * 60 + 30) return '10:00–11:30';
  if (minutes < 13 * 60 + 30) return '11:30–13:30';
  if (minutes <= 15 * 60 + 30) return '13:30–15:15';
  return '15:30–23:30 (MCX Evening)';
}

function normalizeExitReason(rawReason: string | null | undefined, status: string, pnl: number): string {
  const combined = `${rawReason || ''} ${status || ''}`.toUpperCase();
  if (combined.includes('HARD') || combined.includes('15:15') || combined.includes('EOD') || combined.includes('SQUARE')) {
    return 'Hard Square-Off';
  }
  if (combined.includes('BREAKEVEN') || combined.includes('COST')) {
    return 'Breakeven SL';
  }
  if (combined.includes('TRAIL') || combined.includes('TSL')) {
    return 'Trailing SL';
  }
  if (combined.includes('SL_HIT') || combined.includes('STOP') || combined.includes('SL ')) {
    return 'Stop-Loss';
  }
  if (combined.includes('TARGET')) {
    return 'Target Hit';
  }
  if (combined.includes('MANUAL')) {
    return 'Manual Exit';
  }
  return pnl < 0 ? 'Stop-Loss / Adverse Exit' : 'Closed Profit';
}

function parseHhMmToMinutes(hhmm: string): number {
  const m = String(hhmm || '').match(/^(\d{2}):(\d{2})$/);
  if (!m) return -1;
  return Number(m[1]) * 60 + Number(m[2]);
}

function formatMinutesToHhMm(totalMins: number): string {
  const clamped = Math.max(0, Math.min(23 * 60 + 59, Math.round(totalMins)));
  const hh = String(Math.floor(clamped / 60)).padStart(2, '0');
  const mm = String(clamped % 60).padStart(2, '0');
  return `${hh}:${mm}`;
}

function assertMutableFieldAllowed(field: string): void {
  if (IMMUTABLE_PROTECTED_FIELDS.has(field)) {
    throw new Error(`Immutable global protection "${field}" cannot be modified by weekly proposals.`);
  }
  if (!ALLOWED_OPTIMIZABLE_FIELDS.has(field as ProposedRuleChange['field'])) {
    throw new Error(`Field "${field}" is not permitted for weekly rule optimization.`);
  }
}

function captureCurrentLiveSnapshot(actor: string): PreviousRuleSnapshot {
  const globalRiskConfig = getGlobalRiskProtectionConfig();
  const perf = getEnginePerformanceSummary({ applyAutoPause: false });
  const engineModes: Record<string, 'LIVE' | 'PAPER'> = {};
  for (const e of perf.engines) {
    engineModes[e.engineKey] = e.executionMode;
  }
  return {
    capturedAt: new Date().toISOString(),
    capturedBy: actor,
    globalRiskConfig,
    engineModes,
  };
}

async function loadClosedTradesLast7Days(
  windowStartMs: number,
  windowEndMs: number
): Promise<{
  trades: NormalizedClosedTrade[];
  rawFirestoreCount: number;
  legacyMergedCount: number;
  indexWarning: string | null;
}> {
  const db = getDb();
  const results: NormalizedClosedTrade[] = [];
  const seenIds = new Set<string>();

  const pushTrade = (t: NormalizedClosedTrade) => {
    const rawKey = t.id.replace(/^(sensex|prec|dm|hvo|sth)-/, '');
    if (seenIds.has(t.id) || seenIds.has(rawKey)) return;
    if (!Number.isFinite(t.pnl)) return;
    if (t.exitTsMs > 0 && (t.exitTsMs < windowStartMs || t.exitTsMs > windowEndMs)) {
      return;
    }
    seenIds.add(t.id);
    seenIds.add(rawKey);
    results.push(t);
  };

  // 0. PRIMARY AUTHORITATIVE SOURCE: Canonical Firestore `trade_history` (+ legacy `active_trades` merge)
  const fsRes = await readClosedTradesFromFirestore({
    startMs: windowStartMs,
    endMs: windowEndMs,
    limit: 1000,
    includeLegacyActiveTrades: true,
  });
  for (const doc of fsRes.trades) {
    const engineKey = mapEngineStringToEngineKey(doc.engine || doc.strategy, doc.symbol);
    pushTrade({
      id: doc.tradeId,
      engineKey,
      engineName: ENGINE_DISPLAY_NAMES[engineKey],
      symbol: normalizeSymbolLabel(doc.symbol, doc.exchange),
      exchange: doc.exchange,
      pnl: Number(doc.realizedPnl ?? 0),
      entryTimeRaw: doc.openedAt,
      exitTimeRaw: doc.closedAt,
      exitTsMs: doc.closedAtMs,
      entryWindow: classifyIstEntryWindow(doc.openedAt, doc.closedAtMs, doc.exchange),
      exitReason: normalizeExitReason(doc.exitReasonDetail || doc.exitReason, doc.originalStatus, doc.realizedPnl),
      signalMeta: `${doc.strategy} (${doc.executionMode})`,
    });
  }

  // 1. Sensex Options Trades
  try {
    const rows = db
      .prepare(
        `SELECT id, tradingsymbol, exchange, net_pnl, status, entry_time, exit_time, exit_reason, notes
         FROM Sensex_Options_Trades
         WHERE UPPER(COALESCE(status, '')) IN ('CLOSED', 'TARGET_HIT', 'SL_HIT', 'TRAILING_SL_HIT', 'SQUARED_OFF', 'MANUAL_EXIT')
         ORDER BY COALESCE(exit_time, entry_time) DESC
         LIMIT 500`
      )
      .all() as Array<Record<string, any>>;
    for (const r of rows) {
      const notesStr = String(r.notes || '').toLowerCase();
      const isWebhook =
        notesStr.includes('webhook') || String(r.exit_reason || '').toLowerCase().includes('webhook');
      const exitTsMs = toMs(r.exit_time) || toMs(r.entry_time);
      const ex = String(r.exchange || 'BFO');
      pushTrade({
        id: `sensex-${r.id}`,
        engineKey: isWebhook ? 'tradingview_jay_ganesh_v3' : 'sensex_options_scalping',
        engineName: isWebhook
          ? ENGINE_DISPLAY_NAMES.tradingview_jay_ganesh_v3
          : ENGINE_DISPLAY_NAMES.sensex_options_scalping,
        symbol: normalizeSymbolLabel(String(r.tradingsymbol || 'SENSEX'), ex),
        exchange: ex,
        pnl: Number(r.net_pnl ?? 0),
        entryTimeRaw: String(r.entry_time || ''),
        exitTimeRaw: String(r.exit_time || r.entry_time || ''),
        exitTsMs,
        entryWindow: classifyIstEntryWindow(String(r.entry_time || ''), exitTsMs, ex),
        exitReason: normalizeExitReason(r.exit_reason, String(r.status || ''), Number(r.net_pnl ?? 0)),
        signalMeta: String(r.notes || ''),
      });
    }
  } catch {
    // Table may not exist yet
  }

  // 2. Precision Rules Engine Trades
  try {
    const rows = db
      .prepare(
        `SELECT id, symbol, tradingsymbol, exchange, total_pnl, status, entry_time, exit_time, exit_reason, signal_score
         FROM Precision_Engine_Trades
         WHERE UPPER(COALESCE(status, '')) NOT IN ('OPEN', 'PENDING', 'PENDING_BROKER', '')
         ORDER BY COALESCE(exit_time, entry_time) DESC
         LIMIT 500`
      )
      .all() as Array<Record<string, any>>;
    for (const r of rows) {
      const exitTsMs = toMs(r.exit_time) || toMs(r.entry_time);
      const ex = String(r.exchange || 'NFO');
      pushTrade({
        id: `prec-${r.id}`,
        engineKey: 'precision_rules_engine',
        engineName: ENGINE_DISPLAY_NAMES.precision_rules_engine,
        symbol: normalizeSymbolLabel(String(r.symbol || r.tradingsymbol || ''), ex),
        exchange: ex,
        pnl: Number(r.total_pnl ?? 0),
        entryTimeRaw: String(r.entry_time || ''),
        exitTimeRaw: String(r.exit_time || r.entry_time || ''),
        exitTsMs,
        entryWindow: classifyIstEntryWindow(String(r.entry_time || ''), exitTsMs, ex),
        exitReason: normalizeExitReason(r.exit_reason, String(r.status || ''), Number(r.total_pnl ?? 0)),
        signalMeta: r.signal_score ? `score=${r.signal_score}` : '',
      });
    }
  } catch {
    // Table may not exist yet
  }

  // 3. Directional Momentum Trades
  try {
    const rows = db
      .prepare(
        `SELECT id, symbol, tradingsymbol, exchange, net_pnl, status, entry_time, exit_time, exit_reason
         FROM Directional_Momentum_Trades
         WHERE UPPER(COALESCE(status, '')) NOT IN ('OPEN', 'PENDING', 'PENDING_BROKER', '')
         ORDER BY COALESCE(exit_time, entry_time) DESC
         LIMIT 500`
      )
      .all() as Array<Record<string, any>>;
    for (const r of rows) {
      const exitTsMs = toMs(r.exit_time) || toMs(r.entry_time);
      const ex = String(r.exchange || 'NFO');
      pushTrade({
        id: `dm-${r.id}`,
        engineKey: 'directional_momentum',
        engineName: ENGINE_DISPLAY_NAMES.directional_momentum,
        symbol: normalizeSymbolLabel(String(r.symbol || r.tradingsymbol || ''), ex),
        exchange: ex,
        pnl: Number(r.net_pnl ?? 0),
        entryTimeRaw: String(r.entry_time || ''),
        exitTimeRaw: String(r.exit_time || r.entry_time || ''),
        exitTsMs,
        entryWindow: classifyIstEntryWindow(String(r.entry_time || ''), exitTsMs, ex),
        exitReason: normalizeExitReason(r.exit_reason, String(r.status || ''), Number(r.net_pnl ?? 0)),
        signalMeta: '',
      });
    }
  } catch {
    // Table may not exist yet
  }

  // 4. High Volume Options Trades
  try {
    const rows = db
      .prepare(
        `SELECT id, symbol, tradingsymbol, exchange, net_pnl, status, entry_time, exit_time, exit_reason
         FROM High_Volume_Options_Trades
         WHERE UPPER(COALESCE(status, '')) NOT IN ('OPEN', 'PENDING', 'PENDING_BROKER', '')
         ORDER BY COALESCE(exit_time, entry_time) DESC
         LIMIT 500`
      )
      .all() as Array<Record<string, any>>;
    for (const r of rows) {
      const exitTsMs = toMs(r.exit_time) || toMs(r.entry_time);
      const ex = String(r.exchange || 'NFO');
      pushTrade({
        id: `hvo-${r.id}`,
        engineKey: 'high_vol_options_trail_sl',
        engineName: ENGINE_DISPLAY_NAMES.high_vol_options_trail_sl,
        symbol: normalizeSymbolLabel(String(r.symbol || r.tradingsymbol || ''), ex),
        exchange: ex,
        pnl: Number(r.net_pnl ?? 0),
        entryTimeRaw: String(r.entry_time || ''),
        exitTimeRaw: String(r.exit_time || r.entry_time || ''),
        exitTsMs,
        entryWindow: classifyIstEntryWindow(String(r.entry_time || ''), exitTsMs, ex),
        exitReason: normalizeExitReason(r.exit_reason, String(r.status || ''), Number(r.net_pnl ?? 0)),
        signalMeta: '',
      });
    }
  } catch {
    // Table may not exist yet
  }

  // 5. Subscriber_Trade_History (Qualified Stocks / Options / MCX / Webhook)
  try {
    const rows = db
      .prepare(
        `SELECT id, symbol, option_symbol, stock_name, pnl, trade_date, trade_time, trade_status, metadata_json, created_at, updated_at
         FROM Subscriber_Trade_History
         WHERE COALESCE(is_archived_pre_reset, 0) = 0
           AND UPPER(COALESCE(trade_status, '')) NOT IN ('OPEN', 'PENDING', 'PENDING_BROKER', 'SKIPPED', 'REJECTED', 'DRY_RUN', 'TEST', '')
         ORDER BY COALESCE(updated_at, created_at) DESC
         LIMIT 800`
      )
      .all() as Array<Record<string, any>>;
    for (const r of rows) {
      const exitTsMs = toMs(r.updated_at) || toMs(r.created_at) || toMs(r.trade_date);
      let metaObj: Record<string, any> = {};
      try {
        if (r.metadata_json) metaObj = JSON.parse(String(r.metadata_json));
      } catch {
        // Ignore malformed metadata JSON
      }
      const rawExchange = String(
        metaObj.exchange || (String(r.symbol || '').toUpperCase().includes('NATURALGAS') ? 'MCX' : 'NFO')
      );
      const isWebhook =
        String(metaObj.source || '').toLowerCase().includes('webhook') ||
        String(r.stock_name || '').toLowerCase().includes('jay-ganesh');
      pushTrade({
        id: `sth-${r.id}`,
        engineKey: isWebhook ? 'tradingview_jay_ganesh_v3' : 'qualified_stocks_options',
        engineName: isWebhook
          ? ENGINE_DISPLAY_NAMES.tradingview_jay_ganesh_v3
          : ENGINE_DISPLAY_NAMES.qualified_stocks_options,
        symbol: normalizeSymbolLabel(String(r.symbol || r.option_symbol || ''), rawExchange),
        exchange: rawExchange,
        pnl: Number(r.pnl ?? 0),
        entryTimeRaw: String(r.trade_time || r.created_at || ''),
        exitTimeRaw: String(r.updated_at || r.created_at || ''),
        exitTsMs,
        entryWindow: classifyIstEntryWindow(String(r.trade_time || r.created_at || ''), exitTsMs, rawExchange),
        exitReason: normalizeExitReason(
          String(metaObj.exitReason || metaObj.exit_reason || ''),
          String(r.trade_status || ''),
          Number(r.pnl ?? 0)
        ),
        signalMeta: String(metaObj.strategy || metaObj.signalReason || ''),
      });
    }
  } catch {
    // Table may not exist yet
  }

  // 6. Gamma_Blast_Closed_Trades (Isolated Gamma Blast Engine)
  try {
    const gbRows = db
      .prepare(
        `SELECT id, segment, symbol, entry_time, exit_time, closed_at, realized_pnl, exit_reason
         FROM Gamma_Blast_Closed_Trades
         ORDER BY closed_at DESC
         LIMIT 500`
      )
      .all() as Array<Record<string, any>>;
    for (const r of gbRows) {
      const exitTsMs = toMs(r.closed_at) || toMs(r.exit_time);
      const ex = String(r.segment || 'NFO').toUpperCase();
      pushTrade({
        id: String(r.id || `gb-${exitTsMs}`),
        engineKey: 'gamma_blast_engine',
        engineName: ENGINE_DISPLAY_NAMES.gamma_blast_engine,
        symbol: normalizeSymbolLabel(String(r.symbol || ''), ex),
        exchange: ex,
        pnl: Number(r.realized_pnl ?? 0),
        entryTimeRaw: String(r.entry_time || ''),
        exitTimeRaw: String(r.exit_time || r.closed_at || ''),
        exitTsMs,
        entryWindow: classifyIstEntryWindow(String(r.entry_time || ''), exitTsMs, ex),
        exitReason: normalizeExitReason(String(r.exit_reason || ''), 'CLOSED', Number(r.realized_pnl ?? 0)),
        signalMeta: 'GAMMA_BLAST',
      });
    }
  } catch {
    // Table may not exist yet
  }

  return {
    trades: results,
    rawFirestoreCount: fsRes.rawCount,
    legacyMergedCount: fsRes.legacyMergedCount,
    indexWarning: fsRes.indexWarning,
  };
}

async function readWebhookSignalsMetaReadOnly(windowStartMs: number): Promise<{
  count: number;
  slippageBlocks: number;
  trendBlocks: number;
  noTradeZoneBlocks: number;
}> {
  let count = 0;
  let slippageBlocks = 0;
  let trendBlocks = 0;
  let noTradeZoneBlocks = 0;
  try {
    const db = getAdminFirestore();
    const snap = await db
      .collection('webhook_logs')
      .orderBy('createdAtMs', 'desc')
      .limit(150)
      .get();
    for (const docSnap of snap.docs) {
      const d = (docSnap.data() || {}) as Record<string, any>;
      if (d.isTest || d.dryRun) continue;
      const ms = Number(d.createdAtMs || 0);
      if (ms > 0 && ms < windowStartMs) continue;
      count += 1;
      const reason = String(d.errorReason || d.rejectionReason || d.status || '').toUpperCase();
      if (reason.includes('SLIPPAGE')) slippageBlocks += 1;
      if (reason.includes('TREND') || reason.includes('SIDEWAYS') || reason.includes('ADX')) trendBlocks += 1;
      if (reason.includes('NO_TRADE_ZONE') || reason.includes('CHOP') || reason.includes('OPENING')) {
        noTradeZoneBlocks += 1;
      }
    }
  } catch {
    // Strictly read-only & non-fatal when preview lacks Firestore Admin IAM
  }
  return { count, slippageBlocks, trendBlocks, noTradeZoneBlocks };
}

function persistProposalLocal(proposal: WeeklyRuleProposal): void {
  ensureWeeklyTables();
  try {
    getDb()
      .prepare(
        `INSERT INTO Weekly_Rule_Proposals (id, created_at, status, payload_json)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           status = excluded.status,
           payload_json = excluded.payload_json`
      )
      .run(proposal.id, proposal.createdAt, proposal.status, JSON.stringify(proposal));
  } catch (err: any) {
    console.error(`[WEEKLY_ANALYSIS][LOCAL_SAVE_ERR] ${err?.message || err}`);
  }
}

async function persistProposalToFirestore(proposal: WeeklyRuleProposal): Promise<'FIRESTORE' | 'LOCAL_MIRROR'> {
  try {
    const db = getAdminFirestore();
    const docRef = db.collection(WEEKLY_RULE_PROPOSALS_COLLECTION).doc(proposal.id);
    const payload = {
      ...proposal,
      storageBackend: 'FIRESTORE' as const,
      createdAtServer: FieldValue.serverTimestamp(),
      updatedAtServer: FieldValue.serverTimestamp(),
    };
    await docRef.set(payload, { merge: true });
    const synced: WeeklyRuleProposal = { ...proposal, storageBackend: 'FIRESTORE' };
    persistProposalLocal(synced);
    return 'FIRESTORE';
  } catch (err: any) {
    console.warn(`[WEEKLY_ANALYSIS][FIRESTORE_MIRROR_FALLBACK] ${err?.message || err}`);
    persistProposalLocal({ ...proposal, storageBackend: 'LOCAL_MIRROR' });
    return 'LOCAL_MIRROR';
  }
}

function readProposalLocal(proposalId: string): WeeklyRuleProposal | null {
  ensureWeeklyTables();
  try {
    const row = getDb()
      .prepare(`SELECT payload_json FROM Weekly_Rule_Proposals WHERE id = ? LIMIT 1`)
      .get(proposalId) as { payload_json?: string } | undefined;
    if (!row?.payload_json) return null;
    return JSON.parse(row.payload_json) as WeeklyRuleProposal;
  } catch {
    return null;
  }
}

async function loadProposalById(proposalId: string): Promise<WeeklyRuleProposal | null> {
  try {
    const db = getAdminFirestore();
    const snap = await db.collection(WEEKLY_RULE_PROPOSALS_COLLECTION).doc(proposalId).get();
    if (snap.exists) {
      const data = snap.data() as Record<string, any>;
      const { createdAtServer: _c, updatedAtServer: _u, ...rest } = data;
      return rest as WeeklyRuleProposal;
    }
  } catch {
    // Fallback to local mirror
  }
  return readProposalLocal(proposalId);
}

export async function listWeeklyRuleProposals(limitCount = 12): Promise<WeeklyRuleProposal[]> {
  const safeLimit = Math.max(1, Math.min(30, Math.floor(limitCount)));
  const merged = new Map<string, WeeklyRuleProposal>();

  // Local mirror first
  ensureWeeklyTables();
  try {
    const rows = getDb()
      .prepare(`SELECT payload_json FROM Weekly_Rule_Proposals ORDER BY created_at DESC LIMIT ?`)
      .all(safeLimit) as Array<{ payload_json?: string }>;
    for (const r of rows) {
      if (!r.payload_json) continue;
      const p = JSON.parse(r.payload_json) as WeeklyRuleProposal;
      if (p?.id) merged.set(p.id, p);
    }
  } catch {
    // Ignore local read error
  }

  // Firestore authoritative overlay
  try {
    const db = getAdminFirestore();
    const snap = await db
      .collection(WEEKLY_RULE_PROPOSALS_COLLECTION)
      .orderBy('createdAt', 'desc')
      .limit(safeLimit)
      .get();
    for (const docSnap of snap.docs) {
      const data = docSnap.data() as Record<string, any>;
      const { createdAtServer: _c, updatedAtServer: _u, ...rest } = data;
      if (rest?.id) merged.set(String(rest.id), rest as WeeklyRuleProposal);
    }
  } catch {
    // Preview environment fallback
  }

  return Array.from(merged.values())
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
    .slice(0, safeLimit);
}

export function getWeeklyAnalysisSettings(): WeeklyAnalysisSettings {
  ensureWeeklyTables();
  try {
    const row = getDb()
      .prepare(
        `SELECT weekend_auto_enabled, last_scheduled_run_date_ist, updated_by, updated_at
         FROM Weekly_Analysis_Settings WHERE id = 'default' LIMIT 1`
      )
      .get() as
      | {
          weekend_auto_enabled?: number;
          last_scheduled_run_date_ist?: string | null;
          updated_by?: string;
          updated_at?: string;
        }
      | undefined;
    if (row) {
      return {
        weekendAutoAnalysisEnabled: Boolean(row.weekend_auto_enabled),
        lastScheduledRunDateIst: row.last_scheduled_run_date_ist || null,
        updatedBy: row.updated_by || 'system',
        updatedAt: row.updated_at || new Date().toISOString(),
      };
    }
  } catch {
    // Default ON (analysis-only, never auto-applies)
  }
  return {
    weekendAutoAnalysisEnabled: true,
    lastScheduledRunDateIst: null,
    updatedBy: 'system',
    updatedAt: new Date(0).toISOString(),
  };
}

export function updateWeeklyAnalysisSettings(
  patch: { weekendAutoAnalysisEnabled?: boolean; lastScheduledRunDateIst?: string | null },
  updatedBy: string
): WeeklyAnalysisSettings {
  ensureWeeklyTables();
  const current = getWeeklyAnalysisSettings();
  const next: WeeklyAnalysisSettings = {
    weekendAutoAnalysisEnabled:
      typeof patch.weekendAutoAnalysisEnabled === 'boolean'
        ? patch.weekendAutoAnalysisEnabled
        : current.weekendAutoAnalysisEnabled,
    lastScheduledRunDateIst:
      patch.lastScheduledRunDateIst !== undefined
        ? patch.lastScheduledRunDateIst
        : current.lastScheduledRunDateIst,
    updatedBy: updatedBy || 'admin',
    updatedAt: new Date().toISOString(),
  };
  try {
    getDb()
      .prepare(
        `INSERT INTO Weekly_Analysis_Settings (id, weekend_auto_enabled, last_scheduled_run_date_ist, updated_by, updated_at)
         VALUES ('default', ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           weekend_auto_enabled = excluded.weekend_auto_enabled,
           last_scheduled_run_date_ist = excluded.last_scheduled_run_date_ist,
           updated_by = excluded.updated_by,
           updated_at = excluded.updated_at`
      )
      .run(
        next.weekendAutoAnalysisEnabled ? 1 : 0,
        next.lastScheduledRunDateIst,
        next.updatedBy,
        next.updatedAt
      );
  } catch (err: any) {
    console.error(`[WEEKLY_ANALYSIS][SETTINGS_SAVE_ERR] ${err?.message || err}`);
  }
  return next;
}

function makeChangeId(prefix: string): string {
  return `chg_${prefix}_${crypto.randomBytes(3).toString('hex')}`;
}

export async function runWeeklyLossAnalysis(options?: {
  manualRun?: boolean;
  triggeredBy?: string;
  windowMode?: 'ROLLING_7D' | 'MON_FRI';
}): Promise<WeeklyRuleProposal> {
  const now = new Date();
  const todayIst = toDateIst(now.getTime());
  let weekEnd = todayIst;
  let weekStart = shiftIstDateDaysLocal(weekEnd, -7);
  if (options?.windowMode === 'MON_FRI') {
    const [y, m, d] = todayIst.split('-').map(Number);
    const utcDay = new Date(Date.UTC(y, (m || 1) - 1, d || 1)).getUTCDay(); // 0=Sun..6=Sat
    const daysSinceMonday = utcDay === 0 ? 6 : utcDay - 1;
    weekStart = shiftIstDateDaysLocal(todayIst, -daysSinceMonday);
    weekEnd = shiftIstDateDaysLocal(weekStart, 4); // Mon -> Fri
  }
  // Inclusive full IST calendar days: weekStart 00:00:00.000 IST -> weekEnd 23:59:59.999 IST
  const windowStartMs = getIstDayBoundsMs(weekStart).startMs;
  const windowEndMs = getIstDayBoundsMs(weekEnd).endMs;
  const manualRun = Boolean(options?.manualRun);
  const triggeredBy = String(options?.triggeredBy || 'admin').slice(0, 120);

  const loaded = await loadClosedTradesLast7Days(windowStartMs, windowEndMs);
  const trades = loaded.trades;
  const webhookMeta = await readWebhookSignalsMetaReadOnly(windowStartMs);
  const liveCfg = getGlobalRiskProtectionConfig();
  const perf = getEnginePerformanceSummary({ applyAutoPause: false });
  const engineModeMap = new Map<string, 'LIVE' | 'PAPER'>();
  for (const row of perf.engines) engineModeMap.set(row.engineKey, row.executionMode);

  const totalTrades = trades.length;
  const totalWins = trades.filter((t) => t.pnl > 0).length;
  const totalLosses = trades.filter((t) => t.pnl <= 0).length;
  const netPnL = Number(trades.reduce((s, t) => s + t.pnl, 0).toFixed(2));
  const winRate = totalTrades > 0 ? Number(((totalWins / totalTrades) * 100).toFixed(1)) : 0;

  console.log(
    `[WEEKLY_ANALYSIS] collection=${TRADE_HISTORY_COLLECTION} rangeIST=${weekStart}..${weekEnd} rawDocs=${loaded.rawFirestoreCount} legacyMerged=${loaded.legacyMergedCount} matchedClosed=${totalTrades} winningTrades=${totalWins} losingTrades=${totalLosses} winRate=${winRate}% netPnl=${netPnL.toFixed(2)}${loaded.indexWarning ? ' indexWarning=YES' : ''}`
  );

  // Groupings
  const byEngineMap = new Map<
    EngineKey,
    {
      engineName: string;
      trades: number;
      wins: number;
      losses: number;
      netPnL: number;
      grossProfit: number;
      grossLoss: number;
    }
  >();
  const bySymbolMap = new Map<string, { trades: number; losses: number; netPnL: number }>();
  const byWindowMap = new Map<string, { trades: number; losses: number; netPnL: number }>();
  const byExitMap = new Map<string, { losses: number; lossPnL: number }>();

  for (const t of trades) {
    const e = byEngineMap.get(t.engineKey) || {
      engineName: t.engineName,
      trades: 0,
      wins: 0,
      losses: 0,
      netPnL: 0,
      grossProfit: 0,
      grossLoss: 0,
    };
    e.trades += 1;
    if (t.pnl > 0) {
      e.wins += 1;
      e.grossProfit = Number((e.grossProfit + t.pnl).toFixed(2));
    } else {
      e.losses += 1;
      e.grossLoss = Number((e.grossLoss + t.pnl).toFixed(2));
    }
    e.netPnL = Number((e.netPnL + t.pnl).toFixed(2));
    byEngineMap.set(t.engineKey, e);

    const sy = bySymbolMap.get(t.symbol) || { trades: 0, losses: 0, netPnL: 0 };
    sy.trades += 1;
    if (t.pnl <= 0) sy.losses += 1;
    sy.netPnL = Number((sy.netPnL + t.pnl).toFixed(2));
    bySymbolMap.set(t.symbol, sy);

    const win = byWindowMap.get(t.entryWindow) || { trades: 0, losses: 0, netPnL: 0 };
    win.trades += 1;
    if (t.pnl <= 0) win.losses += 1;
    win.netPnL = Number((win.netPnL + t.pnl).toFixed(2));
    byWindowMap.set(t.entryWindow, win);

    if (t.pnl < 0) {
      const ex = byExitMap.get(t.exitReason) || { losses: 0, lossPnL: 0 };
      ex.losses += 1;
      ex.lossPnL = Number((ex.lossPnL + t.pnl).toFixed(2));
      byExitMap.set(t.exitReason, ex);
    }
  }

  const breakdownByEngine = Array.from(byEngineMap.entries())
    .map(([engineKey, v]) => {
      const grossLossAbs = Math.abs(v.grossLoss);
      const profitFactor =
        grossLossAbs > 0 ? Number((v.grossProfit / grossLossAbs).toFixed(2)) : v.grossProfit > 0 ? 9.99 : 0;
      return {
        engineKey,
        engineName: v.engineName,
        trades: v.trades,
        wins: v.wins,
        losses: v.losses,
        winRate: v.trades > 0 ? Number(((v.wins / v.trades) * 100).toFixed(1)) : 0,
        netPnL: v.netPnL,
        grossProfit: v.grossProfit,
        grossLoss: v.grossLoss,
        profitFactor,
      };
    })
    .sort((a, b) => a.netPnL - b.netPnL);

  const breakdownBySymbol = Array.from(bySymbolMap.entries())
    .map(([symbol, v]) => ({ symbol, ...v }))
    .sort((a, b) => a.netPnL - b.netPnL);

  const breakdownByTimeWindow = Array.from(byWindowMap.entries())
    .map(([window, v]) => ({ window, ...v }))
    .sort((a, b) => a.netPnL - b.netPnL);

  const breakdownByExitReason = Array.from(byExitMap.entries())
    .map(([exitReason, v]) => ({ exitReason, ...v }))
    .sort((a, b) => a.lossPnL - b.lossPnL);

  const topLossPatterns: string[] = [];
  const worstSym = breakdownBySymbol.find((s) => s.losses > 0 && s.netPnL < 0);
  if (worstSym) {
    topLossPatterns.push(
      `${worstSym.symbol} accounted for ${worstSym.losses} losing trade${worstSym.losses === 1 ? '' : 's'} (₹${worstSym.netPnL.toFixed(0)} net P&L).`
    );
  }
  const worstWin = breakdownByTimeWindow.find((w) => w.losses > 0 && w.netPnL < 0);
  if (worstWin) {
    topLossPatterns.push(
      `Entry window ${worstWin.window} IST showed ${worstWin.losses} loss${worstWin.losses === 1 ? '' : 'es'} across ${worstWin.trades} trades (₹${worstWin.netPnL.toFixed(0)}).`
    );
  }
  const topExit = breakdownByExitReason[0];
  if (topExit) {
    topLossPatterns.push(
      `Primary loss driver: ${topExit.exitReason} (${topExit.losses} exit${topExit.losses === 1 ? '' : 's'}, ₹${topExit.lossPnL.toFixed(0)}).`
    );
  }
  if (webhookMeta.slippageBlocks > 0 || webhookMeta.trendBlocks > 0) {
    topLossPatterns.push(
      `Webhook filter snapshot: ${webhookMeta.trendBlocks} trend-filter blocks and ${webhookMeta.slippageBlocks} slippage-guard blocks in past 7 days.`
    );
  }
  if (topLossPatterns.length === 0) {
    topLossPatterns.push(
      totalTrades < MIN_CLOSED_TRADES_FOR_PROPOSAL
        ? INSUFFICIENT_DATA_MESSAGE
        : 'No recurring loss clusters detected across closed trades in the past 7 days.'
    );
  }

  // Generate CONSERVATIVE proposed changes ONLY when >= 3 closed trades exist (Minimum Sample Guardrail)
  const proposedChanges: ProposedRuleChange[] = [];
  const usedFields = new Set<string>();

  const pushProposal = (item: Omit<ProposedRuleChange, 'changeId' | 'status'>) => {
    assertMutableFieldAllowed(item.field);
    if (String(item.oldValue) === String(item.proposedValue)) return;
    const dedupKey = `${item.field}:${item.engineKey}`;
    if (usedFields.has(dedupKey)) return;
    usedFields.add(dedupKey);
    proposedChanges.push({
      ...item,
      changeId: makeChangeId(item.field.slice(0, 6).toLowerCase()),
      status: 'PENDING',
    });
  };

  if (totalTrades >= MIN_CLOSED_TRADES_FOR_PROPOSAL) {
    // 1) Engine-level pause proposal when >= 3 closed trades AND win rate < 40% AND net P&L < 0
    for (const eng of breakdownByEngine) {
      if (eng.trades >= MIN_CLOSED_TRADES_FOR_PROPOSAL && eng.winRate < 40 && eng.netPnL < 0) {
        const currentMode = engineModeMap.get(eng.engineKey) || 'LIVE';
        if (currentMode === 'LIVE') {
          const topSym =
            trades.find((t) => t.engineKey === eng.engineKey && t.pnl < 0)?.symbol || 'ALL';
          pushProposal({
            ruleId: eng.engineKey,
            engineKey: eng.engineKey as EngineKey,
            engineName: eng.engineName,
            symbol: topSym,
            field: 'engineExecutionMode',
            oldValue: 'LIVE',
            proposedValue: 'PAPER',
            reason: `${eng.trades} closed trades in 7 days with ${eng.winRate}% win rate and ₹${eng.netPnL.toFixed(0)} net P&L. Pausing to PAPER protects live capital until edge recovers.`,
            confidenceLevel: eng.trades >= 8 ? 'HIGH' : eng.trades >= 5 ? 'MEDIUM' : 'LOW',
          });
        }
      }
    }

    // 2) Opening whipsaw window losses (09:15–10:00 IST)
    const openingBucket = breakdownByTimeWindow.find((w) => w.window === '09:15–10:00');
    if (
      openingBucket &&
      openingBucket.trades >= MIN_CLOSED_TRADES_FOR_PROPOSAL &&
      openingBucket.losses / openingBucket.trades >= 0.6 &&
      openingBucket.netPnL < 0
    ) {
      const currentMins = parseHhMmToMinutes(liveCfg.blockOpeningEndIst);
      if (currentMins >= 9 * 60 + 15 && currentMins < 9 * 60 + 40) {
        pushProposal({
          ruleId: 'global_opening_filter',
          engineKey: 'GLOBAL_RISK',
          engineName: 'Opening Whipsaw Filter (NSE/BSE)',
          symbol: 'ALL NSE/BSE',
          field: 'blockOpeningEndIst',
          oldValue: liveCfg.blockOpeningEndIst,
          proposedValue: formatMinutesToHhMm(Math.min(9 * 60 + 40, currentMins + 5)),
          reason: `High early-session loss rate (${openingBucket.losses}/${openingBucket.trades} losses, ₹${openingBucket.netPnL.toFixed(0)}) inside 09:15–10:00 IST. Extending opening buffer by 5 min avoids false breakouts.`,
          confidenceLevel: openingBucket.trades >= 6 ? 'HIGH' : 'MEDIUM',
        });
      }
    }

    // 3) Lunch chop window losses (11:30–13:30 IST)
    const lunchBucket = breakdownByTimeWindow.find((w) => w.window === '11:30–13:30');
    if (
      lunchBucket &&
      lunchBucket.trades >= MIN_CLOSED_TRADES_FOR_PROPOSAL &&
      lunchBucket.losses / lunchBucket.trades >= 0.6 &&
      lunchBucket.netPnL < 0 &&
      !liveCfg.blockLunchChopEnabled
    ) {
      pushProposal({
        ruleId: 'global_lunch_chop_filter',
        engineKey: 'GLOBAL_RISK',
        engineName: 'Lunch-Hour Chop Filter (12:00–13:15 IST)',
        symbol: 'ALL NSE/BSE',
        field: 'blockLunchChopEnabled',
        oldValue: false,
        proposedValue: true,
        reason: `${lunchBucket.losses}/${lunchBucket.trades} trades lost during 11:30–13:30 IST (₹${lunchBucket.netPnL.toFixed(0)}). Enabling lunch chop pause avoids low-momentum sideways decay.`,
        confidenceLevel: lunchBucket.trades >= 6 ? 'HIGH' : 'MEDIUM',
      });
    }

    // 4) Strict trend confirmation if disabled
    if (totalLosses >= MIN_CLOSED_TRADES_FOR_PROPOSAL && winRate < 50 && !liveCfg.requireTrendConfirmation) {
      pushProposal({
        ruleId: 'global_trend_confirmation',
        engineKey: 'GLOBAL_RISK',
        engineName: 'Trend Confirmation Gate (ADX/VWAP)',
        symbol: 'ALL',
        field: 'requireTrendConfirmation',
        oldValue: false,
        proposedValue: true,
        reason: `7-day win rate is ${winRate}% (${totalLosses}/${totalTrades} losses). Enabling strict ADX/VWAP trend confirmation filters counter-trend entries.`,
        confidenceLevel: 'HIGH',
      });
    }

    // 5) Repeated Stop-Loss exits -> lengthen cooldown slightly (conservative +10m, max 45m)
    const slBucket = breakdownByExitReason.find((e) => e.exitReason === 'Stop-Loss');
    if (
      slBucket &&
      slBucket.losses >= MIN_CLOSED_TRADES_FOR_PROPOSAL &&
      liveCfg.consecutiveLossCooldownMin < 45
    ) {
      const nextCooldownMin = Math.min(45, liveCfg.consecutiveLossCooldownMin + 10);
      pushProposal({
        ruleId: 'global_loss_cooldown',
        engineKey: 'GLOBAL_RISK',
        engineName: 'Consecutive Stop-Loss Cooldown',
        symbol: 'ALL',
        field: 'consecutiveLossCooldownMin',
        oldValue: liveCfg.consecutiveLossCooldownMin,
        proposedValue: nextCooldownMin,
        reason: `${slBucket.losses} Stop-Loss exits recorded in the past 7 days (₹${slBucket.lossPnL.toFixed(0)}). Extending cooldown from ${liveCfg.consecutiveLossCooldownMin}m to ${nextCooldownMin}m reduces revenge/chop entries.`,
        confidenceLevel: slBucket.losses >= 6 ? 'HIGH' : 'MEDIUM',
      });
    }

    // 6) Slippage guard tightening if repeated slippage blocks or SL losses
    if (
      (webhookMeta.slippageBlocks >= 2 || (totalLosses >= 5 && winRate < 45)) &&
      liveCfg.slippageGuardPct > 0.2
    ) {
      const tightened = Number(Math.max(0.2, liveCfg.slippageGuardPct - 0.05).toFixed(2));
      if (tightened < liveCfg.slippageGuardPct) {
        pushProposal({
          ruleId: 'global_slippage_guard',
          engineKey: 'GLOBAL_RISK',
          engineName: 'Options Slippage & Spread Guard',
          symbol: 'ALL OPTIONS',
          field: 'slippageGuardPct',
          oldValue: liveCfg.slippageGuardPct,
          proposedValue: tightened,
          reason: `Tightening entry slippage tolerance to ${tightened}% protects fill quality during volatile breakouts.`,
          confidenceLevel: webhookMeta.slippageBlocks >= 2 ? 'MEDIUM' : 'LOW',
        });
      }
    }

    // 7) Breakeven trigger tightening when losses occur despite active trading
    if (
      totalTrades >= 5 &&
      totalLosses >= 3 &&
      netPnL < 0 &&
      liveCfg.breakevenTriggerPct > 0.35
    ) {
      const nextBe = Number(Math.max(0.35, liveCfg.breakevenTriggerPct - 0.1).toFixed(2));
      if (nextBe < liveCfg.breakevenTriggerPct) {
        pushProposal({
          ruleId: 'global_breakeven_lock',
          engineKey: 'GLOBAL_RISK',
          engineName: 'Breakeven Auto-Lock Trigger',
          symbol: 'ALL',
          field: 'breakevenTriggerPct',
          oldValue: liveCfg.breakevenTriggerPct,
          proposedValue: nextBe,
          reason: `Lowering cost-to-cost auto-lock from +${liveCfg.breakevenTriggerPct}% to +${nextBe}% locks charges earlier on reversals without capping upside.`,
          confidenceLevel: 'LOW',
        });
      }
    }
  }

  const insufficientData = totalTrades < MIN_CLOSED_TRADES_FOR_PROPOSAL;
  const createdAt = now.toISOString();
  const proposalId = `wk_${weekEnd.replace(/-/g, '')}_${crypto.randomBytes(3).toString('hex')}`;

  const proposal: WeeklyRuleProposal = {
    id: proposalId,
    weekStart,
    weekEnd,
    createdAt,
    manualRun,
    triggeredBy,
    totalTrades,
    totalWins,
    totalLosses,
    winningTrades: totalWins,
    losingTrades: totalLosses,
    netPnL,
    netPnl: netPnL,
    winRate,
    sourceCollection: TRADE_HISTORY_COLLECTION,
    insufficientData,
    noticeMessage: insufficientData ? INSUFFICIENT_DATA_MESSAGE : null,
    topLossPatterns,
    proposedChanges,
    breakdownByEngine,
    breakdownBySymbol,
    breakdownByTimeWindow,
    breakdownByExitReason,
    webhookSignalsReviewed: webhookMeta.count,
    status: 'PENDING_APPROVAL',
    previousRuleSnapshot: null,
    reviewedBy: null,
    reviewedAt: null,
    appliedAt: null,
    rolledBack: false,
    rolledBackAt: null,
    rolledBackBy: null,
    auditLog: [
      {
        at: createdAt,
        actor: triggeredBy,
        action: 'CREATED',
        detail: manualRun
          ? `Manual 7-day analysis generated (${totalTrades} closed trades, ${proposedChanges.length} proposal${proposedChanges.length === 1 ? '' : 's'}).`
          : `Scheduled weekend 7-day analysis generated (${totalTrades} closed trades, ${proposedChanges.length} proposal${proposedChanges.length === 1 ? '' : 's'}).`,
      },
    ],
    storageBackend: 'LOCAL_MIRROR',
  };

  proposal.storageBackend = await persistProposalToFirestore(proposal);
  return proposal;
}

function computeParentStatus(changes: ProposedRuleChange[]): ProposalParentStatus {
  if (changes.length === 0) return 'PENDING_APPROVAL';
  const pendingCount = changes.filter((c) => c.status === 'PENDING').length;
  const approvedCount = changes.filter((c) => c.status === 'APPROVED').length;
  const rejectedCount = changes.filter((c) => c.status === 'REJECTED').length;
  if (pendingCount === changes.length) return 'PENDING_APPROVAL';
  if (approvedCount === changes.length) return 'APPROVED';
  if (rejectedCount === changes.length) return 'REJECTED';
  return 'PARTIALLY_APPROVED';
}

function applySingleProposedChange(change: ProposedRuleChange, actorEmail: string): void {
  assertMutableFieldAllowed(change.field);

  if (change.field === 'engineExecutionMode') {
    const targetMode = change.proposedValue === 'PAPER' ? 'PAPER' : 'LIVE';
    setEngineModeByAdmin(change.engineKey as EngineKey, targetMode, actorEmail);
    return;
  }

  const patch: Partial<GlobalRiskProtectionConfig> = {};
  switch (change.field) {
    case 'blockOpeningEndIst':
      patch.blockOpeningEndIst = String(change.proposedValue);
      break;
    case 'blockLunchChopEnabled':
      patch.blockLunchChopEnabled = Boolean(change.proposedValue);
      break;
    case 'requireTrendConfirmation':
      patch.requireTrendConfirmation = Boolean(change.proposedValue);
      break;
    case 'consecutiveLossCooldownCount':
      patch.consecutiveLossCooldownCount = Number(change.proposedValue);
      break;
    case 'consecutiveLossCooldownMin':
      patch.consecutiveLossCooldownMin = Number(change.proposedValue);
      break;
    case 'slippageGuardPct':
      patch.slippageGuardPct = Number(change.proposedValue);
      break;
    case 'breakevenTriggerPct':
      patch.breakevenTriggerPct = Number(change.proposedValue);
      break;
  }
  updateGlobalRiskProtectionConfig(patch, actorEmail);
}

export async function decideWeeklyRuleProposal(params: {
  proposalId: string;
  changeId?: string;
  action: 'APPROVE' | 'REJECT';
  actorEmail: string;
}): Promise<WeeklyRuleProposal> {
  const proposal = await loadProposalById(params.proposalId);
  if (!proposal) {
    const err = new Error('Weekly rule proposal not found.') as Error & { statusCode?: number };
    err.statusCode = 404;
    throw err;
  }

  const nowIso = new Date().toISOString();
  const targets = params.changeId
    ? proposal.proposedChanges.filter((c) => c.changeId === params.changeId)
    : proposal.proposedChanges.filter((c) => c.status === 'PENDING');

  if (targets.length === 0) {
    const err = new Error('No matching pending rule change found for this proposal.') as Error & {
      statusCode?: number;
    };
    err.statusCode = 400;
    throw err;
  }

  if (params.action === 'APPROVE') {
    // Capture full live snapshot BEFORE applying the first approved rule change
    if (!proposal.previousRuleSnapshot) {
      proposal.previousRuleSnapshot = captureCurrentLiveSnapshot(params.actorEmail);
    }

    for (const item of targets) {
      if (item.status === 'APPROVED') continue;
      applySingleProposedChange(item, params.actorEmail);
      item.status = 'APPROVED';
      item.reviewedBy = params.actorEmail;
      item.reviewedAt = nowIso;
      proposal.auditLog.push({
        at: nowIso,
        actor: params.actorEmail,
        action: 'APPROVE',
        changeId: item.changeId,
        detail: `Approved & applied ${item.engineName}: ${item.field} (${String(item.oldValue)} -> ${String(item.proposedValue)}).`,
      });
    }
    proposal.appliedAt = nowIso;
    proposal.rolledBack = false;
  } else {
    for (const item of targets) {
      if (item.status === 'REJECTED') continue;
      item.status = 'REJECTED';
      item.reviewedBy = params.actorEmail;
      item.reviewedAt = nowIso;
      proposal.auditLog.push({
        at: nowIso,
        actor: params.actorEmail,
        action: 'REJECT',
        changeId: item.changeId,
        detail: `Rejected ${item.engineName}: ${item.field} (live rule untouched).`,
      });
    }
  }

  proposal.status = computeParentStatus(proposal.proposedChanges);
  proposal.reviewedBy = params.actorEmail;
  proposal.reviewedAt = nowIso;
  proposal.storageBackend = await persistProposalToFirestore(proposal);
  return proposal;
}

export async function rollbackWeeklyRuleProposal(params: {
  proposalId: string;
  actorEmail: string;
}): Promise<WeeklyRuleProposal> {
  const proposal = await loadProposalById(params.proposalId);
  if (!proposal) {
    const err = new Error('Weekly rule proposal not found.') as Error & { statusCode?: number };
    err.statusCode = 404;
    throw err;
  }
  if (!proposal.previousRuleSnapshot) {
    const err = new Error('No previousRuleSnapshot available to roll back for this proposal.') as Error & {
      statusCode?: number;
    };
    err.statusCode = 400;
    throw err;
  }

  const snap = proposal.previousRuleSnapshot;
  // Restore global risk protection config from saved snapshot
  updateGlobalRiskProtectionConfig(snap.globalRiskConfig, `rollback:${params.actorEmail}`);
  // Restore engine modes from saved snapshot
  for (const [engineKey, mode] of Object.entries(snap.engineModes || {})) {
    try {
      setEngineModeByAdmin(
        engineKey as EngineKey,
        mode === 'PAPER' ? 'PAPER' : 'LIVE',
        `rollback:${params.actorEmail}`
      );
    } catch {
      // Ignore unknown legacy engine key
    }
  }

  const nowIso = new Date().toISOString();
  proposal.rolledBack = true;
  proposal.rolledBackAt = nowIso;
  proposal.rolledBackBy = params.actorEmail;
  proposal.auditLog.push({
    at: nowIso,
    actor: params.actorEmail,
    action: 'ROLLBACK',
    detail: `Restored live rules from snapshot captured at ${snap.capturedAt}.`,
  });
  proposal.storageBackend = await persistProposalToFirestore(proposal);
  return proposal;
}

/**
 * Lightweight Weekend-Only Scheduler (strictly analysis-only, never auto-applies rules).
 * Runs at most once per Saturday/Sunday IST when `weekendAutoAnalysisEnabled` is ON.
 */
export function startWeeklyLossAnalysisScheduler(): void {
  if (schedulerTimer) return;
  const checkAndRun = async () => {
    try {
      const settings = getWeeklyAnalysisSettings();
      if (!settings.weekendAutoAnalysisEnabled) return;
      const ist = getIstClockParts(new Date());
      // Only Saturday (6) or Sunday (0) IST
      if (ist.dayOfWeek !== 0 && ist.dayOfWeek !== 6) return;
      if (settings.lastScheduledRunDateIst === ist.dateStr) return;
      // Wait until after 09:00 IST on weekend morning
      if (ist.minutesOfDay < 9 * 60) return;

      updateWeeklyAnalysisSettings({ lastScheduledRunDateIst: ist.dateStr }, 'weekend_scheduler');
      await runWeeklyLossAnalysis({ manualRun: false, triggeredBy: 'weekend_scheduler' });
      console.log(`[WEEKLY_ANALYSIS] Weekend analysis proposal created for ${ist.dateStr} IST.`);
    } catch (err: any) {
      console.error(`[WEEKLY_ANALYSIS][SCHEDULER_ERR] ${err?.message || err}`);
    }
  };
  schedulerTimer = setInterval(checkAndRun, 30 * 60 * 1000);
  if (typeof schedulerTimer.unref === 'function') schedulerTimer.unref();
}
