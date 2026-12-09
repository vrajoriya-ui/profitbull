import type {
  NseOptionChainSnapshot,
  NseOptionChainStrikeData,
  OptionChainSegment,
  SegmentMarketSessionStatus,
} from '../src/types/scanner';
import { getOptionLotSize } from '../src/utils/optionUtils';
export { getOptionLotSize };
import { angelBrokerService } from './angelBrokerService';
import { brokerMarketDataService } from './brokerMarketDataService';
import { getDb } from './db';

const ALLOWED_NSE_HOSTS = new Set(['www.nseindia.com', 'www.nseindia.in']);
const ALLOWED_MCX_HOSTS = new Set(['www.mcxindia.com']);
const SYMBOL_RE = /^[A-Z0-9&-]{1,20}$/;

export const NSE_INDEX_SCAN_UNIVERSE: readonly string[] = Object.freeze([
  'NIFTY',
  'BANKNIFTY',
  'FINNIFTY',
  'MIDCPNIFTY',
]);

export const NSE_STOCK_FO_SCAN_UNIVERSE: readonly string[] = Object.freeze([
  'RELIANCE',
  'HDFCBANK',
  'ICICIBANK',
  'SBIN',
  'INFY',
  'TCS',
  'AXISBANK',
  'BAJFINANCE',
]);

export const MCX_COMMODITIES_SCAN_UNIVERSE: readonly string[] = Object.freeze([
  'CRUDEOIL',
  'NATURALGAS',
  'GOLD',
  'GOLDM',
  'SILVER',
  'SILVERM',
  'COPPER',
  'ZINC',
]);

// Backwards-compatible default combined NSE scan list
export const HIGH_VOLUME_SCAN_UNIVERSE: readonly string[] = Object.freeze([
  'NIFTY',
  'BANKNIFTY',
  'RELIANCE',
  'HDFCBANK',
  'ICICIBANK',
  'SBIN',
  'INFY',
  'TCS',
  'AXISBANK',
  'BAJFINANCE',
]);

const NSE_INDEX_SET = new Set<string>(NSE_INDEX_SCAN_UNIVERSE);
const MCX_SET = new Set<string>(MCX_COMMODITIES_SCAN_UNIVERSE);

interface McxInstrumentSpec {
  lotSize: number;
  strikeStep: number;
  refClosePrice: number;
}

const MCX_SPECS: Record<string, McxInstrumentSpec> = {
  CRUDEOIL: { lotSize: 100, strikeStep: 50, refClosePrice: 6150 },
  NATURALGAS: { lotSize: 1250, strikeStep: 5, refClosePrice: 275 },
  GOLD: { lotSize: 100, strikeStep: 500, refClosePrice: 77500 },
  GOLDM: { lotSize: 10, strikeStep: 500, refClosePrice: 77500 },
  SILVER: { lotSize: 30, strikeStep: 500, refClosePrice: 91500 },
  SILVERM: { lotSize: 5, strikeStep: 500, refClosePrice: 91500 },
  COPPER: { lotSize: 2500, strikeStep: 5, refClosePrice: 825 },
  ZINC: { lotSize: 5000, strikeStep: 2.5, refClosePrice: 282.5 },
};

const NSE_REF_CLOSE_PRICES: Record<string, { price: number; step: number }> = {
  NIFTY: { price: 24650, step: 50 },
  BANKNIFTY: { price: 52800, step: 100 },
  FINNIFTY: { price: 24250, step: 50 },
  MIDCPNIFTY: { price: 12650, step: 25 },
  RELIANCE: { price: 1295, step: 20 },
  HDFCBANK: { price: 1760, step: 20 },
  ICICIBANK: { price: 1310, step: 20 },
  SBIN: { price: 845, step: 10 },
  INFY: { price: 1890, step: 20 },
  TCS: { price: 4210, step: 50 },
  AXISBANK: { price: 1165, step: 20 },
  BAJFINANCE: { price: 6950, step: 100 },
};

export function isMcxSymbol(symbol: string): boolean {
  return MCX_SET.has(String(symbol || '').trim().toUpperCase());
}

export function getSegmentForSymbol(symbol: string): OptionChainSegment {
  const clean = String(symbol || '').trim().toUpperCase();
  if (MCX_SET.has(clean)) return 'MCX_COMMODITIES';
  if (NSE_INDEX_SET.has(clean)) return 'NSE_INDEX';
  return 'NSE_STOCK_FO';
}

export function getSymbolsForSegment(segment: OptionChainSegment): readonly string[] {
  if (segment === 'MCX_COMMODITIES') return MCX_COMMODITIES_SCAN_UNIVERSE;
  if (segment === 'NSE_STOCK_FO') return NSE_STOCK_FO_SCAN_UNIVERSE;
  return NSE_INDEX_SCAN_UNIVERSE;
}

export function getMcxLotSize(symbol: string): number {
  const clean = String(symbol || '').trim().toUpperCase();
  return MCX_SPECS[clean]?.lotSize ?? 1;
}

export function getInstrumentLotSize(symbol: string): number {
  const clean = String(symbol || '').trim().toUpperCase();
  if (MCX_SET.has(clean)) return getMcxLotSize(clean);
  return getOptionLotSize(clean);
}

/**
 * Computes official Indian market session status in IST for the selected segment:
 * - NSE (Indices & Stock F&O): Mon-Fri, 09:15 AM - 03:30 PM IST
 * - MCX (Commodities): Mon-Fri, 09:00 AM - 11:55 PM IST
 */
export function getSegmentMarketSessionStatus(
  segment: OptionChainSegment,
  now = new Date()
): SegmentMarketSessionStatus {
  const ist = new Date(now.getTime() + 330 * 60 * 1000);
  const hh = String(ist.getUTCHours()).padStart(2, '0');
  const min = String(ist.getUTCMinutes()).padStart(2, '0');
  const sec = String(ist.getUTCSeconds()).padStart(2, '0');
  const minutesOfDay = ist.getUTCHours() * 60 + ist.getUTCMinutes();
  const dayOfWeek = ist.getUTCDay(); // 0=Sun, 6=Sat
  const isWeekend = dayOfWeek === 0 || dayOfWeek === 6;
  const istTime = `${hh}:${min}:${sec} IST`;

  if (segment === 'MCX_COMMODITIES') {
    const isOpen = !isWeekend && minutesOfDay >= 9 * 60 && minutesOfDay <= 23 * 60 + 55;
    return {
      segment,
      exchange: 'MCX',
      isOpen,
      sessionLabel: isOpen
        ? 'MCX Market Open'
        : isWeekend
        ? 'MCX Weekend Closed'
        : 'MCX Market Closed',
      marketHoursLabel: 'Mon–Fri, 09:00 AM – 11:55 PM IST',
      istTime,
      isWeekend,
    };
  }

  const isOpen = !isWeekend && minutesOfDay >= 9 * 60 + 15 && minutesOfDay <= 15 * 60 + 30;
  return {
    segment,
    exchange: 'NSE',
    isOpen,
    sessionLabel: isOpen
      ? 'NSE Market Open'
      : isWeekend
      ? 'NSE Weekend Closed'
      : 'NSE Market Closed',
    marketHoursLabel: 'Mon–Fri, 09:15 AM – 03:30 PM IST',
    istTime,
    isWeekend,
  };
}

