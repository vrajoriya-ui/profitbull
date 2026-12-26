/**
 * Intraday Automated Nifty 50 Stock Selection & ATM Options Execution Module
 *
 * Strictly implements:
 * 1. Market Trend Filter (09:15 AM - 09:25 AM IST):
 *    - Bullish Bias: Nifty 50 Spot > Previous Day Close AND > 09:15-09:25 AM VWAP
 *    - Bearish Bias: Nifty 50 Spot < Previous Day Close AND < 09:15-09:25 AM VWAP
 *    - Conflicting / Sideways: Halt new entries
 * 2. Sector Alignment:
 *    - Scans all 9 NSE Sectoral Indices (Bank, IT, Auto, Pharma, FMCG, Metal, Energy, Realty, Financial Services)
 *    - Selects top 1-2 strongest sectors (Bullish) or weakest sectors (Bearish)
 * 3. Nifty 50 Stock Filtering (09:15 AM - 09:25 AM IST):
 *    - Filters Nifty 50 constituents in selected sector(s)
 *    - Strict momentum band: 0.5% < |% change from Previous Close| < 5.0% at 09:25 AM IST
 *    - Ranks by relative strength / weakness against Nifty 50
 * 4. Post-09:25 AM 5-Minute Candle & Lowest-Volume Setup:
 *    - Excludes the 09:15 AM opening candle from session-minimum volume comparison
 *    - Bullish: Pullback red candle (Close < Open) with lowest session volume so far ->
 *        Entry Trigger: Spot breaks ABOVE candle Open (or High)
 *        Stop Loss: Spot closes BELOW candle Close (or Low)
 *    - Bearish: Weak bounce green candle (Close > Open) with lowest session volume so far ->
 *        Entry Trigger: Spot breaks BELOW candle Open (or Low)
 *        Stop Loss: Spot closes ABOVE candle Close (or High)
 * 5. ATM Options Execution:
 *    - Selects current-month ATM strike option (Bullish -> Buy ATM CE, Bearish -> Buy ATM PE)
 *    - Risk R = |Underlying Entry Price - Underlying SL Price|
 *    - Enforces minimum 2 lots & even lot count so 50% partial exit splits cleanly into whole lots
 * 6. Trade Management & Auto Square-Off:
 *    - Target 1 (2R / 1:2 R:R underlying move in favor): Exit 50% quantity & trail remaining 50% SL to cost (breakeven)
 *    - EOD Auto Square-Off: 15:15 IST (MIS/INTRADAY) or 15:25 IST (NRML/CARRYFORWARD) + cancel all pending trigger orders
 */

import crypto from 'crypto';
import { getDb } from './db';
import { liveMarketFetcher, type LiveCandle } from './liveMarketFetcher';
import {
  acquireExitLockAndCancelBrokerSl,
  placeInitialBrokerSlWithFailClosed,
  releaseExitLockAndFinalizeTrade,
  trailBrokerSlUpwardOnly,
} from './brokerStopLossGuard';
import { angelBrokerService, type AngelBrokerSessionContext } from './angelBrokerService';
import { adminTradingStrategyStore } from './adminTradingStrategyStore';
import {
  calculateATMStrike,
  estimateATMOptionPremium,
  getOptionLotSize,
  calculateFOCharges,
} from '../src/utils/optionUtils';
import type {
  Nifty50LowestVolumeCandleSetup,
  Nifty50MarketBias,
  Nifty50MarketTrendSnapshot,
  Nifty50PendingTriggerOrder,
  Nifty50ProductType,
  Nifty50SectorKey,
  Nifty50SectorOptionsConfig,
  Nifty50SectorOptionsDashboard,
  Nifty50SectorOptionsEvent,
  Nifty50SectorOptionsPosition,
  Nifty50SectorScore,
  Nifty50StockCandidate,
} from '../src/types/scanner';

// ============================================================================
// CONSTANTS: 9 NSE SECTORAL INDICES & NIFTY 50 CONSTITUENT MAP
// ============================================================================

export interface SectorIndexDefinition {
  key: Nifty50SectorKey;
  name: string;
  yahooTicker: string;
}

export const NSE_SECTORAL_INDICES: readonly SectorIndexDefinition[] = Object.freeze([
  { key: 'NIFTY_BANK', name: 'Nifty Bank', yahooTicker: '^NSEBANK' },
  { key: 'NIFTY_IT', name: 'Nifty IT', yahooTicker: '^CNXIT' },
  { key: 'NIFTY_AUTO', name: 'Nifty Auto', yahooTicker: '^CNXAUTO' },
  { key: 'NIFTY_PHARMA', name: 'Nifty Pharma', yahooTicker: '^CNXPHARMA' },
  { key: 'NIFTY_FMCG', name: 'Nifty FMCG', yahooTicker: '^CNXFMCG' },
  { key: 'NIFTY_METAL', name: 'Nifty Metal', yahooTicker: '^CNXMETAL' },
  { key: 'NIFTY_ENERGY', name: 'Nifty Energy', yahooTicker: '^CNXENERGY' },
  { key: 'NIFTY_REALTY', name: 'Nifty Realty', yahooTicker: '^CNXREALTY' },
  { key: 'NIFTY_FIN_SERVICE', name: 'Nifty Financial Services', yahooTicker: 'NIFTY_FIN_SERVICE.NS' },
]);

export interface Nifty50ConstituentDef {
  symbol: string;
  name: string;
  sectorKey: Nifty50SectorKey;
}

export const NIFTY50_SECTOR_CONSTITUENTS: readonly Nifty50ConstituentDef[] = Object.freeze([
  // Nifty Bank
  { symbol: 'HDFCBANK', name: 'HDFC Bank Ltd.', sectorKey: 'NIFTY_BANK' },
  { symbol: 'ICICIBANK', name: 'ICICI Bank Ltd.', sectorKey: 'NIFTY_BANK' },
  { symbol: 'SBIN', name: 'State Bank of India', sectorKey: 'NIFTY_BANK' },
  { symbol: 'AXISBANK', name: 'Axis Bank Ltd.', sectorKey: 'NIFTY_BANK' },
  { symbol: 'KOTAKBANK', name: 'Kotak Mahindra Bank', sectorKey: 'NIFTY_BANK' },
  { symbol: 'INDUSINDBK', name: 'IndusInd Bank Ltd.', sectorKey: 'NIFTY_BANK' },

  // Nifty IT
  { symbol: 'TCS', name: 'Tata Consultancy Services', sectorKey: 'NIFTY_IT' },
  { symbol: 'INFY', name: 'Infosys Ltd.', sectorKey: 'NIFTY_IT' },
  { symbol: 'HCLTECH', name: 'HCL Technologies Ltd.', sectorKey: 'NIFTY_IT' },
  { symbol: 'TECHM', name: 'Tech Mahindra Ltd.', sectorKey: 'NIFTY_IT' },
  { symbol: 'WIPRO', name: 'Wipro Ltd.', sectorKey: 'NIFTY_IT' },

  // Nifty Auto
  { symbol: 'MARUTI', name: 'Maruti Suzuki India', sectorKey: 'NIFTY_AUTO' },
  { symbol: 'M&M', name: 'Mahindra & Mahindra Ltd.', sectorKey: 'NIFTY_AUTO' },
  { symbol: 'TATAMOTORS', name: 'Tata Motors Ltd.', sectorKey: 'NIFTY_AUTO' },
  { symbol: 'BAJAJ-AUTO', name: 'Bajaj Auto Ltd.', sectorKey: 'NIFTY_AUTO' },
  { symbol: 'EICHERMOT', name: 'Eicher Motors Ltd.', sectorKey: 'NIFTY_AUTO' },
  { symbol: 'HEROMOTOCO', name: 'Hero MotoCorp Ltd.', sectorKey: 'NIFTY_AUTO' },

  // Nifty Pharma
  { symbol: 'SUNPHARMA', name: 'Sun Pharmaceutical Ind.', sectorKey: 'NIFTY_PHARMA' },
  { symbol: 'CIPLA', name: 'Cipla Ltd.', sectorKey: 'NIFTY_PHARMA' },
  { symbol: 'DRREDDY', name: 'Dr. Reddy’s Laboratories', sectorKey: 'NIFTY_PHARMA' },
  { symbol: 'APOLLOHOSP', name: 'Apollo Hospitals Ent.', sectorKey: 'NIFTY_PHARMA' },

  // Nifty FMCG
  { symbol: 'ITC', name: 'ITC Ltd.', sectorKey: 'NIFTY_FMCG' },
  { symbol: 'HINDUNILVR', name: 'Hindustan Unilever Ltd.', sectorKey: 'NIFTY_FMCG' },
  { symbol: 'NESTLEIND', name: 'Nestle India Ltd.', sectorKey: 'NIFTY_FMCG' },
  { symbol: 'BRITANNIA', name: 'Britannia Industries Ltd.', sectorKey: 'NIFTY_FMCG' },
  { symbol: 'TATACONSUM', name: 'Tata Consumer Products', sectorKey: 'NIFTY_FMCG' },

  // Nifty Metal
  { symbol: 'TATASTEEL', name: 'Tata Steel Ltd.', sectorKey: 'NIFTY_METAL' },
  { symbol: 'JSWSTEEL', name: 'JSW Steel Ltd.', sectorKey: 'NIFTY_METAL' },
  { symbol: 'HINDALCO', name: 'Hindalco Industries Ltd.', sectorKey: 'NIFTY_METAL' },
  { symbol: 'ADANIENT', name: 'Adani Enterprises Ltd.', sectorKey: 'NIFTY_METAL' },
  { symbol: 'COALINDIA', name: 'Coal India Ltd.', sectorKey: 'NIFTY_METAL' },

  // Nifty Energy
  { symbol: 'RELIANCE', name: 'Reliance Industries Ltd.', sectorKey: 'NIFTY_ENERGY' },
  { symbol: 'ONGC', name: 'Oil & Natural Gas Corp', sectorKey: 'NIFTY_ENERGY' },
  { symbol: 'NTPC', name: 'NTPC Ltd.', sectorKey: 'NIFTY_ENERGY' },
  { symbol: 'POWERGRID', name: 'Power Grid Corp of India', sectorKey: 'NIFTY_ENERGY' },
  { symbol: 'BPCL', name: 'Bharat Petroleum Corp', sectorKey: 'NIFTY_ENERGY' },

  // Nifty Realty (Nifty 50 F&O-liquid Realty leaders tracked when Realty leads)
  { symbol: 'DLF', name: 'DLF Ltd.', sectorKey: 'NIFTY_REALTY' },
  { symbol: 'GODREJPROP', name: 'Godrej Properties Ltd.', sectorKey: 'NIFTY_REALTY' },
  { symbol: 'OBEROIRLTY', name: 'Oberoi Realty Ltd.', sectorKey: 'NIFTY_REALTY' },
  { symbol: 'LODHA', name: 'Macrotech Developers Ltd.', sectorKey: 'NIFTY_REALTY' },

  // Nifty Financial Services
  { symbol: 'BAJFINANCE', name: 'Bajaj Finance Ltd.', sectorKey: 'NIFTY_FIN_SERVICE' },
  { symbol: 'BAJAJFINSV', name: 'Bajaj Finserv Ltd.', sectorKey: 'NIFTY_FIN_SERVICE' },
  { symbol: 'HDFCLIFE', name: 'HDFC Life Insurance', sectorKey: 'NIFTY_FIN_SERVICE' },
  { symbol: 'SBILIFE', name: 'SBI Life Insurance', sectorKey: 'NIFTY_FIN_SERVICE' },
  { symbol: 'SHRIRAMFIN', name: 'Shriram Finance Ltd.', sectorKey: 'NIFTY_FIN_SERVICE' },
  { symbol: 'JIOFIN', name: 'Jio Financial Services', sectorKey: 'NIFTY_FIN_SERVICE' },
]);

