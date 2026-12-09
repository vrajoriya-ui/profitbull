import crypto from 'crypto';
import { getDb } from './db';
import { angelBrokerService, AngelBrokerSessionContext } from './angelBrokerService';
import {
  nseOptionChainService,
  HIGH_VOLUME_SCAN_UNIVERSE,
  getInstrumentLotSize,
  getOptionLotSize,
  getSegmentForSymbol,
  getSegmentMarketSessionStatus,
  getSymbolsForSegment,
  isMcxSymbol,
} from './nseOptionChainService';
import { brokerMarketDataService } from './brokerMarketDataService';
import {
  STRIKE_TRAILING_SL_TIERS,
  computeInitialStrikeTrailingSl,
  evaluateStrikeTrailingSl,
  roundToOptionTick,
} from '../src/utils/trailingSlRules';
import type {
  HighVolumeOptionAction,
  HighVolumeOptionPosition,
  HighVolumeOptionSignal,
  HighVolumeOptionsConfig,
  HighVolumeOptionsDashboardData,
  NseOptionChainSnapshot,
  NseOptionChainStrikeData,
  OptionChainDataSource,
  OptionChainSegment,
} from '../src/types/scanner';

export interface HighVolumeActorContext {
  subscriberId: string;
  email: string;
  fullName: string;
  role: 'ADMIN' | 'SUBSCRIBER';
}

const NSE_LIVE_DATA_SOURCE_URL = 'https://www.nseindia.com/option-chain' as const;
const MCX_LIVE_DATA_SOURCE_URL = 'https://www.mcxindia.com/market-data/option-chain' as const;
const BACKGROUND_POLL_MS = 30_000;
const DUPLICATE_COOLDOWN_MS = 45_000;

const DEFAULT_CONFIG: Omit<HighVolumeOptionsConfig, 'updatedAt'> = {
  enabled: true,
  autoExecuteEnabled: false,
  executionMode: 'PAPER_TRADING',
  minVolumeSurgeRatio: 1.8,
  minVolumeContracts: 2000,
  minOiChangePercent: 3.0,
  minSpotMovePercent: 0.15,
  minPremiumMomentumPercent: 2.0,
  maxSpreadPercent: 3.5,
  defaultLots: 1,
  maxOpenPositions: 3,
  maxDailyTrades: 6,
  updatedBy: 'system',
};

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
  const brokerage = 40; // ₹20 buy + ₹20 sell flat Angel One options brokerage
  const stt = sellTurnover * 0.000625;
  const exchTxn = (buyTurnover + sellTurnover) * 0.00053;
  const gst = (brokerage + exchTxn) * 0.18;
  const sebiStamp = (buyTurnover + sellTurnover) * 0.00001 + buyTurnover * 0.00003;
  return Number((brokerage + stt + exchTxn + gst + sebiStamp).toFixed(2));
}

function computeSpreadPercent(strike: NseOptionChainStrikeData): number {
  if (strike.bidPrice > 0 && strike.askPrice > 0 && strike.askPrice >= strike.bidPrice) {
    const mid = (strike.bidPrice + strike.askPrice) / 2;
    if (mid > 0) {
      return Number((((strike.askPrice - strike.bidPrice) / mid) * 100).toFixed(2));
    }
  }
  // If NSE omits bid/ask temporarily while volume is active, treat spread as unknown-pass (0.5%)
  return strike.volume > 0 ? 0.5 : 99;
}

class HighVolumeOptionsEngine {
  private schemaReady = false;
  private backgroundTimer: NodeJS.Timeout | null = null;
  private isRefreshing = false;

  private lastRefreshedAt: string | null = null;
  private latestSnapshots = new Map<string, NseOptionChainSnapshot>();
  private latestSignals = new Map<string, HighVolumeOptionSignal>();
  private inFlightExecutions = new Set<string>();
  private recentOrderCooldowns = new Map<string, number>();