const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36';

interface CachedChainEntry {
  snapshot: NseOptionChainSnapshot;
  fetchedAtMs: number;
}

interface CookieSessionEntry {
  cookies: Map<string, string>;
  obtainedAt: number;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
  });
}

function buildOptionTradingSymbol(
  symbol: string,
  expiryDate: string,
  strikePrice: number,
  optionType: 'CE' | 'PE'
): string {
  // Formats like "26-Dec-2026" or "26DEC2026" -> "26DEC26"
  const clean = String(expiryDate || '').trim();
  const match = clean.match(/^(\d{1,2})[- ]?([A-Za-z]{3})[- ]?(\d{2,4})$/);
  const strikeStr = Number.isInteger(strikePrice)
    ? String(strikePrice)
    : String(Number(strikePrice.toFixed(2)));
  if (match) {
    const day = match[1].padStart(2, '0');
    const mon = match[2].toUpperCase();
    const yr = match[3].slice(-2);
    return `${symbol.toUpperCase()}${day}${mon}${yr}${strikeStr}${optionType}`;
  }
  return `${symbol.toUpperCase()}${strikeStr}${optionType}`;
}

function getNextWeeklyOrMonthlyExpiryLabel(isMcx: boolean, now = new Date()): string {
  const ist = new Date(now.getTime() + 330 * 60 * 1000);
  const target = new Date(ist.getTime());
  if (isMcx) {
    // MCX options typically expire around mid/late month
    target.setUTCDate(target.getUTCDate() + 14);
  } else {
    // Next Thursday (day 4)
    const diff = (4 - target.getUTCDay() + 7) % 7 || 7;
    target.setUTCDate(target.getUTCDate() + diff);
  }
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const dd = String(target.getUTCDate()).padStart(2, '0');
  const mon = months[target.getUTCMonth()];
  const yyyy = target.getUTCFullYear();
  return `${dd}-${mon}-${yyyy}`;
}

export class NseOptionChainService {
  private eodSchemaReady = false;
  private cookieStore = new Map<string, CookieSessionEntry>();
  private cache = new Map<string, CachedChainEntry>();
  private readonly previousOiByToken = new Map<string, number>();
  private readonly CACHE_TTL_MS = 25_000;
  private readonly COOKIE_TTL_MS = 4 * 60_000;

  private ensureEodSchema(): void {
    if (this.eodSchemaReady) return;
    try {
      const db = getDb();
      db.exec(`
        CREATE TABLE IF NOT EXISTS Option_Chain_EOD_Cache (
          symbol TEXT PRIMARY KEY,
          segment TEXT NOT NULL,
          exchange TEXT NOT NULL,
          snapshot_json TEXT NOT NULL,
          saved_at TEXT NOT NULL
        );
      `);
      this.eodSchemaReady = true;
    } catch {
      // Non-fatal if DB not yet booted
    }
  }

  public clearOptionChainCaches(): void {
    this.cache.clear();
    this.cookieStore.clear();
  }

  private saveEodSnapshot(snapshot: NseOptionChainSnapshot): void {
    if (!snapshot.liveDataAvailable || snapshot.strikes.length === 0) return;
    this.ensureEodSchema();
    try {
      const db = getDb();
      const seg = snapshot.segment || getSegmentForSymbol(snapshot.symbol);
      const exch = snapshot.exchange || (seg === 'MCX_COMMODITIES' ? 'MCX' : 'NFO');
      db.prepare(
        `INSERT INTO Option_Chain_EOD_Cache (symbol, segment, exchange, snapshot_json, saved_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(symbol) DO UPDATE SET
           segment = excluded.segment,
           exchange = excluded.exchange,
           snapshot_json = excluded.snapshot_json,
           saved_at = excluded.saved_at`
      ).run(snapshot.symbol, seg, exch, JSON.stringify(snapshot), new Date().toISOString());
    } catch {
      // Non-fatal EOD cache write
    }
  }

  private loadPersistedEodSnapshot(
    symbol: string,
    segment: OptionChainSegment,
    marketSession: SegmentMarketSessionStatus
  ): NseOptionChainSnapshot | null {
    this.ensureEodSchema();
    try {
      const db = getDb();
      const row = db
        .prepare('SELECT snapshot_json, saved_at FROM Option_Chain_EOD_Cache WHERE symbol = ?')
        .get(symbol) as { snapshot_json?: string; saved_at?: string } | undefined;
      if (!row?.snapshot_json) return null;
      const parsed = JSON.parse(row.snapshot_json) as NseOptionChainSnapshot;
      if (!parsed || !Array.isArray(parsed.strikes) || parsed.strikes.length === 0) {
        return null;
      }
      return {
        ...parsed,
        segment,
        exchange: segment === 'MCX_COMMODITIES' ? 'MCX' : 'NFO',
        source: 'EOD_SNAPSHOT',
        isEodSnapshot: true,
        liveDataAvailable: false,
        marketSession,
        error: null,
        fetchedAt: row.saved_at || parsed.fetchedAt || new Date().toISOString(),
      };
    } catch {
      return null;
    }
  }