const SECTOR_NAME_MAP = new Map<Nifty50SectorKey, string>(
  NSE_SECTORAL_INDICES.map((s) => [s.key, s.name])
);

export const DEFAULT_NIFTY50_SECTOR_CONFIG: Nifty50SectorOptionsConfig = {
  enabled: true,
  autoExecuteOnTrigger: false,
  productType: 'INTRADAY',
  topSectorCount: 2,
  maxCandidates: 4,
  maxConcurrentTrades: 2,
  minAbsChangePct: 0.5,
  maxAbsChangePct: 5.0,
  requestedLots: 2,
  triggerBasis: 'OPEN',
  stopLossBasis: 'CLOSE',
  partialExitRr: 2.0,
  partialExitFraction: 0.5,
  eodSquareOffMisIst: '15:15',
  eodSquareOffNrmlIst: '15:25',
  updatedBy: 'system',
  updatedAt: new Date().toISOString(),
};

const TICK_SIZE = 0.05;
const OPENING_WINDOW_START_MIN = 9 * 60 + 15; // 09:15 IST
const OPENING_WINDOW_END_MIN = 9 * 60 + 25; // 09:25 IST

// ============================================================================
// PURE DETERMINISTIC RULE FUNCTIONS (EXPORTED FOR UNIT & INTEGRATION TESTING)
// ============================================================================

export function roundTick(price: number): number {
  if (!Number.isFinite(price) || price <= 0) return TICK_SIZE;
  return Math.max(TICK_SIZE, Number((Math.round(price * 20) / 20).toFixed(2)));
}

export function getIstClockMeta(now = new Date()): {
  dateStr: string;
  timeStr: string;
  hhmm: string;
  minutesOfDay: number;
  dayOfWeek: number;
  isWeekday: boolean;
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
    hhmm: `${hh}:${min}`,
    minutesOfDay: ist.getUTCHours() * 60 + ist.getUTCMinutes(),
    dayOfWeek: ist.getUTCDay(),
    isWeekday: ist.getUTCDay() >= 1 && ist.getUTCDay() <= 5,
  };
}

export function getCandleIstMinutes(timestampSecOrMs: number): {
  minutesOfDay: number;
  hhmm: string;
} {
  const ms = timestampSecOrMs > 1e12 ? timestampSecOrMs : timestampSecOrMs * 1000;
  const ist = new Date(ms + 330 * 60 * 1000);
  const h = ist.getUTCHours();
  const m = ist.getUTCMinutes();
  return {
    minutesOfDay: h * 60 + m,
    hhmm: `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')} IST`,
  };
}

/**
 * Formats the NSE current-month expiry label (last Thursday of current month, or next month if past last Thursday).
 */
export function getCurrentMonthExpiryLabel(now = new Date()): string {
  const ist = new Date(now.getTime() + 330 * 60 * 1000);
  const year = ist.getUTCFullYear();
  const month = ist.getUTCMonth();

  const lastThursdayOfMonth = (y: number, m: number): Date => {
    const lastDay = new Date(Date.UTC(y, m + 1, 0));
    const dayOfWeek = lastDay.getUTCDay();
    const offset = (dayOfWeek - 4 + 7) % 7;
    return new Date(Date.UTC(y, m, lastDay.getUTCDate() - offset));
  };

  let exp = lastThursdayOfMonth(year, month);
  const todayUtc = new Date(Date.UTC(year, month, ist.getUTCDate()));
  if (todayUtc.getTime() > exp.getTime()) {
    const nextMonth = month === 11 ? 0 : month + 1;
    const nextYear = month === 11 ? year + 1 : year;
    exp = lastThursdayOfMonth(nextYear, nextMonth);
  }

  const months = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
  const dd = String(exp.getUTCDate()).padStart(2, '0');
  const mon = months[exp.getUTCMonth()];
  const yy = String(exp.getUTCFullYear()).slice(-2);
  return `${dd}${mon}${yy}`;
}

/**
 * Rule 1: Market Trend Filter (09:15 AM - 09:25 AM IST)
 * Computes 09:15-09:25 AM VWAP from Nifty 50 5m candles and determines strict bias:
 * - Bullish: Spot > Previous Close AND Spot > 09:15-09:25 VWAP
 * - Bearish: Spot < Previous Close AND Spot < 09:15-09:25 VWAP
 * - Conflicting/Sideways: SIDEWAYS_HALT (halt new entries)
 */
export function computeWindow915To925Vwap(
  candles: LiveCandle[],
  fallbackCandle?: { open: number; high: number; low: number; close: number } | null
): number {
  const openingBars = (candles || []).filter((c) => {
    if (!c || !Number.isFinite(c.close) || c.close <= 0) return false;
    const { minutesOfDay } = getCandleIstMinutes(c.timestamp);
    return minutesOfDay >= OPENING_WINDOW_START_MIN && minutesOfDay < OPENING_WINDOW_END_MIN;
  });

  if (openingBars.length > 0) {
    let pvSum = 0;
    let volSum = 0;
    let tpSum = 0;
    for (const bar of openingBars) {
      const typicalPrice = (bar.high + bar.low + bar.close) / 3;
      tpSum += typicalPrice;
      const v = Number.isFinite(bar.volume) && bar.volume > 0 ? bar.volume : 0;
      pvSum += typicalPrice * v;
      volSum += v;
    }
    const vwap = volSum > 0 ? pvSum / volSum : tpSum / openingBars.length;
    return Number(vwap.toFixed(2));
  }

  if (
    fallbackCandle &&
    Number.isFinite(fallbackCandle.high) &&
    Number.isFinite(fallbackCandle.low) &&
    Number.isFinite(fallbackCandle.close) &&
    fallbackCandle.close > 0
  ) {
    return Number(((fallbackCandle.high + fallbackCandle.low + fallbackCandle.close) / 3).toFixed(2));
  }

  return 0;
}

export function evaluateNiftyMarketBias(params: {
  niftySpot: number;
  previousClose: number;
  vwap915To925: number;
  minutesOfDayIst?: number;
  enforcePre925Wait?: boolean;
  evaluatedAtIst?: string;
}): Nifty50MarketTrendSnapshot {
  const spot = Number(params.niftySpot || 0);
  const prevClose = Number(params.previousClose || 0);
  const vwap = Number(params.vwap915To925 || 0);
  const changePct = prevClose > 0 ? Number((((spot - prevClose) / prevClose) * 100).toFixed(2)) : 0;
  const abovePrevClose = spot > prevClose;
  const aboveVwap = spot > vwap;
  const belowPrevClose = spot < prevClose;
  const belowVwap = spot < vwap;
  const evaluatedAtIst = params.evaluatedAtIst || getIstClockMeta().timeStr;

  if (
    params.enforcePre925Wait &&
    typeof params.minutesOfDayIst === 'number' &&
    params.minutesOfDayIst >= OPENING_WINDOW_START_MIN &&
    params.minutesOfDayIst < OPENING_WINDOW_END_MIN
  ) {
    return {
      evaluatedAtIst,
      windowLabel: '09:15–09:25 AM IST',
      niftySpot: spot,
      previousClose: prevClose,
      vwap915To925: vwap,
      changePct,
      abovePrevClose,
      aboveVwap,
      bias: 'PRE_925_WAIT',
      entriesHalted: true,
      reason: 'Awaiting 09:25 AM IST confirmation window close before establishing Nifty 50 bias.',
    };
  }

  if (spot <= 0 || prevClose <= 0 || vwap <= 0) {
    return {
      evaluatedAtIst,
      windowLabel: '09:15–09:25 AM IST',
      niftySpot: spot,
      previousClose: prevClose,
      vwap915To925: vwap,
      changePct,
      abovePrevClose: false,
      aboveVwap: false,
      bias: 'SIDEWAYS_HALT',
      entriesHalted: true,
      reason: 'Insufficient Nifty 50 spot/VWAP/Previous Close reference data — new entries halted.',
    };
  }

  if (abovePrevClose && aboveVwap) {
    return {
      evaluatedAtIst,
      windowLabel: '09:15–09:25 AM IST',
      niftySpot: spot,
      previousClose: prevClose,
      vwap915To925: vwap,
      changePct,
      abovePrevClose: true,
      aboveVwap: true,
      bias: 'BULLISH',
      entriesHalted: false,
      reason: `Bullish Bias confirmed: Nifty Spot (${spot.toFixed(2)}) > Prev Close (${prevClose.toFixed(2)}) AND > 9:15–9:25 VWAP (${vwap.toFixed(2)}).`,
    };
  }

  if (belowPrevClose && belowVwap) {
    return {
      evaluatedAtIst,
      windowLabel: '09:15–09:25 AM IST',
      niftySpot: spot,
      previousClose: prevClose,
      vwap915To925: vwap,
      changePct,
      abovePrevClose: false,
      aboveVwap: false,
      bias: 'BEARISH',
      entriesHalted: false,
      reason: `Bearish Bias confirmed: Nifty Spot (${spot.toFixed(2)}) < Prev Close (${prevClose.toFixed(2)}) AND < 9:15–9:25 VWAP (${vwap.toFixed(2)}).`,
    };
  }

  return {
    evaluatedAtIst,
    windowLabel: '09:15–09:25 AM IST',
    niftySpot: spot,
    previousClose: prevClose,
    vwap915To925: vwap,
    changePct,
    abovePrevClose,
    aboveVwap,
    bias: 'SIDEWAYS_HALT',
    entriesHalted: true,
    reason: `Conflicting / sideways Nifty 50 signal (Spot ${spot.toFixed(2)}, Prev Close ${prevClose.toFixed(2)}, 9:15–9:25 VWAP ${vwap.toFixed(2)}) — new entries strictly halted.`,
  };
}

/**
 * Rule 2: Sector Alignment
 * Ranks all 9 NSE Sectoral Indices and selects the top 1-2 strongest (Bullish) or weakest (Bearish).
 */
export function selectAlignedSectors(
  rawSectors: Array<{
    key: Nifty50SectorKey;
    name: string;
    yahooTicker: string;
    ltp: number;
    previousClose: number;
    changePct: number;
    dataSource: 'INDEX_FEED' | 'CONSTITUENT_PROXY';
  }>,
  bias: Nifty50MarketBias,
  topCount: 1 | 2 = 2
): { ranked: Nifty50SectorScore[]; selected: Nifty50SectorScore[] } {
  const count = topCount === 1 ? 1 : 2;
  const sorted = [...rawSectors].sort((a, b) =>
    bias === 'BEARISH' ? a.changePct - b.changePct : b.changePct - a.changePct
  );

  const ranked: Nifty50SectorScore[] = sorted.map((s, idx) => {
    const directionAligned =
      bias === 'BULLISH' ? s.changePct > 0 : bias === 'BEARISH' ? s.changePct < 0 : false;
    const selected = (bias === 'BULLISH' || bias === 'BEARISH') && idx < count && directionAligned;
    return {
      ...s,
      rank: idx + 1,
      selected,
    };
  });

  // If market bias is directional and top sectors are slightly flat, still select top 1-2 strongest/weakest ranked sectors
  const selectedCount = ranked.filter((s) => s.selected).length;
  if ((bias === 'BULLISH' || bias === 'BEARISH') && selectedCount === 0 && ranked.length > 0) {
    for (let i = 0; i < Math.min(count, ranked.length); i++) {
      ranked[i].selected = true;
    }
  }

  return {
    ranked,
    selected: ranked.filter((s) => s.selected),
  };
}

