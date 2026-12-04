import type {
  NseOptionChainSnapshot,
  NseOptionChainStrikeData,
} from '../src/types/scanner';
import { getOptionLotSize } from '../src/utils/optionUtils';
export { getOptionLotSize };
import { angelBrokerService } from './angelBrokerService';

const ALLOWED_NSE_HOSTS = new Set(['www.nseindia.in', 'www.nseindia.com']);
const SYMBOL_RE = /^[A-Z0-9&-]{1,20}$/;

const NSE_INDEX_SYMBOLS = new Set(['NIFTY', 'BANKNIFTY', 'FINNIFTY', 'MIDCPNIFTY']);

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

const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

interface CachedChainEntry {
  snapshot: NseOptionChainSnapshot;
  fetchedAtMs: number;
}

function buildNfoTradingSymbol(
  symbol: string,
  expiryDate: string,
  strikePrice: number,
  optionType: 'CE' | 'PE'
): string {
  // NSE expiryDate format is typically "26-Dec-2026" -> convert to "26DEC26"
  const clean = String(expiryDate || '').trim();
  const match = clean.match(/^(\d{1,2})[- ]([A-Za-z]{3})[- ](\d{2,4})$/);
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

export class NseOptionChainService {
  private cookieJar = new Map<string, { cookieHeader: string; obtainedAt: number }>();
  private cache = new Map<string, CachedChainEntry>();
  private readonly CACHE_TTL_MS = 25_000;
  private readonly COOKIE_TTL_MS = 4 * 60_000;

  private assertOfficialNseUrl(urlStr: string): URL {
    const parsed = new URL(urlStr);
    if (parsed.protocol !== 'https:' || !ALLOWED_NSE_HOSTS.has(parsed.hostname.toLowerCase())) {
      throw new Error(`Blocked disallowed NSE host: ${parsed.hostname}`);
    }
    return parsed;
  }

  private async fetchWithTimeout(
    urlStr: string,
    headers: Record<string, string>,
    timeoutMs = 7000
  ): Promise<Response> {
    this.assertOfficialNseUrl(urlStr);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    timer.unref?.();
    try {
      return await fetch(urlStr, {
        method: 'GET',
        headers,
        signal: controller.signal,
        redirect: 'follow',
      });
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Obtains fresh NSE session cookies from https://www.nseindia.in/option-chain
   * (or https://www.nseindia.com/option-chain) strictly on the backend server.
   */
  private async ensureNseSessionCookie(baseOrigin: 'https://www.nseindia.in' | 'https://www.nseindia.com'): Promise<string | null> {
    const existing = this.cookieJar.get(baseOrigin);
    if (existing && Date.now() - existing.obtainedAt < this.COOKIE_TTL_MS && existing.cookieHeader) {
      return existing.cookieHeader;
    }

    try {
      const res = await this.fetchWithTimeout(
        `${baseOrigin}/option-chain`,
        {
          'User-Agent': BROWSER_UA,
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'en-US,en;q=0.9',
          Connection: 'keep-alive',
        },
        6500
      );
      const rawCookies: string[] =
        typeof (res.headers as any).getSetCookie === 'function'
          ? (res.headers as any).getSetCookie()
          : res.headers.get('set-cookie')
          ? [String(res.headers.get('set-cookie'))]
          : [];

      const cookiePairs = rawCookies
        .map((c) => String(c).split(';')[0].trim())
        .filter((pair) => pair.includes('='));

      if (cookiePairs.length > 0) {
        const cookieHeader = cookiePairs.join('; ');
        this.cookieJar.set(baseOrigin, { cookieHeader, obtainedAt: Date.now() });
        return cookieHeader;
      }
      return null;
    } catch {
      return null;
    }
  }

  private parseNseOptionChainJson(
    symbol: string,
    isIndex: boolean,
    json: any
  ): NseOptionChainSnapshot | null {
    const records = json?.records;
    const filtered = json?.filtered;
    const rows = Array.isArray(filtered?.data) && filtered.data.length > 0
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
    const activeExpiry = expiryDates[0] || (rows[0]?.expiryDate ? String(rows[0].expiryDate) : null);
    const lotSize = getOptionLotSize(symbol);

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
          tradingsymbol: buildNfoTradingSymbol(symbol, expiryDate, strikePrice, side),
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

    // Derive spot change from index/underlying metadata when present
    const spotChange = Number(records?.change ?? 0);
    const spotChangePercent = Number(records?.pChange ?? 0);

    return {
      symbol,
      isIndex,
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
   * Fetches live option chain strictly from official NSE Option Chain endpoints
   * (`https://www.nseindia.in/option-chain` / `https://www.nseindia.com/api/option-chain-*`).
   * Fails closed (`liveDataAvailable: false`) if live data cannot be fetched.
   */
  public async fetchOptionChain(
    rawSymbol: string,
    options?: {
      forceRefresh?: boolean;
      spotPriceHint?: number;
      spotChangePctHint?: number;
    }
  ): Promise<NseOptionChainSnapshot> {
    const symbol = String(rawSymbol || '').trim().toUpperCase();
    if (!SYMBOL_RE.test(symbol)) {
      throw new Error(`Invalid NSE symbol: ${rawSymbol}`);
    }
    const isIndex = NSE_INDEX_SYMBOLS.has(symbol);

    const cached = this.cache.get(symbol);
    if (!options?.forceRefresh && cached && Date.now() - cached.fetchedAtMs < this.CACHE_TTL_MS) {
      return cached.snapshot;
    }

    const endpointPath = isIndex
      ? `/api/option-chain-indices?symbol=${encodeURIComponent(symbol)}`
      : `/api/option-chain-equities?symbol=${encodeURIComponent(symbol)}`;

    const origins: Array<'https://www.nseindia.in' | 'https://www.nseindia.com'> = [
      'https://www.nseindia.in',
      'https://www.nseindia.com',
    ];

    let lastError = 'Live NSE Option Chain feed did not return valid JSON.';

    for (const origin of origins) {
      try {
        const cookieHeader = await this.ensureNseSessionCookie(origin);
        const res = await this.fetchWithTimeout(
          `${origin}${endpointPath}`,
          {
            'User-Agent': BROWSER_UA,
            Accept: 'application/json, text/plain, */*',
            'Accept-Language': 'en-US,en;q=0.9',
            Referer: `${origin}/option-chain`,
            ...(cookieHeader ? { Cookie: cookieHeader } : {}),
          },
          7000
        );

        if (res.status === 401 || res.status === 403) {
          this.cookieJar.delete(origin);
          lastError = `${origin} rejected session (HTTP ${res.status})`;
          continue;
        }
        if (!res.ok) {
          lastError = `${origin} returned HTTP ${res.status}`;
          continue;
        }

        const contentType = String(res.headers.get('content-type') || '').toLowerCase();
        const text = await res.text();
        if (!contentType.includes('json') && !text.trim().startsWith('{')) {
          lastError = `${origin} returned non-JSON response`;
          continue;
        }

        const json = JSON.parse(text);
        const parsed = this.parseNseOptionChainJson(symbol, isIndex, json);
        if (parsed) {
          // If NSE option chain JSON omits underlying pChange, hydrate spot change % from live market engine hint
          if (
            parsed.spotChangePercent === 0 &&
            typeof options?.spotChangePctHint === 'number' &&
            Number.isFinite(options.spotChangePctHint)
          ) {
            parsed.spotChangePercent = Number(options.spotChangePctHint.toFixed(2));
            parsed.spotChange = Number(
              ((parsed.spotPrice * parsed.spotChangePercent) / 100).toFixed(2)
            );
          }
          this.cache.set(symbol, { snapshot: parsed, fetchedAtMs: Date.now() });
          return parsed;
        }
      } catch (err: any) {
        const name = String(err?.name || '');
        lastError =
          name === 'AbortError'
            ? `${origin} timed out`
            : err?.message || `Failed to reach ${origin}`;
      }
    }

    // Secondary live fallback: Authenticated Angel One SmartAPI NFO option quotes ONLY (never synthetic)
    const brokerStatus = angelBrokerService.getStatus();
    if (
      brokerStatus.isConnected &&
      brokerStatus.isRealSessionAuthenticated &&
      typeof options?.spotPriceHint === 'number' &&
      options.spotPriceHint > 0
    ) {
      try {
        const smartSnapshot = await this.fetchLiveAngelNfoOptionChain(
          symbol,
          isIndex,
          options.spotPriceHint,
          options.spotChangePctHint || 0
        );
        if (smartSnapshot && smartSnapshot.liveDataAvailable) {
          this.cache.set(symbol, { snapshot: smartSnapshot, fetchedAtMs: Date.now() });
          return smartSnapshot;
        }
      } catch {
        // Fall through to strict UNAVAILABLE fail-closed snapshot
      }
    }

    // Strict fail-closed: NEVER fabricate option volume/OI/premiums when live data is unavailable
    const unavailable: NseOptionChainSnapshot = {
      symbol,
      isIndex,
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
      error: `Live NSE option chain unavailable (${lastError}). Orders are disabled fail-closed until live data is available.`,
      strikes: [],
    };
    this.cache.set(symbol, { snapshot: unavailable, fetchedAtMs: Date.now() });
    return unavailable;
  }

  private readonly previousOiByToken = new Map<string, number>();

  /**
   * Live Angel One SmartAPI NFO fallback ONLY when broker session is authenticated.
   * Pulls real exchange option quotes (LTP, Volume, OI, Bid/Ask) for strikes near spot.
   */
  private async fetchLiveAngelNfoOptionChain(
    symbol: string,
    isIndex: boolean,
    spotPrice: number,
    spotChangePct: number
  ): Promise<NseOptionChainSnapshot | null> {
    const step =
      symbol === 'NIFTY'
        ? 50
        : symbol === 'BANKNIFTY'
        ? 100
        : Math.max(10, Math.round((spotPrice * 0.01) / 10) * 10);
    const atm = Math.round(spotPrice / step) * step;
    const candidateStrikes = [-2, -1, 0, 1, 2].map((o) => atm + o * step);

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
          'NFO'
        );
        if (res.resolved && res.symboltoken && res.tradingsymbol) {
          resolvedContracts.push({
            strikePrice: strike,
            optionType,
            tradingsymbol: res.tradingsymbol,
            symboltoken: res.symboltoken,
            lotSize: res.lotsize || getOptionLotSize(symbol),
            expiryDate: res.expiry || '',
          });
        }
      }
    }

    if (resolvedContracts.length === 0) return null;

    const quotes = await angelBrokerService.fetchFullMarketQuotes(
      'NFO',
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
}

export const nseOptionChainService = new NseOptionChainService();