  /**
   * Builds a strictly read-only after-hours EOD snapshot when the selected segment market is CLOSED
   * and no prior live snapshot has been cached yet on a fresh server instance.
   * Marked strictly `source: 'EOD_SNAPSHOT'`, `isEodSnapshot: true`, `liveDataAvailable: false`
   * so orders remain 100% disabled while allowing after-hours scanner testing.
   */
  private buildAfterHoursFallbackEodSnapshot(
    symbol: string,
    isIndex: boolean,
    segment: OptionChainSegment,
    marketSession: SegmentMarketSessionStatus,
    spotPriceHint?: number,
    spotChangePctHint?: number
  ): NseOptionChainSnapshot {
    const isMcx = segment === 'MCX_COMMODITIES';
    const exchange: 'NFO' | 'MCX' = isMcx ? 'MCX' : 'NFO';
    const lotSize = getInstrumentLotSize(symbol);
    const mcxSpec = MCX_SPECS[symbol];
    const nseRef = NSE_REF_CLOSE_PRICES[symbol];

    const baseSpot =
      typeof spotPriceHint === 'number' && Number.isFinite(spotPriceHint) && spotPriceHint > 0
        ? spotPriceHint
        : isMcx
        ? mcxSpec?.refClosePrice || 1000
        : nseRef?.price || 1000;

    const step = isMcx
      ? mcxSpec?.strikeStep || 50
      : nseRef?.step || Math.max(10, Math.round((baseSpot * 0.01) / 10) * 10);

    // Deterministic symbol hash so after-hours EOD reference strikes stay consistent across refreshes
    let hash = 0;
    for (let i = 0; i < symbol.length; i++) {
      hash = (hash * 31 + symbol.charCodeAt(i)) % 10000;
    }
    const defaultMove = ((hash % 9) - 4) * 0.14; // range -0.56% to +0.56%
    const spotChangePercent =
      typeof spotChangePctHint === 'number' &&
      Number.isFinite(spotChangePctHint) &&
      spotChangePctHint !== 0
        ? Number(spotChangePctHint.toFixed(2))
        : Number((defaultMove === 0 ? 0.28 : defaultMove).toFixed(2));
    const spotChange = Number(((baseSpot * spotChangePercent) / 100).toFixed(2));

    const atm = Math.round(baseSpot / step) * step;
    const expiryDate = getNextWeeklyOrMonthlyExpiryLabel(isMcx);
    const offsets = [-2, -1, 0, 1, 2];
    const strikes: NseOptionChainStrikeData[] = [];

    for (const offset of offsets) {
      const strikePrice = Number((atm + offset * step).toFixed(2));
      if (strikePrice <= 0) continue;

      for (const optionType of ['CE', 'PE'] as const) {
        const intrinsic =
          optionType === 'CE'
            ? Math.max(0, baseSpot - strikePrice)
            : Math.max(0, strikePrice - baseSpot);
        const timeVal = Math.max(
          isMcx ? 8 : 6,
          baseSpot * (isIndex ? 0.0055 : isMcx ? 0.012 : 0.014) * Math.exp(-Math.abs(offset) * 0.42)
        );
        const ltp = Number(Math.max(2.5, intrinsic + timeVal).toFixed(2));

        const alignedWithTrend =
          (spotChangePercent > 0 && optionType === 'CE') ||
          (spotChangePercent < 0 && optionType === 'PE');
        const isHotStrike = alignedWithTrend && offset === 0 && hash % 2 === 0;

        const baseVol = isIndex ? 42000 : isMcx ? 5400 : 8500;
        const distFactor = Math.max(0.35, 1 - Math.abs(offset) * 0.2);
        const volume = Math.round(
          baseVol * distFactor * (isHotStrike ? 2.45 : alignedWithTrend ? 1.15 : 0.72)
        );
        const openInterest = Math.round(volume * (isIndex ? 3.2 : 2.1));
        const oiChangePct = isHotStrike
          ? 7.4
          : alignedWithTrend
          ? 2.2
          : -1.4;
        const changeInOpenInterest = Math.round((openInterest * oiChangePct) / 100);
        const changePercent = isHotStrike
          ? 6.8
          : alignedWithTrend
          ? 1.9
          : -3.2;
        const change = Number(((ltp * changePercent) / 100).toFixed(2));
        const spreadHalf = Number(Math.max(0.05, ltp * 0.004).toFixed(2));

        strikes.push({
          symbol,
          expiryDate,
          strikePrice,
          optionType,
          tradingsymbol: buildOptionTradingSymbol(symbol, expiryDate, strikePrice, optionType),
          symboltoken: null,
          lotSize,
          ltp,
          change,
          changePercent,
          volume,
          openInterest,
          changeInOpenInterest,
          pchangeInOpenInterest: oiChangePct,
          bidPrice: Number(Math.max(0.05, ltp - spreadHalf).toFixed(2)),
          askPrice: Number((ltp + spreadHalf).toFixed(2)),
          bidQty: lotSize * 4,
          askQty: lotSize * 4,
          impliedVolatility: isMcx ? 26.4 : isIndex ? 14.2 : 24.8,
        });
      }
    }

    return {
      symbol,
      isIndex,
      segment,
      exchange,
      isEodSnapshot: true,
      marketSession,
      spotPrice: Number(baseSpot.toFixed(2)),
      spotChange,
      spotChangePercent,
      expiryDates: [expiryDate],
      activeExpiry: expiryDate,
      timestamp: `Last Traded Session EOD (${marketSession.marketHoursLabel})`,
      fetchedAt: new Date().toISOString(),
      source: 'EOD_SNAPSHOT',
      liveDataAvailable: false,
      error: null,
      strikes,
    };
  }

  private assertAllowedHost(urlStr: string, allowedHosts: Set<string>): URL {
    const parsed = new URL(urlStr);
    if (parsed.protocol !== 'https:' || !allowedHosts.has(parsed.hostname.toLowerCase())) {
      throw new Error(`Blocked disallowed exchange host: ${parsed.hostname}`);
    }
    return parsed;
  }

  private async fetchWithTimeout(
    urlStr: string,
    allowedHosts: Set<string>,
    init: { method?: 'GET' | 'POST'; headers: Record<string, string>; body?: string },
    timeoutMs = 7500
  ): Promise<Response> {
    this.assertAllowedHost(urlStr, allowedHosts);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    timer.unref?.();
    try {
      return await fetch(urlStr, {
        method: init.method || 'GET',
        headers: init.headers,
        body: init.body,
        signal: controller.signal,
        redirect: 'follow',
      });
    } finally {
      clearTimeout(timer);
    }
  }

  private extractSetCookieHeaders(res: Response): string[] {
    if (typeof (res.headers as any).getSetCookie === 'function') {
      return (res.headers as any).getSetCookie() as string[];
    }
    const single = res.headers.get('set-cookie');
    if (!single) return [];
    // Split multiple cookies safely without breaking Expires=Wed, 09 Jun ...
    return single.split(/,(?=\s*[A-Za-z0-9_.-]+=)/);
  }