/**
 * Rule 3: Nifty 50 Stock Filtering (09:15 AM - 09:25 AM IST)
 * - Belongs to selected top 1-2 sector(s)
 * - Strictly excludes overextended or flat stocks: 0.5% < |% change from Prev Close| < 5.0%
 * - Aligned with market bias (positive for Bullish, negative for Bearish)
 * - Ranked by relative strength (stockPct - niftyPct) or relative weakness (niftyPct - stockPct)
 */
export interface RawStockScanInput {
  symbol: string;
  name: string;
  sectorKey: Nifty50SectorKey;
  ltp: number;
  previousClose: number;
  changePct925: number;
  candles5m: LiveCandle[];
}

export function filterAndRankNifty50Stocks(params: {
  stocks: RawStockScanInput[];
  selectedSectorKeys: Set<Nifty50SectorKey>;
  bias: Nifty50MarketBias;
  niftyChangePct: number;
  minAbsChangePct?: number;
  maxAbsChangePct?: number;
  maxCandidates?: number;
  triggerBasis?: 'OPEN' | 'EXTREME';
  stopLossBasis?: 'CLOSE' | 'EXTREME';
  expiryLabel?: string;
}): { candidates: Nifty50StockCandidate[]; excludedCount: number } {
  const minAbs = typeof params.minAbsChangePct === 'number' ? params.minAbsChangePct : 0.5;
  const maxAbs = typeof params.maxAbsChangePct === 'number' ? params.maxAbsChangePct : 5.0;
  const maxCandidates = Math.max(1, Math.min(10, Math.floor(params.maxCandidates || 4)));
  const expiryLabel = params.expiryLabel || getCurrentMonthExpiryLabel();

  if (params.bias !== 'BULLISH' && params.bias !== 'BEARISH') {
    return { candidates: [], excludedCount: params.stocks.length };
  }

  let excludedCount = 0;
  const qualifying: Array<{
    item: RawStockScanInput;
    absChg: number;
    relativeScore: number;
  }> = [];

  for (const item of params.stocks) {
    if (!params.selectedSectorKeys.has(item.sectorKey)) {
      excludedCount++;
      continue;
    }
    const chg = Number(item.changePct925);
    const absChg = Math.abs(chg);
    // Strict momentum filter: > 0.5% and < 5.0% AND aligned with bias direction
    const passesBand = absChg > minAbs && absChg < maxAbs;
    const passesDirection = params.bias === 'BULLISH' ? chg > minAbs : chg < -minAbs;
    if (!passesBand || !passesDirection) {
      excludedCount++;
      continue;
    }

    const relativeScore =
      params.bias === 'BULLISH'
        ? Number((chg - params.niftyChangePct).toFixed(2))
        : Number((params.niftyChangePct - chg).toFixed(2));

    qualifying.push({ item, absChg, relativeScore });
  }

  qualifying.sort((a, b) => {
    if (b.relativeScore !== a.relativeScore) return b.relativeScore - a.relativeScore;
    return b.absChg - a.absChg;
  });

  const optionType: 'CE' | 'PE' = params.bias === 'BULLISH' ? 'CE' : 'PE';
  const top = qualifying.slice(0, maxCandidates).map((entry, idx) => {
    const { item, absChg, relativeScore } = entry;
    const atmStrike = calculateATMStrike(item.ltp, item.symbol);
    const lotSize = getOptionLotSize(item.symbol, item.ltp);
    const estimatedAtmPremium = estimateATMOptionPremium(item.ltp, item.symbol);
    const contractSymbol = `${item.symbol} ${expiryLabel} ${atmStrike} ${optionType}`;

    const setup = detectLowestVolumePullbackSetup(item.candles5m, params.bias as 'BULLISH' | 'BEARISH', {
      currentSpot: item.ltp,
      triggerBasis: params.triggerBasis || 'OPEN',
      stopLossBasis: params.stopLossBasis || 'CLOSE',
    });

    return {
      symbol: item.symbol,
      name: item.name,
      sectorKey: item.sectorKey,
      sectorName: SECTOR_NAME_MAP.get(item.sectorKey) || item.sectorKey,
      ltp: Number(item.ltp.toFixed(2)),
      previousClose: Number(item.previousClose.toFixed(2)),
      changePct925: Number(item.changePct925.toFixed(2)),
      absChangePct925: Number(absChg.toFixed(2)),
      relativeScoreVsNifty: relativeScore,
      rank: idx + 1,
      passesMomentumBand: true,
      rejectionReason: null,
      atmStrike,
      optionType,
      expiryLabel,
      contractSymbol,
      lotSize,
      estimatedAtmPremium,
      setup,
    };
  });

  return { candidates: top, excludedCount };
}

/**
 * Rule 4: Post-09:25 AM 5-Minute Candle & Lowest-Volume Pullback/Bounce Setup
 *
 * Strictly:
 * - Excludes the 09:15 AM opening 5m candle (09:15 <= min < 09:20 IST) from session minimum volume tracking.
 * - Monitors completed 5-minute candles strictly AFTER 09:25 AM IST (min >= 09:25 IST).
 * - Bullish Setup:
 *   - Pullback red candle (Close < Open) whose volume is strictly the lowest volume of the session so far (ex-09:15).
 *   - Entry Trigger: Spot breaks ABOVE this red candle's Open (or High if triggerBasis === 'EXTREME').
 *   - Stop Loss: Spot closes BELOW this red candle's Close (or Low if stopLossBasis === 'EXTREME').
 * - Bearish Setup:
 *   - Weak bounce green candle (Close > Open) whose volume is strictly the lowest volume of the session so far (ex-09:15).
 *   - Entry Trigger: Spot breaks BELOW this green candle's Open (or Low if triggerBasis === 'EXTREME').
 *   - Stop Loss: Spot closes ABOVE this green candle's Close (or High if stopLossBasis === 'EXTREME').
 */
export function detectLowestVolumePullbackSetup(
  candles5m: LiveCandle[],
  bias: 'BULLISH' | 'BEARISH',
  options?: {
    currentSpot?: number;
    triggerBasis?: 'OPEN' | 'EXTREME';
    stopLossBasis?: 'CLOSE' | 'EXTREME';
  }
): Nifty50LowestVolumeCandleSetup | null {
  if (!Array.isArray(candles5m) || candles5m.length === 0) return null;

  const triggerBasis = options?.triggerBasis || 'OPEN';
  const stopLossBasis = options?.stopLossBasis || 'CLOSE';

  const sorted = [...candles5m]
    .filter(
      (c) =>
        c &&
        Number.isFinite(c.open) &&
        Number.isFinite(c.high) &&
        Number.isFinite(c.low) &&
        Number.isFinite(c.close) &&
        c.open > 0 &&
        c.close > 0 &&
        Number.isFinite(c.volume) &&
        c.volume > 0
    )
    .sort((a, b) => a.timestamp - b.timestamp);

  if (sorted.length === 0) return null;

  // Exclude 09:15 AM opening 5-minute candle (09:15-09:20 IST) from minimum volume tracking
  let runningMinVolumeEx915 = Infinity;
  let latestQualified: {
    candle: LiveCandle;
    timeIst: string;
    candleIndex: number;
  } | null = null;

  for (let i = 0; i < sorted.length; i++) {
    const c = sorted[i];
    const { minutesOfDay, hhmm } = getCandleIstMinutes(c.timestamp);

    // Explicitly skip 09:15 AM opening candle
    const isOpening915Candle =
      minutesOfDay >= OPENING_WINDOW_START_MIN && minutesOfDay < OPENING_WINDOW_START_MIN + 5;
    if (isOpening915Candle) {
      continue;
    }

    // Track session minimum volume starting after 09:15 opening candle (e.g., 09:20 onward)
    const isNewSessionLowest = c.volume <= runningMinVolumeEx915;
    if (c.volume < runningMinVolumeEx915) {
      runningMinVolumeEx915 = c.volume;
    }

    // Setup candle MUST be strictly post-09:25 AM IST
    if (minutesOfDay < OPENING_WINDOW_END_MIN) {
      continue;
    }

    const isRedPullback = c.close < c.open;
    const isGreenWeakBounce = c.close > c.open;
    const matchesBiasColor = bias === 'BULLISH' ? isRedPullback : isGreenWeakBounce;

    if (matchesBiasColor && isNewSessionLowest) {
      latestQualified = { candle: c, timeIst: hhmm, candleIndex: i };
    }
  }

  if (!latestQualified) return null;

  const { candle, timeIst, candleIndex } = latestQualified;
  const entryTriggerPrice =
    bias === 'BULLISH'
      ? Number((triggerBasis === 'EXTREME' ? candle.high : candle.open).toFixed(2))
      : Number((triggerBasis === 'EXTREME' ? candle.low : candle.open).toFixed(2));

  const stopLossPrice =
    bias === 'BULLISH'
      ? Number((stopLossBasis === 'EXTREME' ? candle.low : candle.close).toFixed(2))
      : Number((stopLossBasis === 'EXTREME' ? candle.high : candle.close).toFixed(2));

  const riskR = Number(Math.abs(entryTriggerPrice - stopLossPrice).toFixed(2));
  if (riskR <= 0) return null;

  const target1Price2R =
    bias === 'BULLISH'
      ? Number((entryTriggerPrice + 2 * riskR).toFixed(2))
      : Number((entryTriggerPrice - 2 * riskR).toFixed(2));

  // Evaluate whether spot or subsequent 5m candles triggered or invalidated the setup
  const spot =
    typeof options?.currentSpot === 'number' && options.currentSpot > 0
      ? options.currentSpot
      : sorted[sorted.length - 1].close;

  const subsequentCandles = sorted.slice(candleIndex + 1);
  let triggerStatus: Nifty50LowestVolumeCandleSetup['triggerStatus'] = 'ARMED_PENDING_BREAKOUT';
  let triggerReason =
    bias === 'BULLISH'
      ? `Lowest-vol red pullback at ${timeIst} (Vol ${candle.volume.toLocaleString('en-IN')}). Armed: Buy ATM CE if Spot > ₹${entryTriggerPrice.toFixed(2)} (SL close < ₹${stopLossPrice.toFixed(2)}).`
      : `Lowest-vol green bounce at ${timeIst} (Vol ${candle.volume.toLocaleString('en-IN')}). Armed: Buy ATM PE if Spot < ₹${entryTriggerPrice.toFixed(2)} (SL close > ₹${stopLossPrice.toFixed(2)}).`;

  // Check if invalidated on candle close BEFORE triggering
  let invalidatedBeforeTrigger = false;
  let triggeredOnSubsequent = false;
  for (const next of subsequentCandles) {
    if (bias === 'BULLISH') {
      if (next.high > entryTriggerPrice || next.close > entryTriggerPrice) {
        triggeredOnSubsequent = true;
        break;
      }
      if (next.close < stopLossPrice) {
        invalidatedBeforeTrigger = true;
        break;
      }
    } else {
      if (next.low < entryTriggerPrice || next.close < entryTriggerPrice) {
        triggeredOnSubsequent = true;
        break;
      }
      if (next.close > stopLossPrice) {
        invalidatedBeforeTrigger = true;
        break;
      }
    }
  }

  const triggeredNow =
    bias === 'BULLISH' ? spot > entryTriggerPrice : spot < entryTriggerPrice;

  if (invalidatedBeforeTrigger) {
    triggerStatus = 'INVALIDATED';
    triggerReason = `Setup at ${timeIst} invalidated: subsequent 5m candle closed past SL ₹${stopLossPrice.toFixed(2)} before breakout.`;
  } else if (triggeredNow || triggeredOnSubsequent) {
    triggerStatus = 'TRIGGERED';
    triggerReason =
      bias === 'BULLISH'
        ? `TRIGGERED: Spot ₹${spot.toFixed(2)} broke above red candle ${triggerBasis === 'EXTREME' ? 'High' : 'Open'} ₹${entryTriggerPrice.toFixed(2)} (R = ₹${riskR.toFixed(2)}, 2R Target = ₹${target1Price2R.toFixed(2)}).`
        : `TRIGGERED: Spot ₹${spot.toFixed(2)} broke below green candle ${triggerBasis === 'EXTREME' ? 'Low' : 'Open'} ₹${entryTriggerPrice.toFixed(2)} (R = ₹${riskR.toFixed(2)}, 2R Target = ₹${target1Price2R.toFixed(2)}).`;
  }

  return {
    candleTimestamp: candle.timestamp,
    candleTimeIst: timeIst,
    candleType: bias === 'BULLISH' ? 'PULLBACK_RED' : 'WEAK_BOUNCE_GREEN',
    open: Number(candle.open.toFixed(2)),
    high: Number(candle.high.toFixed(2)),
    low: Number(candle.low.toFixed(2)),
    close: Number(candle.close.toFixed(2)),
    volume: Math.round(candle.volume),
    isLowestSessionVolumeEx915: true,
    entryTriggerPrice,
    entryTriggerBasis: triggerBasis,
    stopLossPrice,
    stopLossBasis: stopLossBasis,
    riskR,
    target1Price2R,
    triggerStatus,
    triggerReason,
  };
}

