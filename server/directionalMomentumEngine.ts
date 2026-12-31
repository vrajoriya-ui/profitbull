import crypto from 'crypto';
import { getDb } from './db';
import { liveMarketFetcher, LiveCandle } from './liveMarketFetcher';
import { nseOptionChainService, getOptionLotSize } from './nseOptionChainService';
import { sensexOptionsEngine } from './sensexOptionsEngine';
import { angelBrokerService, AngelBrokerSessionContext } from './angelBrokerService';
import { drawdownTradeSettingsService } from './drawdownTradeSettingsService';
import { adminTradingStrategyStore } from './adminTradingStrategyStore';
import {
  assertStrategyModuleEnabled,
  isStrategyModuleEnabled,
} from './strategyModuleGate';
import {
  computeInitialStrikeTrailingSl,
  evaluateStrikeTrailingSl,
  roundToOptionTick,
} from '../src/utils/trailingSlRules';
import {
  DEFAULT_DAILY_TARGET_AMOUNT_INR,
  DEFAULT_PROFIT_LOCK_RULE_CONFIG,
  evaluateProfitLockTsl,
  sanitizeProfitLockConfig,
  type ProfitLockRuleConfig,
} from './profitLockTslRule';
// PART A, PART B & PART D: Global Risk Protection, Breakeven Auto-Lock & Performance Sync
import {
  evaluateUniversalMonotonicTslAndBreakeven,
  getGlobalRiskProtectionConfig,
  isPostHardSquareOffBlockedIst,
} from './globalRiskProtectionService';
import { notifyEngineTradeClosed } from './enginePerformanceService';
import {
  acquireExitLockAndCancelBrokerSl,
  placeInitialBrokerSlWithFailClosed,
  releaseExitLockAndFinalizeTrade,
  trailBrokerSlUpwardOnly,
} from './brokerStopLossGuard';
import type {
  DirectionalCheckItem,
  DirectionalMarketStructure,
  DirectionalMomentumAction,
  DirectionalMomentumConfig,
  DirectionalMomentumDashboardData,
  DirectionalMomentumIndicators,
  DirectionalMomentumPaperMetrics,
  DirectionalMomentumSignal,
  DirectionalMomentumTrade,
  DirectionalOptionStrikeSelection,
  NseOptionChainSnapshot,
  NseOptionChainStrikeData,
} from '../src/types/scanner';

export interface DirectionalActorContext {
  subscriberId: string;
  email: string;
  fullName: string;
  role: 'ADMIN' | 'SUBSCRIBER';
}

export interface DirectionalUniverseItem {
  symbol: string;
  yahooTicker: string;
  instrumentGroup: 'INDEX' | 'FO_STOCK';
  exchange: 'NSE' | 'BSE';
  strikeStep: number;
}

export const DIRECTIONAL_SCAN_UNIVERSE: readonly DirectionalUniverseItem[] = [
  { symbol: 'NIFTY', yahooTicker: '^NSEI', instrumentGroup: 'INDEX', exchange: 'NSE', strikeStep: 50 },
  { symbol: 'BANKNIFTY', yahooTicker: '^NSEBANK', instrumentGroup: 'INDEX', exchange: 'NSE', strikeStep: 100 },
  { symbol: 'SENSEX', yahooTicker: '^BSESN', instrumentGroup: 'INDEX', exchange: 'BSE', strikeStep: 100 },
  { symbol: 'RELIANCE', yahooTicker: 'RELIANCE.NS', instrumentGroup: 'FO_STOCK', exchange: 'NSE', strikeStep: 20 },
  { symbol: 'HDFCBANK', yahooTicker: 'HDFCBANK.NS', instrumentGroup: 'FO_STOCK', exchange: 'NSE', strikeStep: 20 },
  { symbol: 'ICICIBANK', yahooTicker: 'ICICIBANK.NS', instrumentGroup: 'FO_STOCK', exchange: 'NSE', strikeStep: 20 },
  { symbol: 'SBIN', yahooTicker: 'SBIN.NS', instrumentGroup: 'FO_STOCK', exchange: 'NSE', strikeStep: 10 },
  { symbol: 'INFY', yahooTicker: 'INFY.NS', instrumentGroup: 'FO_STOCK', exchange: 'NSE', strikeStep: 20 },
  { symbol: 'TCS', yahooTicker: 'TCS.NS', instrumentGroup: 'FO_STOCK', exchange: 'NSE', strikeStep: 50 },
  { symbol: 'AXISBANK', yahooTicker: 'AXISBANK.NS', instrumentGroup: 'FO_STOCK', exchange: 'NSE', strikeStep: 20 },
  { symbol: 'BHARTIARTL', yahooTicker: 'BHARTIARTL.NS', instrumentGroup: 'FO_STOCK', exchange: 'NSE', strikeStep: 20 },
  { symbol: 'LT', yahooTicker: 'LT.NS', instrumentGroup: 'FO_STOCK', exchange: 'NSE', strikeStep: 50 },
];

const DEFAULT_CONFIG: Omit<DirectionalMomentumConfig, 'updatedAt'> = {
  enabled: true,
  autoExecuteEnabled: false,
  executionMode: 'PAPER_TRADING',
  minVolumeSurgeRatio: 1.5,
  bullishRsiMin: 55,
  bearishRsiMax: 45,
  maxSpreadPercent: 3.0,
  minOptionVolume: 1000,
  minOptionOiChangePercent: 2.0,
  preferItmOneStrike: false,
  riskRewardRatio: 2.0,
  defaultLots: 1,
  maxOpenPositions: 2,
  maxDailyTrades: 6,
  paperVerified: true,
  paperVerifiedAt: null,
  updatedBy: 'system',
};

const DUPLICATE_COOLDOWN_MS = 45_000;
const CANDLE_CACHE_TTL_MS = 25_000;