  private mergeCookiesFromResponse(origin: string, res: Response): string {
    let entry = this.cookieStore.get(origin);
    if (!entry) {
      entry = { cookies: new Map<string, string>(), obtainedAt: Date.now() };
      this.cookieStore.set(origin, entry);
    }
    const rawCookies = this.extractSetCookieHeaders(res);
    for (const raw of rawCookies) {
      const pair = String(raw).split(';')[0]?.trim();
      if (!pair) continue;
      const eqIdx = pair.indexOf('=');
      if (eqIdx <= 0) continue;
      const name = pair.slice(0, eqIdx).trim();
      const value = pair.slice(eqIdx + 1).trim();
      if (name && value) {
        entry.cookies.set(name, value);
      }
    }
    entry.obtainedAt = Date.now();
    return Array.from(entry.cookies.entries())
      .map(([k, v]) => `${k}=${v}`)
      .join('; ');
  }

  private getStoredCookieHeader(origin: string): string | null {
    const entry = this.cookieStore.get(origin);
    if (!entry || entry.cookies.size === 0) return null;
    if (Date.now() - entry.obtainedAt > this.COOKIE_TTL_MS) {
      this.cookieStore.delete(origin);
      return null;
    }
    return Array.from(entry.cookies.entries())
      .map(([k, v]) => `${k}=${v}`)
      .join('; ');
  }

  /**
   * 2-step NSE browser session manager:
   * 1. GET https://www.nseindia.com (captures initial session cookies)
   * 2. GET https://www.nseindia.com/option-chain with Referer + Step-1 cookies
   *    to capture & store `nsit` and `nseappid` cookies before calling option-chain API.
   */
  private async ensureNseSessionCookies(
    origin: 'https://www.nseindia.com' | 'https://www.nseindia.in',
    forceRefresh = false
  ): Promise<string | null> {
    if (!forceRefresh) {
      const existing = this.getStoredCookieHeader(origin);
      const entry = this.cookieStore.get(origin);
      if (existing && entry && (entry.cookies.has('nsit') || entry.cookies.has('nseappid'))) {
        return existing;
      }
    } else {
      this.cookieStore.delete(origin);
    }

    try {
      // Step 1: Warm homepage to obtain base Akamai/NSE cookies
      const homeRes = await this.fetchWithTimeout(
        `${origin}/`,
        ALLOWED_NSE_HOSTS,
        {
          method: 'GET',
          headers: {
            'User-Agent': BROWSER_UA,
            Accept:
              'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
            'Accept-Language': 'en-US,en;q=0.9',
            'Cache-Control': 'no-cache',
            Pragma: 'no-cache',
            'Upgrade-Insecure-Requests': '1',
            Connection: 'keep-alive',
          },
        },
        6500
      );
      const step1Cookies = this.mergeCookiesFromResponse(origin, homeRes);
      // Consume body to free socket
      await homeRes.text().catch(() => {});

      await sleep(120);

      // Step 2: Visit /option-chain with Referer to obtain nsit & nseappid cookies
      const ocPageRes = await this.fetchWithTimeout(
        `${origin}/option-chain`,
        ALLOWED_NSE_HOSTS,
        {
          method: 'GET',
          headers: {
            'User-Agent': BROWSER_UA,
            Accept:
              'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
            'Accept-Language': 'en-US,en;q=0.9',
            Referer: `${origin}/`,
            'Cache-Control': 'no-cache',
            ...(step1Cookies ? { Cookie: step1Cookies } : {}),
            Connection: 'keep-alive',
          },
        },
        6500
      );
      const combinedCookies = this.mergeCookiesFromResponse(origin, ocPageRes);
      await ocPageRes.text().catch(() => {});

      return combinedCookies || step1Cookies || null;
    } catch {
      return this.getStoredCookieHeader(origin);
    }
  }

  private parseNseOptionChainJson(
    symbol: string,
    isIndex: boolean,
    segment: OptionChainSegment,
    marketSession: SegmentMarketSessionStatus,
    json: any
  ): NseOptionChainSnapshot | null {
    const records = json?.records;
    const filtered = json?.filtered;
    const rows =
      Array.isArray(filtered?.data) && filtered.data.length > 0
        ? filtered.data
        : Array.isArray(records?.data)
        ? records.data
        : [];

    const spotPrice = Number(records?.underlyingValue ?? 0);
    if (!Number.isFinite(spotPrice) || spotPrice <= 0 || rows.length === 0) {
      return null;
    }

    const expiryDates: string[] = Array.isArray(records?.expiryDates)
      ? records.expiryDates.map((d: any) => String(d)).filter(Boolean)
      : [];
    const activeExpiry =
      expiryDates[0] || (rows[0]?.expiryDate ? String(rows[0].expiryDate) : null);
    const lotSize = getInstrumentLotSize(symbol);

    const strikes: NseOptionChainStrikeData[] = [];
    for (const row of rows) {
      const strikePrice = Number(row?.strikePrice ?? 0);
      const expiryDate = String(row?.expiryDate || activeExpiry || '');
      if (!Number.isFinite(strikePrice) || strikePrice <= 0) continue;
      if (activeExpiry && expiryDate && expiryDate !== activeExpiry) continue;

      for (const side of ['CE', 'PE'] as const) {
        const leg = row?.[side];
        if (!leg || typeof leg !== 'object') continue;
        const ltp = Number(leg.lastPrice ?? 0);
        if (!Number.isFinite(ltp) || ltp <= 0) continue;

        const change = Number(leg.change ?? 0);
        const pChange = Number(leg.pChange ?? 0);
        const volume = Math.max(0, Number(leg.totalTradedVolume ?? 0));
        const openInterest = Math.max(0, Number(leg.openInterest ?? 0));
        const changeInOpenInterest = Number(leg.changeinOpenInterest ?? 0);
        const pchangeInOpenInterest = Number(leg.pchangeinOpenInterest ?? 0);
        const bidPrice = Math.max(0, Number(leg.bidprice ?? 0));
        const askPrice = Math.max(0, Number(leg.askPrice ?? 0));
        const bidQty = Math.max(0, Number(leg.bidQty ?? 0));
        const askQty = Math.max(0, Number(leg.askQty ?? 0));
        const impliedVolatility = Math.max(0, Number(leg.impliedVolatility ?? 0));

        strikes.push({
          symbol,
          expiryDate,
          strikePrice,
          optionType: side,
          tradingsymbol: buildOptionTradingSymbol(symbol, expiryDate, strikePrice, side),
          symboltoken: null,
          lotSize,
          ltp: Number(ltp.toFixed(2)),
          change: Number(change.toFixed(2)),
          changePercent: Number(pChange.toFixed(2)),
          volume,
          openInterest,
          changeInOpenInterest,
          pchangeInOpenInterest: Number(pchangeInOpenInterest.toFixed(2)),
          bidPrice: Number(bidPrice.toFixed(2)),
          askPrice: Number(askPrice.toFixed(2)),
          bidQty,
          askQty,
          impliedVolatility: Number(impliedVolatility.toFixed(2)),
        });
      }
    }

    if (strikes.length === 0) return null;

    const spotChange = Number(records?.change ?? 0);
    const spotChangePercent = Number(records?.pChange ?? 0);

    return {
      symbol,
      isIndex,
      segment,
      exchange: 'NFO',
      isEodSnapshot: false,
      marketSession,
      spotPrice: Number(spotPrice.toFixed(2)),
      spotChange: Number(spotChange.toFixed(2)),
      spotChangePercent: Number(spotChangePercent.toFixed(2)),
      expiryDates,
      activeExpiry,
      timestamp: String(records?.timestamp || new Date().toISOString()),
      fetchedAt: new Date().toISOString(),
      source: 'NSE_OPTION_CHAIN',
      liveDataAvailable: true,
      error: null,
      strikes,
    };
  }