/**
 * Rule 5: Lot Sizing Enforcement
 * Minimum 2 lots AND strictly even so 50% partial exit splits into exact whole lots.
 */
export function enforceEvenMinTwoLots(requestedLots: number): {
  totalLots: number;
  partialExitLots: number;
  remainingLotsAfterPartial: number;
} {
  const raw = Math.max(2, Math.floor(Number(requestedLots) || 2));
  const totalLots = raw % 2 === 0 ? raw : raw + 1;
  const partialExitLots = totalLots / 2;
  return {
    totalLots,
    partialExitLots,
    remainingLotsAfterPartial: totalLots - partialExitLots,
  };
}

/**
 * Rule 6A: Position Management Tick Evaluation
 * - Target 1 (2R underlying move): exit 50% quantity & trail remaining 50% SL to cost (breakeven)
 * - SL breach: close remaining quantity on 5m candle close beyond SL (or breakeven cost after partial booking)
 */
export interface PositionTickDecision {
  action: 'HOLD' | 'PARTIAL_BOOK_50PCT_AND_TRAIL_BE' | 'EXIT_SL' | 'EXIT_BE_TRAIL';
  reason: string;
  newUnderlyingSl: number;
  newOptionSl: number;
  lotsToExit: number;
}

export function evaluatePositionManagementTick(params: {
  position: Pick<
    Nifty50SectorOptionsPosition,
    | 'bias'
    | 'underlyingEntryPrice'
    | 'underlyingActiveSl'
    | 'underlyingTarget1_2R'
    | 'optionEntryPrice'
    | 'optionActiveSl'
    | 'remainingLots'
    | 'partialBookedAt2R'
    | 'breakevenSlActive'
  >;
  underlyingLtp: number;
  lastCompleted5mClose?: number | null;
  optionLtp: number;
}): PositionTickDecision {
  const { position, underlyingLtp, optionLtp } = params;
  const closeToCheck =
    typeof params.lastCompleted5mClose === 'number' && params.lastCompleted5mClose > 0
      ? params.lastCompleted5mClose
      : underlyingLtp;

  const isBullish = position.bias === 'BULLISH';

  // 1. Check Target 1 (2R underlying move) for 50% partial exit + Breakeven SL trail
  if (!position.partialBookedAt2R && position.remainingLots >= 2) {
    const hit2R = isBullish
      ? underlyingLtp >= position.underlyingTarget1_2R
      : underlyingLtp <= position.underlyingTarget1_2R;

    if (hit2R) {
      const lotsToExit = Math.floor(position.remainingLots / 2);
      return {
        action: 'PARTIAL_BOOK_50PCT_AND_TRAIL_BE',
        reason: `2R Target Hit (Spot ₹${underlyingLtp.toFixed(2)} reached ₹${position.underlyingTarget1_2R.toFixed(2)}). Booking 50% (${lotsToExit} lot${lotsToExit === 1 ? '' : 's'}) and trailing remaining 50% SL to Cost/Breakeven (Option ₹${position.optionEntryPrice.toFixed(2)} / Spot ₹${position.underlyingEntryPrice.toFixed(2)}).`,
        newUnderlyingSl: position.underlyingEntryPrice,
        newOptionSl: position.optionEntryPrice,
        lotsToExit,
      };
    }
  }

  // 2. Check Stop Loss (Initial SL on 5m candle close, OR Breakeven trail after partial booking)
  if (position.breakevenSlActive) {
    const hitOptionBe = optionLtp <= position.optionActiveSl;
    const hitSpotBe = isBullish
      ? closeToCheck <= position.underlyingActiveSl
      : closeToCheck >= position.underlyingActiveSl;

    if (hitOptionBe || hitSpotBe) {
      return {
        action: 'EXIT_BE_TRAIL',
        reason: `Cost-to-Cost Breakeven Trail hit after 2R partial booking (Option ₹${optionLtp.toFixed(2)} vs BE ₹${position.optionActiveSl.toFixed(2)}, Spot close ₹${closeToCheck.toFixed(2)}). Exiting remaining ${position.remainingLots} lot(s).`,
        newUnderlyingSl: position.underlyingActiveSl,
        newOptionSl: position.optionActiveSl,
        lotsToExit: position.remainingLots,
      };
    }
  } else {
    const hitSpotCloseSl = isBullish
      ? closeToCheck < position.underlyingActiveSl
      : closeToCheck > position.underlyingActiveSl;

    if (hitSpotCloseSl) {
      return {
        action: 'EXIT_SL',
        reason: `Underlying 5m candle closed past Stop Loss (Close ₹${closeToCheck.toFixed(2)} vs SL ₹${position.underlyingActiveSl.toFixed(2)}). Exiting 100% (${position.remainingLots} lots).`,
        newUnderlyingSl: position.underlyingActiveSl,
        newOptionSl: position.optionActiveSl,
        lotsToExit: position.remainingLots,
      };
    }
  }

  return {
    action: 'HOLD',
    reason: 'Position active within risk/target bounds.',
    newUnderlyingSl: position.underlyingActiveSl,
    newOptionSl: position.optionActiveSl,
    lotsToExit: 0,
  };
}

/**
 * Rule 6B: End-of-Day Auto Square-Off Check
 * - MIS / INTRADAY: 15:15 IST (3:15 PM IST)
 * - NRML / CARRYFORWARD: 15:25 IST (3:25 PM IST)
 */
export function shouldTriggerEodSquareOff(
  productType: Nifty50ProductType,
  minutesOfDayIst: number,
  config?: Pick<Nifty50SectorOptionsConfig, 'eodSquareOffMisIst' | 'eodSquareOffNrmlIst'>
): { shouldSquareOff: boolean; cutoffTimeIst: string; cutoffMinutes: number } {
  const parseMin = (hhmm: string | undefined, fallback: number): number => {
    const m = String(hhmm || '')
      .trim()
      .match(/^(\d{1,2}):(\d{2})$/);
    if (!m) return fallback;
    return Number(m[1]) * 60 + Number(m[2]);
  };

  const misMin = parseMin(config?.eodSquareOffMisIst, 15 * 60 + 15);
  const nrmlMin = parseMin(config?.eodSquareOffNrmlIst, 15 * 60 + 25);
  const cutoffMinutes = productType === 'CARRYFORWARD' ? nrmlMin : misMin;
  const cutoffTimeIst =
    productType === 'CARRYFORWARD'
      ? config?.eodSquareOffNrmlIst || '15:25'
      : config?.eodSquareOffMisIst || '15:15';

  return {
    shouldSquareOff: minutesOfDayIst >= cutoffMinutes && minutesOfDayIst <= 15 * 60 + 45,
    cutoffTimeIst,
    cutoffMinutes,
  };
}

// ============================================================================
// MAIN STATEFUL ENGINE WITH SQLITE PERSISTENCE + LIVE SECTOR/CANDLE FETCHING
// ============================================================================

interface CachedSectorQuote {
  key: Nifty50SectorKey;
  ltp: number;
  previousClose: number;
  changePct: number;
  fetchedAt: number;
}

class Nifty50SectorOptionsEngine {
  private schemaReady = false;
  private sectorCache = new Map<Nifty50SectorKey, CachedSectorQuote>();
  private extraStockCache = new Map<
    string,
    { ltp: number; previousClose: number; changePct: number; candles: LiveCandle[]; fetchedAt: number }
  >();
  private lastDashboard: Nifty50SectorOptionsDashboard | null = null;
  private lastScanAtMs = 0;
  private lastEodSquareOffDate = '';
  private schedulerTimer: ReturnType<typeof setInterval> | null = null;

  constructor() {
    // Lightweight 20s tick for EOD square-off & open position 2R/SL management
    this.schedulerTimer = setInterval(() => {
      this.runBackgroundMaintenance().catch(() => {});
    }, 20_000);
    this.schedulerTimer.unref?.();
  }

  private ensureSchema(): void {
    if (this.schemaReady) return;
    const db = getDb();
    db.exec(`
      CREATE TABLE IF NOT EXISTS Nifty50_Sector_Options_Config (
        id TEXT PRIMARY KEY,
        payload_json TEXT NOT NULL,
        updated_by TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS Nifty50_Sector_Options_Triggers (
        id TEXT PRIMARY KEY,
        trade_date TEXT NOT NULL,
        symbol TEXT NOT NULL,
        status TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS Nifty50_Sector_Options_Positions (
        id TEXT PRIMARY KEY,
        trade_date TEXT NOT NULL,
        symbol TEXT NOT NULL,
        status TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS Nifty50_Sector_Options_Events (
        id TEXT PRIMARY KEY,
        trade_date TEXT NOT NULL,
        created_at TEXT NOT NULL,
        level TEXT NOT NULL,
        symbol TEXT NOT NULL,
        message TEXT NOT NULL
      );
    `);
    this.schemaReady = true;
  }

  private getGlobalTradingMode(): 'PAPER' | 'LIVE' {
    try {
      const db = getDb();
      const row = db
        .prepare(`SELECT trading_mode FROM Global_Trading_Mode WHERE id = 'global' LIMIT 1`)
        .get() as { trading_mode?: string } | undefined;
      return row?.trading_mode === 'LIVE' ? 'LIVE' : 'PAPER';
    } catch {
      return 'PAPER';
    }
  }

  public getConfig(): Nifty50SectorOptionsConfig {
    this.ensureSchema();
    const db = getDb();
    const row = db
      .prepare(`SELECT payload_json FROM Nifty50_Sector_Options_Config WHERE id = 'global' LIMIT 1`)
      .get() as { payload_json?: string } | undefined;
    if (!row?.payload_json) {
      return { ...DEFAULT_NIFTY50_SECTOR_CONFIG };
    }
    try {
      const parsed = JSON.parse(row.payload_json) as Partial<Nifty50SectorOptionsConfig>;
      const lotsInfo = enforceEvenMinTwoLots(parsed.requestedLots ?? DEFAULT_NIFTY50_SECTOR_CONFIG.requestedLots);
      return {
        ...DEFAULT_NIFTY50_SECTOR_CONFIG,
        ...parsed,
        requestedLots: lotsInfo.totalLots,
        topSectorCount: parsed.topSectorCount === 1 ? 1 : 2,
        productType: parsed.productType === 'CARRYFORWARD' ? 'CARRYFORWARD' : 'INTRADAY',
        triggerBasis: parsed.triggerBasis === 'EXTREME' ? 'EXTREME' : 'OPEN',
        stopLossBasis: parsed.stopLossBasis === 'EXTREME' ? 'EXTREME' : 'CLOSE',
      };
    } catch {
      return { ...DEFAULT_NIFTY50_SECTOR_CONFIG };
    }
  }

