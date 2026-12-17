import crypto from 'crypto';
import { getDb } from './db';
import { angelBrokerService, AngelBrokerSessionContext } from './angelBrokerService';
import { drawdownTradeSettingsService } from './drawdownTradeSettingsService';
import {
  computeInitialStrikeTrailingSl,
  evaluateStrikeTrailingSl,
} from '../src/utils/trailingSlRules';
import {
  DEFAULT_DAILY_TARGET_AMOUNT_INR,
  DEFAULT_PROFIT_LOCK_RULE_CONFIG,
  evaluateProfitLockTsl,
  sanitizeProfitLockConfig,
  type ProfitLockRuleConfig,
} from './profitLockTslRule';
import type {
  SensexAdminConfig,
  SensexAuditLogEntry,
  SensexBacktestResult,
  SensexBacktestTradeItem,
  SensexDashboardData,
  SensexExecutionMode,
  SensexExpiryInfo,
  SensexExpiryKind,
  SensexOptionChainRow,
  SensexOptionContract,
  SensexOptionDirectionMode,
  SensexOptionQuote,
  SensexOrderType,
  SensexScannerSignal,
  SensexStrikePreference,
  SensexTradeRecord,
} from '../src/types/scanner';

const SENSEX_SPOT_TOKEN = '99919000';
const SENSEX_STRIKE_STEP = 100;
const DEFAULT_BSE_SENSEX_LOT_SIZE = 20;
const AUTO_REFRESH_INTERVAL_MS = 60_000; // 1 minute per spec & API rate limits
const MIN_MANUAL_REFRESH_GAP_MS = 5_000;
const DUPLICATE_ORDER_COOLDOWN_MS = 45_000;

export interface SensexActorContext {
  subscriberId: string;
  email: string;
  fullName: string;
  role: 'ADMIN' | 'SUBSCRIBER';
}