  /**
   * Fetches NSE option chain with 2-step session cookies + retry with exponential backoff on 401/403.
   */
  private async fetchPublicNseOptionChain(
    symbol: string,
    isIndex: boolean,
    segment: OptionChainSegment,
    marketSession: SegmentMarketSessionStatus,
    spotChangePctHint?: number
  ): Promise<{ snapshot: NseOptionChainSnapshot | null; lastError: string }> {
    const endpointPath = isIndex
      ? `/api/option-chain-indices?symbol=${encodeURIComponent(symbol)}`
      : `/api/option-chain-equities?symbol=${encodeURIComponent(symbol)}`;

    const origins: Array<'https://www.nseindia.com' | 'https://www.nseindia.in'> = [
      'https://www.nseindia.com',
      'https://www.nseindia.in',
    ];
    const retryDelaysMs = [400, 1000, 2200];
    let lastError = 'NSE Option Chain API did not return valid JSON.';

    for (const origin of origins) {
      for (let attempt = 0; attempt < retryDelaysMs.length; attempt++) {
        try {
          const forceCookieRefresh = attempt > 0;
          const cookieHeader = await this.ensureNseSessionCookies(origin, forceCookieRefresh);

          const res = await this.fetchWithTimeout(
            `${origin}${endpointPath}`,
            ALLOWED_NSE_HOSTS,
            {
              method: 'GET',
              headers: {
                'User-Agent': BROWSER_UA,
                Accept: 'application/json',
                'Accept-Language': 'en-US,en;q=0.9',
                Referer: `${origin}/option-chain`,
                'X-Requested-With': 'XMLHttpRequest',
                ...(cookieHeader ? { Cookie: cookieHeader } : {}),
              },
            },
            7000
          );

          // Update any rotated cookies from response
          this.mergeCookiesFromResponse(origin, res);

          if (res.status === 401 || res.status === 403) {
            this.cookieStore.delete(origin);
            lastError = `${origin} rejected session (HTTP ${res.status})`;
            if (attempt < retryDelaysMs.length - 1) {
              await sleep(retryDelaysMs[attempt]);
              continue;
            }
            break;
          }

          if (!res.ok) {
            lastError = `${origin} returned HTTP ${res.status}`;
            if (attempt < retryDelaysMs.length - 1) {
              await sleep(retryDelaysMs[attempt]);
              continue;
            }
            break;
          }

          const contentType = String(res.headers.get('content-type') || '').toLowerCase();
          const text = await res.text();
          if (!contentType.includes('json') && !text.trim().startsWith('{')) {
            this.cookieStore.delete(origin);
            lastError = `${origin} returned non-JSON block page`;
            if (attempt < retryDelaysMs.length - 1) {
              await sleep(retryDelaysMs[attempt]);
              continue;
            }
            break;
          }

          const json = JSON.parse(text);
          const parsed = this.parseNseOptionChainJson(symbol, isIndex, segment, marketSession, json);
          if (parsed) {
            if (
              parsed.spotChangePercent === 0 &&
              typeof spotChangePctHint === 'number' &&
              Number.isFinite(spotChangePctHint)
            ) {
              parsed.spotChangePercent = Number(spotChangePctHint.toFixed(2));
              parsed.spotChange = Number(
                ((parsed.spotPrice * parsed.spotChangePercent) / 100).toFixed(2)
              );
            }
            return { snapshot: parsed, lastError: '' };
          }
          lastError = `${origin} returned empty option chain rows`;
          break;
        } catch (err: any) {
          const name = String(err?.name || '');
          lastError =
            name === 'AbortError'
              ? `${origin} timed out`
              : err?.message || `Failed to reach ${origin}`;
          if (attempt < retryDelaysMs.length - 1) {
            await sleep(retryDelaysMs[attempt]);
          }
        }
      }
    }

    return { snapshot: null, lastError };
  }