  public updateConfig(
    patch: Partial<Nifty50SectorOptionsConfig>,
    actorEmail = 'admin'
  ): Nifty50SectorOptionsConfig {
    this.ensureSchema();
    const current = this.getConfig();
    const lotsInfo = enforceEvenMinTwoLots(patch.requestedLots ?? current.requestedLots);
    const next: Nifty50SectorOptionsConfig = {
      ...current,
      enabled: typeof patch.enabled === 'boolean' ? patch.enabled : current.enabled,
      autoExecuteOnTrigger:
        typeof patch.autoExecuteOnTrigger === 'boolean'
          ? patch.autoExecuteOnTrigger
          : current.autoExecuteOnTrigger,
      productType:
        patch.productType === 'CARRYFORWARD' || patch.productType === 'INTRADAY'
          ? patch.productType
          : current.productType,
      topSectorCount: patch.topSectorCount === 1 ? 1 : patch.topSectorCount === 2 ? 2 : current.topSectorCount,
      maxCandidates:
        typeof patch.maxCandidates === 'number'
          ? Math.max(1, Math.min(8, Math.floor(patch.maxCandidates)))
          : current.maxCandidates,
      maxConcurrentTrades:
        typeof patch.maxConcurrentTrades === 'number'
          ? Math.max(1, Math.min(5, Math.floor(patch.maxConcurrentTrades)))
          : current.maxConcurrentTrades,
      minAbsChangePct:
        typeof patch.minAbsChangePct === 'number'
          ? Math.max(0.1, Math.min(2.0, Number(patch.minAbsChangePct.toFixed(2))))
          : current.minAbsChangePct,
      maxAbsChangePct:
        typeof patch.maxAbsChangePct === 'number'
          ? Math.max(2.5, Math.min(8.0, Number(patch.maxAbsChangePct.toFixed(2))))
          : current.maxAbsChangePct,
      requestedLots: lotsInfo.totalLots,
      triggerBasis:
        patch.triggerBasis === 'EXTREME' || patch.triggerBasis === 'OPEN'
          ? patch.triggerBasis
          : current.triggerBasis,
      stopLossBasis:
        patch.stopLossBasis === 'EXTREME' || patch.stopLossBasis === 'CLOSE'
          ? patch.stopLossBasis
          : current.stopLossBasis,
      partialExitRr: 2.0,
      partialExitFraction: 0.5,
      eodSquareOffMisIst: '15:15',
      eodSquareOffNrmlIst: '15:25',
      updatedBy: actorEmail,
      updatedAt: new Date().toISOString(),
    };

    const db = getDb();
    db.prepare(
      `INSERT INTO Nifty50_Sector_Options_Config (id, payload_json, updated_by, updated_at)
       VALUES ('global', ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET payload_json = excluded.payload_json, updated_by = excluded.updated_by, updated_at = excluded.updated_at`
    ).run(JSON.stringify(next), actorEmail, next.updatedAt);

    this.logEvent('INFO', 'CONFIG', `Configuration updated by ${actorEmail} (${next.productType}, ${next.requestedLots} lots, Trigger: ${next.triggerBasis}, SL: ${next.stopLossBasis}).`);
    return next;
  }