function getIstMeta(now = new Date()): {
  dateStr: string;
  timeStr: string;
  iso: string;
  minutesOfDay: number;
  dayOfWeek: number;
} {
  const ist = new Date(now.getTime() + 330 * 60 * 1000);
  const yyyy = ist.getUTCFullYear();
  const mm = String(ist.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(ist.getUTCDate()).padStart(2, '0');
  const hh = String(ist.getUTCHours()).padStart(2, '0');
  const min = String(ist.getUTCMinutes()).padStart(2, '0');
  const sec = String(ist.getUTCSeconds()).padStart(2, '0');
  return {
    dateStr: `${yyyy}-${mm}-${dd}`,
    timeStr: `${hh}:${min}:${sec} IST`,
    iso: now.toISOString(),
    minutesOfDay: ist.getUTCHours() * 60 + ist.getUTCMinutes(),
    dayOfWeek: ist.getUTCDay(),
  };
}

function estimateOptionChargesInr(entryPrice: number, exitPrice: number, quantity: number): number {
  const buyTurnover = Math.max(0, entryPrice) * Math.max(0, quantity);
  const sellTurnover = Math.max(0, exitPrice) * Math.max(0, quantity);
  const brokerage = 40;
  const stt = sellTurnover * 0.000625;
  const exchTxn = (buyTurnover + sellTurnover) * 0.00053;
  const gst = (brokerage + exchTxn) * 0.18;
  const sebiStamp = (buyTurnover + sellTurnover) * 0.00001 + buyTurnover * 0.00003;
  return Number((brokerage + stt + exchTxn + gst + sebiStamp).toFixed(2));
}

// ============================================================================
// PURE TECHNICAL INDICATOR CALCULATIONS (1m & 5m Candles)
// ============================================================================

export function aggregateCandlesTo5m(candles1m: LiveCandle[]): LiveCandle[] {
  if (candles1m.length === 0) return [];
  const buckets = new Map<number, LiveCandle>();
  for (const c of candles1m) {
    const bucketTs = Math.floor(c.timestamp / (5 * 60_000)) * (5 * 60_000);
    const existing = buckets.get(bucketTs);
    if (!existing) {
      buckets.set(bucketTs, { ...c, timestamp: bucketTs });
    } else {
      existing.high = Math.max(existing.high, c.high);
      existing.low = Math.min(existing.low, c.low);
      existing.close = c.close;
      existing.volume += c.volume;
    }
  }
  return Array.from(buckets.values()).sort((a, b) => a.timestamp - b.timestamp);
}

export function computeEmaSeries(values: number[], period: number): number[] {
  if (values.length === 0) return [];
  const k = 2 / (period + 1);
  const ema: number[] = [values[0]];
  for (let i = 1; i < values.length; i++) {
    ema.push(values[i] * k + ema[i - 1] * (1 - k));
  }
  return ema;
}

export function computeVwapSeries(candles: LiveCandle[]): number[] {
  const out: number[] = [];
  let cumPv = 0;
  let cumVol = 0;
  for (const c of candles) {
    const typical = (c.high + c.low + c.close) / 3;
    // For indices where Yahoo returns 0 volume, fall back to equal-weighted typical average
    const vol = c.volume > 0 ? c.volume : 1;
    cumPv += typical * vol;
    cumVol += vol;
    out.push(cumVol > 0 ? cumPv / cumVol : c.close);
  }
  return out;
}

export function computeRsi14(closes: number[], period = 14): number {
  if (closes.length < 3) return 50;
  const effPeriod = Math.min(period, closes.length - 1);
  let gains = 0;
  let losses = 0;
  for (let i = 1; i <= effPeriod; i++) {
    const diff = closes[i] - closes[i - 1];
    if (diff >= 0) gains += diff;
    else losses += Math.abs(diff);
  }
  let avgGain = gains / effPeriod;
  let avgLoss = losses / effPeriod;
  for (let i = effPeriod + 1; i < closes.length; i++) {
    const diff = closes[i] - closes[i - 1];
    const gain = diff > 0 ? diff : 0;
    const loss = diff < 0 ? Math.abs(diff) : 0;
    avgGain = (avgGain * (effPeriod - 1) + gain) / effPeriod;
    avgLoss = (avgLoss * (effPeriod - 1) + loss) / effPeriod;
  }
  if (avgLoss === 0) return avgGain === 0 ? 50 : 100;
  const rs = avgGain / avgLoss;
  return Number((100 - 100 / (1 + rs)).toFixed(2));
}

export function detectMarketStructure(candles5m: LiveCandle[]): DirectionalMarketStructure {
  if (candles5m.length < 6) return 'SIDEWAYS';
  const recent = candles5m.slice(-12);
  const mid = Math.floor(recent.length / 2);
  const firstHalf = recent.slice(0, mid);
  const secondHalf = recent.slice(mid);

  const high1 = Math.max(...firstHalf.map((c) => c.high));
  const low1 = Math.min(...firstHalf.map((c) => c.low));
  const high2 = Math.max(...secondHalf.map((c) => c.high));
  const low2 = Math.min(...secondHalf.map((c) => c.low));

  const minMove = Math.max(0.05, ((high1 + low1) / 2) * 0.0008); // ≥ 0.08% structural progress
  if (high2 > high1 + minMove && low2 > low1 + minMove * 0.5) {
    return 'HH_HL';
  }
  if (high2 < high1 - minMove * 0.5 && low2 < low1 - minMove) {
    return 'LH_LL';
  }
  return 'SIDEWAYS';
}

export interface DirectionalEvaluationInput {
  item: DirectionalUniverseItem;
  spotPrice: number;
  spotChangePercent: number;
  candles1m: LiveCandle[];
  candles5m: LiveCandle[];
  optionChain: NseOptionChainSnapshot | null;
  dataSource: string;
}

class DirectionalMomentumEngine {
  private schemaReady = false;
  private isRefreshing = false;
  private lastRefreshedAt: string | null = null;
  private latestSignals = new Map<string, DirectionalMomentumSignal>();
  private candleCache = new Map<
    string,
    { fetchedAt: number; candles1m: LiveCandle[]; candles5m: LiveCandle[]; spotPrice: number; prevClose: number; source: string }
  >();
  private inFlightExecutions = new Set<string>();
  private recentOrderCooldowns = new Map<string, number>();
  private dailyProfitTargetInr = DEFAULT_DAILY_TARGET_AMOUNT_INR;
  private profitLockConfig: ProfitLockRuleConfig = { ...DEFAULT_PROFIT_LOCK_RULE_CONFIG };
  private profitProtectionByDate = new Map<string, { floorInr: number; peakInr: number }>();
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
    const entry = this.profitProtectionByDate.get(tradingDate);
    return {
      active: Boolean(entry),
      floorInr: entry ? entry.floorInr : null,
      peakInr: entry ? entry.peakInr : 0,
    };
  }

  private ensureSchema(): void {
    if (this.schemaReady) return;
    const db = getDb();
    db.exec(`
      CREATE TABLE IF NOT EXISTS Directional_Momentum_Config (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        enabled INTEGER NOT NULL DEFAULT 1,
        auto_execute_enabled INTEGER NOT NULL DEFAULT 0,
        execution_mode TEXT NOT NULL DEFAULT 'PAPER_TRADING',
        min_volume_surge_ratio REAL NOT NULL DEFAULT 1.5,
        bullish_rsi_min REAL NOT NULL DEFAULT 55,
        bearish_rsi_max REAL NOT NULL DEFAULT 45,
        max_spread_percent REAL NOT NULL DEFAULT 3.0,
        min_option_volume INTEGER NOT NULL DEFAULT 1000,
        min_option_oi_change_percent REAL NOT NULL DEFAULT 2.0,
        prefer_itm_one_strike INTEGER NOT NULL DEFAULT 0,
        risk_reward_ratio REAL NOT NULL DEFAULT 2.0,
        default_lots INTEGER NOT NULL DEFAULT 1,
        max_open_positions INTEGER NOT NULL DEFAULT 2,
        max_daily_trades INTEGER NOT NULL DEFAULT 6,
        paper_verified INTEGER NOT NULL DEFAULT 0,
        paper_verified_at TEXT,
        updated_by TEXT NOT NULL DEFAULT 'system',
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS Directional_Momentum_Trades (
        id TEXT PRIMARY KEY,
        subscriber_id TEXT NOT NULL,
        subscriber_email TEXT NOT NULL,
        trade_date TEXT NOT NULL,
        execution_mode TEXT NOT NULL,
        symbol TEXT NOT NULL,
        exchange TEXT NOT NULL DEFAULT 'NFO',
        tradingsymbol TEXT NOT NULL,
        symboltoken TEXT,
        option_type TEXT NOT NULL,
        moneyness TEXT NOT NULL DEFAULT 'ATM',
        strike_price REAL NOT NULL,
        expiry_date TEXT NOT NULL,
        lots INTEGER NOT NULL,
        lot_size INTEGER NOT NULL,
        quantity INTEGER NOT NULL,
        entry_price REAL NOT NULL,
        current_premium REAL NOT NULL,
        highest_premium REAL NOT NULL,
        trailing_sl_points REAL NOT NULL,
        initial_stop_loss REAL NOT NULL,
        active_trailing_sl REAL NOT NULL,
        target_price REAL NOT NULL,
        gross_pnl REAL NOT NULL DEFAULT 0,
        net_pnl REAL NOT NULL DEFAULT 0,
        pnl_percent REAL NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'OPEN',
        order_status TEXT NOT NULL DEFAULT 'PAPER_FILLED',
        broker_order_id TEXT,
        exit_broker_order_id TEXT,
        entry_time TEXT NOT NULL,
        exit_time TEXT,
        exit_price REAL,
        exit_reason TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_dir_mom_trades_sub_date
        ON Directional_Momentum_Trades (subscriber_id, trade_date, status);
      CREATE INDEX IF NOT EXISTS idx_dir_mom_trades_status
        ON Directional_Momentum_Trades (status);
    `);

    const row = db
      .prepare('SELECT id FROM Directional_Momentum_Config WHERE id = 1')
      .get() as { id: number } | undefined;
    if (!row) {
      db.prepare(
        `INSERT INTO Directional_Momentum_Config (
          id, enabled, auto_execute_enabled, execution_mode,
          min_volume_surge_ratio, bullish_rsi_min, bearish_rsi_max,
          max_spread_percent, min_option_volume, min_option_oi_change_percent,
          prefer_itm_one_strike, risk_reward_ratio, default_lots,
          max_open_positions, max_daily_trades, paper_verified, paper_verified_at,
          updated_by, updated_at
        ) VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        DEFAULT_CONFIG.enabled ? 1 : 0,
        DEFAULT_CONFIG.autoExecuteEnabled ? 1 : 0,
        DEFAULT_CONFIG.executionMode,
        DEFAULT_CONFIG.minVolumeSurgeRatio,
        DEFAULT_CONFIG.bullishRsiMin,
        DEFAULT_CONFIG.bearishRsiMax,
        DEFAULT_CONFIG.maxSpreadPercent,
        DEFAULT_CONFIG.minOptionVolume,
        DEFAULT_CONFIG.minOptionOiChangePercent,
        DEFAULT_CONFIG.preferItmOneStrike ? 1 : 0,
        DEFAULT_CONFIG.riskRewardRatio,
        DEFAULT_CONFIG.defaultLots,
        DEFAULT_CONFIG.maxOpenPositions,
        DEFAULT_CONFIG.maxDailyTrades,
        0,
        null,
        DEFAULT_CONFIG.updatedBy,
        new Date().toISOString()
      );
    }

    this.schemaReady = true;
  }

  public getConfig(): DirectionalMomentumConfig {
    this.ensureSchema();
    const db = getDb();
    const r = db
      .prepare('SELECT * FROM Directional_Momentum_Config WHERE id = 1')
      .get() as any;
    if (!r) {
      return { ...DEFAULT_CONFIG, updatedAt: new Date().toISOString() };
    }
    return {
      enabled: Boolean(r.enabled),
      autoExecuteEnabled: Boolean(r.auto_execute_enabled),
      executionMode: r.execution_mode === 'LIVE' ? 'LIVE' : 'PAPER_TRADING',
      minVolumeSurgeRatio: Number(r.min_volume_surge_ratio ?? DEFAULT_CONFIG.minVolumeSurgeRatio),
      bullishRsiMin: Number(r.bullish_rsi_min ?? DEFAULT_CONFIG.bullishRsiMin),
      bearishRsiMax: Number(r.bearish_rsi_max ?? DEFAULT_CONFIG.bearishRsiMax),
      maxSpreadPercent: Number(r.max_spread_percent ?? DEFAULT_CONFIG.maxSpreadPercent),
      minOptionVolume: Number(r.min_option_volume ?? DEFAULT_CONFIG.minOptionVolume),
      minOptionOiChangePercent: Number(
        r.min_option_oi_change_percent ?? DEFAULT_CONFIG.minOptionOiChangePercent
      ),
      preferItmOneStrike: Boolean(r.prefer_itm_one_strike),
      riskRewardRatio: Number(r.risk_reward_ratio ?? DEFAULT_CONFIG.riskRewardRatio),
      defaultLots: Math.max(1, Number(r.default_lots ?? DEFAULT_CONFIG.defaultLots)),
      maxOpenPositions: Math.max(1, Number(r.max_open_positions ?? DEFAULT_CONFIG.maxOpenPositions)),
      maxDailyTrades: Math.max(1, Number(r.max_daily_trades ?? DEFAULT_CONFIG.maxDailyTrades)),
      paperVerified: true,
      paperVerifiedAt: r.paper_verified_at ? String(r.paper_verified_at) : null,
      updatedBy: String(r.updated_by || 'system'),
      updatedAt: String(r.updated_at || new Date().toISOString()),
    };
  }

  public applyGlobalExecutionMode(
    mode: 'PAPER_TRADING' | 'LIVE',
    updatedBy: string
  ): DirectionalMomentumConfig {
    this.ensureSchema();
    const db = getDb();
    const nowIso = new Date().toISOString();
    db.prepare(
      `UPDATE Directional_Momentum_Config
       SET execution_mode = ?, updated_by = ?, updated_at = ?
       WHERE id = 1`
    ).run(mode, updatedBy, nowIso);
    return this.getConfig();
  }

  public updateConfig(
    patch: Partial<DirectionalMomentumConfig> & { markPaperVerified?: boolean },
    updatedBy: string
  ): DirectionalMomentumConfig {
    this.ensureSchema();
    const cur = this.getConfig();

    const paperVerified =
      patch.markPaperVerified === true
        ? true
        : typeof patch.paperVerified === 'boolean'
        ? patch.paperVerified
        : cur.paperVerified;
    const paperVerifiedAt =
      patch.markPaperVerified === true
        ? new Date().toISOString()
        : paperVerified
        ? cur.paperVerifiedAt || new Date().toISOString()
        : null;

    const requestedMode =
      patch.executionMode === 'LIVE' || patch.executionMode === 'PAPER_TRADING'
        ? patch.executionMode
        : cur.executionMode;

    if (requestedMode === 'LIVE') {
      if (!angelBrokerService.isStaticIpVerified()) {
        throw new Error(
          'STATIC IP VERIFICATION FAILED: Fixed Google Cloud Static Outbound IP must be verified before enabling LIVE mode.'
        );
      }
      if (!angelBrokerService.hasVerifiedLiveSession()) {
        throw new Error(
          'Angel One SmartAPI session must be authenticated before enabling LIVE Directional Momentum orders.'
        );
      }
    }

    const next: DirectionalMomentumConfig = {
      enabled: typeof patch.enabled === 'boolean' ? patch.enabled : cur.enabled,
      autoExecuteEnabled:
        typeof patch.autoExecuteEnabled === 'boolean'
          ? patch.autoExecuteEnabled
          : cur.autoExecuteEnabled,
      executionMode: requestedMode,
      minVolumeSurgeRatio:
        typeof patch.minVolumeSurgeRatio === 'number' &&
        Number.isFinite(patch.minVolumeSurgeRatio) &&
        patch.minVolumeSurgeRatio >= 1.1 &&
        patch.minVolumeSurgeRatio <= 10
          ? Number(patch.minVolumeSurgeRatio.toFixed(2))
          : cur.minVolumeSurgeRatio,
      bullishRsiMin:
        typeof patch.bullishRsiMin === 'number' &&
        Number.isFinite(patch.bullishRsiMin) &&
        patch.bullishRsiMin >= 50 &&
        patch.bullishRsiMin <= 75
          ? Number(patch.bullishRsiMin.toFixed(1))
          : cur.bullishRsiMin,
      bearishRsiMax:
        typeof patch.bearishRsiMax === 'number' &&
        Number.isFinite(patch.bearishRsiMax) &&
        patch.bearishRsiMax >= 25 &&
        patch.bearishRsiMax <= 50
          ? Number(patch.bearishRsiMax.toFixed(1))
          : cur.bearishRsiMax,
      maxSpreadPercent:
        typeof patch.maxSpreadPercent === 'number' &&
        Number.isFinite(patch.maxSpreadPercent) &&
        patch.maxSpreadPercent >= 0.5 &&
        patch.maxSpreadPercent <= 10
          ? Number(patch.maxSpreadPercent.toFixed(2))
          : cur.maxSpreadPercent,
      minOptionVolume:
        typeof patch.minOptionVolume === 'number' &&
        Number.isFinite(patch.minOptionVolume) &&
        patch.minOptionVolume >= 100 &&
        patch.minOptionVolume <= 500_000
          ? Math.round(patch.minOptionVolume)
          : cur.minOptionVolume,
      minOptionOiChangePercent:
        typeof patch.minOptionOiChangePercent === 'number' &&
        Number.isFinite(patch.minOptionOiChangePercent) &&
        patch.minOptionOiChangePercent >= 0.5 &&
        patch.minOptionOiChangePercent <= 50
          ? Number(patch.minOptionOiChangePercent.toFixed(2))
          : cur.minOptionOiChangePercent,
      preferItmOneStrike:
        typeof patch.preferItmOneStrike === 'boolean'
          ? patch.preferItmOneStrike
          : cur.preferItmOneStrike,
      riskRewardRatio:
        typeof patch.riskRewardRatio === 'number' &&
        Number.isFinite(patch.riskRewardRatio) &&
        patch.riskRewardRatio >= 1.2 &&
        patch.riskRewardRatio <= 5
          ? Number(patch.riskRewardRatio.toFixed(2))
          : cur.riskRewardRatio,
      defaultLots:
        typeof patch.defaultLots === 'number' &&
        Number.isFinite(patch.defaultLots) &&
        patch.defaultLots >= 1 &&
        patch.defaultLots <= 25
          ? Math.round(patch.defaultLots)
          : cur.defaultLots,
      maxOpenPositions:
        typeof patch.maxOpenPositions === 'number' &&
        Number.isFinite(patch.maxOpenPositions) &&
        patch.maxOpenPositions >= 1 &&
        patch.maxOpenPositions <= 10
          ? Math.round(patch.maxOpenPositions)
          : cur.maxOpenPositions,
      maxDailyTrades:
        typeof patch.maxDailyTrades === 'number' &&
        Number.isFinite(patch.maxDailyTrades) &&
        patch.maxDailyTrades >= 1 &&
        patch.maxDailyTrades <= 100
          ? Math.round(patch.maxDailyTrades)
          : cur.maxDailyTrades,
      paperVerified,
      paperVerifiedAt,
      updatedBy: String(updatedBy || 'admin').slice(0, 120),
      updatedAt: new Date().toISOString(),
    };

    const db = getDb();
    db.prepare(
      `UPDATE Directional_Momentum_Config SET
        enabled = ?, auto_execute_enabled = ?, execution_mode = ?,
        min_volume_surge_ratio = ?, bullish_rsi_min = ?, bearish_rsi_max = ?,
        max_spread_percent = ?, min_option_volume = ?, min_option_oi_change_percent = ?,
        prefer_itm_one_strike = ?, risk_reward_ratio = ?, default_lots = ?,
        max_open_positions = ?, max_daily_trades = ?, paper_verified = ?, paper_verified_at = ?,
        updated_by = ?, updated_at = ?
       WHERE id = 1`
    ).run(
      next.enabled ? 1 : 0,
      next.autoExecuteEnabled ? 1 : 0,
      next.executionMode,
      next.minVolumeSurgeRatio,
      next.bullishRsiMin,
      next.bearishRsiMax,
      next.maxSpreadPercent,
      next.minOptionVolume,
      next.minOptionOiChangePercent,
      next.preferItmOneStrike ? 1 : 0,
      next.riskRewardRatio,
      next.defaultLots,
      next.maxOpenPositions,
      next.maxDailyTrades,
      next.paperVerified ? 1 : 0,
      next.paperVerifiedAt,
      next.updatedBy,
      next.updatedAt
    );

    return next;
  }

  /**
   * Pure deterministic Strict Directional Momentum Evaluator.
   * Evaluates 1m & 5m candles + VWAP + EMA 9/21 + HH/HL or LH/LL + RSI + Volume +
   * Resistance/Support close breakout + Next-candle/retest + Option OI/Volume + ATM/ITM-1 liquidity.
   * Returns QUALIFIED (BUY_CE / BUY_PE) ONLY when ALL strict rules pass; otherwise NO_TRADE.
   */
  public evaluateInstrument(
    input: DirectionalEvaluationInput,
    configInput?: DirectionalMomentumConfig
  ): DirectionalMomentumSignal {
    const cfg = configInput || this.getConfig();
    const scannedAt = new Date().toISOString();
    const { item, spotPrice, spotChangePercent, candles1m, optionChain, dataSource } = input;
    const candles5m =
      input.candles5m.length >= 6 ? input.candles5m : aggregateCandlesTo5m(candles1m);

    const buildNoTrade = (
      indicators: DirectionalMomentumIndicators,
      confirmationChecks: DirectionalCheckItem[],
      falseBreakoutGuards: DirectionalCheckItem[],
      rejectionReasons: string[],
      selectedStrike: DirectionalOptionStrikeSelection | null = null
    ): DirectionalMomentumSignal => ({
      signalId: `DMS-${item.symbol}-${Date.now()}`,
      symbol: item.symbol,
      instrumentGroup: item.instrumentGroup,
      exchange: item.exchange,
      action: 'NO_TRADE',
      qualified: false,
      statusLabel: 'NO TRADE',
      indicators,
      selectedStrike,
      confirmationChecks,
      falseBreakoutGuards,
      rejectionReasons,
      confirmationNotes: [],
      confidenceScore: 0,
      dataSource,
      scannedAt,
    });

    const emptyIndicators: DirectionalMomentumIndicators = {
      spotPrice: Number(spotPrice.toFixed(2)),
      spotChangePercent: Number(spotChangePercent.toFixed(2)),
      vwap: 0,
      vwapTrend: 'FLAT',
      spotVsVwap: 'AT_VWAP',
      ema9_1m: 0,
      ema21_1m: 0,
      ema9_5m: 0,
      ema21_5m: 0,
      emaAlignment: 'CONFLICTING',
      marketStructure: 'SIDEWAYS',
      rsi14: 50,
      volumeSurgeRatio: 0,
      sustainedVolumeConfirmed: false,
      resistanceLevel: 0,
      supportLevel: 0,
      breakoutConfirmedByClose: false,
      retestOrFollowThroughConfirmed: false,
      candleCount1m: candles1m.length,
      candleCount5m: candles5m.length,
    };

    if (candles1m.length < 22 || candles5m.length < 6 || spotPrice <= 0) {
      return buildNoTrade(
        emptyIndicators,
        [
          {
            key: 'candles',
            label: '1m & 5m Candle Feed',
            passed: false,
            detail: `Insufficient live candles (1m=${candles1m.length}, 5m=${candles5m.length}; require ≥22 1m and ≥6 5m).`,
          },
        ],
        [],
        ['Insufficient live 1m/5m candle history to confirm trend and false-breakout guards. NO TRADE.']
      );
    }

    // 1. Compute VWAP, EMA 9 & EMA 21 on 1m and 5m, RSI(14), Market Structure (HH/HL vs LH/LL)
    const closes1m = candles1m.map((c) => c.close);
    const closes5m = candles5m.map((c) => c.close);
    const ema9Series1m = computeEmaSeries(closes1m, 9);
    const ema21Series1m = computeEmaSeries(closes1m, 21);
    const ema9Series5m = computeEmaSeries(closes5m, 9);
    const ema21Series5m = computeEmaSeries(closes5m, 21);
    const vwapSeries = computeVwapSeries(candles1m);

    const ema9_1m = Number(ema9Series1m[ema9Series1m.length - 1].toFixed(2));
    const ema21_1m = Number(ema21Series1m[ema21Series1m.length - 1].toFixed(2));
    const ema9_5m = Number(ema9Series5m[ema9Series5m.length - 1].toFixed(2));
    const ema21_5m = Number(ema21Series5m[ema21Series5m.length - 1].toFixed(2));
    const vwap = Number(vwapSeries[vwapSeries.length - 1].toFixed(2));
    const prevVwap = vwapSeries[Math.max(0, vwapSeries.length - 6)];

    const vwapSlopePct = prevVwap > 0 ? ((vwap - prevVwap) / prevVwap) * 100 : 0;
    const vwapTrend: 'RISING' | 'FALLING' | 'FLAT' =
      vwapSlopePct > 0.02 ? 'RISING' : vwapSlopePct < -0.02 ? 'FALLING' : 'FLAT';

    const spotVsVwap: 'ABOVE' | 'BELOW' | 'AT_VWAP' =
      spotPrice > vwap * 1.0003 ? 'ABOVE' : spotPrice < vwap * 0.9997 ? 'BELOW' : 'AT_VWAP';

    const ema1mBull = ema9_1m > ema21_1m;
    const ema5mBull = ema9_5m > ema21_5m;
    const ema1mBear = ema9_1m < ema21_1m;
    const ema5mBear = ema9_5m < ema21_5m;
    const emaAlignment: 'BULLISH' | 'BEARISH' | 'CONFLICTING' =
      ema1mBull && ema5mBull ? 'BULLISH' : ema1mBear && ema5mBear ? 'BEARISH' : 'CONFLICTING';

    const marketStructure = detectMarketStructure(candles5m);
    const rsi14 = computeRsi14(closes5m.length >= 15 ? closes5m : closes1m, 14);

    // 2. Breakout / Breakdown & False-Breakout Protection (using closed breakout bar [-2] + confirmation/retest bar [-1])
    // Prior resistance/support window excludes the latest 2 candles so we verify a genuine breakout & next-candle confirmation
    const lookbackBars = candles1m.slice(Math.max(0, candles1m.length - 22), candles1m.length - 2);
    const resistanceLevel = Number(Math.max(...lookbackBars.map((c) => c.high)).toFixed(2));
    const supportLevel = Number(Math.min(...lookbackBars.map((c) => c.low)).toFixed(2));

    const breakoutCandle = candles1m[candles1m.length - 2];
    const confirmCandle = candles1m[candles1m.length - 1];

    const avgVolWindow = lookbackBars.map((c) => c.volume).filter((v) => v > 0);
    const avgVol =
      avgVolWindow.length > 0
        ? avgVolWindow.reduce((sum, v) => sum + v, 0) / avgVolWindow.length
        : 0;
    const peakBreakoutVol = Math.max(breakoutCandle.volume, confirmCandle.volume);
    const volumeSurgeRatio =
      avgVol > 0 ? Number((peakBreakoutVol / avgVol).toFixed(2)) : 0;

    // Sustained volume check: confirmCandle must NOT collapse to <50% of average volume (rejects isolated single-bar spike!)
    const sustainedVolumeConfirmed =
      avgVol > 0
        ? breakoutCandle.volume >= avgVol * cfg.minVolumeSurgeRatio &&
          confirmCandle.volume >= avgVol * 0.85
        : false;

    const candleRange = Math.max(0.01, breakoutCandle.high - breakoutCandle.low);
    const candleBody = Math.abs(breakoutCandle.close - breakoutCandle.open);
    const strongCandleBody = candleBody / candleRange >= 0.48;

    // Bullish close above resistance + next candle continuation or successful retest
    const bullishCloseBreakout =
      breakoutCandle.close > breakoutCandle.open &&
      strongCandleBody &&
      breakoutCandle.close > resistanceLevel;
    const bullishRetestOrContinue =
      bullishCloseBreakout &&
      confirmCandle.close >= resistanceLevel &&
      confirmCandle.low >= resistanceLevel * 0.9985 &&
      confirmCandle.close >= breakoutCandle.open;

    // Bearish close below support + next candle continuation or successful retest
    const bearishCloseBreakdown =
      breakoutCandle.close < breakoutCandle.open &&
      strongCandleBody &&
      breakoutCandle.close < supportLevel;
    const bearishRetestOrContinue =
      bearishCloseBreakdown &&
      confirmCandle.close <= supportLevel &&
      confirmCandle.high <= supportLevel * 1.0015 &&
      confirmCandle.close <= breakoutCandle.open;

    // Determine candidate direction (reject conflicting VWAP vs EMA immediately!)
    let candidateDir: 'BULLISH' | 'BEARISH' | 'UNCLEAR' = 'UNCLEAR';
    if (spotVsVwap === 'ABOVE' && emaAlignment === 'BULLISH') {
      candidateDir = 'BULLISH';
    } else if (spotVsVwap === 'BELOW' && emaAlignment === 'BEARISH') {
      candidateDir = 'BEARISH';
    }

    const breakoutConfirmedByClose =
      candidateDir === 'BULLISH'
        ? bullishCloseBreakout
        : candidateDir === 'BEARISH'
        ? bearishCloseBreakdown
        : false;

    const retestOrFollowThroughConfirmed =
      candidateDir === 'BULLISH'
        ? bullishRetestOrContinue
        : candidateDir === 'BEARISH'
        ? bearishRetestOrContinue
        : false;

    const indicators: DirectionalMomentumIndicators = {
      spotPrice: Number(spotPrice.toFixed(2)),
      spotChangePercent: Number(spotChangePercent.toFixed(2)),
      vwap,
      vwapTrend,
      spotVsVwap,
      ema9_1m,
      ema21_1m,
      ema9_5m,
      ema21_5m,
      emaAlignment,
      marketStructure,
      rsi14,
      volumeSurgeRatio,
      sustainedVolumeConfirmed,
      resistanceLevel,
      supportLevel,
      breakoutConfirmedByClose,
      retestOrFollowThroughConfirmed,
      candleCount1m: candles1m.length,
      candleCount5m: candles5m.length,
    };

    const rejectionReasons: string[] = [];
    const confirmationNotes: string[] = [];

    // 3. Build False Breakout Guards & Core Direction Checks
    const noVwapEmaConflict = candidateDir !== 'UNCLEAR';
    const notSideways = marketStructure !== 'SIDEWAYS';
    const rsiConfirmed =
      candidateDir === 'BULLISH'
        ? rsi14 >= cfg.bullishRsiMin && rsi14 <= 82
        : candidateDir === 'BEARISH'
        ? rsi14 <= cfg.bearishRsiMax && rsi14 >= 18
        : false;
    const structureAligned =
      (candidateDir === 'BULLISH' && marketStructure === 'HH_HL') ||
      (candidateDir === 'BEARISH' && marketStructure === 'LH_LL');
    const volumeConfirmed = volumeSurgeRatio >= cfg.minVolumeSurgeRatio && sustainedVolumeConfirmed;

    // 4. Option Chain CE/PE Volume + OI Confirmation & ATM / 1-Strike ITM Selection
    const desiredOptionType: 'CE' | 'PE' = candidateDir === 'BEARISH' ? 'PE' : 'CE';
    const oppositeOptionType: 'CE' | 'PE' = desiredOptionType === 'CE' ? 'PE' : 'CE';
    let optionChainFlowConfirmed = false;
    let noOptionFlowConflict = false;
    let selectedStrike: DirectionalOptionStrikeSelection | null = null;
    let optionFlowDetail = 'Live option chain unavailable — order blocked fail-closed.';
    let strikeDetail = 'No liquid ATM / 1-strike ITM contract selected.';

    if (optionChain && optionChain.liveDataAvailable && optionChain.strikes.length > 0) {
      const alignedStrikes = optionChain.strikes.filter(
        (s) => s.optionType === desiredOptionType && s.ltp > 0
      );
      const oppositeStrikes = optionChain.strikes.filter(
        (s) => s.optionType === oppositeOptionType && s.ltp > 0
      );

      const alignedVol = alignedStrikes.reduce((sum, s) => sum + s.volume, 0);
      const oppositeVol = oppositeStrikes.reduce((sum, s) => sum + s.volume, 0);
      const alignedOiDelta = alignedStrikes.reduce((sum, s) => sum + s.changeInOpenInterest, 0);
      const oppositeOiDelta = oppositeStrikes.reduce((sum, s) => sum + s.changeInOpenInterest, 0);

      // Contradictory CE vs PE signal protection
      noOptionFlowConflict = !(
        oppositeVol > alignedVol * 1.25 && oppositeOiDelta > Math.max(0, alignedOiDelta)
      );

      // Find ATM & 1-strike ITM strikes strictly
      const atmStrike = Math.round(spotPrice / item.strikeStep) * item.strikeStep;
      const itm1Strike =
        desiredOptionType === 'CE' ? atmStrike - item.strikeStep : atmStrike + item.strikeStep;

      const atmCandidate = alignedStrikes.find((s) => s.strikePrice === atmStrike) || null;
      const itmCandidate = alignedStrikes.find((s) => s.strikePrice === itm1Strike) || null;

      const scoreStrike = (
        s: NseOptionChainStrikeData,
        moneyness: 'ATM' | 'ITM_1'
      ): {
        selection: DirectionalOptionStrikeSelection;
        liquid: boolean;
        oiConfirmed: boolean;
        score: number;
      } => {
        const spreadPct =
          s.bidPrice > 0 && s.askPrice >= s.bidPrice
            ? Number((((s.askPrice - s.bidPrice) / ((s.askPrice + s.bidPrice) / 2)) * 100).toFixed(2))
            : s.volume >= cfg.minOptionVolume
            ? 0.5
            : 99;
        const slInit = computeInitialStrikeTrailingSl(s.ltp);
        const targetPrice = roundToOptionTick(s.ltp + slInit.trailingSlPoints * cfg.riskRewardRatio);
        const liquid = s.volume >= cfg.minOptionVolume && spreadPct <= cfg.maxSpreadPercent;
        const oiConfirmed =
          s.changeInOpenInterest > 0 &&
          s.pchangeInOpenInterest >= cfg.minOptionOiChangePercent &&
          s.changePercent > 0;
        const itmBonus = cfg.preferItmOneStrike && moneyness === 'ITM_1' ? 15 : 0;
        const score =
          (liquid ? 40 : 0) +
          (oiConfirmed ? 30 : 0) +
          Math.min(20, Math.log10(Math.max(10, s.volume)) * 4) +
          itmBonus -
          spreadPct * 3;
        return {
          liquid,
          oiConfirmed,
          score,
          selection: {
            exchange: item.exchange === 'BSE' ? 'BFO' : 'NFO',
            optionType: desiredOptionType,
            moneyness,
            strikePrice: s.strikePrice,
            expiryDate: s.expiryDate,
            tradingsymbol: s.tradingsymbol,
            symboltoken: s.symboltoken,
            lotSize: s.lotSize || getOptionLotSize(item.symbol),
            ltp: Number(s.ltp.toFixed(2)),
            premiumChangePercent: Number(s.changePercent.toFixed(2)),
            volume: s.volume,
            openInterest: s.openInterest,
            oiChange: s.changeInOpenInterest,
            oiChangePercent: Number(s.pchangeInOpenInterest.toFixed(2)),
            bidPrice: s.bidPrice,
            askPrice: s.askPrice,
            spreadPercent: spreadPct,
            trailingSlPoints: slInit.trailingSlPoints,
            trailingSlTierLabel: slInit.tierLabel,
            initialStopLoss: slInit.initialStopLoss,
            targetPrice,
            dataSource:
              item.symbol === 'SENSEX'
                ? 'SENSEX_BFO_LIVE'
                : optionChain.source === 'NSE_OPTION_CHAIN'
                ? 'NSE_OPTION_CHAIN'
                : 'ANGEL_SMARTAPI_LIVE',
          },
        };
      };

      const strikeChoices = [
        atmCandidate ? scoreStrike(atmCandidate, 'ATM') : null,
        itmCandidate ? scoreStrike(itmCandidate, 'ITM_1') : null,
      ].filter((x): x is NonNullable<typeof x> => x !== null);

      strikeChoices.sort((a, b) => b.score - a.score);
      const best = strikeChoices[0] || null;
      if (best) {
        selectedStrike = best.selection;
        optionChainFlowConfirmed = best.liquid && best.oiConfirmed && noOptionFlowConflict;
        optionFlowDetail = best.oiConfirmed
          ? `${desiredOptionType} ${best.selection.strikePrice} (${best.selection.moneyness}) Vol ${best.selection.volume.toLocaleString('en-IN')}, OI +${best.selection.oiChangePercent.toFixed(1)}%, Prem +${best.selection.premiumChangePercent.toFixed(1)}%`
          : `${desiredOptionType} ${best.selection.strikePrice} OI/premium momentum not confirmed (OI ${best.selection.oiChangePercent >= 0 ? '+' : ''}${best.selection.oiChangePercent.toFixed(1)}%, Prem ${best.selection.premiumChangePercent >= 0 ? '+' : ''}${best.selection.premiumChangePercent.toFixed(1)}%).`;
        strikeDetail = best.liquid
          ? `${best.selection.tradingsymbol} (${best.selection.moneyness}) · Spread ${best.selection.spreadPercent.toFixed(2)}% · Vol ${best.selection.volume.toLocaleString('en-IN')}`
          : `${best.selection.tradingsymbol} failed liquidity/spread check (Spread ${best.selection.spreadPercent.toFixed(2)}% vs max ${cfg.maxSpreadPercent}%, Vol ${best.selection.volume.toLocaleString('en-IN')}).`;
      } else {
        optionFlowDetail = `No ATM (${atmStrike}) or 1-strike ITM (${itm1Strike}) ${desiredOptionType} strike found in live chain.`;
      }
    }

    const confirmationChecks: DirectionalCheckItem[] = [
      {
        key: 'vwap',
        label: 'VWAP Position & Trend',
        passed:
          (candidateDir === 'BULLISH' && spotVsVwap === 'ABOVE' && vwapTrend !== 'FALLING') ||
          (candidateDir === 'BEARISH' && spotVsVwap === 'BELOW' && vwapTrend !== 'RISING'),
        detail: `Spot ₹${spotPrice.toFixed(2)} ${spotVsVwap.toLowerCase()} VWAP ₹${vwap.toFixed(2)} (${vwapTrend})`,
      },
      {
        key: 'ema',
        label: 'EMA 9 / EMA 21 (1m & 5m)',
        passed: emaAlignment === 'BULLISH' || emaAlignment === 'BEARISH',
        detail: `1m ${ema9_1m}/${ema21_1m} · 5m ${ema9_5m}/${ema21_5m} (${emaAlignment})`,
      },
      {
        key: 'structure',
        label: 'Swing Structure (HH/HL or LH/LL)',
        passed: structureAligned,
        detail: `Structure: ${marketStructure.replace('_', ' / ')}`,
      },
      {
        key: 'rsi',
        label: 'RSI (14) Momentum',
        passed: rsiConfirmed,
        detail: `RSI(14) = ${rsi14.toFixed(1)} (Bull ≥${cfg.bullishRsiMin}, Bear ≤${cfg.bearishRsiMax})`,
      },
      {
        key: 'volume',
        label: 'Volume Surge & Continuity',
        passed: volumeConfirmed,
        detail: `Surge ${volumeSurgeRatio.toFixed(2)}x avg (min ${cfg.minVolumeSurgeRatio}x) · Sustained=${sustainedVolumeConfirmed ? 'YES' : 'NO'}`,
      },
      {
        key: 'option_flow',
        label: `${desiredOptionType} Option Volume & OI`,
        passed: optionChainFlowConfirmed,
        detail: optionFlowDetail,
      },
      {
        key: 'strike_liquidity',
        label: 'ATM / 1-Strike ITM Liquidity',
        passed: Boolean(
          selectedStrike &&
            selectedStrike.volume >= cfg.minOptionVolume &&
            selectedStrike.spreadPercent <= cfg.maxSpreadPercent
        ),
        detail: strikeDetail,
      },
    ];

    const falseBreakoutGuards: DirectionalCheckItem[] = [
      {
        key: 'close_confirm',
        label: 'Candle Close Confirmation (No Wick Spike)',
        passed: breakoutConfirmedByClose,
        detail:
          candidateDir === 'BULLISH'
            ? `Close ₹${breakoutCandle.close.toFixed(2)} vs Resistance ₹${resistanceLevel.toFixed(2)}`
            : candidateDir === 'BEARISH'
            ? `Close ₹${breakoutCandle.close.toFixed(2)} vs Support ₹${supportLevel.toFixed(2)}`
            : 'No confirmed breakout/breakdown candle close.',
      },
      {
        key: 'retest_follow',
        label: 'Next Candle / Retest Hold',
        passed: retestOrFollowThroughConfirmed,
        detail: retestOrFollowThroughConfirmed
          ? `Follow-through candle closed ₹${confirmCandle.close.toFixed(2)} holding level.`
          : `Next candle (₹${confirmCandle.close.toFixed(2)}) has not confirmed continuation or retest.`,
      },
      {
        key: 'no_sideways',
        label: 'Non-Sideways Trend Filter',
        passed: notSideways,
        detail: notSideways
          ? `Trending structure (${marketStructure.replace('_', '/')}).`
          : 'Market is sideways / range-bound — trade blocked.',
      },
      {
        key: 'no_vwap_ema_conflict',
        label: 'No VWAP / EMA Conflict',
        passed: noVwapEmaConflict,
        detail: noVwapEmaConflict
          ? `VWAP and 1m/5m EMA 9/21 aligned (${candidateDir}).`
          : 'VWAP position and 1m/5m EMA crossover conflict — trade blocked.',
      },
      {
        key: 'no_ce_pe_conflict',
        label: 'No Contradictory CE / PE Flow',
        passed: noOptionFlowConflict,
        detail: noOptionFlowConflict
          ? `${desiredOptionType} flow aligned without opposite-side dominance.`
          : `Opposite ${oppositeOptionType} volume & OI contradict ${desiredOptionType} signal.`,
      },
      {
        key: 'no_unsustained_spike',
        label: 'Reject Un-Sustained Volume Spike',
        passed: sustainedVolumeConfirmed,
        detail: sustainedVolumeConfirmed
          ? 'Breakout + follow-through candle both backed by sustained volume.'
          : 'Volume not sustained across confirmation candle — spike rejected.',
      },
    ];

    for (const c of [...confirmationChecks, ...falseBreakoutGuards]) {
      if (!c.passed) {
        rejectionReasons.push(`${c.label}: ${c.detail}`);
      } else {
        confirmationNotes.push(`${c.label}: ${c.detail}`);
      }
    }

    const allPassed =
      candidateDir !== 'UNCLEAR' &&
      selectedStrike !== null &&
      confirmationChecks.every((c) => c.passed) &&
      falseBreakoutGuards.every((g) => g.passed);

    if (!allPassed || !selectedStrike) {
      return buildNoTrade(
        indicators,
        confirmationChecks,
        falseBreakoutGuards,
        rejectionReasons.length > 0
          ? rejectionReasons
          : ['Market direction is unclear. Strict rule: NO TRADE.'],
        selectedStrike
      );
    }

    const action: DirectionalMomentumAction = candidateDir === 'BULLISH' ? 'BUY_CE' : 'BUY_PE';
    const confidenceScore = Number(
      Math.min(
        99,
        75 +
          Math.min(10, (volumeSurgeRatio - cfg.minVolumeSurgeRatio) * 5) +
          Math.min(8, Math.abs(rsi14 - 50) * 0.35) +
          Math.min(6, Math.max(0, selectedStrike.oiChangePercent) * 0.5)
      ).toFixed(1)
    );

    return {
      signalId: `DMS-${item.symbol}-${selectedStrike.strikePrice}-${selectedStrike.optionType}-${Date.now()}`,
      symbol: item.symbol,
      instrumentGroup: item.instrumentGroup,
      exchange: item.exchange,
      action,
      qualified: true,
      statusLabel: 'QUALIFIED',
      indicators,
      selectedStrike,
      confirmationChecks,
      falseBreakoutGuards,
      rejectionReasons: [],
      confirmationNotes,
      confidenceScore,
      dataSource,
      scannedAt,
    };
  }

  /**
   * Fetches real 1-minute & 5-minute intraday candles for NIFTY, BANKNIFTY, SENSEX, and F&O stocks.
   * Uses liveMarketFetcher cache first, then Yahoo Finance real 1m intraday chart API for indices/fresh bars.
   */
  private async fetchLiveCandlesForItem(item: DirectionalUniverseItem): Promise<{
    candles1m: LiveCandle[];
    candles5m: LiveCandle[];
    spotPrice: number;
    spotChangePercent: number;
    source: string;
  }> {
    const cachedLive = liveMarketFetcher.getCachedData();
    const stockData = cachedLive.stocks.get(item.symbol);
    if (stockData && stockData.candles && stockData.candles.length >= 25 && stockData.ltp > 0) {
      return {
        candles1m: stockData.candles,
        candles5m: aggregateCandlesTo5m(stockData.candles),
        spotPrice: stockData.ltp,
        spotChangePercent: stockData.changePercent,
        source: 'LIVE_MARKET_FEED',
      };
    }

    const memCached = this.candleCache.get(item.symbol);
    if (memCached && Date.now() - memCached.fetchedAt < CANDLE_CACHE_TTL_MS) {
      const changePct =
        memCached.prevClose > 0
          ? ((memCached.spotPrice - memCached.prevClose) / memCached.prevClose) * 100
          : 0;
      return {
        candles1m: memCached.candles1m,
        candles5m: memCached.candles5m,
        spotPrice: memCached.spotPrice,
        spotChangePercent: changePct,
        source: memCached.source,
      };
    }

    // Fetch real 1-minute intraday candles from Yahoo Finance (1d range, 1m interval)
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5000);
      timer.unref?.();
      try {
        const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(
          item.yahooTicker
        )}?interval=1m&range=1d`;
        const res = await fetch(url, {
          signal: controller.signal,
          headers: {
            'User-Agent':
              'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
            Accept: 'application/json',
          },
        });
        if (res.ok) {
          const json: any = await res.json();
          const result = json?.chart?.result?.[0];
          const meta = result?.meta || {};
          const timestamps: number[] = result?.timestamp || [];
          const quote = result?.indicators?.quote?.[0] || {};
          const candles1m: LiveCandle[] = [];
          for (let i = 0; i < timestamps.length; i++) {
            const o = Number(quote.open?.[i]);
            const h = Number(quote.high?.[i]);
            const l = Number(quote.low?.[i]);
            const c = Number(quote.close?.[i]);
            const v = Math.max(0, Number(quote.volume?.[i] || 0));
            if (
              Number.isFinite(o) &&
              Number.isFinite(h) &&
              Number.isFinite(l) &&
              Number.isFinite(c) &&
              c > 0
            ) {
              candles1m.push({
                timestamp: timestamps[i] * 1000,
                open: o,
                high: h,
                low: l,
                close: c,
                volume: v,
              });
            }
          }
          const spotPrice =
            Number(meta.regularMarketPrice) ||
            (candles1m.length > 0 ? candles1m[candles1m.length - 1].close : 0);
          const prevClose = Number(meta.chartPreviousClose || meta.previousClose || spotPrice);
          const candles5m = aggregateCandlesTo5m(candles1m);
          if (candles1m.length > 0 && spotPrice > 0) {
            this.candleCache.set(item.symbol, {
              fetchedAt: Date.now(),
              candles1m,
              candles5m,
              spotPrice,
              prevClose,
              source: 'YAHOO_1M_5M_LIVE',
            });
            return {
              candles1m,
              candles5m,
              spotPrice,
              spotChangePercent: prevClose > 0 ? ((spotPrice - prevClose) / prevClose) * 100 : 0,
              source: 'YAHOO_1M_5M_LIVE',
            };
          }
        }
      } finally {
        clearTimeout(timer);
      }
    } catch {
      // Fall through cleanly to unavailable/partial spot state (fail-closed -> NO_TRADE)
    }

    const fallbackSpot =
      item.symbol === 'NIFTY'
        ? cachedLive.nifty?.ltp || 0
        : item.symbol === 'BANKNIFTY'
        ? cachedLive.bankNifty?.ltp || 0
        : stockData?.ltp || 0;
    const fallbackPct =
      item.symbol === 'NIFTY'
        ? cachedLive.nifty?.changePercent || 0
        : item.symbol === 'BANKNIFTY'
        ? cachedLive.bankNifty?.changePercent || 0
        : stockData?.changePercent || 0;

    return {
      candles1m: [],
      candles5m: [],
      spotPrice: fallbackSpot,
      spotChangePercent: fallbackPct,
      source: 'UNAVAILABLE',
    };
  }

  private async fetchOptionChainForItem(
    item: DirectionalUniverseItem,
    spotPrice: number,
    spotChangePercent: number
  ): Promise<NseOptionChainSnapshot | null> {
    if (item.symbol === 'SENSEX') {
      try {
        const dash = await sensexOptionsEngine.getDashboardData(
          { subscriberId: 'system', email: 'system@profitbull.local', fullName: 'System', role: 'ADMIN' },
          { forceRefresh: false }
        );
        const strikes: NseOptionChainStrikeData[] = [];
        for (const row of dash.optionChain || []) {
          for (const q of [row.ce, row.pe]) {
            if (!q || q.ltp <= 0) continue;
            strikes.push({
              symbol: 'SENSEX',
              expiryDate: q.contract.expiryRaw,
              strikePrice: q.contract.strike,
              optionType: q.contract.optionType,
              tradingsymbol: q.contract.tradingsymbol,
              symboltoken: q.contract.symboltoken,
              lotSize: q.contract.lotSize,
              ltp: q.ltp,
              change: Number((q.ltp - q.prevClose).toFixed(2)),
              changePercent: q.changePct,
              volume: q.volume,
              openInterest: q.openInterest,
              changeInOpenInterest: Math.round((q.openInterest * q.oiChangePct) / 100),
              pchangeInOpenInterest: q.oiChangePct,
              bidPrice: q.bidPrice,
              askPrice: q.askPrice,
              bidQty: q.bidQty,
              askQty: q.askQty,
              impliedVolatility: 0,
            });
          }
        }
        const hasRealBfo = dash.optionChain.some(
          (r) =>
            r.ce?.dataSource === 'ANGEL_SMARTAPI_BFO' ||
            r.pe?.dataSource === 'ANGEL_SMARTAPI_BFO'
        );
        return {
          symbol: 'SENSEX',
          isIndex: true,
          spotPrice: dash.indexQuote.ltp || spotPrice,
          spotChange: dash.indexQuote.change || 0,
          spotChangePercent: dash.indexQuote.changePercent || spotChangePercent,
          expiryDates: dash.contractMaster.selectedExpiry
            ? [dash.contractMaster.selectedExpiry.expiryRaw]
            : [],
          activeExpiry: dash.contractMaster.selectedExpiry?.expiryRaw || null,
          timestamp: dash.lastRefreshedAt,
          fetchedAt: new Date().toISOString(),
          source: hasRealBfo ? 'ANGEL_SMARTAPI_LIVE' : 'UNAVAILABLE',
          liveDataAvailable: hasRealBfo && strikes.length > 0,
          error: hasRealBfo
            ? null
            : 'Live BSE SENSEX BFO option chain requires authenticated Angel One SmartAPI.',
          strikes,
        };
      } catch {
        return null;
      }
    }

    return nseOptionChainService
      .fetchOptionChain(item.symbol, {
        forceRefresh: false,
        spotPriceHint: spotPrice,
        spotChangePctHint: spotChangePercent,
      })
      .catch(() => null);
  }

  public async refreshAll(forceRefresh = false): Promise<DirectionalMomentumSignal[]> {
    this.ensureSchema();
    if (this.isRefreshing && !forceRefresh) {
      return Array.from(this.latestSignals.values());
    }
    this.isRefreshing = true;
    try {
      const cfg = this.getConfig();
      const signals: DirectionalMomentumSignal[] = [];
      const livePremiumMap = new Map<string, number>();

      for (let i = 0; i < DIRECTIONAL_SCAN_UNIVERSE.length; i += 3) {
        const batch = DIRECTIONAL_SCAN_UNIVERSE.slice(i, i + 3);
        const batchRes = await Promise.all(
          batch.map(async (item) => {
            const candleData = await this.fetchLiveCandlesForItem(item);
            const chain = await this.fetchOptionChainForItem(
              item,
              candleData.spotPrice,
              candleData.spotChangePercent
            );
            if (chain?.liveDataAvailable) {
              for (const s of chain.strikes) {
                if (s.ltp > 0) {
                  livePremiumMap.set(s.tradingsymbol, s.ltp);
                  livePremiumMap.set(`${s.symbol}|${s.strikePrice}|${s.optionType}`, s.ltp);
                }
              }
            }
            return this.evaluateInstrument(
              {
                item,
                spotPrice: candleData.spotPrice,
                spotChangePercent: candleData.spotChangePercent,
                candles1m: candleData.candles1m,
                candles5m: candleData.candles5m,
                optionChain: chain,
                dataSource: candleData.source,
              },
              cfg
            );
          })
        );
        for (const sig of batchRes) {
          this.latestSignals.set(sig.symbol, sig);
          signals.push(sig);
        }
      }

      this.lastRefreshedAt = new Date().toISOString();

      if (livePremiumMap.size > 0) {
        await this.evaluateOpenPositionsTick(livePremiumMap);
      }

      return signals;
    } finally {
      this.isRefreshing = false;
    }
  }

  private rowToTrade(r: any): DirectionalMomentumTrade {
    return {
      id: String(r.id),
      subscriberId: String(r.subscriber_id),
      subscriberEmail: String(r.subscriber_email),
      tradeDate: String(r.trade_date),
      executionMode: r.execution_mode === 'LIVE' ? 'LIVE' : 'PAPER_TRADING',
      symbol: String(r.symbol),
      exchange: r.exchange === 'BFO' ? 'BFO' : 'NFO',
      tradingsymbol: String(r.tradingsymbol),
      symboltoken: r.symboltoken ? String(r.symboltoken) : null,
      optionType: r.option_type === 'PE' ? 'PE' : 'CE',
      moneyness: r.moneyness === 'ITM_1' ? 'ITM_1' : 'ATM',
      strikePrice: Number(r.strike_price),
      expiryDate: String(r.expiry_date || ''),
      lots: Number(r.lots),
      lotSize: Number(r.lot_size),
      quantity: Number(r.quantity),
      entryPrice: Number(r.entry_price),
      currentPremium: Number(r.current_premium),
      highestPremium: Number(r.highest_premium),
      trailingSlPoints: Number(r.trailing_sl_points),
      initialStopLoss: Number(r.initial_stop_loss),
      activeTrailingSl: Number(r.active_trailing_sl),
      targetPrice: Number(r.target_price),
      grossPnl: Number(r.gross_pnl || 0),
      netPnl: Number(r.net_pnl || 0),
      pnlPercent: Number(r.pnl_percent || 0),
      status: r.status as DirectionalMomentumTrade['status'],
      orderStatus: r.order_status as DirectionalMomentumTrade['orderStatus'],
      brokerOrderId: r.broker_order_id ? String(r.broker_order_id) : null,
      exitBrokerOrderId: r.exit_broker_order_id ? String(r.exit_broker_order_id) : null,
      entryTime: String(r.entry_time),
      exitTime: r.exit_time ? String(r.exit_time) : null,
      exitPrice: r.exit_price != null ? Number(r.exit_price) : null,
      exitReason: r.exit_reason ? String(r.exit_reason) : null,
    };
  }

  /**
   * STRICT EXECUTION GATE:
   * - ONLY QUALIFIED signals (`qualified === true` and `BUY_CE` / `BUY_PE`) may execute.
   * - NEVER forces a trade when `NO_TRADE`.
   * - Enforces PAPER TRADING verification before LIVE orders.
   * - Prevents duplicate orders and applies Strike Premium-Wise Trailing SL.
   */
  public async executeQualifiedSignal(
    actor: DirectionalActorContext,
    params: {
      symbol: string;
      lots?: number;
      signalOverride?: DirectionalMomentumSignal;
    }
  ): Promise<DirectionalMomentumTrade> {
    this.ensureSchema();
    assertStrategyModuleEnabled('directional_momentum');
    const cfg = this.getConfig();
    if (!cfg.enabled) {
      throw new Error('Directional Momentum is disabled in Settings Console.');
    }

    const symbol = String(params.symbol || '').trim().toUpperCase();
    const signal = params.signalOverride || this.latestSignals.get(symbol);

    if (
      !signal ||
      !signal.qualified ||
      signal.statusLabel !== 'QUALIFIED' ||
      signal.action === 'NO_TRADE' ||
      !signal.selectedStrike ||
      signal.selectedStrike.ltp <= 0
    ) {
      const reason =
        signal?.rejectionReasons?.[0] ||
        'Signal is NO TRADE. Only QUALIFIED momentum setups can be sent to execution.';
      throw new Error(`Order blocked: ${reason}`);
    }

    const strike = signal.selectedStrike;
    const db = getDb();
    const ist = getIstMeta();
    const dedupeKey = `${actor.subscriberId}:${strike.tradingsymbol}`;

    if (this.inFlightExecutions.has(dedupeKey)) {
      throw new Error(`Duplicate order prevented: ${strike.tradingsymbol} already in flight.`);
    }
    const lastAttempt = this.recentOrderCooldowns.get(dedupeKey) || 0;
    if (Date.now() - lastAttempt < DUPLICATE_COOLDOWN_MS) {
      throw new Error(`Duplicate order prevented: ${strike.tradingsymbol} recently submitted.`);
    }

    const existingOpen = db
      .prepare(
        `SELECT id, tradingsymbol FROM Directional_Momentum_Trades
         WHERE subscriber_id = ? AND status = 'OPEN' AND (tradingsymbol = ? OR symbol = ?)`
      )
      .get(actor.subscriberId, strike.tradingsymbol, signal.symbol) as
      | { id: string; tradingsymbol: string }
      | undefined;
    if (existingOpen) {
      throw new Error(`Duplicate order prevented: OPEN trade exists for ${existingOpen.tradingsymbol}.`);
    }

    const openCnt = (
      db
        .prepare(
          `SELECT COUNT(*) AS cnt FROM Directional_Momentum_Trades
           WHERE subscriber_id = ? AND status = 'OPEN'`
        )
        .get(actor.subscriberId) as { cnt: number }
    ).cnt;
    if (openCnt >= cfg.maxOpenPositions) {
      throw new Error(`Max open positions (${cfg.maxOpenPositions}) reached.`);
    }

    const todayStats = db
      .prepare(
        `SELECT COUNT(*) AS cnt, COALESCE(SUM(net_pnl), 0) AS total_pnl
         FROM Directional_Momentum_Trades
         WHERE subscriber_id = ? AND trade_date = ? AND status != 'REJECTED'`
      )
      .get(actor.subscriberId, ist.dateStr) as { cnt: number; total_pnl: number };
    const todayCnt = Number(todayStats?.cnt || 0);
    const todayNetPnl = Number(todayStats?.total_pnl || 0);

    const drawdownEval = drawdownTradeSettingsService.evaluateDrawdownEnforcement({
      subscriberId: actor.subscriberId,
      tradeDate: ist.dateStr,
      currentNetPnl: todayNetPnl,
      tradesTakenToday: todayCnt,
    });
    if (drawdownEval.blocked) {
      throw new Error(
        drawdownEval.blockReason ||
          'Drawdown Trade Settings maximum trade limit reached for today.'
      );
    }

    if (todayCnt >= cfg.maxDailyTrades) {
      throw new Error(`Max daily trades (${cfg.maxDailyTrades}) reached.`);
    }

    this.inFlightExecutions.add(dedupeKey);
    this.recentOrderCooldowns.set(dedupeKey, Date.now());

    try {
      // Single Source of Truth for Trade Lots: Target & Respective Lots Calculation
      const lots = adminTradingStrategyStore.getCalculatedLots();
      const lotSize = strike.lotSize || getOptionLotSize(signal.symbol);
      const quantity = lots * lotSize;
      let entryPrice = roundToOptionTick(strike.ltp);
      let resolvedToken = strike.symboltoken;
      let resolvedTradingsymbol = strike.tradingsymbol;
      let brokerOrderId: string | null = null;
      let orderStatus: DirectionalMomentumTrade['orderStatus'] = 'PAPER_FILLED';

      if (cfg.executionMode === 'LIVE') {
        if (!angelBrokerService.isStaticIpVerified()) {
          throw new Error(
            'STATIC IP VERIFICATION FAILED: Live Angel One order placement is blocked fail-closed.'
          );
        }

        const brokerCtx: AngelBrokerSessionContext = {
          role: actor.role,
          subscriberEmail: actor.role === 'SUBSCRIBER' ? actor.email : undefined,
        };

        const resolved = await angelBrokerService.resolveContractToken(
          `${signal.symbol} ${strike.strikePrice} ${strike.optionType}`,
          strike.exchange,
          resolvedToken || undefined,
          brokerCtx
        );
        if (!resolved.resolved || !resolved.symboltoken) {
          throw new Error(
            `Unable to resolve Angel One ${strike.exchange} contract for ${signal.symbol} ${strike.strikePrice} ${strike.optionType}.`
          );
        }
        resolvedToken = resolved.symboltoken;
        resolvedTradingsymbol = resolved.tradingsymbol;

        const orderRes = await angelBrokerService.placeOrderLive(
          {
            symbol: resolvedTradingsymbol,
            exchange: strike.exchange,
            symboltoken: resolvedToken,
            side: 'BUY',
            quantity: lots * (resolved.lotsize || lotSize),
            ordertype: 'MARKET',
            producttype: 'INTRADAY',
            variety: 'NORMAL',
            duration: 'DAY',
            price: entryPrice,
            orderPurpose: 'ENTRY',
            idempotencyKey: `DMS-BUY-${actor.subscriberId}-${resolvedTradingsymbol}-${ist.dateStr}`,
          },
          brokerCtx
        );
        if (!orderRes.success || !orderRes.isRealBrokerOrder || !orderRes.orderId) {
          throw new Error(
            `Angel One SmartAPI order rejected: ${orderRes.message || orderRes.errorCode || 'Unknown error'}`
          );
        }
        brokerOrderId = orderRes.orderId;
        orderStatus = 'CONFIRMED';
        if (orderRes.executionPrice > 0) {
          entryPrice = roundToOptionTick(orderRes.executionPrice);
        }
      }

      const slInit = computeInitialStrikeTrailingSl(entryPrice);
      const targetPrice = roundToOptionTick(entryPrice + slInit.trailingSlPoints * cfg.riskRewardRatio);
      const id = `DMS-${crypto.randomUUID().slice(0, 12).toUpperCase()}`;

      if (cfg.executionMode === 'LIVE') {
        const dmsBrokerCtx: AngelBrokerSessionContext = {
          role: actor.role === 'ADMIN' ? 'ADMIN' : 'SUBSCRIBER',
          subscriberEmail: actor.role === 'ADMIN' ? undefined : actor.email,
        };
        const slGuard = await placeInitialBrokerSlWithFailClosed(
          {
            tradeId: id,
            engine: 'DIRECTIONAL_MOMENTUM',
            subscriberId: actor.subscriberId,
            subscriberEmail: actor.email,
            exchange: strike.exchange,
            tradingsymbol: resolvedTradingsymbol,
            symboltoken: resolvedToken || undefined,
            side: 'BUY',
            quantity,
            lots,
            producttype: 'INTRADAY',
            executionMode: 'BROKER_LIVE',
            entryOrderId: brokerOrderId,
            entryPrice,
            initialStopLoss: slInit.initialStopLoss,
            targetPrice,
          },
          dmsBrokerCtx
        );
        if (slGuard.emergencyExitTriggered) {
          throw new Error(
            slGuard.errorMessage ||
              `Fail-closed emergency exit triggered because broker SL failed after 2 retries for ${resolvedTradingsymbol}.`
          );
        }
      }

      const trade: DirectionalMomentumTrade = {
        id,
        subscriberId: actor.subscriberId,
        subscriberEmail: actor.email,
        tradeDate: ist.dateStr,
        executionMode: cfg.executionMode,
        symbol: signal.symbol,
        exchange: strike.exchange,
        tradingsymbol: resolvedTradingsymbol,
        symboltoken: resolvedToken,
        optionType: strike.optionType,
        moneyness: strike.moneyness,
        strikePrice: strike.strikePrice,
        expiryDate: strike.expiryDate || '',
        lots,
        lotSize,
        quantity,
        entryPrice,
        currentPremium: entryPrice,
        highestPremium: entryPrice,
        trailingSlPoints: slInit.trailingSlPoints,
        initialStopLoss: slInit.initialStopLoss,
        activeTrailingSl: slInit.initialStopLoss,
        targetPrice,
        grossPnl: 0,
        netPnl: 0,
        pnlPercent: 0,
        status: 'OPEN',
        orderStatus,
        brokerOrderId,
        exitBrokerOrderId: null,
        entryTime: ist.iso,
        exitTime: null,
        exitPrice: null,
        exitReason: null,
      };

      db.prepare(
        `INSERT INTO Directional_Momentum_Trades (
          id, subscriber_id, subscriber_email, trade_date, execution_mode,
          symbol, exchange, tradingsymbol, symboltoken, option_type, moneyness,
          strike_price, expiry_date, lots, lot_size, quantity,
          entry_price, current_premium, highest_premium, trailing_sl_points,
          initial_stop_loss, active_trailing_sl, target_price,
          gross_pnl, net_pnl, pnl_percent, status, order_status,
          broker_order_id, exit_broker_order_id, entry_time, exit_time, exit_price, exit_reason
        ) VALUES (
          ?, ?, ?, ?, ?,
          ?, ?, ?, ?, ?, ?,
          ?, ?, ?, ?, ?,
          ?, ?, ?, ?,
          ?, ?, ?,
          ?, ?, ?, ?, ?,
          ?, ?, ?, ?, ?, ?
        )`
      ).run(
        trade.id,
        trade.subscriberId,
        trade.subscriberEmail,
        trade.tradeDate,
        trade.executionMode,
        trade.symbol,
        trade.exchange,
        trade.tradingsymbol,
        trade.symboltoken,
        trade.optionType,
        trade.moneyness,
        trade.strikePrice,
        trade.expiryDate,
        trade.lots,
        trade.lotSize,
        trade.quantity,
        trade.entryPrice,
        trade.currentPremium,
        trade.highestPremium,
        trade.trailingSlPoints,
        trade.initialStopLoss,
        trade.activeTrailingSl,
        trade.targetPrice,
        trade.grossPnl,
        trade.netPnl,
        trade.pnlPercent,
        trade.status,
        trade.orderStatus,
        trade.brokerOrderId,
        trade.exitBrokerOrderId,
        trade.entryTime,
        trade.exitTime,
        trade.exitPrice,
        trade.exitReason
      );

      return trade;
    } finally {
      this.inFlightExecutions.delete(dedupeKey);
    }
  }

  public async evaluateOpenPositionsTick(
    livePremiumMap: Map<string, number>
  ): Promise<{ updated: number; exited: string[] }> {
    this.ensureSchema();
    const db = getDb();
    const openRows = db
      .prepare(`SELECT * FROM Directional_Momentum_Trades WHERE status = 'OPEN'`)
      .all() as any[];

    let updated = 0;
    const exited: string[] = [];

    for (const row of openRows) {
      const pos = this.rowToTrade(row);
      const livePremium =
        livePremiumMap.get(pos.tradingsymbol) ??
        livePremiumMap.get(`${pos.symbol}|${pos.strikePrice}|${pos.optionType}`);
      if (typeof livePremium !== 'number' || !Number.isFinite(livePremium) || livePremium <= 0) {
        continue;
      }

      const currentPremium = roundToOptionTick(livePremium);
      const evalSl = evaluateStrikeTrailingSl({
        entryPremium: pos.entryPrice,
        currentPremium,
        highestPremium: pos.highestPremium,
        currentActiveSl: pos.activeTrailingSl,
        trailingSlPoints: pos.trailingSlPoints,
      });

      const grossPnl = Number(((currentPremium - pos.entryPrice) * pos.quantity).toFixed(2));
      const charges = estimateOptionChargesInr(pos.entryPrice, currentPremium, pos.quantity);
      const netPnl = Number((grossPnl - charges).toFixed(2));
      const pnlPercent =
        pos.entryPrice > 0
          ? Number((((currentPremium - pos.entryPrice) / pos.entryPrice) * 100).toFixed(2))
          : 0;

      // Profit-Protection Trailing Mode on Target Achievement (DO NOT auto-exit on target activation tick):
      // Lock targetPrice as the mandatory minimum trailing SL floor and trail dynamically upward,
      // while strictly exiting whenever price retraces to or below the raised trailing SL on subsequent ticks.
      // PART A.1 & PART D.8: Universal Monotonic Dynamic TSL + Breakeven Auto-Lock (+0.5% unrealized profit)
      const riskProtCfg = getGlobalRiskProtectionConfig();
      const universalEval = evaluateUniversalMonotonicTslAndBreakeven(
        {
          side: 'LONG',
          entryPrice: pos.entryPrice,
          currentPrice: currentPremium,
          highWaterMark: evalSl.highestPremium,
          currentStopLoss: pos.activeTrailingSl,
          chargesBufferInr: charges,
          quantity: pos.quantity,
        },
        riskProtCfg
      );

      let effectiveActiveSl = Math.max(evalSl.activeTrailingSl, universalEval.nextStopLoss);
      let justArmedTargetFloor = false;
      if (currentPremium >= pos.targetPrice) {
        justArmedTargetFloor = pos.activeTrailingSl < pos.targetPrice;
        const trailStep = Number(Math.min(10, Math.max(1, evalSl.highestPremium * 0.035)).toFixed(2));
        effectiveActiveSl = Number(
          Math.max(effectiveActiveSl, pos.targetPrice, evalSl.highestPremium - trailStep).toFixed(2)
        );
      }

      // PART A.3: Mandatory Daily Hard Square-Off (15:15 IST)
      const hardSqDir = isPostHardSquareOffBlockedIst(new Date(), riskProtCfg);
      if (hardSqDir.blocked) {
        await this.exitTradeInternal(
          pos,
          currentPremium,
          effectiveActiveSl,
          Math.max(evalSl.highestPremium, universalEval.nextHighWaterMark),
          'SQUARED_OFF',
          `Mandatory Daily Hard Square-Off at ${hardSqDir.cutoffTimeIst} IST`
        );
        exited.push(pos.id);
        continue;
      }

      const shouldExitNow = !justArmedTargetFloor && currentPremium <= effectiveActiveSl;

      db.prepare(
        `UPDATE Directional_Momentum_Trades SET
          current_premium = ?, highest_premium = ?, active_trailing_sl = ?,
          gross_pnl = ?, net_pnl = ?, pnl_percent = ?
         WHERE id = ? AND status = 'OPEN'`
      ).run(
        currentPremium,
        evalSl.highestPremium,
        effectiveActiveSl,
        grossPnl,
        netPnl,
        pnlPercent,
        pos.id
      );
      updated += 1;

      if (pos.executionMode === 'LIVE' && effectiveActiveSl > pos.activeTrailingSl) {
        void trailBrokerSlUpwardOnly(
          {
            tradeId: pos.id,
            engine: 'DIRECTIONAL_MOMENTUM',
            subscriberId: pos.subscriberId,
            subscriberEmail: pos.subscriberEmail,
            exchange: pos.exchange,
            tradingsymbol: pos.tradingsymbol,
            symboltoken: pos.symboltoken || undefined,
            side: 'BUY',
            quantity: pos.quantity,
            lots: pos.lots,
            producttype: 'INTRADAY',
            executionMode: 'BROKER_LIVE',
            currentActiveSL: pos.activeTrailingSl,
            newSL: effectiveActiveSl,
            targetPrice: pos.targetPrice,
            entryPrice: pos.entryPrice,
          },
          {
            role: pos.subscriberEmail.toLowerCase().includes('admin') ? 'ADMIN' : 'SUBSCRIBER',
            subscriberEmail: pos.subscriberEmail,
          }
        ).catch(() => {});
      }

      if (shouldExitNow) {
        const targetLocked = effectiveActiveSl >= pos.targetPrice;
        await this.exitTradeInternal(
          pos,
          currentPremium,
          effectiveActiveSl,
          evalSl.highestPremium,
          targetLocked ? 'TARGET_HIT' : 'TRAILING_SL_EXIT',
          targetLocked
            ? `Profit-Protection Trailing SL hit at ₹${currentPremium.toFixed(2)} (Locked Target Floor ₹${effectiveActiveSl.toFixed(2)})`
            : `Trailing SL hit at ₹${currentPremium.toFixed(2)} (Active SL ₹${effectiveActiveSl.toFixed(2)})`
        );
        exited.push(pos.id);
      }
    }

    // Daily Set Target Limit Hard-Floor Protection across Directional Momentum trades
    try {
      const todayIst = getIstMeta().dateStr;
      const sumRow = db
        .prepare(
          `SELECT COALESCE(SUM(net_pnl), 0) AS total_pnl,
                  SUM(CASE WHEN status = 'OPEN' THEN 1 ELSE 0 END) AS open_cnt
           FROM Directional_Momentum_Trades WHERE trade_date = ?`
        )
        .get(todayIst) as { total_pnl?: number; open_cnt?: number } | undefined;
      const totalPnl = Number(sumRow?.total_pnl || 0);
      const openCnt = Number(sumRow?.open_cnt || 0);
      const targetInr = Math.max(100, this.dailyProfitTargetInr);
      const guard = this.profitProtectionByDate.get(todayIst);
      const lockEval = evaluateProfitLockTsl({
        currentMTM: totalPnl,
        state: {
          isProfitLocked: Boolean(guard),
          peakMTM: guard ? guard.peakInr : null,
          activeProfitFloor: guard ? guard.floorInr : null,
          isExiting: this.profitFloorExitInFlight.has(todayIst),
        },
        config: { ...this.profitLockConfig, dailyTargetAmount: targetInr },
        hasOpenPositions: openCnt > 0,
      });

      if (lockEval.isProfitLocked) {
        this.profitProtectionByDate.set(todayIst, {
          floorInr: lockEval.activeProfitFloor,
          peakInr: lockEval.peakMTM ?? totalPnl,
        });

        if (lockEval.shouldSquareOffAll && !this.profitFloorExitInFlight.has(todayIst)) {
          this.profitFloorExitInFlight.add(todayIst);
          try {
            const openRows = db
              .prepare(`SELECT * FROM Directional_Momentum_Trades WHERE trade_date = ? AND status = 'OPEN'`)
              .all(todayIst) as any[];
            for (const row of openRows) {
              const t = this.rowToTrade(row);
              await this.exitTradeInternal(
                t,
                t.currentPremium,
                t.activeTrailingSl,
                t.highestPremium,
                'TRAILING_SL_EXIT',
                lockEval.triggerReason ||
                  `Active Profit Floor ₹${lockEval.activeProfitFloor.toLocaleString('en-IN')} touched — immediately squared off`
              );
              exited.push(t.id);
            }
          } finally {
            this.profitFloorExitInFlight.delete(todayIst);
          }
        }
      }
    } catch {
      // non-fatal
    }

    return { updated, exited };
  }

  private async exitTradeInternal(
    pos: DirectionalMomentumTrade,
    exitPremium: number,
    activeTrailingSl: number,
    highestPremium: number,
    status: 'TARGET_HIT' | 'TRAILING_SL_EXIT' | 'MANUAL_EXIT' | 'SQUARED_OFF',
    exitReason: string
  ): Promise<DirectionalMomentumTrade> {
    const db = getDb();
    let finalExitPrice = roundToOptionTick(exitPremium);
    let exitBrokerOrderId: string | null = null;
    let orderStatus: DirectionalMomentumTrade['orderStatus'] =
      pos.executionMode === 'LIVE' ? 'EXIT_CONFIRMED' : 'PAPER_FILLED';

    if (pos.executionMode === 'LIVE') {
      const brokerCtx: AngelBrokerSessionContext = {
        role: pos.subscriberEmail.toLowerCase().includes('admin') ? 'ADMIN' : 'SUBSCRIBER',
        subscriberEmail: pos.subscriberEmail,
      };
      const exitLock = await acquireExitLockAndCancelBrokerSl(
        {
          tradeId: pos.id,
          engine: 'DIRECTIONAL_MOMENTUM',
          tradingsymbol: pos.tradingsymbol,
          executionMode: 'BROKER_LIVE',
          reason: exitReason,
        },
        brokerCtx
      );
      if (!exitLock.acquired) {
        return pos;
      }
      if (exitLock.alreadyExecutedByBrokerSl) {
        exitBrokerOrderId = exitLock.slOrderId;
        if (exitLock.averagePrice > 0) {
          finalExitPrice = roundToOptionTick(exitLock.averagePrice);
        }
        await releaseExitLockAndFinalizeTrade(pos.id, {
          status: 'SL_HIT',
          exitOrderId: exitBrokerOrderId,
          exitPrice: finalExitPrice,
          exitReason,
        });
      } else {
        const sellRes = await angelBrokerService.placeOrderLive(
          {
            symbol: pos.tradingsymbol,
            exchange: pos.exchange,
            symboltoken: pos.symboltoken || undefined,
            side: 'SELL',
            quantity: pos.quantity,
            ordertype: 'MARKET',
            producttype: 'INTRADAY',
            variety: 'NORMAL',
            duration: 'DAY',
            price: finalExitPrice,
            orderPurpose: status === 'TARGET_HIT' ? 'TARGET_EXIT' : 'SL_EXIT',
            idempotencyKey: `DMS-EXIT-${pos.id}`,
          },
          brokerCtx
        );
        if (!sellRes.success || !sellRes.isRealBrokerOrder) {
          await releaseExitLockAndFinalizeTrade(pos.id, {
            status: 'OPEN',
            lastSlError: sellRes.message || sellRes.errorCode || 'Exit order failed.',
          });
          throw new Error(
            `Angel One exit order failed for ${pos.tradingsymbol}: ${sellRes.message || sellRes.errorCode}`
          );
        }
        exitBrokerOrderId = sellRes.orderId || null;
        if (sellRes.executionPrice > 0) {
          finalExitPrice = roundToOptionTick(sellRes.executionPrice);
        }
        await releaseExitLockAndFinalizeTrade(pos.id, {
          status: 'CLOSED',
          exitOrderId: exitBrokerOrderId,
          exitPrice: finalExitPrice,
          exitReason,
        });
      }
    }

    const grossPnl = Number(((finalExitPrice - pos.entryPrice) * pos.quantity).toFixed(2));
    const charges = estimateOptionChargesInr(pos.entryPrice, finalExitPrice, pos.quantity);
    const netPnl = Number((grossPnl - charges).toFixed(2));
    const pnlPercent =
      pos.entryPrice > 0
        ? Number((((finalExitPrice - pos.entryPrice) / pos.entryPrice) * 100).toFixed(2))
        : 0;

    db.prepare(
      `UPDATE Directional_Momentum_Trades SET
        current_premium = ?, highest_premium = ?, active_trailing_sl = ?,
        gross_pnl = ?, net_pnl = ?, pnl_percent = ?,
        status = ?, order_status = ?, exit_broker_order_id = ?,
        exit_time = ?, exit_price = ?, exit_reason = ?
       WHERE id = ?`
    ).run(
      finalExitPrice,
      highestPremium,
      activeTrailingSl,
      grossPnl,
      netPnl,
      pnlPercent,
      status,
      orderStatus,
      exitBrokerOrderId,
      new Date().toISOString(),
      finalExitPrice,
      exitReason,
      pos.id
    );

    // PART B.5 & PART D.10: Dynamically update Engine Performance History, Auto-Pause & 2-SL Cooldown
    notifyEngineTradeClosed(
      'directional_momentum',
      netPnl,
      netPnl < 0
    );

    const updated = db
      .prepare('SELECT * FROM Directional_Momentum_Trades WHERE id = ?')
      .get(pos.id);
    return this.rowToTrade(updated);
  }

  public async closePosition(
    actor: DirectionalActorContext,
    tradeId: string,
    reason = 'Manual exit'
  ): Promise<DirectionalMomentumTrade> {
    this.ensureSchema();
    const db = getDb();
    const row = db
      .prepare('SELECT * FROM Directional_Momentum_Trades WHERE id = ?')
      .get(tradeId) as any;
    if (!row) throw new Error('Directional Momentum position not found.');
    const pos = this.rowToTrade(row);
    if (actor.role !== 'ADMIN' && pos.subscriberId !== actor.subscriberId) {
      throw new Error('Forbidden: You can only close your own positions.');
    }
    if (pos.status !== 'OPEN') {
      throw new Error(`Position ${pos.tradingsymbol} is already closed (${pos.status}).`);
    }
    return this.exitTradeInternal(
      pos,
      pos.currentPremium > 0 ? pos.currentPremium : pos.entryPrice,
      pos.activeTrailingSl,
      pos.highestPremium,
      'MANUAL_EXIT',
      reason
    );
  }

  public async squareOffAllOpenPositions(
    actorEmail: string,
    reason = 'Emergency STOP ALL TRADING'
  ): Promise<{ closedCount: number; failedCount: number }> {
    this.ensureSchema();
    const db = getDb();
    const openRows = db
      .prepare(`SELECT * FROM Directional_Momentum_Trades WHERE status = 'OPEN'`)
      .all() as any[];
    let closedCount = 0;
    let failedCount = 0;
    for (const row of openRows) {
      const pos = this.rowToTrade(row);
      try {
        await this.exitTradeInternal(
          pos,
          pos.currentPremium > 0 ? pos.currentPremium : pos.entryPrice,
          pos.activeTrailingSl,
          pos.highestPremium,
          'SQUARED_OFF',
          `${reason} (${actorEmail})`
        );
        closedCount += 1;
      } catch {
        failedCount += 1;
      }
    }
    return { closedCount, failedCount };
  }

  public async runAutonomousExecutionIfEligible(): Promise<{ placed: number; symbols: string[] }> {
    this.ensureSchema();
    if (!isStrategyModuleEnabled('directional_momentum')) return { placed: 0, symbols: [] };
    const cfg = this.getConfig();
    if (!cfg.enabled || !cfg.autoExecuteEnabled) return { placed: 0, symbols: [] };

    const db = getDb();
    try {
      const dRow = db
        .prepare(
          `SELECT enabled, paused, emergency_stop_active FROM Autonomous_Trading_Daemon_State WHERE id = 1`
        )
        .get() as { enabled?: number; paused?: number; emergency_stop_active?: number } | undefined;
      if (dRow && (dRow.emergency_stop_active || !dRow.enabled || dRow.paused)) {
        return { placed: 0, symbols: [] };
      }
    } catch {
      // Daemon table may not be ready yet
    }

    const ist = getIstMeta();
    const isWeekday = ist.dayOfWeek >= 1 && ist.dayOfWeek <= 5;
    if (!isWeekday || ist.minutesOfDay < 9 * 60 + 20 || ist.minutesOfDay >= 15 * 60 + 10) {
      return { placed: 0, symbols: [] };
    }

    const qualified = Array.from(this.latestSignals.values())
      .filter((s) => s.qualified && (s.action === 'BUY_CE' || s.action === 'BUY_PE'))
      .sort((a, b) => b.confidenceScore - a.confidenceScore);

    if (qualified.length === 0) return { placed: 0, symbols: [] };

    const adminRow = db
      .prepare(
        `SELECT u.id, u.email, u.full_name
         FROM Users u
         INNER JOIN Admin_Users adm ON LOWER(adm.email) = LOWER(u.email) AND adm.is_active = 1
         LIMIT 1`
      )
      .get() as { id?: string; email?: string; full_name?: string } | undefined;

    const actor: DirectionalActorContext = {
      subscriberId: adminRow?.id || 'admin',
      email: adminRow?.email || 'admin@profitbull.local',
      fullName: adminRow?.full_name || 'Administrator',
      role: 'ADMIN',
    };

    const placed: string[] = [];
    for (const sig of qualified) {
      try {
        await this.executeQualifiedSignal(actor, { symbol: sig.symbol });
        placed.push(sig.selectedStrike?.tradingsymbol || sig.symbol);
      } catch {
        // Blocked cleanly by duplicate / risk / safety guard
      }
    }
    return { placed: placed.length, symbols: placed };
  }

  public getPaperMetrics(): DirectionalMomentumPaperMetrics {
    this.ensureSchema();
    const db = getDb();
    const cfg = this.getConfig();
    const rows = db
      .prepare(
        `SELECT status, net_pnl FROM Directional_Momentum_Trades
         WHERE execution_mode = 'PAPER_TRADING' AND status != 'REJECTED'`
      )
      .all() as Array<{ status: string; net_pnl: number }>;

    const closed = rows.filter((r) => r.status !== 'OPEN');
    const wins = closed.filter((r) => Number(r.net_pnl) > 0).length;
    const losses = closed.filter((r) => Number(r.net_pnl) < 0).length;
    const netPaperPnl = Number(
      rows.reduce((sum, r) => sum + Number(r.net_pnl || 0), 0).toFixed(2)
    );
    const winRatePct = closed.length > 0 ? Number(((wins / closed.length) * 100).toFixed(1)) : 0;

    return {
      totalPaperTrades: rows.length,
      closedPaperTrades: closed.length,
      winningPaperTrades: wins,
      losingPaperTrades: losses,
      winRatePct,
      netPaperPnl,
      paperVerified: cfg.paperVerified,
      paperVerifiedAt: cfg.paperVerifiedAt,
    };
  }

  public async getDashboardData(
    actor: DirectionalActorContext,
    options?: { forceRefresh?: boolean }
  ): Promise<DirectionalMomentumDashboardData> {
    this.ensureSchema();
    if (options?.forceRefresh || this.latestSignals.size === 0) {
      await this.refreshAll(Boolean(options?.forceRefresh));
    }

    const db = getDb();
    const ist = getIstMeta();
    const cfg = this.getConfig();

    const openRows =
      actor.role === 'ADMIN'
        ? (db
            .prepare(`SELECT * FROM Directional_Momentum_Trades WHERE status = 'OPEN' ORDER BY entry_time DESC`)
            .all() as any[])
        : (db
            .prepare(
              `SELECT * FROM Directional_Momentum_Trades
               WHERE subscriber_id = ? AND status = 'OPEN'
               ORDER BY entry_time DESC`
            )
            .all(actor.subscriberId) as any[]);

    const closedRows =
      actor.role === 'ADMIN'
        ? (db
            .prepare(
              `SELECT * FROM Directional_Momentum_Trades
               WHERE trade_date = ? AND status != 'OPEN'
               ORDER BY exit_time DESC LIMIT 50`
            )
            .all(ist.dateStr) as any[])
        : (db
            .prepare(
              `SELECT * FROM Directional_Momentum_Trades
               WHERE subscriber_id = ? AND trade_date = ? AND status != 'OPEN'
               ORDER BY exit_time DESC LIMIT 50`
            )
            .all(actor.subscriberId, ist.dateStr) as any[]);

    const openPositions = openRows.map((r) => this.rowToTrade(r));
    const closedToday = closedRows.map((r) => this.rowToTrade(r));

    const allSignals = Array.from(this.latestSignals.values());
    const qualifiedSignals = allSignals
      .filter((s) => s.qualified && (s.action === 'BUY_CE' || s.action === 'BUY_PE'))
      .sort((a, b) => b.confidenceScore - a.confidenceScore);
    const noTradeSignals = allSignals
      .filter((s) => !s.qualified || s.action === 'NO_TRADE')
      .sort((a, b) => Math.abs(b.indicators.spotChangePercent) - Math.abs(a.indicators.spotChangePercent));

    const liveNetPnl = Number(
      [...openPositions, ...closedToday].reduce((sum, t) => sum + Number(t.netPnl || 0), 0).toFixed(2)
    );

    return {
      istTime: ist.timeStr,
      lastRefreshedAt: this.lastRefreshedAt,
      config: cfg,
      paperMetrics: this.getPaperMetrics(),
      qualifiedSignals,
      noTradeSignals,
      openPositions,
      closedToday,
      summary: {
        totalScanned: allSignals.length,
        qualifiedCount: qualifiedSignals.length,
        buyCeCount: qualifiedSignals.filter((s) => s.action === 'BUY_CE').length,
        buyPeCount: qualifiedSignals.filter((s) => s.action === 'BUY_PE').length,
        noTradeCount: noTradeSignals.length,
        openPositionsCount: openPositions.length,
        todayTradesCount: openPositions.length + closedToday.length,
        liveNetPnl,
      },
    };
  }
}

export const directionalMomentumEngine = new DirectionalMomentumEngine();