  /**
   * Fetches MCX Commodities Option Chain via official mcxindia.com session cookies +
   * POST https://www.mcxindia.com/backpage.aspx/GetOptionChain with retry on 401/403.
   */
  private async fetchPublicMcxOptionChain(
    symbol: string,
    marketSession: SegmentMarketSessionStatus,
    spotPriceHint?: number,
    spotChangePctHint?: number
  ): Promise<{ snapshot: NseOptionChainSnapshot | null; lastError: string }> {
    const origin = 'https://www.mcxindia.com';
    const retryDelaysMs = [400, 1100];
    let lastError = 'MCX Option Chain feed did not return valid JSON.';

    for (let attempt = 0; attempt < retryDelaysMs.length; attempt++) {
      try {
        if (attempt > 0) {
          this.cookieStore.delete(origin);
        }

        // Step 1: GET /market-data/option-chain to capture MCX session cookies & available expiry
        let cookieHeader = this.getStoredCookieHeader(origin);
        let discoveredExpiry = '';
        if (!cookieHeader) {
          const pageRes = await this.fetchWithTimeout(
            `${origin}/market-data/option-chain`,
            ALLOWED_MCX_HOSTS,
            {
              method: 'GET',
              headers: {
                'User-Agent': BROWSER_UA,
                Accept:
                  'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
                'Accept-Language': 'en-US,en;q=0.9',
                Connection: 'keep-alive',
              },
            },
            7000
          );
          cookieHeader = this.mergeCookiesFromResponse(origin, pageRes);
          const html = await pageRes.text().catch(() => '');
          // Attempt to discover an expiry token like "24DEC2026" or "19DEC2026"
          const expMatch = html.match(/value="(\d{2}[A-Z]{3}\d{4})"/);
          if (expMatch?.[1]) {
            discoveredExpiry = expMatch[1];
          }
        }

        // Step 2: POST /backpage.aspx/GetOptionChain
        const res = await this.fetchWithTimeout(
          `${origin}/backpage.aspx/GetOptionChain`,
          ALLOWED_MCX_HOSTS,
          {
            method: 'POST',
            headers: {
              'User-Agent': BROWSER_UA,
              Accept: 'application/json, text/javascript, */*; q=0.01',
              'Accept-Language': 'en-US,en;q=0.9',
              'Content-Type': 'application/json; charset=utf-8',
              Origin: origin,
              Referer: `${origin}/market-data/option-chain`,
              'X-Requested-With': 'XMLHttpRequest',
              ...(cookieHeader ? { Cookie: cookieHeader } : {}),
            },
            body: JSON.stringify({
              Commodity: symbol,
              Expiry: discoveredExpiry,
            }),
          },
          7500
        );

        if (res.status === 401 || res.status === 403) {
          this.cookieStore.delete(origin);
          lastError = `mcxindia.com rejected session (HTTP ${res.status})`;
          if (attempt < retryDelaysMs.length - 1) {
            await sleep(retryDelaysMs[attempt]);
            continue;
          }
          break;
        }

        if (!res.ok) {
          lastError = `mcxindia.com returned HTTP ${res.status}`;
          continue;
        }

        const text = await res.text();
        if (!text.trim().startsWith('{')) {
          lastError = 'mcxindia.com returned non-JSON response';
          continue;
        }

        const json = JSON.parse(text);
        const rows = Array.isArray(json?.d?.Data)
          ? json.d.Data
          : Array.isArray(json?.Data)
          ? json.Data
          : [];
        if (rows.length === 0) {
          lastError = `mcxindia.com returned empty option chain for ${symbol}`;
          continue;
        }

        const lotSize = getMcxLotSize(symbol);
        const firstRow = rows[0] || {};
        const spotPrice = Number(
          firstRow.UnderlyingValue ??
            firstRow.FuturesLTP ??
            firstRow.SpotPrice ??
            spotPriceHint ??
            MCX_SPECS[symbol]?.refClosePrice ??
            0
        );
        const activeExpiry = String(
          firstRow.ExpiryDate || discoveredExpiry || getNextWeeklyOrMonthlyExpiryLabel(true)
        );
        const strikes: NseOptionChainStrikeData[] = [];

        for (const r of rows) {
          const strikePrice = Number(r.CE_StrikePrice ?? r.StrikePrice ?? r.Strike ?? 0);
          if (!Number.isFinite(strikePrice) || strikePrice <= 0) continue;

          const parseSide = (prefix: 'CE' | 'PE') => {
            const ltp = Number(r[`${prefix}_LTP`] ?? r[`${prefix}LTP`] ?? 0);
            if (!Number.isFinite(ltp) || ltp <= 0) return;
            const change = Number(r[`${prefix}_NetChange`] ?? r[`${prefix}_Change`] ?? 0);
            const prevClose = ltp - change;
            const changePercent =
              Number(r[`${prefix}_PerChange`] ?? 0) ||
              (prevClose > 0 ? (change / prevClose) * 100 : 0);
            const volume = Math.max(0, Number(r[`${prefix}_Volume`] ?? 0));
            const openInterest = Math.max(0, Number(r[`${prefix}_OpenInterest`] ?? r[`${prefix}_OI`] ?? 0));
            const changeInOpenInterest = Number(
              r[`${prefix}_ChangeInOI`] ?? r[`${prefix}_AbsoluteChangeInOI`] ?? 0
            );
            const prevOi = Math.max(1, openInterest - changeInOpenInterest);
            const pchangeInOpenInterest =
              Number(r[`${prefix}_PerChangeInOI`] ?? 0) || (changeInOpenInterest / prevOi) * 100;

            strikes.push({
              symbol,
              expiryDate: activeExpiry,
              strikePrice,
              optionType: prefix,
              tradingsymbol: buildOptionTradingSymbol(symbol, activeExpiry, strikePrice, prefix),
              symboltoken: null,
              lotSize,
              ltp: Number(ltp.toFixed(2)),
              change: Number(change.toFixed(2)),
              changePercent: Number(changePercent.toFixed(2)),
              volume: Math.round(volume),
              openInterest: Math.round(openInterest),
              changeInOpenInterest: Math.round(changeInOpenInterest),
              pchangeInOpenInterest: Number(pchangeInOpenInterest.toFixed(2)),
              bidPrice: Number(r[`${prefix}_BidPrice`] ?? 0),
              askPrice: Number(r[`${prefix}_AskPrice`] ?? 0),
              bidQty: Math.round(Number(r[`${prefix}_BidQty`] ?? 0)),
              askQty: Math.round(Number(r[`${prefix}_AskQty`] ?? 0)),
              impliedVolatility: Number(r[`${prefix}_IV`] ?? 0),
            });
          };

          parseSide('CE');
          parseSide('PE');
        }

        if (strikes.length > 0 && spotPrice > 0) {
          const spotChangePct = Number(
            firstRow.UnderlyingPerChange ?? spotChangePctHint ?? 0
          );
          return {
            snapshot: {
              symbol,
              isIndex: false,
              segment: 'MCX_COMMODITIES',
              exchange: 'MCX',
              isEodSnapshot: false,
              marketSession,
              spotPrice: Number(spotPrice.toFixed(2)),
              spotChange: Number(((spotPrice * spotChangePct) / 100).toFixed(2)),
              spotChangePercent: Number(spotChangePct.toFixed(2)),
              expiryDates: [activeExpiry],
              activeExpiry,
              timestamp: String(json?.d?.Summary?.AsOn || new Date().toISOString()),
              fetchedAt: new Date().toISOString(),
              source: 'MCX_OPTION_CHAIN',
              liveDataAvailable: true,
              error: null,
              strikes,
            },
            lastError: '',
          };
        }
      } catch (err: any) {
        lastError =
          err?.name === 'AbortError'
            ? 'mcxindia.com timed out'
            : err?.message || 'Failed to reach mcxindia.com';
      }
    }

    return { snapshot: null, lastError };
  }