  private ensureSchema(): void {
    if (this.schemaReady) return;
    const db = getDb();
    db.exec(`
      CREATE TABLE IF NOT EXISTS High_Volume_Options_Config (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        enabled INTEGER NOT NULL DEFAULT 1,
        auto_execute_enabled INTEGER NOT NULL DEFAULT 0,
        execution_mode TEXT NOT NULL DEFAULT 'PAPER_TRADING',
        min_volume_surge_ratio REAL NOT NULL DEFAULT 1.8,
        min_volume_contracts INTEGER NOT NULL DEFAULT 2000,
        min_oi_change_percent REAL NOT NULL DEFAULT 3.0,
        min_spot_move_percent REAL NOT NULL DEFAULT 0.15,
        min_premium_momentum_percent REAL NOT NULL DEFAULT 2.0,
        max_spread_percent REAL NOT NULL DEFAULT 3.5,
        default_lots INTEGER NOT NULL DEFAULT 1,
        max_open_positions INTEGER NOT NULL DEFAULT 3,
        max_daily_trades INTEGER NOT NULL DEFAULT 6,
        updated_by TEXT NOT NULL DEFAULT 'system',
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS High_Volume_Options_Trades (
        id TEXT PRIMARY KEY,
        subscriber_id TEXT NOT NULL,
        subscriber_email TEXT NOT NULL,
        trade_date TEXT NOT NULL,
        execution_mode TEXT NOT NULL,
        symbol TEXT NOT NULL,
        tradingsymbol TEXT NOT NULL,
        symboltoken TEXT,
        exchange TEXT NOT NULL DEFAULT 'NFO',
        option_type TEXT NOT NULL,
        strike_price REAL NOT NULL,
        expiry_date TEXT NOT NULL,
        lots INTEGER NOT NULL,
        lot_size INTEGER NOT NULL,
        quantity INTEGER NOT NULL,
        volume_at_entry INTEGER NOT NULL DEFAULT 0,
        oi_at_entry INTEGER NOT NULL DEFAULT 0,
        oi_change_pct_at_entry REAL NOT NULL DEFAULT 0,
        entry_price REAL NOT NULL,
        current_premium REAL NOT NULL,
        highest_premium REAL NOT NULL,
        trailing_sl_points REAL NOT NULL,
        trailing_sl_tier_label TEXT NOT NULL,
        initial_stop_loss REAL NOT NULL,
        active_trailing_sl REAL NOT NULL,
        sl_raised_count INTEGER NOT NULL DEFAULT 0,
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

      CREATE INDEX IF NOT EXISTS idx_hv_opt_trades_sub_date
        ON High_Volume_Options_Trades (subscriber_id, trade_date, status);
      CREATE INDEX IF NOT EXISTS idx_hv_opt_trades_status
        ON High_Volume_Options_Trades (status);
    `);

    const row = db
      .prepare('SELECT id FROM High_Volume_Options_Config WHERE id = 1')
      .get() as { id: number } | undefined;
    if (!row) {
      db.prepare(
        `INSERT INTO High_Volume_Options_Config (
          id, enabled, auto_execute_enabled, execution_mode,
          min_volume_surge_ratio, min_volume_contracts, min_oi_change_percent,
          min_spot_move_percent, min_premium_momentum_percent, max_spread_percent,
          default_lots, max_open_positions, max_daily_trades, updated_by, updated_at
        ) VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        DEFAULT_CONFIG.enabled ? 1 : 0,
        DEFAULT_CONFIG.autoExecuteEnabled ? 1 : 0,
        DEFAULT_CONFIG.executionMode,
        DEFAULT_CONFIG.minVolumeSurgeRatio,
        DEFAULT_CONFIG.minVolumeContracts,
        DEFAULT_CONFIG.minOiChangePercent,
        DEFAULT_CONFIG.minSpotMovePercent,
        DEFAULT_CONFIG.minPremiumMomentumPercent,
        DEFAULT_CONFIG.maxSpreadPercent,
        DEFAULT_CONFIG.defaultLots,
        DEFAULT_CONFIG.maxOpenPositions,
        DEFAULT_CONFIG.maxDailyTrades,
        DEFAULT_CONFIG.updatedBy,
        new Date().toISOString()
      );
    }

    this.schemaReady = true;
  }

  public getConfig(): HighVolumeOptionsConfig {
    this.ensureSchema();
    const db = getDb();
    const r = db
      .prepare('SELECT * FROM High_Volume_Options_Config WHERE id = 1')
      .get() as any;
    if (!r) {
      return { ...DEFAULT_CONFIG, updatedAt: new Date().toISOString() };
    }
    return {
      enabled: Boolean(r.enabled),
      autoExecuteEnabled: Boolean(r.auto_execute_enabled),
      executionMode: r.execution_mode === 'LIVE' ? 'LIVE' : 'PAPER_TRADING',
      minVolumeSurgeRatio: Number(r.min_volume_surge_ratio ?? DEFAULT_CONFIG.minVolumeSurgeRatio),
      minVolumeContracts: Number(r.min_volume_contracts ?? DEFAULT_CONFIG.minVolumeContracts),
      minOiChangePercent: Number(r.min_oi_change_percent ?? DEFAULT_CONFIG.minOiChangePercent),
      minSpotMovePercent: Number(r.min_spot_move_percent ?? DEFAULT_CONFIG.minSpotMovePercent),
      minPremiumMomentumPercent: Number(
        r.min_premium_momentum_percent ?? DEFAULT_CONFIG.minPremiumMomentumPercent
      ),
      maxSpreadPercent: Number(r.max_spread_percent ?? DEFAULT_CONFIG.maxSpreadPercent),
      defaultLots: Math.max(1, Number(r.default_lots ?? DEFAULT_CONFIG.defaultLots)),
      maxOpenPositions: Math.max(1, Number(r.max_open_positions ?? DEFAULT_CONFIG.maxOpenPositions)),
      maxDailyTrades: Math.max(1, Number(r.max_daily_trades ?? DEFAULT_CONFIG.maxDailyTrades)),
      updatedBy: String(r.updated_by || 'system'),
      updatedAt: String(r.updated_at || new Date().toISOString()),
    };
  }

  public applyGlobalExecutionMode(
    mode: 'PAPER_TRADING' | 'LIVE',
    updatedBy: string
  ): HighVolumeOptionsConfig {
    this.ensureSchema();
    const db = getDb();
    const nowIso = new Date().toISOString();
    db.prepare(
      `UPDATE High_Volume_Options_Config
       SET execution_mode = ?, updated_by = ?, updated_at = ?
       WHERE id = 1`
    ).run(mode, updatedBy, nowIso);
    return this.getConfig();
  }

  public updateConfig(
    patch: Partial<HighVolumeOptionsConfig>,
    updatedBy: string
  ): HighVolumeOptionsConfig {
    this.ensureSchema();
    const cur = this.getConfig();
    const next: HighVolumeOptionsConfig = {
      enabled: typeof patch.enabled === 'boolean' ? patch.enabled : cur.enabled,
      autoExecuteEnabled:
        typeof patch.autoExecuteEnabled === 'boolean'
          ? patch.autoExecuteEnabled
          : cur.autoExecuteEnabled,
      executionMode:
        patch.executionMode === 'LIVE' || patch.executionMode === 'PAPER_TRADING'
          ? patch.executionMode
          : cur.executionMode,
      minVolumeSurgeRatio:
        typeof patch.minVolumeSurgeRatio === 'number' &&
        Number.isFinite(patch.minVolumeSurgeRatio) &&
        patch.minVolumeSurgeRatio >= 1.1 &&
        patch.minVolumeSurgeRatio <= 20
          ? Number(patch.minVolumeSurgeRatio.toFixed(2))
          : cur.minVolumeSurgeRatio,
      minVolumeContracts:
        typeof patch.minVolumeContracts === 'number' &&
        Number.isFinite(patch.minVolumeContracts) &&
        patch.minVolumeContracts >= 100 &&
        patch.minVolumeContracts <= 1_000_000
          ? Math.round(patch.minVolumeContracts)
          : cur.minVolumeContracts,
      minOiChangePercent:
        typeof patch.minOiChangePercent === 'number' &&
        Number.isFinite(patch.minOiChangePercent) &&
        patch.minOiChangePercent >= 0.5 &&
        patch.minOiChangePercent <= 100
          ? Number(patch.minOiChangePercent.toFixed(2))
          : cur.minOiChangePercent,
      minSpotMovePercent:
        typeof patch.minSpotMovePercent === 'number' &&
        Number.isFinite(patch.minSpotMovePercent) &&
        patch.minSpotMovePercent >= 0.05 &&
        patch.minSpotMovePercent <= 5
          ? Number(patch.minSpotMovePercent.toFixed(2))
          : cur.minSpotMovePercent,
      minPremiumMomentumPercent:
        typeof patch.minPremiumMomentumPercent === 'number' &&
        Number.isFinite(patch.minPremiumMomentumPercent) &&
        patch.minPremiumMomentumPercent >= 0.5 &&
        patch.minPremiumMomentumPercent <= 50
          ? Number(patch.minPremiumMomentumPercent.toFixed(2))
          : cur.minPremiumMomentumPercent,
      maxSpreadPercent:
        typeof patch.maxSpreadPercent === 'number' &&
        Number.isFinite(patch.maxSpreadPercent) &&
        patch.maxSpreadPercent >= 0.5 &&
        patch.maxSpreadPercent <= 15
          ? Number(patch.maxSpreadPercent.toFixed(2))
          : cur.maxSpreadPercent,
      defaultLots:
        typeof patch.defaultLots === 'number' &&
        Number.isFinite(patch.defaultLots) &&
        patch.defaultLots >= 1 &&
        patch.defaultLots <= 50
          ? Math.round(patch.defaultLots)
          : cur.defaultLots,
      maxOpenPositions:
        typeof patch.maxOpenPositions === 'number' &&
        Number.isFinite(patch.maxOpenPositions) &&
        patch.maxOpenPositions >= 1 &&
        patch.maxOpenPositions <= 15
          ? Math.round(patch.maxOpenPositions)
          : cur.maxOpenPositions,
      maxDailyTrades:
        typeof patch.maxDailyTrades === 'number' &&
        Number.isFinite(patch.maxDailyTrades) &&
        patch.maxDailyTrades >= 1 &&
        patch.maxDailyTrades <= 50
          ? Math.round(patch.maxDailyTrades)
          : cur.maxDailyTrades,
      updatedBy: String(updatedBy || 'admin').trim().slice(0, 120),
      updatedAt: new Date().toISOString(),
    };

    const db = getDb();
    db.prepare(
      `UPDATE High_Volume_Options_Config SET
        enabled = ?, auto_execute_enabled = ?, execution_mode = ?,
        min_volume_surge_ratio = ?, min_volume_contracts = ?, min_oi_change_percent = ?,
        min_spot_move_percent = ?, min_premium_momentum_percent = ?, max_spread_percent = ?,
        default_lots = ?, max_open_positions = ?, max_daily_trades = ?,
        updated_by = ?, updated_at = ?
       WHERE id = 1`
    ).run(
      next.enabled ? 1 : 0,
      next.autoExecuteEnabled ? 1 : 0,
      next.executionMode,
      next.minVolumeSurgeRatio,
      next.minVolumeContracts,
      next.minOiChangePercent,
      next.minSpotMovePercent,
      next.minPremiumMomentumPercent,
      next.maxSpreadPercent,
      next.defaultLots,
      next.maxOpenPositions,
      next.maxDailyTrades,
      next.updatedBy,
      next.updatedAt
    );

    return next;
  }

  /**
   * Core strict High-Volume Options qualification logic.
   * Pure and deterministic given a live option chain snapshot + config:
   * - Fail-closed when live data is unavailable.
   * - Rising spot + high CE volume + rising CE OI + positive CE premium momentum => BUY_CE.
   * - Falling spot + high PE volume + rising PE OI + positive PE premium momentum => BUY_PE.
   * - Range-bound spot or conflicting CE/PE signals => NO_TRADE.
   * - Automatically picks the single strongest qualified strike based on volume, OI, and liquidity.
   */
  public evaluateOptionChainSnapshot(
    snapshot: NseOptionChainSnapshot,
    configInput?: HighVolumeOptionsConfig
  ): HighVolumeOptionSignal {
    const cfg = configInput || this.getConfig();
    const scannedAt = new Date().toISOString();
    const lotSizeFallback = getInstrumentLotSize(snapshot.symbol);
    const segment = snapshot.segment || getSegmentForSymbol(snapshot.symbol);
    const exchange: 'NFO' | 'MCX' =
      snapshot.exchange || (segment === 'MCX_COMMODITIES' || isMcxSymbol(snapshot.symbol) ? 'MCX' : 'NFO');
    const isEodSnapshot = Boolean(snapshot.isEodSnapshot || snapshot.source === 'EOD_SNAPSHOT');

    const buildNoTrade = (
      spotDirection: 'RISING' | 'FALLING' | 'RANGE_BOUND',
      rejectionReasons: string[],
      bestCandidate?: {
        strike: NseOptionChainStrikeData;
        avgVol: number;
        surgeRatio: number;
        spreadPct: number;
      }
    ): HighVolumeOptionSignal => {
      const s = bestCandidate?.strike || null;
      const slPreview = s && s.ltp > 0 ? computeInitialStrikeTrailingSl(s.ltp) : null;
      return {
        signalId: `HVO-${snapshot.symbol}-${Date.now()}`,
        symbol: snapshot.symbol,
        isIndex: snapshot.isIndex,
        segment,
        exchange,
        isEodSnapshot,
        action: 'NO_TRADE',
        optionType: s ? s.optionType : null,
        strikePrice: s ? s.strikePrice : null,
        expiryDate: s ? s.expiryDate : snapshot.activeExpiry,
        tradingsymbol: s ? s.tradingsymbol : null,
        symboltoken: s ? s.symboltoken : null,
        lotSize: s ? s.lotSize : lotSizeFallback,
        spotPrice: snapshot.spotPrice,
        spotChangePercent: snapshot.spotChangePercent,
        spotDirection,
        entryPrice: s ? s.ltp : 0,
        premiumChangePercent: s ? s.changePercent : 0,
        volume: s ? s.volume : 0,
        averageChainVolume: bestCandidate ? Math.round(bestCandidate.avgVol) : 0,
        volumeSurgeRatio: bestCandidate ? Number(bestCandidate.surgeRatio.toFixed(2)) : 0,
        openInterest: s ? s.openInterest : 0,
        oiChange: s ? s.changeInOpenInterest : 0,
        oiChangePercent: s ? s.pchangeInOpenInterest : 0,
        bidPrice: s ? s.bidPrice : 0,
        askPrice: s ? s.askPrice : 0,
        spreadPercent: bestCandidate ? bestCandidate.spreadPct : 0,
        liquidityScore: 0,
        strengthScore: 0,
        trailingSlPoints: slPreview ? slPreview.trailingSlPoints : 0,
        trailingSlTierLabel: slPreview ? slPreview.tierLabel : '—',
        initialStopLoss: slPreview ? slPreview.initialStopLoss : 0,
        dataSource: snapshot.source,
        confirmed: false,
        rejectionReasons,
        confirmationNotes: [],
        scannedAt,
      };
    };

    // 1. Strict fail-closed check when option chain data is unavailable (allow read-only EOD snapshot after market close for scanner testing)
    const hasUsableChain =
      (snapshot.liveDataAvailable || isEodSnapshot) &&
      snapshot.source !== 'UNAVAILABLE' &&
      snapshot.strikes.length > 0;
    if (!hasUsableChain) {
      return buildNoTrade('RANGE_BOUND', [
        snapshot.error ||
          `Live ${exchange === 'MCX' ? 'MCX' : 'NSE'} option chain data unavailable. No orders permitted.`,
      ]);
    }

    // 2. Underlying spot direction check (range-bound => DO NOT TRADE)
    let spotDirection: 'RISING' | 'FALLING' | 'RANGE_BOUND' = 'RANGE_BOUND';
    if (snapshot.spotChangePercent >= cfg.minSpotMovePercent) {
      spotDirection = 'RISING';
    } else if (snapshot.spotChangePercent <= -cfg.minSpotMovePercent) {
      spotDirection = 'FALLING';
    }

    if (spotDirection === 'RANGE_BOUND') {
      return buildNoTrade('RANGE_BOUND', [
        `Underlying ${snapshot.symbol} is range-bound (${snapshot.spotChangePercent >= 0 ? '+' : ''}${snapshot.spotChangePercent.toFixed(2)}%, requires ≥ ±${cfg.minSpotMovePercent.toFixed(2)}%). No trade.`,
      ]);
    }

    const desiredSide: 'CE' | 'PE' = spotDirection === 'RISING' ? 'CE' : 'PE';
    const oppositeSide: 'CE' | 'PE' = desiredSide === 'CE' ? 'PE' : 'CE';

    const alignedStrikes = snapshot.strikes.filter(
      (s) => s.optionType === desiredSide && s.ltp > 0 && s.volume > 0
    );
    const oppositeStrikes = snapshot.strikes.filter(
      (s) => s.optionType === oppositeSide && s.ltp > 0 && s.volume > 0
    );

    if (alignedStrikes.length === 0) {
      return buildNoTrade(spotDirection, [
        `No active ${desiredSide} option strikes with live volume found for ${snapshot.symbol}.`,
      ]);
    }

    // Compute baseline average volume across active chain strikes of the aligned side
    const totalAlignedVol = alignedStrikes.reduce((acc, s) => acc + s.volume, 0);
    const avgAlignedVol = Math.max(1, totalAlignedVol / alignedStrikes.length);

    // Check for conflicting opposite-side dominance (conflicting signal => DO NOT TRADE)
    const totalOppositeVol = oppositeStrikes.reduce((acc, s) => acc + s.volume, 0);
    const alignedOiDelta = alignedStrikes.reduce((acc, s) => acc + s.changeInOpenInterest, 0);
    const oppositeOiDelta = oppositeStrikes.reduce((acc, s) => acc + s.changeInOpenInterest, 0);

    // Conflict condition:
    // Spot is rising (expecting CE buildup), yet PE volume is >1.35x CE volume AND PE OI buildup exceeds CE OI buildup (or vice versa)
    if (
      totalOppositeVol > totalAlignedVol * 1.35 &&
      oppositeOiDelta > Math.max(0, alignedOiDelta)
    ) {
      return buildNoTrade(spotDirection, [
        `Conflicting option flow: spot is ${spotDirection.toLowerCase()} (${snapshot.spotChangePercent > 0 ? '+' : ''}${snapshot.spotChangePercent.toFixed(2)}%), but ${oppositeSide} volume (${totalOppositeVol.toLocaleString('en-IN')}) & OI buildup dominate ${desiredSide}. Do not trade.`,
      ]);
    }

    // 3. Score & filter candidate strikes for unusually high volume + rising OI + positive premium momentum + liquidity
    interface ScoredCandidate {
      strike: NseOptionChainStrikeData;
      surgeRatio: number;
      spreadPct: number;
      liquidityScore: number;
      strengthScore: number;
      rejectionReasons: string[];
      confirmationNotes: string[];
      qualified: boolean;
    }

    const candidates: ScoredCandidate[] = alignedStrikes.map((strike) => {
      // Compare against chain baseline (exclude self when >2 strikes so a huge outlier doesn't dilute its own surge ratio)
      const peerCount = alignedStrikes.length > 2 ? alignedStrikes.length - 1 : alignedStrikes.length;
      const peerAvgVol =
        alignedStrikes.length > 2
          ? Math.max(1, (totalAlignedVol - strike.volume) / peerCount)
          : avgAlignedVol;
      const surgeRatio = strike.volume / peerAvgVol;
      const spreadPct = computeSpreadPercent(strike);

      const rejections: string[] = [];
      const notes: string[] = [];

      // High Volume check
      if (strike.volume < cfg.minVolumeContracts) {
        rejections.push(
          `Volume ${strike.volume.toLocaleString('en-IN')} below minimum ${cfg.minVolumeContracts.toLocaleString('en-IN')}`
        );
      } else if (surgeRatio < cfg.minVolumeSurgeRatio) {
        rejections.push(
          `Volume surge ${surgeRatio.toFixed(2)}x below ${cfg.minVolumeSurgeRatio.toFixed(2)}x threshold`
        );
      } else {
        notes.push(
          `High ${desiredSide} volume: ${strike.volume.toLocaleString('en-IN')} (${surgeRatio.toFixed(2)}x chain avg)`
        );
      }

      // Rising OI check
      if (strike.changeInOpenInterest <= 0 || strike.pchangeInOpenInterest < cfg.minOiChangePercent) {
        rejections.push(
          `OI buildup not confirmed (${strike.changeInOpenInterest >= 0 ? '+' : ''}${strike.changeInOpenInterest.toLocaleString('en-IN')} / ${strike.pchangeInOpenInterest >= 0 ? '+' : ''}${strike.pchangeInOpenInterest.toFixed(1)}%, need ≥ +${cfg.minOiChangePercent}%)`
        );
      } else {
        notes.push(
          `Rising ${desiredSide} OI: +${strike.changeInOpenInterest.toLocaleString('en-IN')} (+${strike.pchangeInOpenInterest.toFixed(1)}%)`
        );
      }

      // Option premium momentum check
      if (strike.changePercent < cfg.minPremiumMomentumPercent) {
        rejections.push(
          `Option premium momentum ${strike.changePercent >= 0 ? '+' : ''}${strike.changePercent.toFixed(1)}% below +${cfg.minPremiumMomentumPercent}%`
        );
      } else {
        notes.push(`Premium momentum: +${strike.changePercent.toFixed(1)}% (LTP ₹${strike.ltp.toFixed(2)})`);
      }

      // Liquidity & spread check
      if (spreadPct > cfg.maxSpreadPercent) {
        rejections.push(`Bid-ask spread ${spreadPct.toFixed(2)}% exceeds max ${cfg.maxSpreadPercent}%`);
      } else {
        notes.push(`Liquid strike (spread ${spreadPct.toFixed(2)}%, OI ${strike.openInterest.toLocaleString('en-IN')})`);
      }

      // Strike distance guard: prefer liquid strikes within ±5% of spot so illiquid deep OTM spikes don't win
      if (snapshot.spotPrice > 0) {
        const distPct = Math.abs((strike.strikePrice - snapshot.spotPrice) / snapshot.spotPrice) * 100;
        if (distPct > 6.5) {
          rejections.push(`Strike ${strike.strikePrice} is too far from spot (${distPct.toFixed(1)}%)`);
        }
      }

      // Liquidity score (0..100)
      const spreadScore = Math.max(0, Math.min(40, 40 - spreadPct * 8));
      const depthScore = Math.min(30, Math.log10(Math.max(10, strike.openInterest)) * 6);
      const volLiquidity = Math.min(30, Math.log10(Math.max(10, strike.volume)) * 6);
      const liquidityScore = Number((spreadScore + depthScore + volLiquidity).toFixed(1));

      // Composite strength score ranking volume surge + absolute volume + OI buildup + liquidity + momentum
      const surgePoints = Math.min(35, surgeRatio * 9);
      const oiPoints = Math.min(25, Math.max(0, strike.pchangeInOpenInterest) * 1.2);
      const momPoints = Math.min(15, Math.max(0, strike.changePercent) * 0.8);
      const liqPoints = liquidityScore * 0.25;
      const strengthScore = Number((surgePoints + oiPoints + momPoints + liqPoints).toFixed(1));

      return {
        strike,
        surgeRatio,
        spreadPct,
        liquidityScore,
        strengthScore,
        rejectionReasons: rejections,
        confirmationNotes: [
          `Spot ${spotDirection.toLowerCase()} (${snapshot.spotChangePercent > 0 ? '+' : ''}${snapshot.spotChangePercent.toFixed(2)}%)`,
          ...notes,
        ],
        qualified: rejections.length === 0,
      };
    });

    const qualified = candidates
      .filter((c) => c.qualified)
      .sort((a, b) => {
        if (b.strengthScore !== a.strengthScore) return b.strengthScore - a.strengthScore;
        if (b.strike.volume !== a.strike.volume) return b.strike.volume - a.strike.volume;
        return b.strike.openInterest - a.strike.openInterest;
      });

    if (qualified.length === 0) {
      const topUnqualified = [...candidates].sort((a, b) => b.strike.volume - a.strike.volume)[0];
      return buildNoTrade(
        spotDirection,
        topUnqualified
          ? topUnqualified.rejectionReasons
          : [`No ${desiredSide} strike satisfied all high-volume, OI, and momentum rules.`],
        topUnqualified
          ? {
              strike: topUnqualified.strike,
              avgVol: avgAlignedVol,
              surgeRatio: topUnqualified.surgeRatio,
              spreadPct: topUnqualified.spreadPct,
            }
          : undefined
      );
    }

    // Automatically select the single strongest qualified strike
    const winner = qualified[0];
    const s = winner.strike;
    const slRule = computeInitialStrikeTrailingSl(s.ltp);
    const action: HighVolumeOptionAction = desiredSide === 'CE' ? 'BUY_CE' : 'BUY_PE';

    return {
      signalId: `HVO-${snapshot.symbol}-${s.strikePrice}-${s.optionType}-${Date.now()}`,
      symbol: snapshot.symbol,
      isIndex: snapshot.isIndex,
      segment,
      exchange,
      isEodSnapshot,
      action,
      optionType: s.optionType,
      strikePrice: s.strikePrice,
      expiryDate: s.expiryDate,
      tradingsymbol: s.tradingsymbol,
      symboltoken: s.symboltoken,
      lotSize: s.lotSize || lotSizeFallback,
      spotPrice: snapshot.spotPrice,
      spotChangePercent: snapshot.spotChangePercent,
      spotDirection,
      entryPrice: Number(s.ltp.toFixed(2)),
      premiumChangePercent: Number(s.changePercent.toFixed(2)),
      volume: s.volume,
      averageChainVolume: Math.round(avgAlignedVol),
      volumeSurgeRatio: Number(winner.surgeRatio.toFixed(2)),
      openInterest: s.openInterest,
      oiChange: s.changeInOpenInterest,
      oiChangePercent: Number(s.pchangeInOpenInterest.toFixed(2)),
      bidPrice: s.bidPrice,
      askPrice: s.askPrice,
      spreadPercent: winner.spreadPct,
      liquidityScore: winner.liquidityScore,
      strengthScore: winner.strengthScore,
      trailingSlPoints: slRule.trailingSlPoints,
      trailingSlTierLabel: slRule.tierLabel,
      initialStopLoss: slRule.initialStopLoss,
      dataSource: snapshot.source,
      confirmed: true,
      rejectionReasons: [],
      confirmationNotes: [
        ...winner.confirmationNotes,
        `Strike SL tier (${slRule.tierLabel}): ${slRule.trailingSlPoints} pts -> Initial SL ₹${slRule.initialStopLoss.toFixed(2)}`,
      ],
      scannedAt,
    };
  }

  /**
   * Refreshes option chain data across the requested segment (NSE Index, NSE Stock F&O, or MCX Commodities),
   * re-evaluates all signals with identical rules, and updates trailing SLs for open positions.
   */
  public async refreshAll(options?: {
    forceRefresh?: boolean;
    segment?: OptionChainSegment;
    spotHints?: Record<string, { spotPrice: number; spotChangePct: number }>;
  }): Promise<{
    liveDataAvailable: boolean;
    signals: HighVolumeOptionSignal[];
  }> {
    this.ensureSchema();
    if (this.isRefreshing && !options?.forceRefresh && !options?.segment) {
      return {
        liveDataAvailable: this.isLiveDataAvailable(options?.segment),
        signals: this.getSignalsForSegment(options?.segment),
      };
    }

    this.isRefreshing = true;
    try {
      const cfg = this.getConfig();
      const signals: HighVolumeOptionSignal[] = [];

      let symbols: string[];
      if (options?.segment) {
        symbols = [...getSymbolsForSegment(options.segment)];
      } else {
        const nseSession = getSegmentMarketSessionStatus('NSE_INDEX');
        const mcxSession = getSegmentMarketSessionStatus('MCX_COMMODITIES');
        const combined = new Set<string>();
        if (nseSession.isOpen || this.latestSignals.size === 0) {
          for (const s of HIGH_VOLUME_SCAN_UNIVERSE) combined.add(s);
        }
        if (mcxSession.isOpen) {
          for (const s of getSymbolsForSegment('MCX_COMMODITIES')) combined.add(s);
        }
        if (combined.size === 0) {
          for (const s of getSymbolsForSegment('NSE_INDEX')) combined.add(s);
        }
        symbols = Array.from(combined);
      }

      // Fetch symbols in controlled batches of 3 to respect exchange & broker API rate limits
      for (let i = 0; i < symbols.length; i += 3) {
        const batch = symbols.slice(i, i + 3);
        const batchSnapshots = await Promise.all(
          batch.map((sym) => {
            const hint = options?.spotHints?.[sym];
            const symSegment = options?.segment || getSegmentForSymbol(sym);
            return nseOptionChainService.fetchOptionChain(sym, {
              forceRefresh: options?.forceRefresh,
              segment: symSegment,
              spotPriceHint: hint?.spotPrice,
              spotChangePctHint: hint?.spotChangePct,
            });
          })
        );

        for (const snap of batchSnapshots) {
          this.latestSnapshots.set(snap.symbol, snap);
          const signal = this.evaluateOptionChainSnapshot(snap, cfg);
          this.latestSignals.set(snap.symbol, signal);
          signals.push(signal);
        }
      }

      this.lastRefreshedAt = new Date().toISOString();

      // Build live premium map from freshly fetched LIVE option chain strikes ONLY (never EOD snapshots)
      const livePremiumMap = new Map<string, number>();
      for (const snap of this.latestSnapshots.values()) {
        if (!snap.liveDataAvailable || snap.isEodSnapshot || snap.source === 'EOD_SNAPSHOT') {
          continue;
        }
        for (const s of snap.strikes) {
          if (s.ltp > 0) {
            livePremiumMap.set(s.tradingsymbol, s.ltp);
            livePremiumMap.set(`${s.symbol}|${s.strikePrice}|${s.optionType}`, s.ltp);
          }
        }
      }

      if (livePremiumMap.size > 0) {
        await this.evaluateOpenPositionsTick(livePremiumMap);
      }

      return {
        liveDataAvailable: this.isLiveDataAvailable(options?.segment),
        signals,
      };
    } finally {
      this.isRefreshing = false;
    }
  }

  private getSnapshotsForSegment(segment?: OptionChainSegment): NseOptionChainSnapshot[] {
    if (!segment) return Array.from(this.latestSnapshots.values());
    const allowed = new Set(getSymbolsForSegment(segment));
    return Array.from(this.latestSnapshots.values()).filter((snap) => allowed.has(snap.symbol));
  }

  private getSignalsForSegment(segment?: OptionChainSegment): HighVolumeOptionSignal[] {
    if (!segment) return Array.from(this.latestSignals.values());
    const allowed = new Set(getSymbolsForSegment(segment));
    return Array.from(this.latestSignals.values()).filter((sig) => allowed.has(sig.symbol));
  }

  public isLiveDataAvailable(segment?: OptionChainSegment): boolean {
    const snaps = this.getSnapshotsForSegment(segment);
    for (const snap of snaps) {
      if (
        snap.liveDataAvailable &&
        !snap.isEodSnapshot &&
        snap.source !== 'UNAVAILABLE' &&
        snap.source !== 'EOD_SNAPSHOT' &&
        snap.strikes.length > 0
      ) {
        return true;
      }
    }
    return false;
  }

  private getActiveProvider(segment?: OptionChainSegment): OptionChainDataSource {
    const snaps = this.getSnapshotsForSegment(segment);
    const livePriority: OptionChainDataSource[] = [
      'ANGEL_SMARTAPI_LIVE',
      'DHAN_LIVE',
      'KITE_CONNECT_LIVE',
      'UPSTOX_LIVE',
      'NSE_OPTION_CHAIN',
      'MCX_OPTION_CHAIN',
    ];
    for (const provider of livePriority) {
      if (snaps.some((s) => s.liveDataAvailable && !s.isEodSnapshot && s.source === provider)) {
        return provider;
      }
    }
    if (snaps.some((s) => s.isEodSnapshot || s.source === 'EOD_SNAPSHOT')) {
      return 'EOD_SNAPSHOT';
    }
    return 'UNAVAILABLE';
  }

  private rowToPosition(r: any): HighVolumeOptionPosition {
    const symbol = String(r.symbol);
    const exchange: 'NFO' | 'MCX' =
      r.exchange === 'MCX' || isMcxSymbol(symbol) ? 'MCX' : 'NFO';
    return {
      id: String(r.id),
      subscriberId: String(r.subscriber_id),
      subscriberEmail: String(r.subscriber_email),
      tradeDate: String(r.trade_date),
      executionMode: r.execution_mode === 'LIVE' ? 'LIVE' : 'PAPER_TRADING',
      symbol,
      tradingsymbol: String(r.tradingsymbol),
      symboltoken: r.symboltoken ? String(r.symboltoken) : null,
      exchange,
      segment: getSegmentForSymbol(symbol),
      optionType: r.option_type === 'PE' ? 'PE' : 'CE',
      strikePrice: Number(r.strike_price),
      expiryDate: String(r.expiry_date || ''),
      lots: Number(r.lots),
      lotSize: Number(r.lot_size),
      quantity: Number(r.quantity),
      volumeAtEntry: Number(r.volume_at_entry || 0),
      oiAtEntry: Number(r.oi_at_entry || 0),
      oiChangePctAtEntry: Number(r.oi_change_pct_at_entry || 0),
      entryPrice: Number(r.entry_price),
      currentPremium: Number(r.current_premium),
      highestPremium: Number(r.highest_premium),
      trailingSlPoints: Number(r.trailing_sl_points),
      trailingSlTierLabel: String(r.trailing_sl_tier_label || ''),
      initialStopLoss: Number(r.initial_stop_loss),
      activeTrailingSl: Number(r.active_trailing_sl),
      slRaisedCount: Number(r.sl_raised_count || 0),
      grossPnl: Number(r.gross_pnl || 0),
      netPnl: Number(r.net_pnl || 0),
      pnlPercent: Number(r.pnl_percent || 0),
      status: r.status as HighVolumeOptionPosition['status'],
      orderStatus: r.order_status as HighVolumeOptionPosition['orderStatus'],
      brokerOrderId: r.broker_order_id ? String(r.broker_order_id) : null,
      exitBrokerOrderId: r.exit_broker_order_id ? String(r.exit_broker_order_id) : null,
      entryTime: String(r.entry_time),
      exitTime: r.exit_time ? String(r.exit_time) : null,
      exitPrice: r.exit_price != null ? Number(r.exit_price) : null,
      exitReason: r.exit_reason ? String(r.exit_reason) : null,
    };
  }

  /**
   * Execute a confirmed High-Volume Option signal.
   * Strict enforcement:
   * - Live data MUST be available (`signal.dataSource !== 'UNAVAILABLE'`).
   * - Signal MUST be confirmed (`signal.confirmed === true` and `BUY_CE` / `BUY_PE`).
   * - Prevents duplicate orders for the same subscriber + contract or same underlying today.
   * - Initializes Strike Premium-Wise Trailing SL (`2 / 5 / 8 / 10` pts).
   * - Places live Angel One SmartAPI order in `LIVE` mode (requires verified static IP & broker auth).
   */
  public async executeConfirmedSignal(
    actor: HighVolumeActorContext,
    params: {
      symbol: string;
      lots?: number;
      signalOverride?: HighVolumeOptionSignal; // Used by unit tests with explicit live snapshot
    }
  ): Promise<HighVolumeOptionPosition> {
    this.ensureSchema();
    const cfg = this.getConfig();
    if (!cfg.enabled) {
      throw new Error('High Volume Options module is disabled by Admin.');
    }

    const symbol = String(params.symbol || '').trim().toUpperCase();
    const signal = params.signalOverride || this.latestSignals.get(symbol);

    const signalSegment = signal?.segment || getSegmentForSymbol(symbol);
    const segmentSession = getSegmentMarketSessionStatus(signalSegment);

    // 1. Fail-closed: Live data & open market session strictly required
    if (!signal || signal.dataSource === 'UNAVAILABLE') {
      throw new Error(
        `Live ${segmentSession.exchange} option chain data is unavailable. Order placement is blocked fail-closed.`
      );
    }
    if (signal.isEodSnapshot || signal.dataSource === 'EOD_SNAPSHOT') {
      throw new Error(
        `Market Closed (${segmentSession.exchange} hours: ${segmentSession.marketHoursLabel}). Showing last traded session data for scanner testing; order placement is disabled.`
      );
    }
    if (!params.signalOverride && !segmentSession.isOpen) {
      throw new Error(
        `${segmentSession.sessionLabel}. Live order placement is disabled outside official ${segmentSession.exchange} hours (${segmentSession.marketHoursLabel}).`
      );
    }

    // 2. Strict confirmation check: No confirmed setup = No order
    if (
      !signal.confirmed ||
      signal.action === 'NO_TRADE' ||
      !signal.optionType ||
      !signal.strikePrice ||
      !signal.tradingsymbol ||
      signal.entryPrice <= 0
    ) {
      const reason =
        signal.rejectionReasons?.[0] || 'Signal is not confirmed (No confirmed setup = No order).';
      throw new Error(`Order rejected: ${reason}`);
    }

    const db = getDb();
    const ist = getIstMeta();
    const dedupeKey = `${actor.subscriberId}:${signal.tradingsymbol}`;

    // 3. Duplicate order guard (in-flight lock + cooldown + existing open position check)
    if (this.inFlightExecutions.has(dedupeKey)) {
      throw new Error(`Duplicate order prevented: order already in flight for ${signal.tradingsymbol}.`);
    }
    const lastAttempt = this.recentOrderCooldowns.get(dedupeKey) || 0;
    if (Date.now() - lastAttempt < DUPLICATE_COOLDOWN_MS) {
      throw new Error(
        `Duplicate order prevented: ${signal.tradingsymbol} was recently submitted. Please wait before retrying.`
      );
    }

    const existingOpen = db
      .prepare(
        `SELECT id, tradingsymbol FROM High_Volume_Options_Trades
         WHERE subscriber_id = ? AND status = 'OPEN' AND (tradingsymbol = ? OR symbol = ?)`
      )
      .get(actor.subscriberId, signal.tradingsymbol, signal.symbol) as
      | { id: string; tradingsymbol: string }
      | undefined;

    if (existingOpen) {
      throw new Error(
        `Duplicate order prevented: an OPEN position already exists for ${existingOpen.tradingsymbol}.`
      );
    }

    const openCountRow = db
      .prepare(
        `SELECT COUNT(*) AS cnt FROM High_Volume_Options_Trades
         WHERE subscriber_id = ? AND status = 'OPEN'`
      )
      .get(actor.subscriberId) as { cnt: number };
    if ((openCountRow?.cnt || 0) >= cfg.maxOpenPositions) {
      throw new Error(`Max open positions limit (${cfg.maxOpenPositions}) reached.`);
    }

    const todayCountRow = db
      .prepare(
        `SELECT COUNT(*) AS cnt FROM High_Volume_Options_Trades
         WHERE subscriber_id = ? AND trade_date = ? AND status != 'REJECTED'`
      )
      .get(actor.subscriberId, ist.dateStr) as { cnt: number };
    if ((todayCountRow?.cnt || 0) >= cfg.maxDailyTrades) {
      throw new Error(`Max daily trades limit (${cfg.maxDailyTrades}) reached.`);
    }

    this.inFlightExecutions.add(dedupeKey);
    this.recentOrderCooldowns.set(dedupeKey, Date.now());

    try {
      const lots = Math.max(1, Math.min(25, Math.round(params.lots || cfg.defaultLots || 1)));
      const lotSize = signal.lotSize || getInstrumentLotSize(signal.symbol);
      const quantity = lots * lotSize;
      const orderExchange: 'NFO' | 'MCX' =
        signal.exchange === 'MCX' || isMcxSymbol(signal.symbol) ? 'MCX' : 'NFO';
      let entryPrice = roundToOptionTick(signal.entryPrice);
      let resolvedToken = signal.symboltoken;
      let resolvedTradingsymbol = signal.tradingsymbol;
      let brokerOrderId: string | null = null;
      let orderStatus: HighVolumeOptionPosition['orderStatus'] = 'PAPER_FILLED';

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

        // Resolve exact Angel One NFO / MCX contract token before placing order
        const resolved = await angelBrokerService.resolveContractToken(
          `${signal.symbol} ${signal.strikePrice} ${signal.optionType}`,
          orderExchange,
          resolvedToken || undefined,
          brokerCtx
        );
        if (!resolved.resolved || !resolved.symboltoken) {
          throw new Error(
            `Unable to resolve live Angel One ${orderExchange} contract for ${signal.symbol} ${signal.strikePrice} ${signal.optionType}.`
          );
        }
        resolvedToken = resolved.symboltoken;
        resolvedTradingsymbol = resolved.tradingsymbol;

        const liveLotSize = resolved.lotsize || lotSize;
        const liveQty = lots * liveLotSize;
        const idempotencyKey = `HVO-BUY-${actor.subscriberId}-${resolvedTradingsymbol}-${ist.dateStr}`;

        const orderRes = await angelBrokerService.placeOrderLive(
          {
            symbol: resolvedTradingsymbol,
            exchange: orderExchange,
            symboltoken: resolvedToken,
            side: 'BUY',
            quantity: liveQty,
            ordertype: 'MARKET',
            producttype: 'INTRADAY',
            variety: 'NORMAL',
            duration: 'DAY',
            price: entryPrice,
            orderPurpose: 'ENTRY',
            idempotencyKey,
          },
          brokerCtx
        );

        if (!orderRes.success || !orderRes.isRealBrokerOrder || !orderRes.orderId) {
          throw new Error(
            `Angel One SmartAPI order rejected: ${orderRes.message || orderRes.errorCode || 'Unknown broker error'}`
          );
        }

        brokerOrderId = orderRes.orderId;
        orderStatus = 'CONFIRMED';
        if (orderRes.executionPrice > 0) {
          entryPrice = roundToOptionTick(orderRes.executionPrice);
        }
      }

      // Apply exact Strike Premium-Wise Trailing SL rule
      const slInit = computeInitialStrikeTrailingSl(entryPrice);
      const id = `HVO-${crypto.randomUUID().slice(0, 12).toUpperCase()}`;

      const position: HighVolumeOptionPosition = {
        id,
        subscriberId: actor.subscriberId,
        subscriberEmail: actor.email,
        tradeDate: ist.dateStr,
        executionMode: cfg.executionMode,
        symbol: signal.symbol,
        tradingsymbol: resolvedTradingsymbol,
        symboltoken: resolvedToken,
        exchange: orderExchange,
        segment: signalSegment,
        optionType: signal.optionType,
        strikePrice: signal.strikePrice,
        expiryDate: signal.expiryDate || '',
        lots,
        lotSize,
        quantity,
        volumeAtEntry: signal.volume,
        oiAtEntry: signal.openInterest,
        oiChangePctAtEntry: signal.oiChangePercent,
        entryPrice,
        currentPremium: entryPrice,
        highestPremium: entryPrice,
        trailingSlPoints: slInit.trailingSlPoints,
        trailingSlTierLabel: slInit.tierLabel,
        initialStopLoss: slInit.initialStopLoss,
        activeTrailingSl: slInit.initialStopLoss,
        slRaisedCount: 0,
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
        `INSERT INTO High_Volume_Options_Trades (
          id, subscriber_id, subscriber_email, trade_date, execution_mode,
          symbol, tradingsymbol, symboltoken, exchange, option_type, strike_price, expiry_date,
          lots, lot_size, quantity, volume_at_entry, oi_at_entry, oi_change_pct_at_entry,
          entry_price, current_premium, highest_premium, trailing_sl_points, trailing_sl_tier_label,
          initial_stop_loss, active_trailing_sl, sl_raised_count,
          gross_pnl, net_pnl, pnl_percent, status, order_status,
          broker_order_id, exit_broker_order_id, entry_time, exit_time, exit_price, exit_reason
        ) VALUES (
          ?, ?, ?, ?, ?,
          ?, ?, ?, ?, ?, ?, ?,
          ?, ?, ?, ?, ?, ?,
          ?, ?, ?, ?, ?,
          ?, ?, ?,
          ?, ?, ?, ?, ?,
          ?, ?, ?, ?, ?, ?
        )`
      ).run(
        position.id,
        position.subscriberId,
        position.subscriberEmail,
        position.tradeDate,
        position.executionMode,
        position.symbol,
        position.tradingsymbol,
        position.symboltoken,
        position.exchange,
        position.optionType,
        position.strikePrice,
        position.expiryDate,
        position.lots,
        position.lotSize,
        position.quantity,
        position.volumeAtEntry,
        position.oiAtEntry,
        position.oiChangePctAtEntry,
        position.entryPrice,
        position.currentPremium,
        position.highestPremium,
        position.trailingSlPoints,
        position.trailingSlTierLabel,
        position.initialStopLoss,
        position.activeTrailingSl,
        position.slRaisedCount,
        position.grossPnl,
        position.netPnl,
        position.pnlPercent,
        position.status,
        position.orderStatus,
        position.brokerOrderId,
        position.exitBrokerOrderId,
        position.entryTime,
        position.exitTime,
        position.exitPrice,
        position.exitReason
      );

      return position;
    } finally {
      this.inFlightExecutions.delete(dedupeKey);
    }
  }

  /**
   * Automatic Trailing Stop Loss Monitor:
   * - Tracks highest premium achieved for every open position.
   * - Raises activeTrailingSl whenever highestPremium rises (`highestPremium - trailingSlPoints`).
   * - NEVER decreases activeTrailingSl.
   * - Automatically exits when currentPremium touches or drops below activeTrailingSl.
   */
  public async evaluateOpenPositionsTick(
    livePremiumMap: Map<string, number>
  ): Promise<{ updated: number; exited: string[] }> {
    this.ensureSchema();
    const db = getDb();
    const openRows = db
      .prepare(`SELECT * FROM High_Volume_Options_Trades WHERE status = 'OPEN'`)
      .all() as any[];

    let updated = 0;
    const exited: string[] = [];

    for (const row of openRows) {
      const pos = this.rowToPosition(row);
      const livePremium =
        livePremiumMap.get(pos.tradingsymbol) ??
        livePremiumMap.get(`${pos.symbol}|${pos.strikePrice}|${pos.optionType}`);

      if (typeof livePremium !== 'number' || !Number.isFinite(livePremium) || livePremium <= 0) {
        continue;
      }

      const currentPremium = roundToOptionTick(livePremium);
      const evaluation = evaluateStrikeTrailingSl({
        entryPremium: pos.entryPrice,
        currentPremium,
        highestPremium: pos.highestPremium,
        currentActiveSl: pos.activeTrailingSl,
        trailingSlPoints: pos.trailingSlPoints,
      });

      const slRaisedCount = pos.slRaisedCount + (evaluation.slRaised ? 1 : 0);
      const grossPnl = Number(((currentPremium - pos.entryPrice) * pos.quantity).toFixed(2));
      const charges = estimateOptionChargesInr(pos.entryPrice, currentPremium, pos.quantity);
      const netPnl = Number((grossPnl - charges).toFixed(2));
      const pnlPercent =
        pos.entryPrice > 0
          ? Number((((currentPremium - pos.entryPrice) / pos.entryPrice) * 100).toFixed(2))
          : 0;

      db.prepare(
        `UPDATE High_Volume_Options_Trades SET
          current_premium = ?, highest_premium = ?, active_trailing_sl = ?,
          sl_raised_count = ?, gross_pnl = ?, net_pnl = ?, pnl_percent = ?
         WHERE id = ? AND status = 'OPEN'`
      ).run(
        currentPremium,
        evaluation.highestPremium,
        evaluation.activeTrailingSl,
        slRaisedCount,
        grossPnl,
        netPnl,
        pnlPercent,
        pos.id
      );
      updated += 1;

      if (evaluation.shouldExit) {
        const exitReason = `Automatic Trailing SL hit at ₹${currentPremium.toFixed(2)} (Active SL ₹${evaluation.activeTrailingSl.toFixed(2)}, High ₹${evaluation.highestPremium.toFixed(2)}, Trail ${evaluation.trailingSlPoints} pts)`;
        await this.exitPositionInternal(
          pos,
          currentPremium,
          evaluation.activeTrailingSl,
          evaluation.highestPremium,
          slRaisedCount,
          'TRAILING_SL_EXIT',
          exitReason
        );
        exited.push(pos.id);
      }
    }

    return { updated, exited };
  }

  private async exitPositionInternal(
    pos: HighVolumeOptionPosition,
    exitPremium: number,
    activeTrailingSl: number,
    highestPremium: number,
    slRaisedCount: number,
    status: 'TRAILING_SL_EXIT' | 'MANUAL_EXIT' | 'SQUARED_OFF',
    exitReason: string
  ): Promise<HighVolumeOptionPosition> {
    const db = getDb();
    let finalExitPrice = roundToOptionTick(exitPremium);
    let exitBrokerOrderId: string | null = null;
    let orderStatus: HighVolumeOptionPosition['orderStatus'] =
      pos.executionMode === 'LIVE' ? 'EXIT_CONFIRMED' : 'PAPER_FILLED';

    if (pos.executionMode === 'LIVE') {
      const brokerCtx: AngelBrokerSessionContext = {
        role: pos.subscriberEmail.toLowerCase().includes('admin') ? 'ADMIN' : 'SUBSCRIBER',
        subscriberEmail: pos.subscriberEmail,
      };
      const sellRes = await angelBrokerService.placeOrderLive(
        {
          symbol: pos.tradingsymbol,
          exchange: pos.exchange === 'MCX' ? 'MCX' : 'NFO',
          symboltoken: pos.symboltoken || undefined,
          side: 'SELL',
          quantity: pos.quantity,
          ordertype: 'MARKET',
          producttype: 'INTRADAY',
          variety: 'NORMAL',
          duration: 'DAY',
          price: finalExitPrice,
          orderPurpose: status === 'TRAILING_SL_EXIT' ? 'SL_EXIT' : 'MANUAL_EXIT',
          idempotencyKey: `HVO-EXIT-${pos.id}`,
        },
        brokerCtx
      );

      if (!sellRes.success || !sellRes.isRealBrokerOrder) {
        throw new Error(
          `Angel One SmartAPI exit order failed for ${pos.tradingsymbol}: ${sellRes.message || sellRes.errorCode}`
        );
      }
      exitBrokerOrderId = sellRes.orderId || null;
      if (sellRes.executionPrice > 0) {
        finalExitPrice = roundToOptionTick(sellRes.executionPrice);
      }
    }

    const grossPnl = Number(((finalExitPrice - pos.entryPrice) * pos.quantity).toFixed(2));
    const charges = estimateOptionChargesInr(pos.entryPrice, finalExitPrice, pos.quantity);
    const netPnl = Number((grossPnl - charges).toFixed(2));
    const pnlPercent =
      pos.entryPrice > 0
        ? Number((((finalExitPrice - pos.entryPrice) / pos.entryPrice) * 100).toFixed(2))
        : 0;
    const exitTime = new Date().toISOString();

    db.prepare(
      `UPDATE High_Volume_Options_Trades SET
        current_premium = ?, highest_premium = ?, active_trailing_sl = ?, sl_raised_count = ?,
        gross_pnl = ?, net_pnl = ?, pnl_percent = ?,
        status = ?, order_status = ?, exit_broker_order_id = ?,
        exit_time = ?, exit_price = ?, exit_reason = ?
       WHERE id = ?`
    ).run(
      finalExitPrice,
      highestPremium,
      activeTrailingSl,
      slRaisedCount,
      grossPnl,
      netPnl,
      pnlPercent,
      status,
      orderStatus,
      exitBrokerOrderId,
      exitTime,
      finalExitPrice,
      exitReason,
      pos.id
    );

    const updatedRow = db
      .prepare('SELECT * FROM High_Volume_Options_Trades WHERE id = ?')
      .get(pos.id);
    return this.rowToPosition(updatedRow);
  }

  public async closePosition(
    actor: HighVolumeActorContext,
    tradeId: string,
    reason = 'Manual exit requested by user'
  ): Promise<HighVolumeOptionPosition> {
    this.ensureSchema();
    const db = getDb();
    const row = db
      .prepare('SELECT * FROM High_Volume_Options_Trades WHERE id = ?')
      .get(tradeId) as any;

    if (!row) {
      throw new Error('High Volume Options position not found.');
    }

    const pos = this.rowToPosition(row);
    // Strict per-subscriber isolation
    if (actor.role !== 'ADMIN' && pos.subscriberId !== actor.subscriberId) {
      throw new Error('Forbidden: You can only exit your own option positions.');
    }
    if (pos.status !== 'OPEN') {
      throw new Error(`Position ${pos.tradingsymbol} is already closed (${pos.status}).`);
    }

    return this.exitPositionInternal(
      pos,
      pos.currentPremium > 0 ? pos.currentPremium : pos.entryPrice,
      pos.activeTrailingSl,
      pos.highestPremium,
      pos.slRaisedCount,
      'MANUAL_EXIT',
      reason
    );
  }

  public async getDashboardData(
    actor: HighVolumeActorContext,
    options?: { forceRefresh?: boolean; segment?: OptionChainSegment }
  ): Promise<HighVolumeOptionsDashboardData> {
    this.ensureSchema();

    const selectedSegment: OptionChainSegment =
      options?.segment === 'NSE_STOCK_FO' || options?.segment === 'MCX_COMMODITIES'
        ? options.segment
        : 'NSE_INDEX';

    const segmentSymbols = getSymbolsForSegment(selectedSegment);
    const hasSegmentSignals = segmentSymbols.every((s) => this.latestSignals.has(s));

    if (options?.forceRefresh || !hasSegmentSignals) {
      await this.refreshAll({
        forceRefresh: Boolean(options?.forceRefresh),
        segment: selectedSegment,
      });
    }

    const db = getDb();
    const ist = getIstMeta();
    const cfg = this.getConfig();
    const marketSession = getSegmentMarketSessionStatus(selectedSegment);
    const brokerMarketData = brokerMarketDataService.getPublicConfig();

    const openRows =
      actor.role === 'ADMIN'
        ? (db
            .prepare(
              `SELECT * FROM High_Volume_Options_Trades
               WHERE status = 'OPEN'
               ORDER BY entry_time DESC`
            )
            .all() as any[])
        : (db
            .prepare(
              `SELECT * FROM High_Volume_Options_Trades
               WHERE subscriber_id = ? AND status = 'OPEN'
               ORDER BY entry_time DESC`
            )
            .all(actor.subscriberId) as any[]);

    const closedRows =
      actor.role === 'ADMIN'
        ? (db
            .prepare(
              `SELECT * FROM High_Volume_Options_Trades
               WHERE trade_date = ? AND status != 'OPEN'
               ORDER BY exit_time DESC LIMIT 50`
            )
            .all(ist.dateStr) as any[])
        : (db
            .prepare(
              `SELECT * FROM High_Volume_Options_Trades
               WHERE subscriber_id = ? AND trade_date = ? AND status != 'OPEN'
               ORDER BY exit_time DESC LIMIT 50`
            )
            .all(actor.subscriberId, ist.dateStr) as any[]);

    const openPositions = openRows.map((r) => this.rowToPosition(r));
    const closedToday = closedRows.map((r) => this.rowToPosition(r));

    const segmentSignals = this.getSignalsForSegment(selectedSegment);
    const qualifiedSignals = segmentSignals
      .filter((s) => s.confirmed && (s.action === 'BUY_CE' || s.action === 'BUY_PE'))
      .sort((a, b) => b.strengthScore - a.strengthScore);
    const noTradeSignals = segmentSignals
      .filter((s) => !s.confirmed || s.action === 'NO_TRADE')
      .sort((a, b) => b.volume - a.volume);

    const liveDataAvailable = this.isLiveDataAvailable(selectedSegment);
    const activeDataProvider = this.getActiveProvider(selectedSegment);
    const isEodFallbackMode = !liveDataAvailable && activeDataProvider === 'EOD_SNAPSHOT';

    const liveDataSourceUrl =
      selectedSegment === 'MCX_COMMODITIES'
        ? MCX_LIVE_DATA_SOURCE_URL
        : NSE_LIVE_DATA_SOURCE_URL;

    let liveDataStatusMessage: string;
    if (activeDataProvider === 'ANGEL_SMARTAPI_LIVE') {
      liveDataStatusMessage = `Live ${marketSession.exchange} option quotes connected via Angel One SmartAPI (Primary Broker API). Only strong high-volume confirmed strikes qualify.`;
    } else if (activeDataProvider === 'DHAN_LIVE') {
      liveDataStatusMessage = `Live ${marketSession.exchange} option chain connected via Dhan HQ Market Data API (Primary Broker API). Only confirmed high-volume strikes qualify.`;
    } else if (activeDataProvider === 'KITE_CONNECT_LIVE') {
      liveDataStatusMessage = `Live ${marketSession.exchange} option quotes connected via Kite Connect API (Primary Broker API). Only confirmed high-volume strikes qualify.`;
    } else if (activeDataProvider === 'UPSTOX_LIVE') {
      liveDataStatusMessage = `Live ${marketSession.exchange} option chain connected via Upstox Market Data API (Primary Broker API). Only confirmed high-volume strikes qualify.`;
    } else if (activeDataProvider === 'NSE_OPTION_CHAIN') {
      liveDataStatusMessage =
        'Live NSE Option Chain feed connected (nseindia.com session cookies verified). Only strong high-volume confirmed strikes qualify.';
    } else if (activeDataProvider === 'MCX_OPTION_CHAIN') {
      liveDataStatusMessage =
        'Live MCX Commodities Option Chain feed connected (mcxindia.com). Only strong high-volume confirmed strikes qualify.';
    } else if (isEodFallbackMode) {
      liveDataStatusMessage = `Market Closed (Showing Last Traded Session Data) — ${marketSession.exchange} hours: ${marketSession.marketHoursLabel}. Scanner testing active using EOD snapshot; live order placement stays safely disabled.`;
    } else {
      liveDataStatusMessage = `Live ${marketSession.exchange} Option Chain data is currently unavailable. Configure a Broker Market Data API in Settings or reconnect Angel One SmartAPI. Order placement is blocked fail-closed (No live data = No order).`;
    }

    const liveNetPnl = Number(
      [...openPositions, ...closedToday]
        .reduce((sum, p) => sum + (Number.isFinite(p.netPnl) ? p.netPnl : 0), 0)
        .toFixed(2)
    );

    return {
      selectedSegment,
      marketSession,
      isEodFallbackMode,
      brokerMarketData,
      liveDataAvailable,
      liveDataSourceUrl,
      activeDataProvider,
      liveDataStatusMessage,
      lastRefreshedAt: this.lastRefreshedAt,
      istTime: ist.timeStr,
      config: cfg,
      trailingSlTable: STRIKE_TRAILING_SL_TIERS.map((t) => ({
        label: t.label,
        points: t.points,
      })),
      qualifiedSignals,
      noTradeSignals,
      openPositions,
      closedToday,
      summary: {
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

  /**
   * Autonomous execution for confirmed High-Volume Option signals (independent of user logins).
   * Enforces:
   * - Daemon is enabled, not paused, and Emergency Stop is not active.
   * - High Volume Options `enabled` and `autoExecuteEnabled` are true.
   * - Live option chain data is available and NOT an EOD snapshot (fail-closed).
   * - Segment-aware entry windows: NSE Mon-Fri 09:20-15:10 IST, MCX Mon-Fri 09:05-23:25 IST.
   * - Only confirmed `BUY_CE` / `BUY_PE` setups execute; duplicate prevention & strike trailing SL apply.
   */
  public async runAutonomousExecutionIfEligible(): Promise<{ placed: number; symbols: string[] }> {
    this.ensureSchema();
    const cfg = this.getConfig();
    if (!cfg.enabled || !cfg.autoExecuteEnabled || !this.isLiveDataAvailable()) {
      return { placed: 0, symbols: [] };
    }

    const db = getDb();
    try {
      const daemonRow = db
        .prepare(
          `SELECT enabled, paused, emergency_stop_active FROM Autonomous_Trading_Daemon_State WHERE id = 1`
        )
        .get() as { enabled?: number; paused?: number; emergency_stop_active?: number } | undefined;
      if (daemonRow && (daemonRow.emergency_stop_active || !daemonRow.enabled || daemonRow.paused)) {
        return { placed: 0, symbols: [] };
      }
    } catch {
      // Daemon table may not be initialized yet
    }

    const ist = getIstMeta();
    const isWeekday = ist.dayOfWeek >= 1 && ist.dayOfWeek <= 5;
    if (!isWeekday) {
      return { placed: 0, symbols: [] };
    }
    const withinNseEntryWindow =
      ist.minutesOfDay >= 9 * 60 + 20 && ist.minutesOfDay < 15 * 60 + 10;
    const withinMcxEntryWindow =
      ist.minutesOfDay >= 9 * 60 + 5 && ist.minutesOfDay < 23 * 60 + 25;

    const qualified = Array.from(this.latestSignals.values())
      .filter((s) => {
        if (!s.confirmed || (s.action !== 'BUY_CE' && s.action !== 'BUY_PE')) return false;
        if (s.isEodSnapshot || s.dataSource === 'EOD_SNAPSHOT' || s.dataSource === 'UNAVAILABLE') {
          return false;
        }
        const isMcx = s.exchange === 'MCX' || isMcxSymbol(s.symbol);
        return isMcx ? withinMcxEntryWindow : withinNseEntryWindow;
      })
      .sort((a, b) => b.strengthScore - a.strengthScore);

    if (qualified.length === 0) {
      return { placed: 0, symbols: [] };
    }

    const adminRow = db
      .prepare(
        `SELECT u.id, u.email, u.full_name
         FROM Users u
         INNER JOIN Admin_Users adm ON LOWER(adm.email) = LOWER(u.email) AND adm.is_active = 1
         LIMIT 1`
      )
      .get() as { id?: string; email?: string; full_name?: string } | undefined;

    const adminActor: HighVolumeActorContext = {
      subscriberId: adminRow?.id || 'admin',
      email: adminRow?.email || 'admin@profitbull.local',
      fullName: adminRow?.full_name || 'Administrator',
      role: 'ADMIN',
    };

    const placedSymbols: string[] = [];
    for (const sig of qualified) {
      try {
        await this.executeConfirmedSignal(adminActor, { symbol: sig.symbol });
        placedSymbols.push(sig.tradingsymbol || sig.symbol);
      } catch {
        // Expected when duplicate guard, max open positions, or safety gate blocks entry
      }
    }

    return { placed: placedSymbols.length, symbols: placedSymbols };
  }

  /**
   * Emergency STOP ALL TRADING square-off across all open High Volume Options positions.
   */
  public async squareOffAllOpenPositions(
    actorEmail: string,
    reason = 'Emergency STOP ALL TRADING'
  ): Promise<{ closedCount: number; failedCount: number }> {
    this.ensureSchema();
    const db = getDb();
    const openRows = db
      .prepare(`SELECT * FROM High_Volume_Options_Trades WHERE status = 'OPEN'`)
      .all() as any[];

    let closedCount = 0;
    let failedCount = 0;
    for (const row of openRows) {
      const pos = this.rowToPosition(row);
      try {
        await this.exitPositionInternal(
          pos,
          pos.currentPremium > 0 ? pos.currentPremium : pos.entryPrice,
          pos.activeTrailingSl,
          pos.highestPremium,
          pos.slRaisedCount,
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

  public startBackgroundScheduler(): void {
    this.ensureSchema();
    if (this.backgroundTimer) return;
    this.backgroundTimer = setInterval(() => {
      const cfg = this.getConfig();
      if (!cfg.enabled) return;
      void this.refreshAll()
        .then(() => this.runAutonomousExecutionIfEligible())
        .catch(() => {
          // Non-fatal background refresh error; engine remains fail-closed
        });
    }, BACKGROUND_POLL_MS);
    if (typeof this.backgroundTimer.unref === 'function') {
      this.backgroundTimer.unref();
    }
  }
}

export const highVolumeOptionsEngine = new HighVolumeOptionsEngine();