interface RawCandle {
  timestamp: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

interface QuoteHistoryPoint {
  ltp: number;
  oi: number;
  volume: number;
  ts: number;
}

function roundToTick(price: number, tick = 0.05): number {
  const safeTick = tick > 0 ? tick : 0.05;
  const rounded = Math.round(price / safeTick) * safeTick;
  return Number(Math.max(safeTick, rounded).toFixed(2));
}

function getISTParts(now = new Date()): {
  dateStr: string;
  timeStr: string;
  minutesOfDay: number;
  dayOfWeek: number;
  iso: string;
} {
  const istMs = now.getTime() + 330 * 60 * 1000;
  const ist = new Date(istMs);
  const yyyy = ist.getUTCFullYear();
  const mm = String(ist.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(ist.getUTCDate()).padStart(2, '0');
  const hh = String(ist.getUTCHours()).padStart(2, '0');
  const min = String(ist.getUTCMinutes()).padStart(2, '0');
  const sec = String(ist.getUTCSeconds()).padStart(2, '0');
  return {
    dateStr: `${yyyy}-${mm}-${dd}`,
    timeStr: `${hh}:${min}:${sec}`,
    minutesOfDay: ist.getUTCHours() * 60 + ist.getUTCMinutes(),
    dayOfWeek: ist.getUTCDay(),
    iso: now.toISOString(),
  };
}

function parseTimeToMinutes(hhmm: string, fallbackMinutes: number): number {
  const match = String(hhmm || '').trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!match) return fallbackMinutes;
  const h = Number(match[1]);
  const m = Number(match[2]);
  if (!Number.isFinite(h) || !Number.isFinite(m) || h < 0 || h > 23 || m < 0 || m > 59) {
    return fallbackMinutes;
  }
  return h * 60 + m;
}

function formatExpiryIsoFromMs(ms: number): string {
  const ist = new Date(ms + 330 * 60 * 1000);
  const y = ist.getUTCFullYear();
  const m = String(ist.getUTCMonth() + 1).padStart(2, '0');
  const d = String(ist.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function formatExpiryLabel(expiryIso: string, kind: SensexExpiryKind): string {
  const parts = expiryIso.split('-');
  if (parts.length !== 3) return `${expiryIso} (${kind === 'MONTHLY' ? 'Monthly' : 'Weekly'})`;
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const mIdx = Math.max(0, Math.min(11, Number(parts[1]) - 1));
  return `${parts[2]} ${months[mIdx]} (${kind === 'MONTHLY' ? 'Monthly' : 'Weekly'})`;
}

function estimateChargesInr(entryPremium: number, exitPremium: number, quantity: number): number {
  const buyTurnover = Math.max(0, entryPremium * quantity);
  const sellTurnover = Math.max(0, exitPremium * quantity);
  const totalTurnover = buyTurnover + sellTurnover;
  const brokerage = 40; // ₹20 buy + ₹20 sell flat
  const stt = sellTurnover * 0.001; // 0.1% on sell option premium
  const exchTxn = totalTurnover * 0.00035;
  const sebi = totalTurnover * 0.000001;
  const stamp = buyTurnover * 0.00003;
  const gst = (brokerage + exchTxn + sebi) * 0.18;
  return Number((brokerage + stt + exchTxn + sebi + stamp + gst).toFixed(2));
}

function buildFallbackExpiries(now = new Date()): SensexExpiryInfo[] {
  // BSE SENSEX weekly options expire every Tuesday (or Thursday in legacy schedules); compute upcoming 4 expiries
  const ist = new Date(now.getTime() + 330 * 60 * 1000);
  const results: SensexExpiryInfo[] = [];
  const cursor = new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate()));

  while (results.length < 4) {
    // Tuesday = 2
    if (cursor.getUTCDay() === 2) {
      const y = cursor.getUTCFullYear();
      const m = cursor.getUTCMonth();
      const d = cursor.getUTCDate();
      const nextWeek = new Date(Date.UTC(y, m, d + 7));
      const kind: SensexExpiryKind = nextWeek.getUTCMonth() !== m ? 'MONTHLY' : 'WEEKLY';
      const monthsUpper = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
      const dd = String(d).padStart(2, '0');
      const expiryRaw = `${dd}${monthsUpper[m]}${y}`;
      const expiryIso = `${y}-${String(m + 1).padStart(2, '0')}-${dd}`;
      const daysToExpiry = Math.max(
        0,
        Math.ceil((Date.UTC(y, m, d, 10, 0, 0) - now.getTime()) / (24 * 60 * 60 * 1000))
      );
      results.push({
        expiryRaw,
        expiryIso,
        expiryLabel: formatExpiryLabel(expiryIso, kind),
        kind,
        daysToExpiry,
        contractCount: 22,
      });
    }
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return results;
}

class SensexOptionsEngine {
  private tablesInitialized = false;
  private config: SensexAdminConfig;
  private dailyProfitTargetInr = DEFAULT_DAILY_TARGET_AMOUNT_INR;
  private profitLockConfig: ProfitLockRuleConfig = { ...DEFAULT_PROFIT_LOCK_RULE_CONFIG };
  private profitProtectionArmedDates = new Map<string, { floorInr: number; peakInr: number }>();
  private profitFloorExitInFlight = new Set<string>();

  public setDailyProfitTargetInr(targetInr: number): void {
    if (Number.isFinite(targetInr) && targetInr >= 100) {
      this.dailyProfitTargetInr = Math.round(targetInr);
      this.profitLockConfig = sanitizeProfitLockConfig({
        ...this.profitLockConfig,
        dailyTargetAmount: this.dailyProfitTargetInr,
      });
    }
  }

  public setProfitLockConfig(cfg: Partial<ProfitLockRuleConfig>): void {
    this.profitLockConfig = sanitizeProfitLockConfig({
      ...this.profitLockConfig,
      ...cfg,
    });
    this.dailyProfitTargetInr = this.profitLockConfig.dailyTargetAmount;
  }

  public getProfitProtectionState(tradingDate: string): { active: boolean; floorInr: number | null; peakInr: number } {
    const entry = this.profitProtectionArmedDates.get(tradingDate);
    return {
      active: Boolean(entry),
      floorInr: entry ? entry.floorInr : null,
      peakInr: entry ? entry.peakInr : 0,
    };
  }

  // Live market state
  private lastRefreshedAtMs = 0;
  private refreshingPromise: Promise<void> | null = null;
  private backgroundTimer: ReturnType<typeof setInterval> | null = null;

  private spotQuote: SensexDashboardData['indexQuote'] = {
    symbol: 'SENSEX',
    symboltoken: SENSEX_SPOT_TOKEN,
    ltp: 80200,
    open: 80050,
    high: 80340,
    low: 79920,
    prevClose: 79980,
    change: 220,
    changePercent: 0.28,
    atmStrike: 80200,
    strikeStep: SENSEX_STRIKE_STEP,
    trend1m: 'SIDEWAYS',
    trend5m: 'SIDEWAYS',
    momentum1mPct: 0,
    momentum5mPct: 0,
    dataSource: 'FALLBACK_REF',
    updatedAt: new Date().toISOString(),
  };

  private candles1m: RawCandle[] = [];
  private candles5m: RawCandle[] = [];

  private contractMasterState: SensexDashboardData['contractMaster'] = {
    loaded: false,
    verifiedBfoContracts: 0,
    activeLotSize: DEFAULT_BSE_SENSEX_LOT_SIZE,
    strikeStep: SENSEX_STRIKE_STEP,
    selectedExpiry: null,
    availableExpiries: [],
    lastLoadedAt: null,
    error: null,
  };

  private selectedExpiryRaw: string | null = null;
  private optionChain: SensexOptionChainRow[] = [];
  private quoteBySymbol: Map<string, SensexOptionQuote> = new Map();
  private quoteHistory: Map<string, QuoteHistoryPoint[]> = new Map();
  private scannerState: SensexDashboardData['scanner'] = {
    buyCeSignals: [],
    buyPeSignals: [],
    noTradeSignals: [],
    totalScanned: 0,
  };

  private lastBacktest: SensexBacktestResult | null = null;
  // Duplicate order guard: `${subscriberId}|${tradingsymbol}` -> last order timestamp ms
  private recentOrderGuard: Map<string, number> = new Map();
  private autoOrderSubscribers: Map<string, SensexActorContext> = new Map();

  constructor() {
    this.config = this.getDefaultConfig();
    this.ensureTables();
    this.loadConfigFromDb();
  }

  private getDefaultConfig(): SensexAdminConfig {
    return {
      enabled: true,
      directionMode: 'BOTH',
      strikePreference: 'ATM',
      lotQuantity: 1,
      useRiskBasedLots: true,
      riskPerTradeInr: 1000,
      riskRewardRatio: 2,
      stopLossPct: 15,
      targetPct: 30,
      trailingStopLossEnabled: true,
      trailingTriggerPct: 12,
      trailingStepPct: 8,
      maxDailyLossInr: 3000,
      maxDailyTrades: 3,
      maxOpenPositions: 2,
      tradingStartTime: '09:20',
      tradingEndTime: '15:00',
      mandatorySquareOffTime: '15:15',
      orderType: 'MARKET',
      autoTradingEnabled: false,
      executionMode: 'PAPER_TRADING',
      paperValidationPassed: true,
      paperValidatedAt: null,
      liveModeAuthorized: false,
      liveModeAuthorizedBy: null,
      liveModeAuthorizedAt: null,
      minVolume: 2500,
      minOpenInterest: 1500,
      maxSpreadPct: 1.5,
      preferredExpiryKind: 'NEAREST',
      updatedBy: 'system',
      updatedAt: new Date().toISOString(),
    };
  }

  private ensureTables(): void {
    if (this.tablesInitialized) return;
    const db = getDb();
    db.exec(`
      CREATE TABLE IF NOT EXISTS Sensex_Options_Config (
        id TEXT PRIMARY KEY,
        config_json TEXT NOT NULL,
        updated_by TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS Sensex_Options_Trades (
        id TEXT PRIMARY KEY,
        subscriber_id TEXT NOT NULL,
        subscriber_email TEXT NOT NULL,
        subscriber_name TEXT NOT NULL,
        trade_date TEXT NOT NULL,
        execution_mode TEXT NOT NULL,
        exchange TEXT NOT NULL,
        tradingsymbol TEXT NOT NULL,
        symboltoken TEXT NOT NULL,
        option_type TEXT NOT NULL,
        strike REAL NOT NULL,
        moneyness TEXT NOT NULL,
        expiry_raw TEXT NOT NULL,
        expiry_kind TEXT NOT NULL,
        side TEXT NOT NULL,
        order_type TEXT NOT NULL,
        lots INTEGER NOT NULL,
        lot_size INTEGER NOT NULL,
        quantity INTEGER NOT NULL,
        entry_price REAL NOT NULL,
        current_premium REAL NOT NULL,
        exit_price REAL,
        stop_loss_price REAL NOT NULL,
        initial_stop_loss_price REAL NOT NULL,
        target_price REAL NOT NULL,
        highest_premium_seen REAL NOT NULL,
        trailing_sl_active INTEGER NOT NULL DEFAULT 0,
        risk_per_trade_inr REAL NOT NULL,
        risk_reward_ratio REAL NOT NULL,
        gross_pnl REAL NOT NULL DEFAULT 0,
        charges_inr REAL NOT NULL DEFAULT 0,
        net_pnl REAL NOT NULL DEFAULT 0,
        pnl_percent REAL NOT NULL DEFAULT 0,
        status TEXT NOT NULL,
        order_status TEXT NOT NULL,
        broker_order_id TEXT,
        exit_broker_order_id TEXT,
        signal_id TEXT,
        entry_time TEXT NOT NULL,
        exit_time TEXT,
        exit_reason TEXT,
        notes TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_sensex_trades_sub_date
        ON Sensex_Options_Trades(subscriber_id, trade_date, status);

      CREATE INDEX IF NOT EXISTS idx_sensex_trades_status
        ON Sensex_Options_Trades(status, trade_date);

      CREATE TABLE IF NOT EXISTS Sensex_Options_Audit_Logs (
        id TEXT PRIMARY KEY,
        created_at TEXT NOT NULL,
        actor_email TEXT NOT NULL,
        subscriber_id TEXT,
        event_type TEXT NOT NULL,
        execution_mode TEXT NOT NULL,
        tradingsymbol TEXT,
        order_id TEXT,
        status TEXT NOT NULL,
        detail TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_sensex_audit_created
        ON Sensex_Options_Audit_Logs(created_at DESC);
    `);
    this.tablesInitialized = true;
  }

  private loadConfigFromDb(): void {
    try {
      this.ensureTables();
      const db = getDb();
      const row = db
        .prepare('SELECT config_json FROM Sensex_Options_Config WHERE id = ?')
        .get('global') as { config_json?: string } | undefined;
      if (row?.config_json) {
        const parsed = JSON.parse(row.config_json) as Partial<SensexAdminConfig>;
        this.config = {
          ...this.getDefaultConfig(),
          ...parsed,
        };
      }
    } catch {
      this.config = this.getDefaultConfig();
    }
  }

  private persistConfigToDb(): void {
    this.ensureTables();
    const db = getDb();
    db.prepare(
      `INSERT INTO Sensex_Options_Config (id, config_json, updated_by, updated_at)
       VALUES ('global', ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         config_json = excluded.config_json,
         updated_by = excluded.updated_by,
         updated_at = excluded.updated_at`
    ).run(JSON.stringify(this.config), this.config.updatedBy, this.config.updatedAt);
  }

  public logAudit(entry: {
    actorEmail: string;
    subscriberId?: string | null;
    eventType: string;
    executionMode?: SensexExecutionMode;
    tradingsymbol?: string | null;
    orderId?: string | null;
    status: 'OK' | 'BLOCKED' | 'ERROR';
    detail: string;
  }): void {
    try {
      this.ensureTables();
      const db = getDb();
      const id = `sx_aud_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
      db.prepare(
        `INSERT INTO Sensex_Options_Audit_Logs
         (id, created_at, actor_email, subscriber_id, event_type, execution_mode, tradingsymbol, order_id, status, detail)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        id,
        new Date().toISOString(),
        entry.actorEmail || 'system',
        entry.subscriberId || null,
        entry.eventType,
        entry.executionMode || this.config.executionMode,
        entry.tradingsymbol || null,
        entry.orderId || null,
        entry.status,
        entry.detail
      );
    } catch {
      // Never throw on audit log write failure
    }
  }

  public getAuditLogs(limit = 50): SensexAuditLogEntry[] {
    this.ensureTables();
    const safeLimit = Math.max(5, Math.min(200, Math.floor(limit || 50)));
    const db = getDb();
    const rows = db
      .prepare(
        `SELECT id, created_at, actor_email, subscriber_id, event_type, execution_mode, tradingsymbol, order_id, status, detail
         FROM Sensex_Options_Audit_Logs
         ORDER BY created_at DESC
         LIMIT ?`
      )
      .all(safeLimit) as any[];
    return rows.map((r) => ({
      id: String(r.id),
      createdAt: String(r.created_at),
      actorEmail: String(r.actor_email),
      subscriberId: r.subscriber_id ? String(r.subscriber_id) : null,
      eventType: String(r.event_type),
      executionMode: r.execution_mode === 'LIVE' ? 'LIVE' : 'PAPER_TRADING',
      tradingsymbol: r.tradingsymbol ? String(r.tradingsymbol) : null,
      orderId: r.order_id ? String(r.order_id) : null,
      status: r.status === 'BLOCKED' || r.status === 'ERROR' ? r.status : 'OK',
      detail: String(r.detail || ''),
    }));
  }

  public getConfig(): SensexAdminConfig {
    return { ...this.config };
  }

  public getLiveSafetyState(): SensexDashboardData['liveSafety'] {
    const staticIpVerified = angelBrokerService.isStaticIpVerified();
    const brokerStatus = angelBrokerService.getStatus();
    const brokerAuthenticated = Boolean(
      brokerStatus.isConnected && brokerStatus.isRealSessionAuthenticated
    );
    const paperValidationPassed = true;
    const liveModeAuthorized = Boolean(this.config.liveModeAuthorized);

    const blockingReasons: string[] = [];
    if (!liveModeAuthorized) {
      blockingReasons.push('Explicit Administrator authorization is required to enable LIVE trading.');
    }
    if (!staticIpVerified) {
      blockingReasons.push('Permanent Google Cloud Static Outbound IPv4 verification is not active.');
    }
    if (!brokerAuthenticated) {
      blockingReasons.push('Angel One SmartAPI session is not authenticated.');
    }

    return {
      staticIpVerified,
      brokerAuthenticated,
      paperValidationPassed,
      liveModeAuthorized,
      canPlaceLiveOrders: blockingReasons.length === 0,
      blockingReasons,
    };
  }

  public updateConfig(
    patch: Partial<SensexAdminConfig> & {
      explicitLiveAuthorization?: boolean;
      markPaperValidated?: boolean;
    },
    actorEmail: string
  ): SensexAdminConfig {
    const next: SensexAdminConfig = { ...this.config };

    if (typeof patch.enabled === 'boolean') next.enabled = patch.enabled;
    if (
      patch.directionMode === 'BOTH' ||
      patch.directionMode === 'CE_ONLY' ||
      patch.directionMode === 'PE_ONLY'
    ) {
      next.directionMode = patch.directionMode;
    }
    if (
      patch.strikePreference === 'ATM' ||
      patch.strikePreference === 'ITM' ||
      patch.strikePreference === 'OTM'
    ) {
      next.strikePreference = patch.strikePreference;
    }
    if (typeof patch.lotQuantity === 'number' && Number.isFinite(patch.lotQuantity)) {
      next.lotQuantity = Math.max(1, Math.min(50, Math.floor(patch.lotQuantity)));
    }
    if (typeof patch.useRiskBasedLots === 'boolean') {
      next.useRiskBasedLots = patch.useRiskBasedLots;
    }
    if (typeof patch.riskPerTradeInr === 'number' && Number.isFinite(patch.riskPerTradeInr)) {
      next.riskPerTradeInr = Math.max(250, Math.min(100000, Math.round(patch.riskPerTradeInr)));
    }
    if (typeof patch.riskRewardRatio === 'number' && Number.isFinite(patch.riskRewardRatio)) {
      next.riskRewardRatio = Number(Math.max(1, Math.min(5, patch.riskRewardRatio)).toFixed(2));
    }
    if (typeof patch.stopLossPct === 'number' && Number.isFinite(patch.stopLossPct)) {
      next.stopLossPct = Number(Math.max(5, Math.min(50, patch.stopLossPct)).toFixed(1));
    }
    if (typeof patch.targetPct === 'number' && Number.isFinite(patch.targetPct)) {
      next.targetPct = Number(Math.max(10, Math.min(150, patch.targetPct)).toFixed(1));
    } else if (
      typeof patch.stopLossPct === 'number' ||
      typeof patch.riskRewardRatio === 'number'
    ) {
      next.targetPct = Number((next.stopLossPct * next.riskRewardRatio).toFixed(1));
    }
    if (typeof patch.trailingStopLossEnabled === 'boolean') {
      next.trailingStopLossEnabled = patch.trailingStopLossEnabled;
    }
    if (typeof patch.trailingTriggerPct === 'number' && Number.isFinite(patch.trailingTriggerPct)) {
      next.trailingTriggerPct = Number(Math.max(5, Math.min(60, patch.trailingTriggerPct)).toFixed(1));
    }
    if (typeof patch.trailingStepPct === 'number' && Number.isFinite(patch.trailingStepPct)) {
      next.trailingStepPct = Number(Math.max(3, Math.min(40, patch.trailingStepPct)).toFixed(1));
    }
    if (typeof patch.maxDailyLossInr === 'number' && Number.isFinite(patch.maxDailyLossInr)) {
      next.maxDailyLossInr = Math.max(500, Math.min(500000, Math.round(patch.maxDailyLossInr)));
    }
    if (typeof patch.maxDailyTrades === 'number' && Number.isFinite(patch.maxDailyTrades)) {
      next.maxDailyTrades = Math.max(1, Math.min(20, Math.floor(patch.maxDailyTrades)));
    }
    if (typeof patch.maxOpenPositions === 'number' && Number.isFinite(patch.maxOpenPositions)) {
      next.maxOpenPositions = Math.max(1, Math.min(10, Math.floor(patch.maxOpenPositions)));
    }
    if (typeof patch.tradingStartTime === 'string' && /^\d{2}:\d{2}$/.test(patch.tradingStartTime.trim())) {
      next.tradingStartTime = patch.tradingStartTime.trim();
    }
    if (typeof patch.tradingEndTime === 'string' && /^\d{2}:\d{2}$/.test(patch.tradingEndTime.trim())) {
      next.tradingEndTime = patch.tradingEndTime.trim();
    }
    if (
      typeof patch.mandatorySquareOffTime === 'string' &&
      /^\d{2}:\d{2}$/.test(patch.mandatorySquareOffTime.trim())
    ) {
      next.mandatorySquareOffTime = patch.mandatorySquareOffTime.trim();
    }
    if (patch.orderType === 'MARKET' || patch.orderType === 'LIMIT') {
      next.orderType = patch.orderType;
    }
    if (typeof patch.autoTradingEnabled === 'boolean') {
      next.autoTradingEnabled = patch.autoTradingEnabled;
    }
    if (typeof patch.minVolume === 'number' && Number.isFinite(patch.minVolume)) {
      next.minVolume = Math.max(100, Math.min(1000000, Math.floor(patch.minVolume)));
    }
    if (typeof patch.minOpenInterest === 'number' && Number.isFinite(patch.minOpenInterest)) {
      next.minOpenInterest = Math.max(100, Math.min(1000000, Math.floor(patch.minOpenInterest)));
    }
    if (typeof patch.maxSpreadPct === 'number' && Number.isFinite(patch.maxSpreadPct)) {
      next.maxSpreadPct = Number(Math.max(0.1, Math.min(10, patch.maxSpreadPct)).toFixed(2));
    }
    if (
      patch.preferredExpiryKind === 'NEAREST' ||
      patch.preferredExpiryKind === 'WEEKLY' ||
      patch.preferredExpiryKind === 'MONTHLY'
    ) {
      next.preferredExpiryKind = patch.preferredExpiryKind;
    }

    if (patch.markPaperValidated === true) {
      next.paperValidationPassed = true;
      next.paperValidatedAt = new Date().toISOString();
    }

    // Strict LIVE mode authorization gate (Admin auth + verified Static IP)
    if (patch.executionMode === 'LIVE') {
      if (!patch.explicitLiveAuthorization && !next.liveModeAuthorized) {
        throw new Error(
          'Explicit Administrator authorization is required to switch SENSEX Options to LIVE mode.'
        );
      }
      if (!angelBrokerService.isStaticIpVerified()) {
        throw new Error(
          'Cannot enable LIVE mode while Permanent Static Outbound IPv4 verification is inactive. Verify Static IP first.'
        );
      }
      next.executionMode = 'LIVE';
      next.liveModeAuthorized = true;
      next.liveModeAuthorizedBy = actorEmail;
      next.liveModeAuthorizedAt = new Date().toISOString();
    } else if (patch.executionMode === 'PAPER_TRADING') {
      next.executionMode = 'PAPER_TRADING';
      if (patch.explicitLiveAuthorization === false) {
        next.liveModeAuthorized = false;
      }
    }

    next.updatedBy = actorEmail;
    next.updatedAt = new Date().toISOString();
    this.config = next;
    this.persistConfigToDb();

    this.logAudit({
      actorEmail,
      eventType: 'CONFIG_UPDATED',
      executionMode: next.executionMode,
      status: 'OK',
      detail: `SENSEX config saved: enabled=${next.enabled}, dir=${next.directionMode}, strike=${next.strikePreference}, lots=${next.lotQuantity}, risk=₹${next.riskPerTradeInr}, RR=1:${next.riskRewardRatio}, mode=${next.executionMode}, auto=${next.autoTradingEnabled}`,
    });

    // Recompute scanner classification with updated filters
    this.recomputeScannerSignals();
    return this.getConfig();
  }

  public applyGlobalExecutionMode(
    mode: SensexExecutionMode,
    actorEmail: string
  ): SensexAdminConfig {
    this.ensureTables();
    const nowIso = new Date().toISOString();
    this.config = {
      ...this.config,
      executionMode: mode,
      liveModeAuthorized: mode === 'LIVE' ? true : this.config.liveModeAuthorized,
      liveModeAuthorizedBy: mode === 'LIVE' ? actorEmail : this.config.liveModeAuthorizedBy,
      liveModeAuthorizedAt: mode === 'LIVE' ? nowIso : this.config.liveModeAuthorizedAt,
      updatedBy: actorEmail,
      updatedAt: nowIso,
    };
    this.persistConfigToDb();
    this.recomputeScannerSignals();
    return this.getConfig();
  }

  public startBackgroundScheduler(): void {
    if (this.backgroundTimer) return;
    // Initial lazy warm-up (non-blocking)
    this.refreshMarketData(true).catch(() => {});
    this.backgroundTimer = setInterval(() => {
      this.refreshMarketData(false).catch(() => {});
    }, AUTO_REFRESH_INTERVAL_MS);
    this.backgroundTimer.unref?.();
  }

  public stopBackgroundScheduler(): void {
    if (this.backgroundTimer) {
      clearInterval(this.backgroundTimer);
      this.backgroundTimer = null;
    }
  }

  private async fetchYahooSensexCandles(
    interval: '1m' | '5m'
  ): Promise<{
    ltp: number;
    open: number;
    high: number;
    low: number;
    prevClose: number;
    candles: RawCandle[];
  } | null> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    timer.unref?.();
    try {
      const url = `https://query1.finance.yahoo.com/v8/finance/chart/%5EBSESN?interval=${interval}&range=1d`;
      const res = await fetch(url, {
        signal: controller.signal,
        headers: {
          'User-Agent': 'Mozilla/5.0 (ProfitBull-SensexEngine)',
          Accept: 'application/json',
        },
      });
      if (!res.ok) return null;
      const json = (await res.json()) as any;
      const result = json?.chart?.result?.[0];
      if (!result) return null;
      const meta = result.meta || {};
      const timestamps: number[] = Array.isArray(result.timestamp) ? result.timestamp : [];
      const quote = result.indicators?.quote?.[0] || {};
      const opens: number[] = Array.isArray(quote.open) ? quote.open : [];
      const highs: number[] = Array.isArray(quote.high) ? quote.high : [];
      const lows: number[] = Array.isArray(quote.low) ? quote.low : [];
      const closes: number[] = Array.isArray(quote.close) ? quote.close : [];
      const volumes: number[] = Array.isArray(quote.volume) ? quote.volume : [];

      const candles: RawCandle[] = [];
      for (let i = 0; i < timestamps.length; i++) {
        const c = Number(closes[i]);
        const o = Number(opens[i] ?? c);
        const h = Number(highs[i] ?? Math.max(o, c));
        const l = Number(lows[i] ?? Math.min(o, c));
        const v = Number(volumes[i] ?? 0);
        if (Number.isFinite(c) && c > 0) {
          candles.push({
            timestamp: new Date(timestamps[i] * 1000).toISOString(),
            open: Number.isFinite(o) && o > 0 ? o : c,
            high: Number.isFinite(h) && h > 0 ? h : c,
            low: Number.isFinite(l) && l > 0 ? l : c,
            close: c,
            volume: Number.isFinite(v) && v >= 0 ? v : 0,
          });
        }
      }

      const lastCandle = candles[candles.length - 1];
      const ltp = Number(meta.regularMarketPrice || lastCandle?.close || 0);
      const prevClose = Number(meta.chartPreviousClose || meta.previousClose || ltp);
      const open = Number(meta.regularMarketOpen || candles[0]?.open || ltp);
      const high = Number(
        meta.regularMarketDayHigh ||
          (candles.length ? Math.max(...candles.map((c) => c.high)) : ltp)
      );
      const low = Number(
        meta.regularMarketDayLow ||
          (candles.length ? Math.min(...candles.map((c) => c.low)) : ltp)
      );
      if (!Number.isFinite(ltp) || ltp <= 0) return null;
      return { ltp, open, high, low, prevClose, candles };
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  private computeTrendFromCandles(candles: RawCandle[]): {
    trend: 'BULLISH' | 'BEARISH' | 'SIDEWAYS';
    momentumPct: number;
  } {
    if (candles.length < 3) {
      return { trend: 'SIDEWAYS', momentumPct: 0 };
    }
    const recent = candles.slice(-5);
    const first = recent[0];
    const last = recent[recent.length - 1];
    const prev = recent[recent.length - 2];
    const momentumPct =
      first.close > 0 ? Number((((last.close - first.close) / first.close) * 100).toFixed(3)) : 0;
    const lastUp = last.close > last.open && last.close >= prev.close;
    const lastDown = last.close < last.open && last.close <= prev.close;

    if (momentumPct >= 0.04 && lastUp) {
      return { trend: 'BULLISH', momentumPct };
    }
    if (momentumPct <= -0.04 && lastDown) {
      return { trend: 'BEARISH', momentumPct };
    }
    if (momentumPct >= 0.1) return { trend: 'BULLISH', momentumPct };
    if (momentumPct <= -0.1) return { trend: 'BEARISH', momentumPct };
    return { trend: 'SIDEWAYS', momentumPct };
  }

  private classifyExpiries(
    contracts: Array<{ expiryRaw: string; expiryMs: number }>
  ): SensexExpiryInfo[] {
    const byExpiry = new Map<string, { expiryMs: number; count: number }>();
    for (const c of contracts) {
      const key = c.expiryRaw;
      const existing = byExpiry.get(key);
      if (existing) {
        existing.count += 1;
      } else {
        byExpiry.set(key, { expiryMs: c.expiryMs, count: 1 });
      }
    }

    const sorted = Array.from(byExpiry.entries())
      .map(([expiryRaw, info]) => ({
        expiryRaw,
        expiryMs: info.expiryMs,
        expiryIso: formatExpiryIsoFromMs(info.expiryMs),
        count: info.count,
      }))
      .sort((a, b) => a.expiryMs - b.expiryMs);

    // Last expiry within each YYYY-MM calendar month is classified as MONTHLY, earlier ones as WEEKLY
    const maxExpiryPerMonth = new Map<string, number>();
    for (const e of sorted) {
      const ym = e.expiryIso.slice(0, 7);
      const prevMax = maxExpiryPerMonth.get(ym) || 0;
      if (e.expiryMs > prevMax) maxExpiryPerMonth.set(ym, e.expiryMs);
    }

    const nowMs = Date.now();
    return sorted.slice(0, 8).map((e) => {
      const ym = e.expiryIso.slice(0, 7);
      const isLastOfMonth = maxExpiryPerMonth.get(ym) === e.expiryMs;
      // If there are multiple expiries in the same month, last one is monthly; if only one exists far out (>20d), monthly
      const sameMonthCount = sorted.filter((x) => x.expiryIso.slice(0, 7) === ym).length;
      const daysToExpiry = Math.max(0, Math.ceil((e.expiryMs - nowMs) / (24 * 60 * 60 * 1000)));
      const kind: SensexExpiryKind =
        isLastOfMonth && (sameMonthCount > 1 || daysToExpiry > 14) ? 'MONTHLY' : 'WEEKLY';
      return {
        expiryRaw: e.expiryRaw,
        expiryIso: e.expiryIso,
        expiryLabel: formatExpiryLabel(e.expiryIso, kind),
        kind,
        daysToExpiry,
        contractCount: e.count,
      };
    });
  }

  private pickSelectedExpiry(
    expiries: SensexExpiryInfo[],
    requestedExpiryRaw?: string | null
  ): SensexExpiryInfo | null {
    if (expiries.length === 0) return null;
    if (requestedExpiryRaw) {
      const exact = expiries.find((e) => e.expiryRaw === requestedExpiryRaw);
      if (exact) return exact;
    }
    if (this.selectedExpiryRaw) {
      const current = expiries.find((e) => e.expiryRaw === this.selectedExpiryRaw);
      if (current) return current;
    }
    if (this.config.preferredExpiryKind === 'MONTHLY') {
      const monthly = expiries.find((e) => e.kind === 'MONTHLY');
      if (monthly) return monthly;
    } else if (this.config.preferredExpiryKind === 'WEEKLY') {
      const weekly = expiries.find((e) => e.kind === 'WEEKLY');
      if (weekly) return weekly;
    }
    return expiries[0];
  }

  private estimateOptionPremium(
    spot: number,
    strike: number,
    optionType: 'CE' | 'PE',
    daysToExpiry: number,
    momentumPct: number
  ): {
    ltp: number;
    open: number;
    high: number;
    low: number;
    prevClose: number;
    bidPrice: number;
    askPrice: number;
    bidQty: number;
    askQty: number;
    volume: number;
    openInterest: number;
    oiChangePct: number;
    premiumMove1mPct: number;
    premiumMove5mPct: number;
  } {
    const intrinsic = optionType === 'CE' ? Math.max(0, spot - strike) : Math.max(0, strike - spot);
    const distance = Math.abs(spot - strike);
    const dteFactor = Math.sqrt(Math.max(0.35, daysToExpiry) / 7);
    const atmTimeValue = Math.max(85, spot * 0.0042 * dteFactor);
    const decay = Math.exp(-Math.pow(distance / (SENSEX_STRIKE_STEP * 3.8), 1.65));
    const directionalBias =
      optionType === 'CE' ? momentumPct * 14 : -momentumPct * 14;
    const rawLtp = Math.max(5, intrinsic + atmTimeValue * decay + directionalBias * decay);
    const ltp = roundToTick(rawLtp, 0.05);

    const spreadFactor = distance <= SENSEX_STRIKE_STEP ? 0.0022 : 0.0045;
    const halfSpread = Math.max(0.05, roundToTick(ltp * spreadFactor * 0.5, 0.05));
    const bidPrice = roundToTick(Math.max(0.05, ltp - halfSpread), 0.05);
    const askPrice = roundToTick(ltp + halfSpread, 0.05);

    const isAtmOrNear = distance <= SENSEX_STRIKE_STEP;
    const baseVol = isAtmOrNear ? 48000 : distance <= 200 ? 22000 : 8500;
    const baseOi = isAtmOrNear ? 34000 : distance <= 200 ? 19000 : 9000;
    const momentumBoost =
      (optionType === 'CE' && momentumPct > 0) || (optionType === 'PE' && momentumPct < 0)
        ? 1 + Math.min(1.6, Math.abs(momentumPct) * 4.5)
        : 0.78;
    const volume = Math.round(baseVol * momentumBoost);
    const openInterest = Math.round(baseOi * (0.95 + Math.min(0.45, Math.abs(momentumPct) * 1.4)));
    const oiChangePct = Number(
      (
        ((optionType === 'CE' && momentumPct > 0) || (optionType === 'PE' && momentumPct < 0)
          ? 6.4 + Math.abs(momentumPct) * 26
          : -1.8 + Math.abs(momentumPct) * 3) * (isAtmOrNear ? 1.15 : 0.85)
      ).toFixed(2)
    );
    const premiumMove5mPct = Number(
      ((optionType === 'CE' ? momentumPct : -momentumPct) * (isAtmOrNear ? 18 : 14)).toFixed(2)
    );
    const premiumMove1mPct = Number((premiumMove5mPct * 0.48).toFixed(2));
    const prevClose = roundToTick(Math.max(2, ltp / (1 + premiumMove5mPct / 100)), 0.05);
    const open = roundToTick((prevClose + ltp) / 2, 0.05);
    const high = roundToTick(Math.max(ltp, open, prevClose) * 1.03, 0.05);
    const low = roundToTick(Math.min(ltp, open, prevClose) * 0.96, 0.05);

    return {
      ltp,
      open,
      high,
      low,
      prevClose,
      bidPrice,
      askPrice,
      bidQty: isAtmOrNear ? 600 : 200,
      askQty: isAtmOrNear ? 540 : 180,
      volume,
      openInterest,
      oiChangePct,
      premiumMove1mPct,
      premiumMove5mPct,
    };
  }

  public async refreshMarketData(
    force = false,
    requestedExpiryRaw?: string | null,
    ctx?: AngelBrokerSessionContext
  ): Promise<void> {
    const nowMs = Date.now();
    if (requestedExpiryRaw) {
      this.selectedExpiryRaw = requestedExpiryRaw;
    }
    if (
      !force &&
      !requestedExpiryRaw &&
      this.lastRefreshedAtMs > 0 &&
      nowMs - this.lastRefreshedAtMs < AUTO_REFRESH_INTERVAL_MS - 2000
    ) {
      return;
    }
    if (
      force &&
      !requestedExpiryRaw &&
      this.lastRefreshedAtMs > 0 &&
      nowMs - this.lastRefreshedAtMs < MIN_MANUAL_REFRESH_GAP_MS
    ) {
      return;
    }
    if (this.refreshingPromise) {
      return this.refreshingPromise;
    }

    this.refreshingPromise = (async () => {
      try {
        const nowIso = new Date().toISOString();
        const ist = getISTParts();

        // 1. Fetch live BSE SENSEX spot quote & 1m/5m candles
        let spotUpdated = false;
        const angelQuotes = await angelBrokerService.fetchFullMarketQuotes('BSE', [SENSEX_SPOT_TOKEN], ctx);
        const angelSpot = angelQuotes.get(SENSEX_SPOT_TOKEN);

        const [yahoo5m, yahoo1m] = await Promise.all([
          this.fetchYahooSensexCandles('5m'),
          this.fetchYahooSensexCandles('1m'),
        ]);

        // Try Angel One historical 1m & 5m candles when authenticated
        let angelCandles1m: RawCandle[] = [];
        let angelCandles5m: RawCandle[] = [];
        const brokerStatus = angelBrokerService.getStatus();
        if (brokerStatus.isConnected && brokerStatus.isRealSessionAuthenticated) {
          const fromDate = `${ist.dateStr} 09:15`;
          const toDate = `${ist.dateStr} ${ist.timeStr.slice(0, 5)}`;
          const [c1, c5] = await Promise.all([
            angelBrokerService.fetchHistoricalCandles('BSE', SENSEX_SPOT_TOKEN, 'ONE_MINUTE', fromDate, toDate, ctx),
            angelBrokerService.fetchHistoricalCandles('BSE', SENSEX_SPOT_TOKEN, 'FIVE_MINUTE', fromDate, toDate, ctx),
          ]);
          angelCandles1m = c1;
          angelCandles5m = c5;
        }

        if (angelCandles1m.length >= 3) this.candles1m = angelCandles1m;
        else if (yahoo1m?.candles?.length) this.candles1m = yahoo1m.candles;

        if (angelCandles5m.length >= 3) this.candles5m = angelCandles5m;
        else if (yahoo5m?.candles?.length) this.candles5m = yahoo5m.candles;

        const trend1mInfo = this.computeTrendFromCandles(this.candles1m);
        const trend5mInfo = this.computeTrendFromCandles(this.candles5m);

        if (angelSpot && angelSpot.ltp > 10000) {
          const atm = Math.round(angelSpot.ltp / SENSEX_STRIKE_STEP) * SENSEX_STRIKE_STEP;
          this.spotQuote = {
            symbol: 'SENSEX',
            symboltoken: SENSEX_SPOT_TOKEN,
            ltp: Number(angelSpot.ltp.toFixed(2)),
            open: Number((angelSpot.open || angelSpot.ltp).toFixed(2)),
            high: Number((angelSpot.high || angelSpot.ltp).toFixed(2)),
            low: Number((angelSpot.low || angelSpot.ltp).toFixed(2)),
            prevClose: Number((angelSpot.close || angelSpot.ltp).toFixed(2)),
            change: Number(angelSpot.netChange.toFixed(2)),
            changePercent: Number(angelSpot.percentChange.toFixed(2)),
            atmStrike: atm,
            strikeStep: SENSEX_STRIKE_STEP,
            trend1m: trend1mInfo.trend,
            trend5m: trend5mInfo.trend,
            momentum1mPct: trend1mInfo.momentumPct,
            momentum5mPct: trend5mInfo.momentumPct,
            dataSource: 'ANGEL_SMARTAPI_BSE',
            updatedAt: nowIso,
          };
          spotUpdated = true;
        } else if (yahoo1m || yahoo5m) {
          const src = yahoo1m || yahoo5m!;
          const atm = Math.round(src.ltp / SENSEX_STRIKE_STEP) * SENSEX_STRIKE_STEP;
          const change = Number((src.ltp - src.prevClose).toFixed(2));
          const changePercent =
            src.prevClose > 0 ? Number(((change / src.prevClose) * 100).toFixed(2)) : 0;
          this.spotQuote = {
            symbol: 'SENSEX',
            symboltoken: SENSEX_SPOT_TOKEN,
            ltp: Number(src.ltp.toFixed(2)),
            open: Number(src.open.toFixed(2)),
            high: Number(src.high.toFixed(2)),
            low: Number(src.low.toFixed(2)),
            prevClose: Number(src.prevClose.toFixed(2)),
            change,
            changePercent,
            atmStrike: atm,
            strikeStep: SENSEX_STRIKE_STEP,
            trend1m: trend1mInfo.trend,
            trend5m: trend5mInfo.trend,
            momentum1mPct: trend1mInfo.momentumPct,
            momentum5mPct: trend5mInfo.momentumPct,
            dataSource: 'YAHOO_BSESN',
            updatedAt: nowIso,
          };
          spotUpdated = true;
        }

        if (!spotUpdated) {
          this.spotQuote = {
            ...this.spotQuote,
            atmStrike: Math.round(this.spotQuote.ltp / SENSEX_STRIKE_STEP) * SENSEX_STRIKE_STEP,
            trend1m: trend1mInfo.trend,
            trend5m: trend5mInfo.trend,
            momentum1mPct: trend1mInfo.momentumPct,
            momentum5mPct: trend5mInfo.momentumPct,
            updatedAt: nowIso,
          };
        }

        // 2. Load official BSE F&O (BFO) SENSEX option contracts from Angel One OpenAPIScripMaster.json
        const master = await angelBrokerService.getSensexOptionContracts(false);
        let availableExpiries = this.classifyExpiries(master.contracts);
        let activeLotSize =
          master.contracts[0]?.lotSize && master.contracts[0].lotSize > 0
            ? master.contracts[0].lotSize
            : DEFAULT_BSE_SENSEX_LOT_SIZE;

        if (availableExpiries.length === 0) {
          availableExpiries = buildFallbackExpiries();
        }
        const selectedExpiry = this.pickSelectedExpiry(availableExpiries, requestedExpiryRaw);
        if (selectedExpiry) {
          this.selectedExpiryRaw = selectedExpiry.expiryRaw;
        }

        this.contractMasterState = {
          loaded: master.loaded && master.contracts.length > 0,
          verifiedBfoContracts: master.contracts.length,
          activeLotSize,
          strikeStep: SENSEX_STRIKE_STEP,
          selectedExpiry,
          availableExpiries,
          lastLoadedAt: master.loadedAt,
          error: master.error,
        };

        // 3. Build ±5 strike option chain around live ATM strike
        const atm = this.spotQuote.atmStrike;
        const targetStrikes: number[] = [];
        for (let step = -5; step <= 5; step++) {
          targetStrikes.push(atm + step * SENSEX_STRIKE_STEP);
        }

        const contractsForExpiry = selectedExpiry
          ? master.contracts.filter((c) => c.expiryRaw === selectedExpiry.expiryRaw)
          : [];

        const contractLookup = new Map<string, (typeof master.contracts)[number]>();
        for (const c of contractsForExpiry) {
          contractLookup.set(`${c.strike}|${c.optionType}`, c);
        }

        const resolvedContracts: SensexOptionContract[] = [];
        for (const strike of targetStrikes) {
          for (const optType of ['CE', 'PE'] as const) {
            const official = contractLookup.get(`${strike}|${optType}`);
            const moneyness: 'ATM' | 'ITM' | 'OTM' =
              strike === atm
                ? 'ATM'
                : optType === 'CE'
                ? strike < atm
                  ? 'ITM'
                  : 'OTM'
                : strike > atm
                ? 'ITM'
                : 'OTM';

            if (official && selectedExpiry) {
              activeLotSize = official.lotSize || activeLotSize;
              resolvedContracts.push({
                exchange: 'BFO',
                tradingsymbol: official.tradingsymbol,
                symboltoken: official.symboltoken,
                underlying: 'SENSEX',
                strike,
                optionType: optType,
                expiryRaw: official.expiryRaw,
                expiryIso: selectedExpiry.expiryIso,
                expiryKind: selectedExpiry.kind,
                lotSize: official.lotSize,
                tickSize: official.tickSize || 0.05,
                freezeQty: official.freezeQty || 1000,
                moneyness,
                verifiedFromScripMaster: true,
              });
            } else if (selectedExpiry) {
              // Offline fallback contract descriptor strictly flagged verifiedFromScripMaster: false (blocked from LIVE orders)
              const yy = selectedExpiry.expiryIso.slice(2, 4);
              const mon = selectedExpiry.expiryRaw.slice(2, 5);
              const dd = selectedExpiry.expiryRaw.slice(0, 2);
              const fallbackSym = `SENSEX${yy}${mon}${dd}${strike}${optType}`;
              resolvedContracts.push({
                exchange: 'BFO',
                tradingsymbol: fallbackSym,
                symboltoken: `FALLBACK_${strike}_${optType}`,
                underlying: 'SENSEX',
                strike,
                optionType: optType,
                expiryRaw: selectedExpiry.expiryRaw,
                expiryIso: selectedExpiry.expiryIso,
                expiryKind: selectedExpiry.kind,
                lotSize: activeLotSize,
                tickSize: 0.05,
                freezeQty: 1000,
                moneyness,
                verifiedFromScripMaster: false,
              });
            }
          }
        }
        this.contractMasterState.activeLotSize = activeLotSize;

        // 4. Batch-fetch FULL live BFO option quotes from Angel One SmartAPI for verified tokens
        const liveTokens = resolvedContracts
          .filter((c) => c.verifiedFromScripMaster)
          .map((c) => c.symboltoken);
        const liveOptionQuotes =
          liveTokens.length > 0
            ? await angelBrokerService.fetchFullMarketQuotes('BFO', liveTokens, ctx)
            : new Map();

        const nextQuoteBySymbol = new Map<string, SensexOptionQuote>();
        const rowMap = new Map<number, SensexOptionChainRow>();

        for (const strike of targetStrikes) {
          rowMap.set(strike, {
            strike,
            moneynessCe: strike === atm ? 'ATM' : strike < atm ? 'ITM' : 'OTM',
            moneynessPe: strike === atm ? 'ATM' : strike > atm ? 'ITM' : 'OTM',
            isAtm: strike === atm,
            ce: null,
            pe: null,
          });
        }

        const effectiveMomentum =
          this.spotQuote.momentum5mPct !== 0
            ? this.spotQuote.momentum5mPct
            : this.spotQuote.changePercent * 0.25;

        for (const contract of resolvedContracts) {
          const liveQ = contract.verifiedFromScripMaster
            ? liveOptionQuotes.get(contract.symboltoken)
            : undefined;
          let optionQuote: SensexOptionQuote;

          if (liveQ && liveQ.ltp > 0) {
            const hist = this.quoteHistory.get(contract.tradingsymbol) || [];
            const prev1m = hist[hist.length - 1];
            const prev5m = hist.length >= 5 ? hist[hist.length - 5] : hist[0];
            const premiumMove1mPct =
              prev1m && prev1m.ltp > 0
                ? Number((((liveQ.ltp - prev1m.ltp) / prev1m.ltp) * 100).toFixed(2))
                : Number((liveQ.percentChange * 0.25).toFixed(2));
            const premiumMove5mPct =
              prev5m && prev5m.ltp > 0
                ? Number((((liveQ.ltp - prev5m.ltp) / prev5m.ltp) * 100).toFixed(2))
                : Number(liveQ.percentChange.toFixed(2));
            const oiChangePct =
              prev5m && prev5m.oi > 0
                ? Number((((liveQ.openInterest - prev5m.oi) / prev5m.oi) * 100).toFixed(2))
                : 0;
            const prevVolDelta =
              prev1m && liveQ.tradeVolume >= prev1m.volume
                ? liveQ.tradeVolume - prev1m.volume
                : liveQ.tradeVolume;
            const avgVolStep = Math.max(250, liveQ.tradeVolume / Math.max(1, hist.length + 1));
            const volumeSpikeRatio = Number(Math.min(6, Math.max(0.5, prevVolDelta / avgVolStep)).toFixed(2));

            const bidPrice = liveQ.bidPrice > 0 ? liveQ.bidPrice : roundToTick(liveQ.ltp * 0.998, 0.05);
            const askPrice = liveQ.askPrice > 0 ? liveQ.askPrice : roundToTick(liveQ.ltp * 1.002, 0.05);
            const spreadPct =
              liveQ.ltp > 0
                ? Number((Math.max(0, askPrice - bidPrice) / liveQ.ltp * 100).toFixed(2))
                : 9.99;

            hist.push({
              ltp: liveQ.ltp,
              oi: liveQ.openInterest,
              volume: liveQ.tradeVolume,
              ts: Date.now(),
            });
            if (hist.length > 20) hist.shift();
            this.quoteHistory.set(contract.tradingsymbol, hist);

            optionQuote = {
              contract,
              ltp: Number(liveQ.ltp.toFixed(2)),
              open: Number(liveQ.open.toFixed(2)),
              high: Number(liveQ.high.toFixed(2)),
              low: Number(liveQ.low.toFixed(2)),
              prevClose: Number(liveQ.close.toFixed(2)),
              changePct: Number(liveQ.percentChange.toFixed(2)),
              premiumMove1mPct,
              premiumMove5mPct,
              volume: liveQ.tradeVolume,
              volumeSpikeRatio,
              openInterest: liveQ.openInterest,
              oiChangePct,
              bidPrice,
              askPrice,
              bidQty: liveQ.bidQty,
              askQty: liveQ.askQty,
              spreadPct,
              dataSource: 'ANGEL_SMARTAPI_BFO',
              updatedAt: nowIso,
            };
          } else {
            const est = this.estimateOptionPremium(
              this.spotQuote.ltp,
              contract.strike,
              contract.optionType,
              selectedExpiry?.daysToExpiry ?? 3,
              effectiveMomentum
            );
            const spreadPct =
              est.ltp > 0 ? Number((((est.askPrice - est.bidPrice) / est.ltp) * 100).toFixed(2)) : 0.5;
            optionQuote = {
              contract,
              ltp: est.ltp,
              open: est.open,
              high: est.high,
              low: est.low,
              prevClose: est.prevClose,
              changePct: est.premiumMove5mPct,
              premiumMove1mPct: est.premiumMove1mPct,
              premiumMove5mPct: est.premiumMove5mPct,
              volume: est.volume,
              volumeSpikeRatio: Number(
                Math.min(4.5, Math.max(0.8, 1.15 + Math.abs(est.premiumMove1mPct) * 0.35)).toFixed(2)
              ),
              openInterest: est.openInterest,
              oiChangePct: est.oiChangePct,
              bidPrice: est.bidPrice,
              askPrice: est.askPrice,
              bidQty: est.bidQty,
              askQty: est.askQty,
              spreadPct,
              dataSource: 'ESTIMATED_FALLBACK',
              updatedAt: nowIso,
            };
          }

          nextQuoteBySymbol.set(contract.tradingsymbol, optionQuote);
          const row = rowMap.get(contract.strike);
          if (row) {
            if (contract.optionType === 'CE') row.ce = optionQuote;
            else row.pe = optionQuote;
          }
        }

        this.quoteBySymbol = nextQuoteBySymbol;
        this.optionChain = Array.from(rowMap.values()).sort((a, b) => a.strike - b.strike);
        this.lastRefreshedAtMs = Date.now();

        // 5. Recompute Smart Options Scanner (BUY CE / BUY PE / NO TRADE)
        this.recomputeScannerSignals();

        // 6. Update MTM P&L, Trailing Stop-Loss, Target/SL exits, and Mandatory Same-Day Square-Off
        await this.evaluateOpenPositionsAndSquareOff();

        // 7. Run auto-trading cycle if enabled, within trading window, and 24/7 daemon is not paused/emergency-stopped
        let daemonAllowsNewEntries = true;
        try {
          const dRow = getDb()
            .prepare(
              `SELECT enabled, paused, emergency_stop_active FROM Autonomous_Trading_Daemon_State WHERE id = 1`
            )
            .get() as { enabled?: number; paused?: number; emergency_stop_active?: number } | undefined;
          if (dRow && (dRow.emergency_stop_active || !dRow.enabled || dRow.paused)) {
            daemonAllowsNewEntries = false;
          }
        } catch {
          daemonAllowsNewEntries = true;
        }
        if (this.config.enabled && this.config.autoTradingEnabled && daemonAllowsNewEntries) {
          await this.runAutoTradingCycle();
        }
      } finally {
        this.refreshingPromise = null;
      }
    })();

    return this.refreshingPromise;
  }

  private computeRiskPositionSizing(entryPrice: number, lotSize: number): {
    stopLossPrice: number;
    targetPrice: number;
    suggestedLots: number;
    quantity: number;
  } {
    const rr = Math.max(1, this.config.riskRewardRatio);
    const initialTrail = computeInitialStrikeTrailingSl(entryPrice, 0.05);
    const stopLossPrice = initialTrail.initialStopLoss;
    const slPoints = Math.max(0.5, initialTrail.trailingSlPoints);
    const targetPrice = roundToTick(entryPrice + slPoints * rr, 0.05);

    const drawdownLots = drawdownTradeSettingsService.getEnforcedLotsIfInDrawdown();
    let suggestedLots = Math.max(1, drawdownLots ?? this.config.lotQuantity);
    if (drawdownLots === null && this.config.useRiskBasedLots && this.config.riskPerTradeInr > 0) {
      const riskPerLot = slPoints * Math.max(1, lotSize);
      if (riskPerLot > 0) {
        const riskDerivedLots = Math.max(1, Math.floor(this.config.riskPerTradeInr / riskPerLot));
        suggestedLots = Math.min(Math.max(1, this.config.lotQuantity), riskDerivedLots);
      }
    }
    const quantity = suggestedLots * Math.max(1, lotSize);
    return { stopLossPrice, targetPrice, suggestedLots, quantity };
  }

  private recomputeScannerSignals(): void {
    const buyCeSignals: SensexScannerSignal[] = [];
    const buyPeSignals: SensexScannerSignal[] = [];
    const noTradeSignals: SensexScannerSignal[] = [];
    const nowIso = new Date().toISOString();
    const atm = this.spotQuote.atmStrike;

    // Scan ATM ± 2 strikes (ATM, ITM-1, ITM-2, OTM-1, OTM-2)
    const candidateRows = this.optionChain.filter(
      (r) => Math.abs(r.strike - atm) <= SENSEX_STRIKE_STEP * 2
    );

    for (const row of candidateRows) {
      for (const optType of ['CE', 'PE'] as const) {
        const q = optType === 'CE' ? row.ce : row.pe;
        if (!q) continue;

        const { contract } = q;
        const reasons: string[] = [];
        const rejectionReasons: string[] = [];

        // Direction filter from Admin Console
        const directionAllowed =
          this.config.directionMode === 'BOTH' ||
          (this.config.directionMode === 'CE_ONLY' && optType === 'CE') ||
          (this.config.directionMode === 'PE_ONLY' && optType === 'PE');
        if (!directionAllowed) {
          rejectionReasons.push(`Blocked by Admin direction mode (${this.config.directionMode})`);
        }

        // Strike preference check (ATM preferred by default, or ITM/OTM per admin setting)
        const strikeMatchesPref = contract.moneyness === this.config.strikePreference;
        if (contract.moneyness === 'ATM') {
          reasons.push('ATM preferred strike');
        } else if (strikeMatchesPref) {
          reasons.push(`Matches Admin ${this.config.strikePreference} strike preference`);
        }

        // 1m & 5m candle confirmation
        const candle1mConfirmed =
          optType === 'CE'
            ? this.spotQuote.trend1m === 'BULLISH' || q.premiumMove1mPct >= 1.2
            : this.spotQuote.trend1m === 'BEARISH' || q.premiumMove1mPct >= 1.2;
        const candle5mConfirmed =
          optType === 'CE'
            ? this.spotQuote.trend5m === 'BULLISH' || q.premiumMove5mPct >= 2.2
            : this.spotQuote.trend5m === 'BEARISH' || q.premiumMove5mPct >= 2.2;

        if (candle1mConfirmed && candle5mConfirmed) {
          reasons.push('1m & 5m momentum confirmed');
        } else {
          if (!candle1mConfirmed) rejectionReasons.push('1m candle momentum unconfirmed');
          if (!candle5mConfirmed) rejectionReasons.push('5m trend confirmation pending');
        }

        // Fast premium movement
        const fastMovePassed = q.premiumMove1mPct >= 1.0 || q.premiumMove5mPct >= 2.5;
        if (fastMovePassed) {
          reasons.push(
            `Fast premium move (+${Math.max(q.premiumMove1mPct, q.premiumMove5mPct).toFixed(1)}%)`
          );
        } else {
          rejectionReasons.push('Premium momentum below threshold');
        }

        // Liquidity & Volume
        const liquidityPassed =
          q.volume >= this.config.minVolume && q.openInterest >= this.config.minOpenInterest;
        if (liquidityPassed) {
          reasons.push(`High volume (${q.volume.toLocaleString('en-IN')}) & OI`);
        } else {
          rejectionReasons.push(
            `Low liquidity (Vol ${q.volume.toLocaleString('en-IN')} / OI ${q.openInterest.toLocaleString('en-IN')})`
          );
        }

        // Increasing OI
        const oiPassed = q.oiChangePct > 0;
        if (oiPassed) {
          reasons.push(`Increasing OI (+${q.oiChangePct.toFixed(1)}%)`);
        } else {
          rejectionReasons.push(`OI not expanding (${q.oiChangePct.toFixed(1)}%)`);
        }

        // Bid-Ask spread filter
        const spreadPassed = q.spreadPct <= this.config.maxSpreadPct;
        if (spreadPassed) {
          reasons.push(`Tight spread (${q.spreadPct.toFixed(2)}%)`);
        } else {
          rejectionReasons.push(`Wide Bid-Ask spread (${q.spreadPct.toFixed(2)}% > ${this.config.maxSpreadPct}%)`);
        }

        // Score calculation (0-100)
        let score = 0;
        if (contract.moneyness === 'ATM') score += 22;
        else if (strikeMatchesPref) score += 16;
        else score += 8;
        if (candle1mConfirmed) score += 16;
        if (candle5mConfirmed) score += 18;
        if (fastMovePassed) score += Math.min(20, 10 + Math.max(0, q.premiumMove5mPct));
        if (liquidityPassed) score += 10;
        if (oiPassed) score += 8;
        if (spreadPassed) score += 6;
        score = Math.min(100, Math.round(score));

        const sizing = this.computeRiskPositionSizing(q.ltp, contract.lotSize);

        const qualified =
          this.config.enabled &&
          directionAllowed &&
          strikeMatchesPref &&
          candle1mConfirmed &&
          candle5mConfirmed &&
          fastMovePassed &&
          liquidityPassed &&
          oiPassed &&
          spreadPassed &&
          score >= 70;

        if (!strikeMatchesPref && rejectionReasons.length === 0) {
          rejectionReasons.push(`Strike is ${contract.moneyness}; Admin preference is ${this.config.strikePreference}`);
        }
        if (!this.config.enabled) {
          rejectionReasons.push('SENSEX trading is disabled by Admin');
        }

        const action = qualified ? (optType === 'CE' ? 'BUY_CE' : 'BUY_PE') : 'NO_TRADE';
        const signal: SensexScannerSignal = {
          signalId: `SX_${contract.tradingsymbol}_${optType}`,
          action,
          optionType: optType,
          strike: contract.strike,
          moneyness: contract.moneyness,
          tradingsymbol: contract.tradingsymbol,
          symboltoken: contract.symboltoken,
          exchange: 'BFO',
          expiryRaw: contract.expiryRaw,
          expiryKind: contract.expiryKind,
          lotSize: contract.lotSize,
          spotPrice: this.spotQuote.ltp,
          currentPremium: q.ltp,
          entryPrice: q.ltp,
          stopLossPrice: sizing.stopLossPrice,
          targetPrice: sizing.targetPrice,
          riskPerTradeInr: this.config.riskPerTradeInr,
          suggestedLots: sizing.suggestedLots,
          quantity: sizing.quantity,
          riskRewardRatio: this.config.riskRewardRatio,
          volume: q.volume,
          openInterest: q.openInterest,
          oiChangePct: q.oiChangePct,
          bidPrice: q.bidPrice,
          askPrice: q.askPrice,
          spreadPct: q.spreadPct,
          premiumMove1mPct: q.premiumMove1mPct,
          premiumMove5mPct: q.premiumMove5mPct,
          candle1mConfirmed,
          candle5mConfirmed,
          liquidityPassed,
          spreadPassed,
          oiPassed,
          momentumScore: score,
          confidenceLabel: score >= 82 ? 'HIGH' : score >= 65 ? 'MODERATE' : 'LOW',
          qualified,
          reasons,
          rejectionReasons,
          dataSource: q.dataSource,
          verifiedFromScripMaster: contract.verifiedFromScripMaster,
          generatedAt: nowIso,
        };

        if (action === 'BUY_CE') buyCeSignals.push(signal);
        else if (action === 'BUY_PE') buyPeSignals.push(signal);
        else noTradeSignals.push(signal);
      }
    }

    buyCeSignals.sort((a, b) => b.momentumScore - a.momentumScore);
    buyPeSignals.sort((a, b) => b.momentumScore - a.momentumScore);
    noTradeSignals.sort((a, b) => b.momentumScore - a.momentumScore);

    this.scannerState = {
      buyCeSignals,
      buyPeSignals,
      noTradeSignals,
      totalScanned: buyCeSignals.length + buyPeSignals.length + noTradeSignals.length,
    };
  }

  private mapTradeRow(r: any): SensexTradeRecord {
    return {
      id: String(r.id),
      subscriberId: String(r.subscriber_id),
      subscriberEmail: String(r.subscriber_email),
      subscriberName: String(r.subscriber_name),
      tradeDate: String(r.trade_date),
      executionMode: r.execution_mode === 'LIVE' ? 'LIVE' : 'PAPER_TRADING',
      exchange: 'BFO',
      tradingsymbol: String(r.tradingsymbol),
      symboltoken: String(r.symboltoken),
      optionType: r.option_type === 'PE' ? 'PE' : 'CE',
      strike: Number(r.strike),
      moneyness: r.moneyness === 'ITM' || r.moneyness === 'OTM' ? r.moneyness : 'ATM',
      expiryRaw: String(r.expiry_raw),
      expiryKind: r.expiry_kind === 'MONTHLY' ? 'MONTHLY' : 'WEEKLY',
      side: 'BUY',
      orderType: r.order_type === 'LIMIT' ? 'LIMIT' : 'MARKET',
      lots: Number(r.lots),
      lotSize: Number(r.lot_size),
      quantity: Number(r.quantity),
      entryPrice: Number(r.entry_price),
      currentPremium: Number(r.current_premium),
      exitPrice: r.exit_price !== null && r.exit_price !== undefined ? Number(r.exit_price) : null,
      stopLossPrice: Number(r.stop_loss_price),
      initialStopLossPrice: Number(r.initial_stop_loss_price),
      targetPrice: Number(r.target_price),
      highestPremiumSeen: Number(r.highest_premium_seen),
      trailingSlActive: Boolean(r.trailing_sl_active),
      riskPerTradeInr: Number(r.risk_per_trade_inr),
      riskRewardRatio: Number(r.risk_reward_ratio),
      grossPnl: Number(r.gross_pnl),
      chargesInr: Number(r.charges_inr),
      netPnl: Number(r.net_pnl),
      pnlPercent: Number(r.pnl_percent),
      status: r.status,
      orderStatus: r.order_status,
      brokerOrderId: r.broker_order_id ? String(r.broker_order_id) : null,
      exitBrokerOrderId: r.exit_broker_order_id ? String(r.exit_broker_order_id) : null,
      signalId: r.signal_id ? String(r.signal_id) : null,
      entryTime: String(r.entry_time),
      exitTime: r.exit_time ? String(r.exit_time) : null,
      exitReason: r.exit_reason ? String(r.exit_reason) : null,
      notes: r.notes ? String(r.notes) : null,
    };
  }

  private getOpenTrades(subscriberId?: string): SensexTradeRecord[] {
    this.ensureTables();
    const db = getDb();
    const rows = subscriberId
      ? (db
          .prepare(
            `SELECT * FROM Sensex_Options_Trades
             WHERE subscriber_id = ? AND status = 'OPEN'
             ORDER BY entry_time DESC`
          )
          .all(subscriberId) as any[])
      : (db
          .prepare(
            `SELECT * FROM Sensex_Options_Trades
             WHERE status = 'OPEN'
             ORDER BY entry_time DESC`
          )
          .all() as any[]);
    return rows.map((r) => this.mapTradeRow(r));
  }

  private getTodayTrades(subscriberId: string, tradeDate: string): SensexTradeRecord[] {
    this.ensureTables();
    const db = getDb();
    const rows = db
      .prepare(
        `SELECT * FROM Sensex_Options_Trades
         WHERE subscriber_id = ? AND trade_date = ?
         ORDER BY entry_time DESC`
      )
      .all(subscriberId, tradeDate) as any[];
    return rows.map((r) => this.mapTradeRow(r));
  }

  private getRecentHistory(subscriberId: string, limit = 40): SensexTradeRecord[] {
    this.ensureTables();
    const db = getDb();
    const rows = db
      .prepare(
        `SELECT * FROM Sensex_Options_Trades
         WHERE subscriber_id = ?
         ORDER BY entry_time DESC
         LIMIT ?`
      )
      .all(subscriberId, limit) as any[];
    return rows.map((r) => this.mapTradeRow(r));
  }

  private async verifyBrokerOrderStatus(
    orderId: string,
    ctx?: AngelBrokerSessionContext
  ): Promise<{
    confirmed: boolean;
    rejected: boolean;
    averagePrice: number | null;
    statusText: string;
  }> {
    try {
      const book = await angelBrokerService.fetchOrderBook(ctx, true);
      const orders = book.orders || [];
      const matched = orders.find((o) => String(o.orderId) === String(orderId));
      if (!matched) {
        return { confirmed: false, rejected: false, averagePrice: null, statusText: 'PENDING_VERIFICATION' };
      }
      const st = String(matched.status || '').toUpperCase();
      if (st === 'COMPLETE') {
        return {
          confirmed: true,
          rejected: false,
          averagePrice: matched.averagePrice > 0 ? matched.averagePrice : null,
          statusText: 'CONFIRMED',
        };
      }
      if (st === 'REJECTED' || st === 'CANCELLED') {
        return {
          confirmed: false,
          rejected: true,
          averagePrice: null,
          statusText: matched.text || st,
        };
      }
      return {
        confirmed: false,
        rejected: false,
        averagePrice: matched.averagePrice > 0 ? matched.averagePrice : null,
        statusText: st || 'OPEN',
      };
    } catch {
      return { confirmed: false, rejected: false, averagePrice: null, statusText: 'PENDING_VERIFICATION' };
    }
  }

  public async executeSignal(
    actor: SensexActorContext,
    params: {
      tradingsymbol?: string;
      signalId?: string;
      lots?: number;
      orderType?: SensexOrderType;
      allowFallbackInPaper?: boolean;
    }
  ): Promise<SensexTradeRecord> {
    this.ensureTables();
    if (!this.config.enabled) {
      throw new Error('SENSEX OPTIONS trading is currently disabled in Admin Console.');
    }

    const ist = getISTParts();
    const startMin = parseTimeToMinutes(this.config.tradingStartTime, 9 * 60 + 20);
    const endMin = parseTimeToMinutes(this.config.tradingEndTime, 15 * 60);
    const sqMin = parseTimeToMinutes(this.config.mandatorySquareOffTime, 15 * 60 + 15);
    const executionMode = this.config.executionMode;

    // Enforce trading window strictly in LIVE mode (allow Paper Trading testing anytime so validation is testable off-hours)
    if (executionMode === 'LIVE') {
      if (ist.dayOfWeek === 0 || ist.dayOfWeek === 6) {
        throw new Error('BSE market is closed on weekends. Live SENSEX orders are blocked.');
      }
      if (ist.minutesOfDay >= sqMin) {
        throw new Error(
          `Past mandatory same-day square-off time (${this.config.mandatorySquareOffTime} IST). No new overnight positions allowed.`
        );
      }
      if (ist.minutesOfDay < startMin || ist.minutesOfDay > endMin) {
        throw new Error(
          `Outside Admin configured SENSEX trading window (${this.config.tradingStartTime}–${this.config.tradingEndTime} IST).`
        );
      }
    }

    // Ensure fresh quotes are available
    if (this.optionChain.length === 0) {
      await this.refreshMarketData(true);
    }

    // Locate requested signal or contract
    const allSignals = [
      ...this.scannerState.buyCeSignals,
      ...this.scannerState.buyPeSignals,
      ...this.scannerState.noTradeSignals,
    ];
    const reqSym = params.tradingsymbol ? params.tradingsymbol.toUpperCase().trim() : '';
    let matchedSignal =
      (params.signalId && allSignals.find((s) => s.signalId === params.signalId)) ||
      (reqSym && allSignals.find((s) => s.tradingsymbol === reqSym)) ||
      this.scannerState.buyCeSignals[0] ||
      this.scannerState.buyPeSignals[0];

    if (!matchedSignal) {
      throw new Error('No SENSEX option contract available for execution right now.');
    }

    // Enforce Admin CE/PE direction restriction
    if (
      (this.config.directionMode === 'CE_ONLY' && matchedSignal.optionType !== 'CE') ||
      (this.config.directionMode === 'PE_ONLY' && matchedSignal.optionType !== 'PE')
    ) {
      throw new Error(
        `Admin direction filter is set to ${this.config.directionMode}; ${matchedSignal.optionType} orders are blocked.`
      );
    }

    // Risk limits per subscriber (strictly isolated)
    const todayTrades = this.getTodayTrades(actor.subscriberId, ist.dateStr);
    const activeOpen = todayTrades.filter((t) => t.status === 'OPEN');
    const nonRejectedCount = todayTrades.filter((t) => t.status !== 'REJECTED').length;
    const liveDailyPnl = todayTrades.reduce((acc, t) => acc + t.netPnl, 0);

    if (liveDailyPnl <= -Math.abs(this.config.maxDailyLossInr)) {
      this.logAudit({
        actorEmail: actor.email,
        subscriberId: actor.subscriberId,
        eventType: 'ORDER_BLOCKED_DAILY_LOSS',
        executionMode,
        tradingsymbol: matchedSignal.tradingsymbol,
        status: 'BLOCKED',
        detail: `Max daily loss limit (₹${this.config.maxDailyLossInr}) reached (current P&L ₹${liveDailyPnl.toFixed(2)}).`,
      });
      throw new Error(
        `Maximum daily loss limit (₹${this.config.maxDailyLossInr.toLocaleString('en-IN')}) reached. SENSEX trading halted for today.`
      );
    }

    const drawdownEval = drawdownTradeSettingsService.evaluateDrawdownEnforcement({
      subscriberId: actor.subscriberId,
      tradeDate: ist.dateStr,
      currentNetPnl: liveDailyPnl,
      tradesTakenToday: nonRejectedCount,
    });
    if (drawdownEval.blocked) {
      throw new Error(
        drawdownEval.blockReason ||
          'Drawdown Trade Settings maximum trade limit reached for today.'
      );
    }

    if (nonRejectedCount >= this.config.maxDailyTrades) {
      throw new Error(
        `Maximum daily trade limit (${this.config.maxDailyTrades}) reached for today.`
      );
    }

    if (activeOpen.length >= this.config.maxOpenPositions) {
      throw new Error(
        `Maximum open SENSEX positions (${this.config.maxOpenPositions}) already active.`
      );
    }

    // Duplicate order prevention (active symbol OR recent cooldown)
    if (activeOpen.some((t) => t.tradingsymbol === matchedSignal!.tradingsymbol)) {
      this.logAudit({
        actorEmail: actor.email,
        subscriberId: actor.subscriberId,
        eventType: 'DUPLICATE_ORDER_BLOCKED',
        executionMode,
        tradingsymbol: matchedSignal.tradingsymbol,
        status: 'BLOCKED',
        detail: `Duplicate BUY blocked: an OPEN position already exists for ${matchedSignal.tradingsymbol}.`,
      });
      throw new Error(
        `Duplicate order prevented: an open position already exists for ${matchedSignal.tradingsymbol}.`
      );
    }

    const guardKey = `${actor.subscriberId}|${matchedSignal.tradingsymbol}`;
    const lastOrderAt = this.recentOrderGuard.get(guardKey) || 0;
    if (Date.now() - lastOrderAt < DUPLICATE_ORDER_COOLDOWN_MS) {
      throw new Error(
        `Duplicate order protection active for ${matchedSignal.tradingsymbol}. Please wait 45 seconds before retrying.`
      );
    }
    this.recentOrderGuard.set(guardKey, Date.now());

    const chosenOrderType: SensexOrderType =
      params.orderType === 'LIMIT' || params.orderType === 'MARKET'
        ? params.orderType
        : this.config.orderType;

    const sizing = this.computeRiskPositionSizing(matchedSignal.currentPremium, matchedSignal.lotSize);
    const drawdownLots = drawdownEval.active ? drawdownEval.enforcedLots : null;
    const chosenLots =
      drawdownLots !== null
        ? drawdownLots
        : typeof params.lots === 'number' && Number.isFinite(params.lots) && params.lots >= 1
        ? Math.min(50, Math.floor(params.lots))
        : sizing.suggestedLots;
    const quantity = chosenLots * matchedSignal.lotSize;

    let fillPrice = matchedSignal.currentPremium;
    let brokerOrderId: string | null = null;
    let orderStatus: SensexTradeRecord['orderStatus'] = 'PAPER_FILLED';
    let tradeStatus: SensexTradeRecord['status'] = 'OPEN';
    let notes = `${executionMode} BUY ${matchedSignal.optionType} (${matchedSignal.moneyness}, ${matchedSignal.expiryKind})`;

    if (executionMode === 'LIVE') {
      const safety = this.getLiveSafetyState();
      if (!safety.canPlaceLiveOrders) {
        this.logAudit({
          actorEmail: actor.email,
          subscriberId: actor.subscriberId,
          eventType: 'LIVE_ORDER_BLOCKED_SAFETY',
          executionMode: 'LIVE',
          tradingsymbol: matchedSignal.tradingsymbol,
          status: 'BLOCKED',
          detail: safety.blockingReasons.join(' | '),
        });
        throw new Error(`LIVE SENSEX order blocked: ${safety.blockingReasons.join(' ')}`);
      }

      if (!matchedSignal.verifiedFromScripMaster) {
        throw new Error(
          `Contract ${matchedSignal.tradingsymbol} is not verified in official BSE Scrip Master (BFO). Live order blocked.`
        );
      }

      const brokerCtx: AngelBrokerSessionContext = {
        subscriberEmail: actor.role === 'SUBSCRIBER' ? actor.email : null,
        role: actor.role,
      };

      const orderRes = await angelBrokerService.placeOrderLive(
        {
          symbol: matchedSignal.tradingsymbol,
          exchange: 'BFO',
          symboltoken: matchedSignal.symboltoken,
          side: 'BUY',
          quantity,
          ordertype: chosenOrderType,
          price: chosenOrderType === 'LIMIT' ? matchedSignal.currentPremium : 0,
          producttype: 'INTRADAY',
          variety: 'NORMAL',
          duration: 'DAY',
          orderPurpose: 'ENTRY',
          idempotencyKey: matchedSignal.signalId,
        },
        brokerCtx
      );

      if (!orderRes.success || !orderRes.orderId) {
        this.logAudit({
          actorEmail: actor.email,
          subscriberId: actor.subscriberId,
          eventType: 'LIVE_ORDER_FAILED',
          executionMode: 'LIVE',
          tradingsymbol: matchedSignal.tradingsymbol,
          status: 'ERROR',
          detail: orderRes.message || 'Angel One BFO placeOrder failed.',
        });
        throw new Error(
          orderRes.message || 'Angel One BFO order placement failed.'
        );
      }

      brokerOrderId = orderRes.orderId;
      // Verify order status via Angel One order book before confirming execution
      const verification = await this.verifyBrokerOrderStatus(brokerOrderId, brokerCtx);
      if (verification.rejected) {
        orderStatus = 'REJECTED';
        tradeStatus = 'REJECTED';
        notes = `Broker rejected order: ${verification.statusText}`;
      } else if (verification.confirmed) {
        orderStatus = 'CONFIRMED';
        if (verification.averagePrice && verification.averagePrice > 0) {
          fillPrice = verification.averagePrice;
        }
        notes = `Live BFO order verified COMPLETE on Angel One (Order ID ${brokerOrderId}).`;
      } else {
        orderStatus = 'PENDING_VERIFICATION';
        notes = `Live BFO order placed (Order ID ${brokerOrderId}); awaiting final fill confirmation.`;
      }
    } else {
      brokerOrderId = `PAPER-SX-${Date.now().toString(36).toUpperCase()}`;
      // Auto-register active subscriber for paper/auto monitoring
      this.autoOrderSubscribers.set(actor.subscriberId, actor);
    }

    const updatedSizing = this.computeRiskPositionSizing(fillPrice, matchedSignal.lotSize);
    const tradeId = `sx_trd_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
    const entryTime = new Date().toISOString();

    const record: SensexTradeRecord = {
      id: tradeId,
      subscriberId: String(actor.subscriberId || 'UNKNOWN'),
      subscriberEmail: String(actor.email || ''),
      subscriberName: String(actor.fullName || actor.email || 'Subscriber'),
      tradeDate: ist.dateStr,
      executionMode,
      exchange: 'BFO',
      tradingsymbol: matchedSignal.tradingsymbol,
      symboltoken: matchedSignal.symboltoken,
      optionType: matchedSignal.optionType,
      strike: matchedSignal.strike,
      moneyness: matchedSignal.moneyness,
      expiryRaw: matchedSignal.expiryRaw,
      expiryKind: matchedSignal.expiryKind,
      side: 'BUY',
      orderType: chosenOrderType,
      lots: chosenLots,
      lotSize: matchedSignal.lotSize,
      quantity,
      entryPrice: fillPrice,
      currentPremium: fillPrice,
      exitPrice: tradeStatus === 'REJECTED' ? fillPrice : null,
      stopLossPrice: updatedSizing.stopLossPrice,
      initialStopLossPrice: updatedSizing.stopLossPrice,
      targetPrice: updatedSizing.targetPrice,
      highestPremiumSeen: fillPrice,
      trailingSlActive: false,
      riskPerTradeInr: this.config.riskPerTradeInr,
      riskRewardRatio: this.config.riskRewardRatio,
      grossPnl: 0,
      chargesInr: 0,
      netPnl: 0,
      pnlPercent: 0,
      status: tradeStatus,
      orderStatus,
      brokerOrderId,
      exitBrokerOrderId: null,
      signalId: matchedSignal.signalId,
      entryTime,
      exitTime: tradeStatus === 'REJECTED' ? entryTime : null,
      exitReason: tradeStatus === 'REJECTED' ? notes : null,
      notes,
    };

    const db = getDb();
    db.prepare(
      `INSERT INTO Sensex_Options_Trades (
        id, subscriber_id, subscriber_email, subscriber_name, trade_date,
        execution_mode, exchange, tradingsymbol, symboltoken, option_type,
        strike, moneyness, expiry_raw, expiry_kind, side, order_type,
        lots, lot_size, quantity, entry_price, current_premium, exit_price,
        stop_loss_price, initial_stop_loss_price, target_price, highest_premium_seen,
        trailing_sl_active, risk_per_trade_inr, risk_reward_ratio,
        gross_pnl, charges_inr, net_pnl, pnl_percent,
        status, order_status, broker_order_id, exit_broker_order_id,
        signal_id, entry_time, exit_time, exit_reason, notes
      ) VALUES (
        ?, ?, ?, ?, ?,
        ?, ?, ?, ?, ?,
        ?, ?, ?, ?, ?, ?,
        ?, ?, ?, ?, ?, ?,
        ?, ?, ?, ?,
        ?, ?, ?,
        ?, ?, ?, ?,
        ?, ?, ?, ?,
        ?, ?, ?, ?, ?
      )`
    ).run(
      record.id,
      record.subscriberId,
      record.subscriberEmail,
      record.subscriberName,
      record.tradeDate,
      record.executionMode,
      record.exchange,
      record.tradingsymbol,
      record.symboltoken,
      record.optionType,
      record.strike,
      record.moneyness,
      record.expiryRaw,
      record.expiryKind,
      record.side,
      record.orderType,
      record.lots,
      record.lotSize,
      record.quantity,
      record.entryPrice,
      record.currentPremium,
      record.exitPrice,
      record.stopLossPrice,
      record.initialStopLossPrice,
      record.targetPrice,
      record.highestPremiumSeen,
      record.trailingSlActive ? 1 : 0,
      record.riskPerTradeInr,
      record.riskRewardRatio,
      record.grossPnl,
      record.chargesInr,
      record.netPnl,
      record.pnlPercent,
      record.status,
      record.orderStatus,
      record.brokerOrderId,
      record.exitBrokerOrderId,
      record.signalId,
      record.entryTime,
      record.exitTime,
      record.exitReason,
      record.notes
    );

    this.logAudit({
      actorEmail: actor.email,
      subscriberId: actor.subscriberId,
      eventType: tradeStatus === 'REJECTED' ? 'ORDER_REJECTED' : 'ORDER_PLACED',
      executionMode,
      tradingsymbol: record.tradingsymbol,
      orderId: record.brokerOrderId,
      status: tradeStatus === 'REJECTED' ? 'ERROR' : 'OK',
      detail: `${executionMode} BUY ${record.tradingsymbol} (${record.lots} lot / qty ${record.quantity}) @ ₹${record.entryPrice.toFixed(2)} | SL ₹${record.stopLossPrice.toFixed(2)} | TGT ₹${record.targetPrice.toFixed(2)} | Status: ${record.orderStatus}`,
    });

    return record;
  }

  public async closePosition(
    actor: SensexActorContext,
    tradeId: string,
    reason = 'Manual Exit',
    exitStatus: SensexTradeRecord['status'] = 'MANUAL_EXIT',
    overrideExitPrice?: number
  ): Promise<SensexTradeRecord> {
    this.ensureTables();
    const db = getDb();
    const row = db
      .prepare('SELECT * FROM Sensex_Options_Trades WHERE id = ?')
      .get(tradeId) as any;
    if (!row) {
      throw new Error('SENSEX trade position not found.');
    }
    const trade = this.mapTradeRow(row);
    // Strict subscriber resource ownership check
    if (actor.role !== 'ADMIN' && trade.subscriberId !== actor.subscriberId) {
      throw new Error('Access denied: you can only close your own SENSEX positions.');
    }
    if (trade.status !== 'OPEN') {
      return trade;
    }

    const liveQuote = this.quoteBySymbol.get(trade.tradingsymbol);
    let exitPrice =
      typeof overrideExitPrice === 'number' && Number.isFinite(overrideExitPrice) && overrideExitPrice > 0
        ? roundToTick(overrideExitPrice, 0.05)
        : liveQuote?.ltp || trade.currentPremium || trade.entryPrice;

    let exitBrokerOrderId: string | null = null;
    let nextOrderStatus: SensexTradeRecord['orderStatus'] =
      trade.executionMode === 'LIVE' ? 'EXIT_CONFIRMED' : 'PAPER_FILLED';

    if (trade.executionMode === 'LIVE') {
      const brokerCtx: AngelBrokerSessionContext = {
        subscriberEmail: actor.role === 'SUBSCRIBER' ? actor.email : null,
        role: actor.role,
      };
      const exitRes = await angelBrokerService.placeOrderLive(
        {
          symbol: trade.tradingsymbol,
          exchange: 'BFO',
          symboltoken: trade.symboltoken,
          side: 'SELL',
          quantity: trade.quantity,
          ordertype: 'MARKET',
          price: 0,
          producttype: 'INTRADAY',
          variety: 'NORMAL',
          duration: 'DAY',
          orderPurpose: 'MANUAL_EXIT',
          idempotencyKey: `${trade.id}-EXIT`,
        },
        brokerCtx
      );
      if (!exitRes.success || !exitRes.orderId) {
        this.logAudit({
          actorEmail: actor.email,
          subscriberId: trade.subscriberId,
          eventType: 'LIVE_EXIT_FAILED',
          executionMode: 'LIVE',
          tradingsymbol: trade.tradingsymbol,
          status: 'ERROR',
          detail: exitRes.message || 'Live BFO exit order failed.',
        });
        throw new Error(exitRes.message || 'Live BFO exit order failed.');
      }
      exitBrokerOrderId = exitRes.orderId;
      const verified = await this.verifyBrokerOrderStatus(exitBrokerOrderId, brokerCtx);
      if (verified.averagePrice && verified.averagePrice > 0) {
        exitPrice = verified.averagePrice;
      }
      nextOrderStatus = verified.confirmed ? 'EXIT_CONFIRMED' : 'PENDING_VERIFICATION';
    } else {
      exitBrokerOrderId = `PAPER-EXIT-${Date.now().toString(36).toUpperCase()}`;
    }

    const grossPnl = Number(((exitPrice - trade.entryPrice) * trade.quantity).toFixed(2));
    const chargesInr = estimateChargesInr(trade.entryPrice, exitPrice, trade.quantity);
    const netPnl = Number((grossPnl - chargesInr).toFixed(2));
    const capitalUsed = Math.max(1, trade.entryPrice * trade.quantity);
    const pnlPercent = Number(((netPnl / capitalUsed) * 100).toFixed(2));
    const exitTime = new Date().toISOString();

    db.prepare(
      `UPDATE Sensex_Options_Trades
       SET current_premium = ?,
           exit_price = ?,
           gross_pnl = ?,
           charges_inr = ?,
           net_pnl = ?,
           pnl_percent = ?,
           status = ?,
           order_status = ?,
           exit_broker_order_id = ?,
           exit_time = ?,
           exit_reason = ?
       WHERE id = ?`
    ).run(
      exitPrice,
      exitPrice,
      grossPnl,
      chargesInr,
      netPnl,
      pnlPercent,
      exitStatus,
      nextOrderStatus,
      exitBrokerOrderId,
      exitTime,
      reason,
      trade.id
    );

    this.logAudit({
      actorEmail: actor.email,
      subscriberId: trade.subscriberId,
      eventType: `POSITION_${exitStatus}`,
      executionMode: trade.executionMode,
      tradingsymbol: trade.tradingsymbol,
      orderId: exitBrokerOrderId,
      status: 'OK',
      detail: `Closed ${trade.tradingsymbol} @ ₹${exitPrice.toFixed(2)} (${reason}) | Net P&L: ₹${netPnl.toFixed(2)}`,
    });

    // If a paper trade completed end-to-end successfully, record paper validation eligibility
    if (trade.executionMode === 'PAPER_TRADING' && !this.config.paperValidationPassed) {
      this.config.paperValidationPassed = true;
      this.config.paperValidatedAt = exitTime;
      this.persistConfigToDb();
    }

    const updated = db
      .prepare('SELECT * FROM Sensex_Options_Trades WHERE id = ?')
      .get(trade.id) as any;
    return this.mapTradeRow(updated);
  }

  public async squareOffOpenPositions(
    actor: SensexActorContext,
    scope: 'SELF' | 'ALL_SUBSCRIBERS' = 'SELF',
    reason = 'Mandatory Same-Day Square-Off'
  ): Promise<{ closedCount: number; failedCount: number; trades: SensexTradeRecord[] }> {
    const targetOpen =
      scope === 'ALL_SUBSCRIBERS' && actor.role === 'ADMIN'
        ? this.getOpenTrades()
        : this.getOpenTrades(actor.subscriberId);

    const closed: SensexTradeRecord[] = [];
    let failedCount = 0;

    for (const pos of targetOpen) {
      try {
        const res = await this.closePosition(actor, pos.id, reason, 'SQUARED_OFF');
        closed.push(res);
      } catch {
        failedCount += 1;
      }
    }
    return { closedCount: closed.length, failedCount, trades: closed };
  }

  private async evaluateOpenPositionsAndSquareOff(): Promise<void> {
    const openTrades = this.getOpenTrades();
    if (openTrades.length === 0) return;

    const ist = getISTParts();
    const sqMin = parseTimeToMinutes(this.config.mandatorySquareOffTime, 15 * 60 + 15);
    const db = getDb();

    for (const pos of openTrades) {
      // Mandatory no-overnight carry-forward check: close any prior-day open position immediately
      const isPriorDay = pos.tradeDate < ist.dateStr;
      const isPastSquareOff = ist.minutesOfDay >= sqMin && ist.dayOfWeek >= 1 && ist.dayOfWeek <= 5;

      const liveQuote = this.quoteBySymbol.get(pos.tradingsymbol);
      const currentPremium = liveQuote?.ltp || pos.currentPremium || pos.entryPrice;

      if (isPriorDay || isPastSquareOff) {
        const systemActor: SensexActorContext = {
          subscriberId: pos.subscriberId,
          email: pos.subscriberEmail,
          fullName: pos.subscriberName,
          role: 'ADMIN',
        };
        const reason = isPriorDay
          ? 'No overnight carry-forward enforced (prior session position squared off)'
          : `Mandatory same-day square-off triggered at ${this.config.mandatorySquareOffTime} IST`;
        try {
          await this.closePosition(systemActor, pos.id, reason, 'SQUARED_OFF', currentPremium);
        } catch {
          // Recorded in audit log
        }
        continue;
      }

      // Live MTM update + Strike Premium-Wise Automatic Trailing Stop-Loss (2 / 5 / 8 / 10 pts)
      const trailEval = evaluateStrikeTrailingSl({
        entryPremium: pos.entryPrice,
        currentPremium,
        highestPremium: pos.highestPremiumSeen,
        currentActiveSl: pos.stopLossPrice,
        tick: 0.05,
      });
      const nextHighest = trailEval.highestPremium;
      const nextSl = this.config.trailingStopLossEnabled
        ? trailEval.activeTrailingSl
        : pos.stopLossPrice;
      const nextTrailingActive =
        pos.trailingSlActive || (this.config.trailingStopLossEnabled && trailEval.slRaised);

      const grossPnl = Number(((currentPremium - pos.entryPrice) * pos.quantity).toFixed(2));
      const chargesInr = estimateChargesInr(pos.entryPrice, currentPremium, pos.quantity);
      const netPnl = Number((grossPnl - chargesInr).toFixed(2));
      const pnlPercent = Number(
        ((netPnl / Math.max(1, pos.entryPrice * pos.quantity)) * 100).toFixed(2)
      );

      // Profit-Protection Trailing Mode on Target Achievement (DO NOT auto-exit on target activation tick):
      // Lock targetPrice as the mandatory minimum SL floor and trail dynamically upward.
      let effectiveSl = nextSl;
      let effectiveTrailing = nextTrailingActive;
      let justArmedTargetFloor = false;
      if (currentPremium >= pos.targetPrice) {
        justArmedTargetFloor = pos.stopLossPrice < pos.targetPrice;
        const trailStep = Number(Math.min(10, Math.max(1, nextHighest * 0.035)).toFixed(2));
        effectiveSl = Number(Math.max(nextSl, pos.targetPrice, nextHighest - trailStep).toFixed(2));
        effectiveTrailing = true;
      }

      db.prepare(
        `UPDATE Sensex_Options_Trades
         SET current_premium = ?,
             highest_premium_seen = ?,
             stop_loss_price = ?,
             trailing_sl_active = ?,
             gross_pnl = ?,
             charges_inr = ?,
             net_pnl = ?,
             pnl_percent = ?
         WHERE id = ?`
      ).run(
        currentPremium,
        nextHighest,
        effectiveSl,
        effectiveTrailing ? 1 : 0,
        grossPnl,
        chargesInr,
        netPnl,
        pnlPercent,
        pos.id
      );

      const sysActor: SensexActorContext = {
        subscriberId: pos.subscriberId,
        email: pos.subscriberEmail,
        fullName: pos.subscriberName,
        role: 'ADMIN',
      };

      if (!justArmedTargetFloor && currentPremium <= effectiveSl) {
        const isTargetProtectedWin = effectiveTrailing && effectiveSl >= pos.targetPrice;
        try {
          await this.closePosition(
            sysActor,
            pos.id,
            isTargetProtectedWin
              ? `Profit-Protection Trailing SL ₹${effectiveSl.toFixed(2)} triggered (Target ₹${pos.targetPrice.toFixed(2)} locked)`
              : effectiveTrailing
              ? `Trailing Stop-Loss ₹${effectiveSl.toFixed(2)} triggered`
              : `Stop-Loss ₹${effectiveSl.toFixed(2)} triggered`,
            isTargetProtectedWin ? 'TARGET_HIT' : effectiveTrailing ? 'TRAILING_SL_HIT' : 'SL_HIT',
            currentPremium
          );
        } catch {
          // ignore
        }
      }
    }

    // Daily Set Target Limit Hard-Floor Protection across SENSEX open positions
    try {
      const todayKey = ist.dateStr;
      const sumRow = db
        .prepare(
          `SELECT COALESCE(SUM(net_pnl), 0) AS total_pnl,
                  SUM(CASE WHEN status = 'OPEN' THEN 1 ELSE 0 END) AS open_cnt
           FROM Sensex_Options_Trades WHERE trade_date = ?`
        )
        .get(todayKey) as { total_pnl?: number; open_cnt?: number } | undefined;
      const totalPnl = Number(sumRow?.total_pnl || 0);
      const openCnt = Number(sumRow?.open_cnt || 0);
      const targetInr = Math.max(100, this.dailyProfitTargetInr);
      const existingGuard = this.profitProtectionArmedDates.get(todayKey);
      const lockEval = evaluateProfitLockTsl({
        currentMTM: totalPnl,
        state: {
          isProfitLocked: Boolean(existingGuard),
          peakMTM: existingGuard ? existingGuard.peakInr : null,
          activeProfitFloor: existingGuard ? existingGuard.floorInr : null,
          isExiting: this.profitFloorExitInFlight.has(todayKey),
        },
        config: { ...this.profitLockConfig, dailyTargetAmount: targetInr },
        hasOpenPositions: openCnt > 0,
      });

      if (lockEval.isProfitLocked) {
        this.profitProtectionArmedDates.set(todayKey, {
          floorInr: lockEval.activeProfitFloor,
          peakInr: lockEval.peakMTM ?? totalPnl,
        });

        if (lockEval.shouldSquareOffAll && !this.profitFloorExitInFlight.has(todayKey)) {
          this.profitFloorExitInFlight.add(todayKey);
          try {
            const remainingOpen = db
              .prepare(`SELECT * FROM Sensex_Options_Trades WHERE trade_date = ? AND status = 'OPEN'`)
              .all(todayKey) as any[];
            for (const openRow of remainingOpen) {
              const p = this.mapTradeRow(openRow);
              try {
                await this.closePosition(
                  {
                    subscriberId: p.subscriberId,
                    email: p.subscriberEmail,
                    fullName: p.subscriberName,
                    role: 'ADMIN',
                  },
                  p.id,
                  lockEval.triggerReason ||
                    `Active Profit Floor ₹${lockEval.activeProfitFloor.toLocaleString('en-IN')} touched — locked daily profit`,
                  'TRAILING_SL_HIT',
                  p.currentPremium
                );
              } catch {
                // ignore
              }
            }
          } finally {
            this.profitFloorExitInFlight.delete(todayKey);
          }
        }
      }
    } catch {
      // non-fatal
    }
  }

  private async runAutoTradingCycle(): Promise<void> {
    const ist = getISTParts();
    const startMin = parseTimeToMinutes(this.config.tradingStartTime, 9 * 60 + 20);
    const endMin = parseTimeToMinutes(this.config.tradingEndTime, 15 * 60);
    const sqMin = parseTimeToMinutes(this.config.mandatorySquareOffTime, 15 * 60 + 15);
    if (
      ist.dayOfWeek === 0 ||
      ist.dayOfWeek === 6 ||
      ist.minutesOfDay < startMin ||
      ist.minutesOfDay > endMin ||
      ist.minutesOfDay >= sqMin
    ) {
      return;
    }

    const candidates = [
      ...this.scannerState.buyCeSignals,
      ...this.scannerState.buyPeSignals,
    ].sort((a, b) => b.momentumScore - a.momentumScore);
    if (candidates.length === 0) return;

    const topSignal = candidates[0];
    for (const actor of this.autoOrderSubscribers.values()) {
      try {
        await this.executeSignal(actor, { signalId: topSignal.signalId });
      } catch {
        // Respect per-subscriber risk & duplicate guards silently in background auto cycle
      }
    }
  }

  public async runBacktest(params?: {
    riskPerTradeInr?: number;
    riskRewardRatio?: number;
    stopLossPct?: number;
    trailingStopLossEnabled?: boolean;
  }): Promise<SensexBacktestResult> {
    if (this.candles5m.length < 15) {
      await this.refreshMarketData(true);
    }

    let candles = [...this.candles5m];
    let source =
      this.spotQuote.dataSource === 'ANGEL_SMARTAPI_BSE'
        ? 'Angel One SmartAPI BSE 5m Candles'
        : this.spotQuote.dataSource === 'YAHOO_BSESN'
        ? 'Live BSE SENSEX (^BSESN) 5m Intraday Candles'
        : 'Deterministic Intraday SENSEX 5m Calibration Series';

    // If market has too few live intraday candles (e.g., pre-open), synthesize a deterministic realistic intraday 5m session anchored to current spot
    if (candles.length < 20) {
      source = 'Intraday SENSEX 5m Session Replay (Anchored to Live Spot)';
      const base = this.spotQuote.ltp || 80200;
      const synthetic: RawCandle[] = [];
      let price = base * 0.996;
      const startMs = Date.now() - 72 * 5 * 60 * 1000;
      for (let i = 0; i < 72; i++) {
        // Deterministic wave + breakout impulses
        const wave = Math.sin(i * 0.28) * 48 + Math.cos(i * 0.13) * 32;
        const impulse = i >= 12 && i <= 18 ? 55 : i >= 38 && i <= 45 ? -62 : i >= 54 && i <= 60 ? 48 : 0;
        const open = price;
        const close = Number((open + wave * 0.25 + impulse * 0.45).toFixed(2));
        const high = Number((Math.max(open, close) + 38).toFixed(2));
        const low = Number((Math.min(open, close) - 34).toFixed(2));
        synthetic.push({
          timestamp: new Date(startMs + i * 5 * 60 * 1000).toISOString(),
          open,
          high,
          low,
          close,
          volume: 12000 + Math.abs(Math.round(impulse * 180)) + (i % 7) * 900,
        });
        price = close;
      }
      candles = synthetic;
    }

    const riskPerTradeInr = params?.riskPerTradeInr ?? this.config.riskPerTradeInr;
    const rr = params?.riskRewardRatio ?? this.config.riskRewardRatio;
    const slPct = (params?.stopLossPct ?? this.config.stopLossPct) / 100;
    const trailingOn = params?.trailingStopLossEnabled ?? this.config.trailingStopLossEnabled;
    const lotSize = this.contractMasterState.activeLotSize || DEFAULT_BSE_SENSEX_LOT_SIZE;

    const trades: SensexBacktestTradeItem[] = [];
    let equity = 0;
    let peakEquity = 0;
    let maxDrawdown = 0;
    let grossProfitSum = 0;
    let grossLossSum = 0;
    let dailyLossStopped = false;

    for (let i = 3; i < candles.length - 3; i++) {
      if (trades.length >= this.config.maxDailyTrades || dailyLossStopped) break;

      const cPrev2 = candles[i - 2];
      const cPrev1 = candles[i - 1];
      const cNow = candles[i];
      const move5mPct = ((cNow.close - cPrev2.close) / Math.max(1, cPrev2.close)) * 100;

      const bullishBreak =
        move5mPct >= 0.12 && cNow.close > cNow.open && cPrev1.close >= cPrev1.open;
      const bearishBreak =
        move5mPct <= -0.12 && cNow.close < cNow.open && cPrev1.close <= cPrev1.open;

      if (!bullishBreak && !bearishBreak) continue;

      const optionType: 'CE' | 'PE' = bullishBreak ? 'CE' : 'PE';
      if (
        (this.config.directionMode === 'CE_ONLY' && optionType !== 'CE') ||
        (this.config.directionMode === 'PE_ONLY' && optionType !== 'PE')
      ) {
        continue;
      }

      const strike = Math.round(cNow.close / SENSEX_STRIKE_STEP) * SENSEX_STRIKE_STEP;
      const entryPremium = roundToTick(Math.max(110, cNow.close * 0.0038), 0.05);
      const initialSl = roundToTick(entryPremium * (1 - slPct), 0.05);
      const slPts = Math.max(1, entryPremium - initialSl);
      const target = roundToTick(entryPremium + slPts * rr, 0.05);
      const lots = this.config.useRiskBasedLots
        ? Math.max(1, Math.min(this.config.lotQuantity, Math.floor(riskPerTradeInr / (slPts * lotSize))))
        : Math.max(1, this.config.lotQuantity);
      const quantity = lots * lotSize;

      let activeSl = initialSl;
      let highestPrem = entryPremium;
      let trailingActive = false;
      let exitPremium = entryPremium;
      let outcome: SensexBacktestTradeItem['outcome'] = 'EOD_SQUARE_OFF';
      let exitBar = Math.min(candles.length - 1, i + 12);

      for (let j = i + 1; j <= Math.min(candles.length - 1, i + 18); j++) {
        const bar = candles[j];
        const spotDelta = bar.close - cNow.close;
        const directionalSpotDelta = optionType === 'CE' ? spotDelta : -spotDelta;
        // Realistic ATM option delta (~0.52) + slight gamma & intraday theta
        const barPrem = roundToTick(
          Math.max(5, entryPremium + directionalSpotDelta * 0.52 - (j - i) * 0.9),
          0.05
        );
        const barHighPrem = roundToTick(
          Math.max(
            barPrem,
            entryPremium +
              (optionType === 'CE' ? bar.high - cNow.close : cNow.close - bar.low) * 0.52
          ),
          0.05
        );
        const barLowPrem = roundToTick(
          Math.max(
            2,
            entryPremium +
              (optionType === 'CE' ? bar.low - cNow.close : cNow.close - bar.high) * 0.52
          ),
          0.05
        );

        if (barHighPrem > highestPrem) highestPrem = barHighPrem;
        if (trailingOn && ((highestPrem - entryPremium) / entryPremium) * 100 >= this.config.trailingTriggerPct) {
          trailingActive = true;
          activeSl = Math.max(
            activeSl,
            roundToTick(highestPrem * (1 - this.config.trailingStepPct / 100), 0.05)
          );
        }

        if (barLowPrem <= activeSl) {
          exitPremium = activeSl;
          outcome = trailingActive ? 'TRAILING_SL' : 'SL_HIT';
          exitBar = j;
          break;
        }
        if (barHighPrem >= target) {
          exitPremium = target;
          outcome = 'TARGET_HIT';
          exitBar = j;
          break;
        }
        exitPremium = barPrem;
        exitBar = j;
      }

      const grossPnl = Number(((exitPremium - entryPremium) * quantity).toFixed(2));
      const chargesInr = estimateChargesInr(entryPremium, exitPremium, quantity);
      const netPnl = Number((grossPnl - chargesInr).toFixed(2));

      equity = Number((equity + netPnl).toFixed(2));
      if (equity > peakEquity) peakEquity = equity;
      maxDrawdown = Math.max(maxDrawdown, Number((peakEquity - equity).toFixed(2)));
      if (netPnl >= 0) grossProfitSum += netPnl;
      else grossLossSum += Math.abs(netPnl);
      if (equity <= -Math.abs(this.config.maxDailyLossInr)) {
        dailyLossStopped = true;
      }

      trades.push({
        timestamp: cNow.timestamp,
        optionType,
        strike,
        entryPremium,
        exitPremium,
        stopLoss: activeSl,
        target,
        lots,
        quantity,
        outcome,
        grossPnl,
        chargesInr,
        netPnl,
      });

      i = exitBar + 1;
    }

    const winningTrades = trades.filter((t) => t.netPnl > 0).length;
    const losingTrades = trades.filter((t) => t.netPnl <= 0).length;
    const winRatePct =
      trades.length > 0 ? Number(((winningTrades / trades.length) * 100).toFixed(1)) : 0;
    const profitFactor =
      grossLossSum > 0
        ? Number((grossProfitSum / grossLossSum).toFixed(2))
        : grossProfitSum > 0
        ? 9.99
        : 0;

    const closes = candles.map((c) => c.close);
    const result: SensexBacktestResult = {
      runAt: new Date().toISOString(),
      source,
      candlesAnalyzed: candles.length,
      spotRange: {
        low: Number(Math.min(...closes).toFixed(2)),
        high: Number(Math.max(...closes).toFixed(2)),
        start: Number(candles[0].close.toFixed(2)),
        end: Number(candles[candles.length - 1].close.toFixed(2)),
      },
      lotSize,
      riskPerTradeInr,
      riskRewardRatio: rr,
      totalTrades: trades.length,
      winningTrades,
      losingTrades,
      winRatePct,
      netPnl: equity,
      maxDrawdownInr: maxDrawdown,
      profitFactor,
      trades,
    };

    this.lastBacktest = result;
    return result;
  }

  public async getDashboardData(
    actor: SensexActorContext,
    options?: { expiryRaw?: string | null; forceRefresh?: boolean }
  ): Promise<SensexDashboardData> {
    this.ensureTables();
    // Register active subscriber for background auto-trading cycle if enabled
    this.autoOrderSubscribers.set(actor.subscriberId, actor);

    const needsRefresh =
      options?.forceRefresh ||
      Boolean(options?.expiryRaw && options.expiryRaw !== this.selectedExpiryRaw) ||
      this.optionChain.length === 0 ||
      Date.now() - this.lastRefreshedAtMs >= AUTO_REFRESH_INTERVAL_MS;

    if (needsRefresh) {
      await this.refreshMarketData(Boolean(options?.forceRefresh), options?.expiryRaw || null, {
        subscriberEmail: actor.role === 'SUBSCRIBER' ? actor.email : null,
        role: actor.role,
      });
    }

    const ist = getISTParts();
    const startMin = parseTimeToMinutes(this.config.tradingStartTime, 9 * 60 + 20);
    const endMin = parseTimeToMinutes(this.config.tradingEndTime, 15 * 60);
    const sqMin = parseTimeToMinutes(this.config.mandatorySquareOffTime, 15 * 60 + 15);
    const isWeekday = ist.dayOfWeek >= 1 && ist.dayOfWeek <= 5;
    const marketOpen = isWeekday && ist.minutesOfDay >= 9 * 60 + 15 && ist.minutesOfDay <= 15 * 60 + 30;
    const withinTradingWindow = isWeekday && ist.minutesOfDay >= startMin && ist.minutesOfDay <= endMin;
    const pastSquareOffTime = isWeekday && ist.minutesOfDay >= sqMin;

    // Strict subscriber isolation: each subscriber sees ONLY their own SENSEX trades & P&L
    const openPositions = this.getOpenTrades(actor.subscriberId);
    const todayTrades = this.getTodayTrades(actor.subscriberId, ist.dateStr);
    const recentHistory = this.getRecentHistory(actor.subscriberId, 40);

    const realizedPnl = Number(
      todayTrades
        .filter((t) => t.status !== 'OPEN' && t.status !== 'REJECTED')
        .reduce((acc, t) => acc + t.netPnl, 0)
        .toFixed(2)
    );
    const unrealizedPnl = Number(
      openPositions.reduce((acc, t) => acc + t.netPnl, 0).toFixed(2)
    );
    const liveNetPnl = Number((realizedPnl + unrealizedPnl).toFixed(2));
    const nonRejectedToday = todayTrades.filter((t) => t.status !== 'REJECTED');
    const winningTrades = nonRejectedToday.filter((t) => t.status !== 'OPEN' && t.netPnl > 0).length;
    const losingTrades = nonRejectedToday.filter((t) => t.status !== 'OPEN' && t.netPnl <= 0).length;
    const dailyLossLimitReached = liveNetPnl <= -Math.abs(this.config.maxDailyLossInr);
    const dailyTradeLimitReached = nonRejectedToday.length >= this.config.maxDailyTrades;

    let tradingBlockedReason: string | null = null;
    if (!this.config.enabled) tradingBlockedReason = 'SENSEX trading disabled by Admin.';
    else if (dailyLossLimitReached)
      tradingBlockedReason = `Max daily loss limit (₹${this.config.maxDailyLossInr.toLocaleString('en-IN')}) reached.`;
    else if (dailyTradeLimitReached)
      tradingBlockedReason = `Max daily trade limit (${this.config.maxDailyTrades}) reached.`;
    else if (openPositions.length >= this.config.maxOpenPositions)
      tradingBlockedReason = `Max open positions (${this.config.maxOpenPositions}) active.`;

    const lastRefIso =
      this.lastRefreshedAtMs > 0
        ? new Date(this.lastRefreshedAtMs).toISOString()
        : new Date().toISOString();
    const nextRefIso = new Date(
      (this.lastRefreshedAtMs || Date.now()) + AUTO_REFRESH_INTERVAL_MS
    ).toISOString();

    return {
      segmentName: 'SENSEX OPTIONS',
      exchange: 'BSE / BFO',
      istDate: ist.dateStr,
      istTime: ist.timeStr,
      marketOpen,
      withinTradingWindow,
      pastSquareOffTime,
      refreshIntervalSeconds: Math.round(AUTO_REFRESH_INTERVAL_MS / 1000),
      lastRefreshedAt: lastRefIso,
      nextRefreshAt: nextRefIso,
      indexQuote: this.spotQuote,
      contractMaster: this.contractMasterState,
      config: this.getConfig(),
      liveSafety: this.getLiveSafetyState(),
      scanner: this.scannerState,
      optionChain: this.optionChain,
      summary: {
        openPositionsCount: openPositions.length,
        todayTradesCount: nonRejectedToday.length,
        remainingTrades: Math.max(0, this.config.maxDailyTrades - nonRejectedToday.length),
        realizedPnl,
        unrealizedPnl,
        liveNetPnl,
        winningTrades,
        losingTrades,
        dailyLossLimitReached,
        dailyTradeLimitReached,
        tradingBlockedReason,
      },
      openPositions,
      todayTrades,
      recentHistory,
      lastBacktest: this.lastBacktest,
    };
  }
}

export const sensexOptionsEngine = new SensexOptionsEngine();