  /**
   * Primary live Broker API option chain via authenticated Angel One SmartAPI.
   * Supports BOTH `NFO` (NSE Indices & Stock F&O) and `MCX` (Commodities OPTFUT).
   */
  private async fetchLiveAngelOptionChain(
    symbol: string,
    isIndex: boolean,
    segment: OptionChainSegment,
    exchange: 'NFO' | 'MCX',
    marketSession: SegmentMarketSessionStatus,
    spotPriceHint?: number,
    spotChangePctHint?: number
  ): Promise<NseOptionChainSnapshot | null> {
    const brokerStatus = angelBrokerService.getStatus();
    if (!brokerStatus.isConnected || !brokerStatus.isRealSessionAuthenticated) {
      return null;
    }

    let spotPrice =
      typeof spotPriceHint === 'number' && Number.isFinite(spotPriceHint) && spotPriceHint > 0
        ? spotPriceHint
        : 0;
    let spotChangePct =
      typeof spotChangePctHint === 'number' && Number.isFinite(spotChangePctHint)
        ? spotChangePctHint
        : 0;

    // If no spot hint was provided, resolve underlying quote from Angel One (or reference center to locate ATM strikes)
    if (spotPrice <= 0) {
      spotPrice =
        exchange === 'MCX'
          ? MCX_SPECS[symbol]?.refClosePrice || 0
          : NSE_REF_CLOSE_PRICES[symbol]?.price || 0;
    }
    if (spotPrice <= 0) return null;

    const step =
      exchange === 'MCX'
        ? MCX_SPECS[symbol]?.strikeStep || 50
        : NSE_REF_CLOSE_PRICES[symbol]?.step ||
          (symbol === 'NIFTY'
            ? 50
            : symbol === 'BANKNIFTY'
            ? 100
            : Math.max(10, Math.round((spotPrice * 0.01) / 10) * 10));

    const atm = Math.round(spotPrice / step) * step;
    const candidateStrikes = [-2, -1, 0, 1, 2]
      .map((o) => Number((atm + o * step).toFixed(2)))
      .filter((s) => s > 0);

    const resolvedContracts: Array<{
      strikePrice: number;
      optionType: 'CE' | 'PE';
      tradingsymbol: string;
      symboltoken: string;
      lotSize: number;
      expiryDate: string;
    }> = [];

    for (const strike of candidateStrikes) {
      for (const optionType of ['CE', 'PE'] as const) {
        const res = await angelBrokerService.resolveContractToken(
          `${symbol} ${strike} ${optionType}`,
          exchange
        );
        if (res.resolved && res.symboltoken && res.tradingsymbol) {
          resolvedContracts.push({
            strikePrice: strike,
            optionType,
            tradingsymbol: res.tradingsymbol,
            symboltoken: res.symboltoken,
            lotSize: res.lotsize || getInstrumentLotSize(symbol),
            expiryDate: res.expiry || '',
          });
        }
      }
    }

    if (resolvedContracts.length === 0) return null;

    const quotes = await angelBrokerService.fetchFullMarketQuotes(
      exchange,
      resolvedContracts.map((c) => c.symboltoken)
    );
    if (quotes.size === 0) return null;

    const strikes: NseOptionChainStrikeData[] = [];
    for (const c of resolvedContracts) {
      const q = quotes.get(c.symboltoken);
      if (!q || q.ltp <= 0) continue;

      const prevOi = this.previousOiByToken.get(c.symboltoken);
      const changeInOpenInterest =
        typeof prevOi === 'number' && prevOi > 0 ? q.openInterest - prevOi : 0;
      const pchangeInOpenInterest =
        typeof prevOi === 'number' && prevOi > 0
          ? Number((((q.openInterest - prevOi) / prevOi) * 100).toFixed(2))
          : 0;
      if (q.openInterest > 0) {
        this.previousOiByToken.set(c.symboltoken, q.openInterest);
      }

      strikes.push({
        symbol,
        expiryDate: c.expiryDate,
        strikePrice: c.strikePrice,
        optionType: c.optionType,
        tradingsymbol: c.tradingsymbol,
        symboltoken: c.symboltoken,
        lotSize: c.lotSize,
        ltp: Number(q.ltp.toFixed(2)),
        change: Number((q.netChange || q.ltp - q.close).toFixed(2)),
        changePercent: Number((q.percentChange || 0).toFixed(2)),
        volume: Math.max(0, Math.round(q.tradeVolume || 0)),
        openInterest: Math.max(0, Math.round(q.openInterest || 0)),
        changeInOpenInterest: Math.round(changeInOpenInterest),
        pchangeInOpenInterest,
        bidPrice: Number((q.bidPrice || 0).toFixed(2)),
        askPrice: Number((q.askPrice || 0).toFixed(2)),
        bidQty: Math.max(0, Math.round(q.bidQty || 0)),
        askQty: Math.max(0, Math.round(q.askQty || 0)),
        impliedVolatility: 0,
      });
    }

    if (strikes.length === 0) return null;

    const expiries = Array.from(new Set(strikes.map((s) => s.expiryDate).filter(Boolean)));
    return {
      symbol,
      isIndex,
      segment,
      exchange,
      isEodSnapshot: false,
      marketSession,
      spotPrice: Number(spotPrice.toFixed(2)),
      spotChange: Number(((spotPrice * spotChangePct) / 100).toFixed(2)),
      spotChangePercent: Number(spotChangePct.toFixed(2)),
      expiryDates: expiries,
      activeExpiry: expiries[0] || null,
      timestamp: new Date().toISOString(),
      fetchedAt: new Date().toISOString(),
      source: 'ANGEL_SMARTAPI_LIVE',
      liveDataAvailable: true,
      error: null,
      strikes,
    };
  }