  private logEvent(
    level: Nifty50SectorOptionsEvent['level'],
    symbol: string,
    message: string
  ): void {
    this.ensureSchema();
    const ist = getIstClockMeta();
    const id = `n50evt_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
    const db = getDb();
    db.prepare(
      `INSERT INTO Nifty50_Sector_Options_Events (id, trade_date, created_at, level, symbol, message)
       VALUES (?, ?, ?, ?, ?, ?)`
    ).run(id, ist.dateStr, ist.timeStr, level, symbol, message);
  }

  private getTodayEvents(limit = 35): Nifty50SectorOptionsEvent[] {
    this.ensureSchema();
    const ist = getIstClockMeta();
    const db = getDb();
    const rows = db
      .prepare(
        `SELECT id, created_at, level, symbol, message
         FROM Nifty50_Sector_Options_Events
         WHERE trade_date = ?
         ORDER BY rowid DESC
         LIMIT ?`
      )
      .all(ist.dateStr, limit) as Array<{
      id: string;
      created_at: string;
      level: Nifty50SectorOptionsEvent['level'];
      symbol: string;
      message: string;
    }>;

    return rows.map((r) => ({
      id: r.id,
      timestampIst: r.created_at,
      level: r.level,
      symbol: r.symbol,
      message: r.message,
    }));
  }

  private savePosition(pos: Nifty50SectorOptionsPosition): void {
    this.ensureSchema();
    const ist = getIstClockMeta();
    const db = getDb();
    db.prepare(
      `INSERT INTO Nifty50_Sector_Options_Positions (id, trade_date, symbol, status, payload_json, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET status = excluded.status, payload_json = excluded.payload_json, updated_at = excluded.updated_at`
    ).run(pos.id, ist.dateStr, pos.symbol, pos.status, JSON.stringify(pos), new Date().toISOString());
  }

  private loadTodayPositions(): Nifty50SectorOptionsPosition[] {
    this.ensureSchema();
    const ist = getIstClockMeta();
    const db = getDb();
    const rows = db
      .prepare(
        `SELECT payload_json FROM Nifty50_Sector_Options_Positions
         WHERE trade_date = ?
         ORDER BY rowid DESC`
      )
      .all(ist.dateStr) as Array<{ payload_json: string }>;

    const list: Nifty50SectorOptionsPosition[] = [];
    for (const r of rows) {
      try {
        list.push(JSON.parse(r.payload_json) as Nifty50SectorOptionsPosition);
      } catch {
        // skip corrupted row
      }
    }
    return list;
  }

  private saveTrigger(trigger: Nifty50PendingTriggerOrder): void {
    this.ensureSchema();
    const ist = getIstClockMeta();
    const db = getDb();
    db.prepare(
      `INSERT INTO Nifty50_Sector_Options_Triggers (id, trade_date, symbol, status, payload_json, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET status = excluded.status, payload_json = excluded.payload_json, updated_at = excluded.updated_at`
    ).run(trigger.id, ist.dateStr, trigger.symbol, trigger.status, JSON.stringify(trigger), trigger.updatedAt);
  }

  private loadTodayTriggers(): Nifty50PendingTriggerOrder[] {
    this.ensureSchema();
    const ist = getIstClockMeta();
    const db = getDb();
    const rows = db
      .prepare(
        `SELECT payload_json FROM Nifty50_Sector_Options_Triggers
         WHERE trade_date = ?
         ORDER BY rowid DESC`
      )
      .all(ist.dateStr) as Array<{ payload_json: string }>;

    const list: Nifty50PendingTriggerOrder[] = [];
    for (const r of rows) {
      try {
        list.push(JSON.parse(r.payload_json) as Nifty50PendingTriggerOrder);
      } catch {
        // skip
      }
    }
    return list;
  }

  private async fetchYahooIntraday5m(ticker: string): Promise<{
    ltp: number;
    previousClose: number;
    changePct: number;
    candles: LiveCandle[];
  } | null> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3200);
    timer.unref?.();
    try {
      const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ticker)}?interval=5m&range=1d`;
      const res = await fetch(url, {
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
          Accept: 'application/json',
        },
        signal: controller.signal,
      });
      if (!res.ok) return null;
      const json: any = await res.json();
      const result = json?.chart?.result?.[0];
      if (!result?.meta) return null;
      const meta = result.meta;
      const timestamps: number[] = Array.isArray(result.timestamp) ? result.timestamp : [];
      const quote = result.indicators?.quote?.[0] || {};
      const opens: number[] = quote.open || [];
      const highs: number[] = quote.high || [];
      const lows: number[] = quote.low || [];
      const closes: number[] = quote.close || [];
      const volumes: number[] = quote.volume || [];

      const ltp = Number(meta.regularMarketPrice || closes[closes.length - 1] || 0);
      if (!Number.isFinite(ltp) || ltp <= 0) return null;
      const previousClose = Number(meta.previousClose || meta.chartPreviousClose || ltp);
      const changePct =
        previousClose > 0 ? Number((((ltp - previousClose) / previousClose) * 100).toFixed(2)) : 0;

      const candles: LiveCandle[] = [];
      for (let i = 0; i < timestamps.length; i++) {
        const o = Number(opens[i]);
        const h = Number(highs[i]);
        const l = Number(lows[i]);
        const c = Number(closes[i]);
        const v = Number(volumes[i] || 0);
        if (o > 0 && h > 0 && l > 0 && c > 0) {
          candles.push({
            timestamp: Number(timestamps[i]),
            open: o,
            high: h,
            low: l,
            close: c,
            volume: v,
          });
        }
      }

      return { ltp, previousClose, changePct, candles };
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  private async fetchNifty50TrendData(forceRefresh: boolean): Promise<{
    spot: number;
    previousClose: number;
    vwap915To925: number;
    changePct: number;
  }> {
    const cachedNifty = liveMarketFetcher.getCachedData().nifty;
    let candles: LiveCandle[] = [];
    let spot = cachedNifty?.ltp || 0;
    let previousClose = cachedNifty?.previousClose || 0;

    if (forceRefresh || !cachedNifty || Date.now() - this.lastScanAtMs > 45_000) {
      const liveChart = await this.fetchYahooIntraday5m('^NSEI');
      if (liveChart && liveChart.ltp > 0) {
        spot = liveChart.ltp;
        previousClose = liveChart.previousClose;
        candles = liveChart.candles;
      }
    }

    if (spot <= 0 && cachedNifty) {
      spot = cachedNifty.ltp;
      previousClose = cachedNifty.previousClose;
    }

    const vwap915To925 = computeWindow915To925Vwap(candles, cachedNifty?.candle915To925 || null);
    const changePct =
      previousClose > 0 ? Number((((spot - previousClose) / previousClose) * 100).toFixed(2)) : 0;
    return { spot, previousClose, vwap915To925, changePct };
  }

  private async fetchAllSectorQuotes(
    stockMap: Map<string, { ltp: number; previousClose: number; changePct: number }>,
    forceRefresh: boolean
  ): Promise<
    Array<{
      key: Nifty50SectorKey;
      name: string;
      yahooTicker: string;
      ltp: number;
      previousClose: number;
      changePct: number;
      dataSource: 'INDEX_FEED' | 'CONSTITUENT_PROXY';
    }>
  > {
    const now = Date.now();
    const stale = forceRefresh || now - this.lastScanAtMs > 60_000;

    const results = await Promise.all(
      NSE_SECTORAL_INDICES.map(async (def) => {
        const cached = this.sectorCache.get(def.key);
        if (!stale && cached && now - cached.fetchedAt < 60_000) {
          return {
            key: def.key,
            name: def.name,
            yahooTicker: def.yahooTicker,
            ltp: cached.ltp,
            previousClose: cached.previousClose,
            changePct: cached.changePct,
            dataSource: 'INDEX_FEED' as const,
          };
        }

        // Reuse Bank Nifty directly from liveMarketFetcher when available
        if (def.key === 'NIFTY_BANK') {
          const bn = liveMarketFetcher.getCachedData().bankNifty;
          if (bn && bn.ltp > 0) {
            this.sectorCache.set(def.key, {
              key: def.key,
              ltp: bn.ltp,
              previousClose: bn.previousClose,
              changePct: bn.changePercent,
              fetchedAt: now,
            });
            return {
              key: def.key,
              name: def.name,
              yahooTicker: def.yahooTicker,
              ltp: bn.ltp,
              previousClose: bn.previousClose,
              changePct: bn.changePercent,
              dataSource: 'INDEX_FEED' as const,
            };
          }
        }

        const fetched = await this.fetchYahooIntraday5m(def.yahooTicker);
        if (fetched && fetched.ltp > 0) {
          this.sectorCache.set(def.key, {
            key: def.key,
            ltp: fetched.ltp,
            previousClose: fetched.previousClose,
            changePct: fetched.changePct,
            fetchedAt: now,
          });
          return {
            key: def.key,
            name: def.name,
            yahooTicker: def.yahooTicker,
            ltp: Number(fetched.ltp.toFixed(2)),
            previousClose: Number(fetched.previousClose.toFixed(2)),
            changePct: fetched.changePct,
            dataSource: 'INDEX_FEED' as const,
          };
        }

        // Fallback: aggregate equal-weighted change from Nifty 50 constituents in this sector
        const members = NIFTY50_SECTOR_CONSTITUENTS.filter((m) => m.sectorKey === def.key);
        const pctList: number[] = [];
        let avgPrice = 0;
        for (const m of members) {
          const q = stockMap.get(m.symbol);
          if (q && q.ltp > 0) {
            pctList.push(q.changePct);
            avgPrice += q.ltp;
          }
        }
        const avgPct =
          pctList.length > 0
            ? Number((pctList.reduce((acc, v) => acc + v, 0) / pctList.length).toFixed(2))
            : cached?.changePct ?? 0;
        const proxyLtp =
          pctList.length > 0 ? Number((avgPrice / pctList.length).toFixed(2)) : cached?.ltp ?? 1000;
        const proxyPrev = Number((proxyLtp / (1 + avgPct / 100 || 1)).toFixed(2));

        return {
          key: def.key,
          name: def.name,
          yahooTicker: def.yahooTicker,
          ltp: proxyLtp,
          previousClose: proxyPrev,
          changePct: avgPct,
          dataSource: 'CONSTITUENT_PROXY' as const,
        };
      })
    );

    return results;
  }

  private async gatherConstituentInputs(
    selectedSectorKeys: Set<Nifty50SectorKey>,
    forceRefresh: boolean
  ): Promise<RawStockScanInput[]> {
    const cachedStocks = liveMarketFetcher.getCachedData().stocks;
    const now = Date.now();
    const out: RawStockScanInput[] = [];

    const missingInSelected: Nifty50ConstituentDef[] = [];

    for (const def of NIFTY50_SECTOR_CONSTITUENTS) {
      const live = cachedStocks.get(def.symbol);
      if (live && live.ltp > 0) {
        out.push({
          symbol: def.symbol,
          name: def.name,
          sectorKey: def.sectorKey,
          ltp: live.ltp,
          previousClose: live.previousClose,
          changePct925: live.changePercent,
          candles5m: live.candles || [],
        });
      } else {
        const extra = this.extraStockCache.get(def.symbol);
        if (extra && (!forceRefresh && now - extra.fetchedAt < 60_000)) {
          out.push({
            symbol: def.symbol,
            name: def.name,
            sectorKey: def.sectorKey,
            ltp: extra.ltp,
            previousClose: extra.previousClose,
            changePct925: extra.changePct,
            candles5m: extra.candles,
          });
        } else if (selectedSectorKeys.has(def.sectorKey)) {
          missingInSelected.push(def);
        }
      }
    }

    // Fetch missing Nifty 50 constituents in selected sectors (bounded concurrency)
    if (missingInSelected.length > 0) {
      const fetched = await Promise.all(
        missingInSelected.slice(0, 8).map(async (def) => {
          const ticker = def.symbol === 'TATAMOTORS' ? 'TMPV.NS' : `${def.symbol}.NS`;
          const data = await this.fetchYahooIntraday5m(ticker);
          if (data && data.ltp > 0) {
            this.extraStockCache.set(def.symbol, {
              ...data,
              fetchedAt: now,
            });
            return {
              symbol: def.symbol,
              name: def.name,
              sectorKey: def.sectorKey,
              ltp: data.ltp,
              previousClose: data.previousClose,
              changePct925: data.changePct,
              candles5m: data.candles,
            };
          }
          return null;
        })
      );

      for (const item of fetched) {
        if (item) out.push(item);
      }
    }

    return out;
  }

  /**
   * Executes a full scan + updates open positions + handles EOD auto square-off
   */
  public async getDashboardData(options?: {
    forceRefresh?: boolean;
    actorCtx?: AngelBrokerSessionContext;
  }): Promise<Nifty50SectorOptionsDashboard> {
    this.ensureSchema();
    const force = Boolean(options?.forceRefresh);
    if (!force && this.lastDashboard && Date.now() - this.lastScanAtMs < 15_000) {
      return this.lastDashboard;
    }

    await liveMarketFetcher.ensureWarmOrWait(1200);
    const config = this.getConfig();
    const ist = getIstClockMeta();
    const globalTradingMode = this.getGlobalTradingMode();

    // 1. Evaluate Nifty 50 09:15-09:25 AM Market Bias
    const niftyData = await this.fetchNifty50TrendData(force);
    const marketTrend = evaluateNiftyMarketBias({
      niftySpot: niftyData.spot,
      previousClose: niftyData.previousClose,
      vwap915To925: niftyData.vwap915To925,
      minutesOfDayIst: ist.minutesOfDay,
      enforcePre925Wait: ist.isWeekday,
      evaluatedAtIst: ist.timeStr,
    });

    // Build quick map of cached stocks for constituent-proxy fallback
    const quickStockMap = new Map<string, { ltp: number; previousClose: number; changePct: number }>();
    for (const [sym, q] of liveMarketFetcher.getCachedData().stocks.entries()) {
      quickStockMap.set(sym, { ltp: q.ltp, previousClose: q.previousClose, changePct: q.changePercent });
    }

    // 2. Scan all 9 NSE Sectoral Indices & align with Nifty bias
    const rawSectors = await this.fetchAllSectorQuotes(quickStockMap, force);
    const { ranked: sectors, selected: selectedSectors } = selectAlignedSectors(
      rawSectors,
      marketTrend.bias,
      config.topSectorCount
    );
    const selectedKeys = new Set<Nifty50SectorKey>(selectedSectors.map((s) => s.key));

    // 3 & 4. Filter Nifty 50 stocks in selected sectors (0.5% < |chg| < 5%) + detect post-9:25 5m lowest-vol setups
    const stockInputs = await this.gatherConstituentInputs(selectedKeys, force);
    const expiryLabel = getCurrentMonthExpiryLabel();
    const { candidates, excludedCount } = filterAndRankNifty50Stocks({
      stocks: stockInputs,
      selectedSectorKeys: selectedKeys,
      bias: marketTrend.bias,
      niftyChangePct: marketTrend.changePct,
      minAbsChangePct: config.minAbsChangePct,
      maxAbsChangePct: config.maxAbsChangePct,
      maxCandidates: config.maxCandidates,
      triggerBasis: config.triggerBasis,
      stopLossBasis: config.stopLossBasis,
      expiryLabel,
    });

    // Update pending triggers & manage open positions / EOD square-off
    await this.syncTriggersAndPositions({
      config,
      marketTrend,
      candidates,
      stockInputs,
      ist,
      actorCtx: options?.actorCtx,
    });

    const positions = this.loadTodayPositions();
    const openPositions = positions.filter((p) => p.status === 'OPEN' || p.status === 'PARTIAL_BOOKED_BE');
    const closedPositionsToday = positions.filter(
      (p) => p.status !== 'OPEN' && p.status !== 'PARTIAL_BOOKED_BE'
    );
    const triggers = this.loadTodayTriggers().filter((t) => t.status === 'PENDING');
    const events = this.getTodayEvents(30);

    const totalRealizedPnlInr = Number(
      positions.reduce((acc, p) => acc + Number(p.realizedPnlInr || 0), 0).toFixed(2)
    );
    const totalUnrealizedPnlInr = Number(
      openPositions.reduce((acc, p) => acc + Number(p.unrealizedPnlInr || 0), 0).toFixed(2)
    );
    const eodCheck = shouldTriggerEodSquareOff(config.productType, ist.minutesOfDay, config);

    const dashboard: Nifty50SectorOptionsDashboard = {
      generatedAt: new Date().toISOString(),
      istTime: ist.timeStr,
      globalTradingMode,
      config,
      marketTrend,
      sectors,
      selectedSectors,
      candidates,
      excludedStocksCount: excludedCount,
      pendingTriggers: triggers,
      openPositions,
      closedPositionsToday,
      events,
      summary: {
        openPositionsCount: openPositions.length,
        pendingTriggersCount: triggers.length,
        closedTodayCount: closedPositionsToday.length,
        totalRealizedPnlInr,
        totalUnrealizedPnlInr,
        totalNetPnlInr: Number((totalRealizedPnlInr + totalUnrealizedPnlInr).toFixed(2)),
        eodSquareOffTimeIst: eodCheck.cutoffTimeIst,
        eodSquareOffTriggered: this.lastEodSquareOffDate === ist.dateStr,
      },
    };

    this.lastDashboard = dashboard;
    this.lastScanAtMs = Date.now();
    return dashboard;
  }

  /**
   * Arms/updates pending triggers, auto-executes if enabled, tracks 2R partial exits & EOD square-off.
   */
  private async syncTriggersAndPositions(params: {
    config: Nifty50SectorOptionsConfig;
    marketTrend: Nifty50MarketTrendSnapshot;
    candidates: Nifty50StockCandidate[];
    stockInputs: RawStockScanInput[];
    ist: ReturnType<typeof getIstClockMeta>;
    actorCtx?: AngelBrokerSessionContext;
  }): Promise<void> {
    const { config, marketTrend, candidates, stockInputs, ist, actorCtx } = params;
    const stockInputMap = new Map(stockInputs.map((s) => [s.symbol, s]));

    // 1. Check End-of-Day Square-Off (15:15 IST for MIS / 15:25 IST for NRML)
    const eodCheck = shouldTriggerEodSquareOff(config.productType, ist.minutesOfDay, config);
    if (ist.isWeekday && eodCheck.shouldSquareOff && this.lastEodSquareOffDate !== ist.dateStr) {
      await this.executeEodSquareOffAndCancelPending(
        `Auto EOD Square-Off (${eodCheck.cutoffTimeIst} IST for ${config.productType === 'INTRADAY' ? 'MIS/INTRADAY' : 'NRML/CARRYFORWARD'})`,
        actorCtx
      );
      this.lastEodSquareOffDate = ist.dateStr;
      return;
    }

    // 2. If Market Bias is SIDEWAYS_HALT, cancel pending triggers & block new entries
    if (marketTrend.entriesHalted) {
      const pending = this.loadTodayTriggers().filter((t) => t.status === 'PENDING');
      for (const trig of pending) {
        trig.status = 'CANCELLED_BIAS_HALT';
        trig.updatedAt = new Date().toISOString();
        trig.note = marketTrend.reason;
        this.saveTrigger(trig);
      }
    }

    // 3. Manage existing OPEN / PARTIAL_BOOKED_BE positions (mark-to-market, 2R partial exit + BE trail, SL)
    const allPositions = this.loadTodayPositions();
    const openPositions = allPositions.filter(
      (p) => p.status === 'OPEN' || p.status === 'PARTIAL_BOOKED_BE'
    );

    for (const pos of openPositions) {
      const stockInfo = stockInputMap.get(pos.symbol);
      const liveSpot =
        stockInfo?.ltp || liveMarketFetcher.getCachedData().stocks.get(pos.symbol)?.ltp || pos.underlyingCurrentPrice;
      const last5mClose =
        stockInfo && stockInfo.candles5m.length > 0
          ? stockInfo.candles5m[stockInfo.candles5m.length - 1].close
          : liveSpot;

      // Approximate live ATM option premium delta movement (~0.52 delta)
      const spotMove =
        pos.bias === 'BULLISH'
          ? liveSpot - pos.underlyingEntryPrice
          : pos.underlyingEntryPrice - liveSpot;
      const estimatedOptionLtp = roundTick(Math.max(0.5, pos.optionEntryPrice + spotMove * 0.52));

      pos.underlyingCurrentPrice = Number(liveSpot.toFixed(2));
      pos.optionCurrentPrice = estimatedOptionLtp;

      const decision = evaluatePositionManagementTick({
        position: pos,
        underlyingLtp: liveSpot,
        lastCompleted5mClose: last5mClose,
        optionLtp: estimatedOptionLtp,
      });

      if (decision.action === 'PARTIAL_BOOK_50PCT_AND_TRAIL_BE') {
        const exitLots = decision.lotsToExit;
        const exitQty = exitLots * pos.lotSize;
        let partialOrderId: string | null = null;

        if (pos.executionMode === 'BROKER_LIVE' && pos.symboltoken) {
          const orderRes = await angelBrokerService.placeOrderLive(
            {
              symbol: pos.tradingsymbol,
              symboltoken: pos.symboltoken,
              side: 'SELL',
              quantity: exitQty,
              exchange: 'NFO',
              producttype: pos.productType,
              ordertype: 'MARKET',
              price: estimatedOptionLtp,
            },
            actorCtx
          );
          if (orderRes.success) {
            partialOrderId = orderRes.orderId;
          }
        }

        const charges = calculateFOCharges({
          entryPrice: pos.optionEntryPrice,
          exitPrice: estimatedOptionLtp,
          quantity: exitQty,
          side: 'BUY',
          isClosed: true,
          exchange: 'NFO',
        });
        const partialNetPnl = Number(
          ((estimatedOptionLtp - pos.optionEntryPrice) * exitQty - charges.total).toFixed(2)
        );

        pos.partialBookedAt2R = true;
        pos.partialBookedLots = exitLots;
        pos.partialExitOptionPrice = estimatedOptionLtp;
        pos.partialBookedPnlInr = partialNetPnl;
        pos.remainingLots = Math.max(0, pos.remainingLots - exitLots);
        pos.remainingQuantity = pos.remainingLots * pos.lotSize;
        pos.breakevenSlActive = true;
        pos.underlyingActiveSl = decision.newUnderlyingSl;
        pos.optionActiveSl = decision.newOptionSl;
        pos.realizedPnlInr = Number((pos.realizedPnlInr + partialNetPnl).toFixed(2));
        pos.brokerPartialOrderId = partialOrderId;
        pos.status = 'PARTIAL_BOOKED_BE';
        if (pos.executionMode === 'BROKER_LIVE' && pos.remainingQuantity > 0) {
          void trailBrokerSlUpwardOnly(
            {
              tradeId: pos.id,
              engine: 'NIFTY50_SECTOR_OPTIONS',
              subscriberId: 'admin',
              subscriberEmail: 'auto-nifty50-engine',
              exchange: 'NFO',
              tradingsymbol: pos.tradingsymbol,
              symboltoken: pos.symboltoken,
              side: 'BUY',
              quantity: pos.remainingQuantity,
              lots: pos.remainingLots,
              producttype: pos.productType,
              executionMode: 'BROKER_LIVE',
              existingOrderId: pos.brokerSlOrderId,
              currentActiveSL: pos.optionEntryPrice * 0.85,
              newSL: decision.newOptionSl,
              targetPrice: roundTick(pos.optionEntryPrice + pos.riskR * 1.5),
              entryPrice: pos.optionEntryPrice,
            },
            actorCtx
          )
            .then((r) => {
              if (r.slOrderId) {
                pos.brokerSlOrderId = r.slOrderId;
                this.savePosition(pos);
              }
            })
            .catch(() => {});
        }
        this.logEvent('PARTIAL_EXIT', pos.symbol, decision.reason);
      } else if (decision.action === 'EXIT_SL' || decision.action === 'EXIT_BE_TRAIL') {
        await this.closePositionInternal(
          pos,
          estimatedOptionLtp,
          decision.action === 'EXIT_BE_TRAIL' ? 'CLOSED_BE_TRAIL' : 'CLOSED_SL',
          decision.reason,
          actorCtx
        );
        continue;
      }

      // Recompute unrealized & net P&L
      const unrealizedGross = (pos.optionCurrentPrice - pos.optionEntryPrice) * pos.remainingQuantity;
      pos.unrealizedPnlInr = Number(unrealizedGross.toFixed(2));
      pos.netPnlInr = Number((pos.realizedPnlInr + pos.unrealizedPnlInr).toFixed(2));
      this.savePosition(pos);
    }

    // 4. Sync pending triggers for armed candidates & optionally auto-execute triggered setups
    if (!config.enabled || marketTrend.entriesHalted) return;

    const existingTriggers = this.loadTodayTriggers();
    const activeOpenSymbols = new Set(openPositions.map((p) => p.symbol));
    let currentOpenCount = openPositions.length;

    for (const cand of candidates) {
      if (!cand.setup) continue;
      if (activeOpenSymbols.has(cand.symbol)) continue;

      if (cand.setup.triggerStatus === 'ARMED_PENDING_BREAKOUT') {
        const existingPending = existingTriggers.find(
          (t) => t.symbol === cand.symbol && t.status === 'PENDING'
        );
        if (!existingPending) {
          const lotsMeta = enforceEvenMinTwoLots(config.requestedLots);
          const trig: Nifty50PendingTriggerOrder = {
            id: `n50trig_${cand.symbol}_${Date.now()}`,
            symbol: cand.symbol,
            sectorName: cand.sectorName,
            bias: marketTrend.bias as 'BULLISH' | 'BEARISH',
            optionType: cand.optionType,
            atmStrike: cand.atmStrike,
            contractSymbol: cand.contractSymbol,
            expiryLabel: cand.expiryLabel,
            triggerPrice: cand.setup.entryTriggerPrice,
            stopLossPrice: cand.setup.stopLossPrice,
            riskR: cand.setup.riskR,
            target1Price2R: cand.setup.target1Price2R,
            lots: lotsMeta.totalLots,
            lotSize: cand.lotSize,
            totalQuantity: lotsMeta.totalLots * cand.lotSize,
            productType: config.productType,
            setupCandleTimeIst: cand.setup.candleTimeIst,
            setupCandleVolume: cand.setup.volume,
            status: 'PENDING',
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
            note: cand.setup.triggerReason,
          };
          this.saveTrigger(trig);
          this.logEvent('TRIGGER', cand.symbol, `Pending breakout trigger armed: ${trig.contractSymbol} above/below ₹${trig.triggerPrice.toFixed(2)}.`);
        }
      } else if (
        cand.setup.triggerStatus === 'TRIGGERED' &&
        config.autoExecuteOnTrigger &&
        currentOpenCount < config.maxConcurrentTrades
      ) {
        try {
          await this.executeCandidateOrder({
            symbol: cand.symbol,
            requestedLots: config.requestedLots,
            productType: config.productType,
            actorEmail: 'auto-nifty50-engine',
            actorCtx,
          });
          currentOpenCount++;
          activeOpenSymbols.add(cand.symbol);
        } catch (err: any) {
          this.logEvent('BLOCKED', cand.symbol, err?.message || 'Auto-execution blocked.');
        }
      }
    }
  }

  /**
   * Places an ATM CE/PE order for a qualifying Nifty 50 candidate (enforcing min 2 even lots,
   * Master Paper/Live Trading Mode, and verified Angel One SmartAPI live session/static IP).
   */
  public async executeCandidateOrder(params: {
    symbol: string;
    requestedLots?: number;
    productType?: Nifty50ProductType;
    actorEmail?: string;
    actorCtx?: AngelBrokerSessionContext;
  }): Promise<Nifty50SectorOptionsPosition> {
    this.ensureSchema();
    const sym = String(params.symbol || '').trim().toUpperCase();
    const dashboard = this.lastDashboard || (await this.getDashboardData({ forceRefresh: false }));
    const config = this.getConfig();

    if (dashboard.marketTrend.entriesHalted) {
      throw new Error(`New entries halted: ${dashboard.marketTrend.reason}`);
    }

    const ist = getIstClockMeta();
    const productType = params.productType || config.productType;
    const eodCheck = shouldTriggerEodSquareOff(productType, ist.minutesOfDay, config);
    if (ist.isWeekday && eodCheck.shouldSquareOff) {
      throw new Error(`Past EOD cutoff (${eodCheck.cutoffTimeIst} IST for ${productType}). New entries blocked.`);
    }

    const openPositions = this.loadTodayPositions().filter(
      (p) => p.status === 'OPEN' || p.status === 'PARTIAL_BOOKED_BE'
    );
    if (openPositions.length >= config.maxConcurrentTrades) {
      throw new Error(
        `Max concurrent trade cap reached (${openPositions.length}/${config.maxConcurrentTrades}). Wait for an open trade to close.`
      );
    }
    if (openPositions.some((p) => p.symbol === sym)) {
      throw new Error(`An active ATM options position already exists for ${sym}.`);
    }

    const candidate = dashboard.candidates.find((c) => c.symbol === sym);
    if (!candidate) {
      throw new Error(`${sym} is not in the current aligned Nifty 50 sector shortlist (0.5% < |chg| < 5%).`);
    }

    const bias = dashboard.marketTrend.bias as 'BULLISH' | 'BEARISH';
    const setup = candidate.setup;
    const underlyingEntry = setup ? setup.entryTriggerPrice : candidate.ltp;
    const underlyingSl = setup
      ? setup.stopLossPrice
      : bias === 'BULLISH'
      ? Number((candidate.ltp * 0.994).toFixed(2))
      : Number((candidate.ltp * 1.006).toFixed(2));
    const riskR = Number(Math.max(0.05, Math.abs(underlyingEntry - underlyingSl)).toFixed(2));
    const target1_2R =
      bias === 'BULLISH'
        ? Number((underlyingEntry + 2 * riskR).toFixed(2))
        : Number((underlyingEntry - 2 * riskR).toFixed(2));

    // Single Source of Truth for Trade Lots: Target & Respective Lots Calculation
    const totalLots = adminTradingStrategyStore.getCalculatedLots();
    const partialExitLots = totalLots >= 2 ? Math.floor(totalLots / 2) : totalLots;
    const lotsMeta = {
      totalLots,
      partialExitLots,
      remainingLotsAfterPartial: totalLots - partialExitLots,
    };
    const lotSize = candidate.lotSize;
    const totalQty = lotsMeta.totalLots * lotSize;

    const globalMode = this.getGlobalTradingMode();
    let executionMode: 'PAPER_TRADING' | 'BROKER_LIVE' =
      globalMode === 'LIVE' ? 'BROKER_LIVE' : 'PAPER_TRADING';

    let tradingsymbol = `${candidate.symbol}${candidate.expiryLabel}${candidate.atmStrike}${candidate.optionType}`;
    let symboltoken: string | null = null;
    let optionEntryPrice = candidate.estimatedAtmPremium;
    let brokerEntryOrderId: string | null = null;
    let brokerSlOrderId: string | null = null;

    if (executionMode === 'BROKER_LIVE') {
      if (!angelBrokerService.hasVerifiedLiveSession() || !angelBrokerService.isStaticIpVerified()) {
        throw new Error(
          'LIVE mode active, but Angel One SmartAPI session or Static IP verification is not ready. Verify connection or switch to PAPER mode.'
        );
      }

      const resolved = await angelBrokerService.resolveContractToken(
        `${candidate.symbol} ${candidate.atmStrike} ${candidate.optionType}`,
        'NFO',
        undefined,
        params.actorCtx
      );
      if (!resolved.resolved) {
        throw new Error(`Unable to resolve current-month ATM NFO contract for ${candidate.contractSymbol}: ${resolved.error}`);
      }

      tradingsymbol = resolved.tradingsymbol;
      symboltoken = resolved.symboltoken;

      const orderRes = await angelBrokerService.placeOrderLive(
        {
          symbol: tradingsymbol,
          symboltoken,
          side: 'BUY',
          quantity: totalQty,
          exchange: 'NFO',
          producttype: productType,
          ordertype: 'MARKET',
          price: optionEntryPrice,
        },
        params.actorCtx
      );

      if (!orderRes.success) {
        throw new Error(`Angel One SmartAPI rejected order: ${orderRes.message || orderRes.errorCode}`);
      }

      brokerEntryOrderId = orderRes.orderId;
      if (orderRes.executionPrice > 0) {
        optionEntryPrice = orderRes.executionPrice;
      }
    }

    const positionId = `n50pos_${sym}_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`;
    if (executionMode === 'BROKER_LIVE') {
      // Place initial protective broker SL (+2 retries + fail-closed emergency MARKET exit)
      const optionInitialSlLive = roundTick(Math.max(0.5, optionEntryPrice - riskR * 0.55));
      const optionTarget1 = roundTick(optionEntryPrice + riskR * 1.05);
      const slGuard = await placeInitialBrokerSlWithFailClosed(
        {
          tradeId: positionId,
          engine: 'NIFTY50_SECTOR_OPTIONS',
          subscriberId: params.actorCtx?.subscriberEmail || 'admin',
          subscriberEmail: params.actorEmail || params.actorCtx?.subscriberEmail || 'admin',
          exchange: 'NFO',
          tradingsymbol,
          symboltoken: symboltoken || undefined,
          side: 'BUY',
          quantity: totalQty,
          lots: lotsMeta.totalLots,
          producttype: productType,
          executionMode: 'BROKER_LIVE',
          entryOrderId: brokerEntryOrderId,
          entryPrice: optionEntryPrice,
          initialStopLoss: optionInitialSlLive,
          targetPrice: optionTarget1,
        },
        params.actorCtx
      );
      brokerSlOrderId = slGuard.slOrderId;
      if (slGuard.emergencyExitTriggered) {
        throw new Error(
          slGuard.errorMessage ||
            `Fail-closed emergency exit triggered because broker SL failed after 2 retries for ${tradingsymbol}.`
        );
      }
    }

    const optionInitialSl = roundTick(Math.max(0.5, optionEntryPrice - riskR * 0.55));
    const position: Nifty50SectorOptionsPosition = {
      id: positionId,
      symbol: sym,
      sectorName: candidate.sectorName,
      bias,
      optionType: candidate.optionType,
      atmStrike: candidate.atmStrike,
      expiryLabel: candidate.expiryLabel,
      contractSymbol: candidate.contractSymbol,
      tradingsymbol,
      symboltoken,
      productType,
      executionMode,
      status: 'OPEN',
      underlyingEntryPrice: underlyingEntry,
      underlyingCurrentPrice: candidate.ltp,
      underlyingInitialSl: underlyingSl,
      underlyingActiveSl: underlyingSl,
      riskR,
      underlyingTarget1_2R: target1_2R,
      optionEntryPrice,
      optionCurrentPrice: optionEntryPrice,
      optionActiveSl: optionInitialSl,
      lotSize,
      initialLots: lotsMeta.totalLots,
      remainingLots: lotsMeta.totalLots,
      initialQuantity: totalQty,
      remainingQuantity: totalQty,
      partialBookedAt2R: false,
      partialBookedLots: 0,
      partialExitOptionPrice: null,
      partialBookedPnlInr: 0,
      breakevenSlActive: false,
      realizedPnlInr: 0,
      unrealizedPnlInr: 0,
      netPnlInr: 0,
      brokerEntryOrderId,
      brokerPartialOrderId: null,
      brokerExitOrderId: null,
      brokerSlOrderId,
      entryTimeIst: ist.timeStr,
      exitTimeIst: null,
      exitReason: null,
      setupCandleTimeIst: setup?.candleTimeIst || ist.hhmm + ' IST',
      setupCandleVolume: setup?.volume || 0,
    };

    this.savePosition(position);

    // Mark matching pending trigger as TRIGGERED
    const triggers = this.loadTodayTriggers();
    for (const t of triggers) {
      if (t.symbol === sym && t.status === 'PENDING') {
        t.status = 'TRIGGERED';
        t.updatedAt = new Date().toISOString();
        this.saveTrigger(t);
      }
    }

    this.logEvent(
      'ORDER',
      sym,
      `BUY ${lotsMeta.totalLots} Lots (${totalQty} qty) ${candidate.contractSymbol} @ ₹${optionEntryPrice.toFixed(2)} [${executionMode}]. Spot Entry ₹${underlyingEntry.toFixed(2)}, SL ₹${underlyingSl.toFixed(2)}, R=₹${riskR.toFixed(2)}, 2R Target=₹${target1_2R.toFixed(2)}${brokerEntryOrderId ? ` | Order ID: ${brokerEntryOrderId}` : ''}.`
    );

    return position;
  }

  private async closePositionInternal(
    pos: Nifty50SectorOptionsPosition,
    exitOptionPrice: number,
    finalStatus: Nifty50SectorOptionsPosition['status'],
    reason: string,
    actorCtx?: AngelBrokerSessionContext
  ): Promise<Nifty50SectorOptionsPosition> {
    const qtyToClose = pos.remainingQuantity;
    let exitOrderId: string | null = null;

    if (qtyToClose > 0 && pos.executionMode === 'BROKER_LIVE' && pos.symboltoken) {
      const exitLock = await acquireExitLockAndCancelBrokerSl(
        {
          tradeId: pos.id,
          engine: 'NIFTY50_SECTOR_OPTIONS',
          tradingsymbol: pos.tradingsymbol,
          slOrderId: pos.brokerSlOrderId,
          executionMode: 'BROKER_LIVE',
          reason,
        },
        actorCtx
      );
      if (!exitLock.acquired) {
        return pos;
      }
      if (exitLock.alreadyExecutedByBrokerSl) {
        exitOrderId = exitLock.slOrderId;
        if (exitLock.averagePrice > 0) exitOptionPrice = exitLock.averagePrice;
        await releaseExitLockAndFinalizeTrade(pos.id, {
          status: 'SL_HIT',
          exitOrderId,
          exitPrice: exitOptionPrice,
          exitReason: reason,
        });
      } else {
        const orderRes = await angelBrokerService.placeOrderLive(
          {
            symbol: pos.tradingsymbol,
            symboltoken: pos.symboltoken,
            side: 'SELL',
            quantity: qtyToClose,
            exchange: 'NFO',
            producttype: pos.productType,
            ordertype: 'MARKET',
            price: exitOptionPrice,
          },
          actorCtx
        );
        if (orderRes.success) {
          exitOrderId = orderRes.orderId;
          await releaseExitLockAndFinalizeTrade(pos.id, {
            status: 'CLOSED',
            exitOrderId,
            exitPrice: exitOptionPrice,
            exitReason: reason,
          });
        } else {
          await releaseExitLockAndFinalizeTrade(pos.id, {
            status: 'OPEN',
            lastSlError: orderRes.message || 'Nifty50 Sector exit order failed.',
          });
        }
      }
    }

    const charges =
      qtyToClose > 0
        ? calculateFOCharges({
            entryPrice: pos.optionEntryPrice,
            exitPrice: exitOptionPrice,
            quantity: qtyToClose,
            side: 'BUY',
            isClosed: true,
            exchange: 'NFO',
          })
        : { total: 0 };

    const legNetPnl = Number(
      ((exitOptionPrice - pos.optionEntryPrice) * qtyToClose - charges.total).toFixed(2)
    );

    pos.optionCurrentPrice = exitOptionPrice;
    pos.realizedPnlInr = Number((pos.realizedPnlInr + legNetPnl).toFixed(2));
    pos.unrealizedPnlInr = 0;
    pos.netPnlInr = pos.realizedPnlInr;
    pos.remainingLots = 0;
    pos.remainingQuantity = 0;
    pos.status = finalStatus;
    pos.brokerExitOrderId = exitOrderId;
    pos.exitTimeIst = getIstClockMeta().timeStr;
    pos.exitReason = reason;

    this.savePosition(pos);
    this.logEvent(
      finalStatus === 'CLOSED_EOD' ? 'EOD_SQUAREOFF' : 'ORDER',
      pos.symbol,
      `${finalStatus}: ${reason} | Final Net P&L: ₹${pos.netPnlInr.toFixed(2)}.`
    );
    return pos;
  }

  public async closePositionById(
    positionId: string,
    reason = 'Manual Exit',
    actorCtx?: AngelBrokerSessionContext
  ): Promise<Nifty50SectorOptionsPosition> {
    this.ensureSchema();
    const positions = this.loadTodayPositions();
    const pos = positions.find((p) => p.id === positionId);
    if (!pos) throw new Error('Position not found.');
    if (pos.status !== 'OPEN' && pos.status !== 'PARTIAL_BOOKED_BE') {
      throw new Error('Position is already closed.');
    }
    return this.closePositionInternal(pos, pos.optionCurrentPrice, 'CLOSED_MANUAL', reason, actorCtx);
  }

  /**
   * Rule 6B: Square off ALL open positions and cancel ALL pending trigger orders.
   */
  public async executeEodSquareOffAndCancelPending(
    reason = 'End-of-Day Auto Square-Off',
    actorCtx?: AngelBrokerSessionContext
  ): Promise<{ closedCount: number; cancelledTriggersCount: number }> {
    this.ensureSchema();
    const positions = this.loadTodayPositions().filter(
      (p) => p.status === 'OPEN' || p.status === 'PARTIAL_BOOKED_BE'
    );
    let closedCount = 0;
    for (const pos of positions) {
      await this.closePositionInternal(pos, pos.optionCurrentPrice, 'CLOSED_EOD', reason, actorCtx);
      closedCount++;
    }

    const triggers = this.loadTodayTriggers().filter((t) => t.status === 'PENDING');
    let cancelledTriggersCount = 0;
    for (const trig of triggers) {
      trig.status = 'CANCELLED_EOD';
      trig.updatedAt = new Date().toISOString();
      trig.note = reason;
      this.saveTrigger(trig);
      cancelledTriggersCount++;
    }

    if (closedCount > 0 || cancelledTriggersCount > 0) {
      this.logEvent(
        'EOD_SQUAREOFF',
        'ALL',
        `${reason}: Squared off ${closedCount} open position(s) and cancelled ${cancelledTriggersCount} pending trigger order(s).`
      );
    }
    return { closedCount, cancelledTriggersCount };
  }

  private async runBackgroundMaintenance(): Promise<void> {
    const config = this.getConfig();
    if (!config.enabled) return;
    const ist = getIstClockMeta();
    const eodCheck = shouldTriggerEodSquareOff(config.productType, ist.minutesOfDay, config);
    if (ist.isWeekday && eodCheck.shouldSquareOff && this.lastEodSquareOffDate !== ist.dateStr) {
      await this.executeEodSquareOffAndCancelPending(
        `Auto EOD Square-Off (${eodCheck.cutoffTimeIst} IST for ${config.productType})`
      );
      this.lastEodSquareOffDate = ist.dateStr;
      return;
    }

    const hasOpen = this.loadTodayPositions().some(
      (p) => p.status === 'OPEN' || p.status === 'PARTIAL_BOOKED_BE'
    );
    if (hasOpen) {
      await this.getDashboardData({ forceRefresh: false });
    }
  }
}

export const nifty50SectorOptionsEngine = new Nifty50SectorOptionsEngine();