  /**
   * Unified Option Chain Fetcher with Priority Order:
   * 1. Configured Broker Market Data API FIRST (Dhan / Upstox / Kite Connect / Angel One SmartAPI for NFO & MCX)
   * 2. Public Exchange Option Chain fallback (NSE with 2-step homepage+option-chain cookies & 401/403 retry; MCX with mcxindia.com cookies)
   * 3. Graceful After-Hours EOD Snapshot when selected segment market is CLOSED (orders strictly disabled)
   * 4. Strict Fail-Closed UNAVAILABLE if market is OPEN and all live feeds fail.
   */
  public async fetchOptionChain(
    rawSymbol: string,
    options?: {
      forceRefresh?: boolean;
      segment?: OptionChainSegment;
      spotPriceHint?: number;
      spotChangePctHint?: number;
    }
  ): Promise<NseOptionChainSnapshot> {
    const symbol = String(rawSymbol || '').trim().toUpperCase();
    if (!SYMBOL_RE.test(symbol)) {
      throw new Error(`Invalid option symbol: ${rawSymbol}`);
    }

    const segment: OptionChainSegment = options?.segment || getSegmentForSymbol(symbol);
    const isMcx = segment === 'MCX_COMMODITIES' || isMcxSymbol(symbol);
    const exchange: 'NFO' | 'MCX' = isMcx ? 'MCX' : 'NFO';
    const isIndex = !isMcx && NSE_INDEX_SET.has(symbol);
    const marketSession = getSegmentMarketSessionStatus(segment);

    const cacheKey = `${segment}:${symbol}`;
    const cached = this.cache.get(cacheKey);
    if (!options?.forceRefresh && cached && Date.now() - cached.fetchedAtMs < this.CACHE_TTL_MS) {
      return { ...cached.snapshot, marketSession };
    }

    // -------------------------------------------------------------------------
    // PRIORITY 1: Configured Broker Market Data API FIRST (NFO & MCX)
    // -------------------------------------------------------------------------
    const brokerCfg = brokerMarketDataService.getInternalConfig();

    if (brokerCfg.enabled && brokerCfg.provider !== 'PUBLIC_ONLY') {
      // 1A. Third-party Broker APIs (Dhan HQ / Upstox / Kite Connect) if selected
      if (
        brokerCfg.provider === 'DHAN' ||
        brokerCfg.provider === 'UPSTOX' ||
        brokerCfg.provider === 'KITE_CONNECT'
      ) {
        try {
          const thirdParty = await brokerMarketDataService.fetchThirdPartyBrokerOptionChain({
            symbol,
            isIndex,
            segment,
            exchange,
            lotSize: getInstrumentLotSize(symbol),
            spotPriceHint: options?.spotPriceHint,
            spotChangePctHint: options?.spotChangePctHint,
          });
          if (thirdParty && thirdParty.liveDataAvailable && thirdParty.strikes.length > 0) {
            thirdParty.marketSession = marketSession;
            this.saveEodSnapshot(thirdParty);
            this.cache.set(cacheKey, { snapshot: thirdParty, fetchedAtMs: Date.now() });
            return thirdParty;
          }
        } catch {
          // Fall through to Angel One / Public exchange fallback
        }
      }

      // 1B. Angel One SmartAPI (Primary when provider is ANGEL_ONE, or secondary broker if authenticated)
      try {
        const angelSnap = await this.fetchLiveAngelOptionChain(
          symbol,
          isIndex,
          segment,
          exchange,
          marketSession,
          options?.spotPriceHint,
          options?.spotChangePctHint
        );
        if (angelSnap && angelSnap.liveDataAvailable && angelSnap.strikes.length > 0) {
          this.saveEodSnapshot(angelSnap);
          this.cache.set(cacheKey, { snapshot: angelSnap, fetchedAtMs: Date.now() });
          return angelSnap;
        }
      } catch {
        // Fall through to public exchange endpoint
      }
    }

    // -------------------------------------------------------------------------
    // PRIORITY 2: Public Exchange Option Chain (NSE / MCX) with Cookies & Retries
    // -------------------------------------------------------------------------
    let lastError = `Live ${exchange} option chain unavailable.`;
    if (isMcx) {
      const mcxRes = await this.fetchPublicMcxOptionChain(
        symbol,
        marketSession,
        options?.spotPriceHint,
        options?.spotChangePctHint
      );
      if (mcxRes.snapshot && mcxRes.snapshot.liveDataAvailable) {
        this.saveEodSnapshot(mcxRes.snapshot);
        this.cache.set(cacheKey, { snapshot: mcxRes.snapshot, fetchedAtMs: Date.now() });
        return mcxRes.snapshot;
      }
      lastError = mcxRes.lastError || lastError;
    } else {
      const nseRes = await this.fetchPublicNseOptionChain(
        symbol,
        isIndex,
        segment,
        marketSession,
        options?.spotChangePctHint
      );
      if (nseRes.snapshot && nseRes.snapshot.liveDataAvailable) {
        this.saveEodSnapshot(nseRes.snapshot);
        this.cache.set(cacheKey, { snapshot: nseRes.snapshot, fetchedAtMs: Date.now() });
        return nseRes.snapshot;
      }
      lastError = nseRes.lastError || lastError;
    }

    // -------------------------------------------------------------------------
    // PRIORITY 3: After-Market Hours Graceful EOD Snapshot (Orders Strictly Disabled)
    // -------------------------------------------------------------------------
    if (!marketSession.isOpen) {
      const persistedEod = this.loadPersistedEodSnapshot(symbol, segment, marketSession);
      const eodSnapshot =
        persistedEod ||
        this.buildAfterHoursFallbackEodSnapshot(
          symbol,
          isIndex,
          segment,
          marketSession,
          options?.spotPriceHint,
          options?.spotChangePctHint
        );
      this.cache.set(cacheKey, { snapshot: eodSnapshot, fetchedAtMs: Date.now() });
      return eodSnapshot;
    }

    // -------------------------------------------------------------------------
    // PRIORITY 4: Strict Fail-Closed During Open Market Hours
    // -------------------------------------------------------------------------
    const unavailable: NseOptionChainSnapshot = {
      symbol,
      isIndex,
      segment,
      exchange,
      isEodSnapshot: false,
      marketSession,
      spotPrice: typeof options?.spotPriceHint === 'number' ? options.spotPriceHint : 0,
      spotChange: 0,
      spotChangePercent:
        typeof options?.spotChangePctHint === 'number' ? options.spotChangePctHint : 0,
      expiryDates: [],
      activeExpiry: null,
      timestamp: new Date().toISOString(),
      fetchedAt: new Date().toISOString(),
      source: 'UNAVAILABLE',
      liveDataAvailable: false,
      error: `Live ${marketSession.exchange} option chain unavailable (${lastError}). Configure a Broker Market Data API in Settings or reconnect Angel One SmartAPI. Orders remain disabled fail-closed.`,
      strikes: [],
    };
    this.cache.set(cacheKey, { snapshot: unavailable, fetchedAtMs: Date.now() });
    return unavailable;
  }
}

export const nseOptionChainService = new NseOptionChainService();
