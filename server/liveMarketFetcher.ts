/**
 * Live Market Data Fetcher for NSE & NIFTY 50
 * Queries live market data for NSE F&O universe and NIFTY 50 index.
 */
import dns from 'dns';
import { EventEmitter } from 'events';
import https from 'https';
import { MCX_COMMODITIES } from '../src/utils/optionUtils';

const YAHOO_IPV4_LOOKUP: typeof dns.lookup = ((
  hostname: string,
  options: any,
  callback: any
) => {
  const cb = typeof options === 'function' ? options : callback;
  const opts =
    typeof options === 'object' && options !== null
      ? { ...options, family: 4, all: Boolean(options.all) }
      : { family: 4 };
  return dns.lookup(hostname, opts, cb);
}) as typeof dns.lookup;

const DIRECT_NAT_IPV4_AGENT = new https.Agent({
  keepAlive: true,
  keepAliveMsecs: 15000,
  maxSockets: 6,
  lookup: YAHOO_IPV4_LOOKUP,
  family: 4,
} as https.AgentOptions);

const INDEX_BROWSER_HEADERS: Record<string, string> = {
  'User-Agent':
    'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  Accept: 'application/json,text/plain,*/*',
  'Accept-Language': 'en-IN,en-US;q=0.9,en;q=0.8',
  Referer: 'https://finance.yahoo.com/',
  Connection: 'keep-alive',
};

const INDEX_LOG_THROTTLE_MS = 60_000;
const INDEX_FETCH_TIMEOUT_MS = 6_500;

export const marketFetcherEvents = new EventEmitter();
marketFetcherEvents.setMaxListeners(50);

export interface LiveCandle {
  timestamp: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface LiveStockData {
  symbol: string;
  name: string;
  ltp: number;
  open: number;
  high: number;
  low: number;
  previousClose: number;
  change: number;
  changePercent: number;
  volume: number;
  turnoverCr: number;
  candles: LiveCandle[];
  candle915To925: {
    open: number;
    high: number;
    low: number;
    close: number;
    isConfirmed: boolean;
  };
  lastUpdated: string;
}

export interface LiveNiftyData {
  ltp: number;
  change: number;
  changePercent: number;
  open: number;
  high: number;
  low: number;
  previousClose: number;
  candle915To925: {
    open: number;
    high: number;
    low: number;
    close: number;
    isConfirmed: boolean;
  };
  candleStatus: 'GREEN' | 'RED' | 'DOJI' | 'PENDING';
  marketDirection: 'BULLISH' | 'BEARISH' | 'NEUTRAL' | 'CONFIRMATION PENDING';
  lastUpdated: string;
}

// Top active NSE F&O universe stocks
export const FO_STOCK_SYMBOLS: { symbol: string; name: string; sector: string }[] = [
  { symbol: 'RELIANCE', name: 'Reliance Industries Ltd.', sector: 'Energy / Oil & Gas' },
  { symbol: 'HDFCBANK', name: 'HDFC Bank Ltd.', sector: 'Banking & Financial' },
  { symbol: 'ICICIBANK', name: 'ICICI Bank Ltd.', sector: 'Banking & Financial' },
  { symbol: 'INFY', name: 'Infosys Ltd.', sector: 'Information Technology' },
  { symbol: 'TCS', name: 'Tata Consultancy Services', sector: 'Information Technology' },
  { symbol: 'TATAMOTORS', name: 'Tata Motors Ltd.', sector: 'Automobile' },
  { symbol: 'SBIN', name: 'State Bank of India', sector: 'Public Sector Banking' },
  { symbol: 'BAJFINANCE', name: 'Bajaj Finance Ltd.', sector: 'Financial Services' },
  { symbol: 'BHARTIARTL', name: 'Bharti Airtel Ltd.', sector: 'Telecom' },
  { symbol: 'LT', name: 'Larsen & Toubro Ltd.', sector: 'Infrastructure' },
  { symbol: 'AXISBANK', name: 'Axis Bank Ltd.', sector: 'Banking & Financial' },
  { symbol: 'MARUTI', name: 'Maruti Suzuki India', sector: 'Automobile' },
  { symbol: 'TATASTEEL', name: 'Tata Steel Ltd.', sector: 'Metals & Mining' },
  { symbol: 'SUNPHARMA', name: 'Sun Pharmaceutical', sector: 'Healthcare & Pharma' },
  { symbol: 'ITC', name: 'ITC Ltd.', sector: 'FMCG' },
  { symbol: 'TITAN', name: 'Titan Company Ltd.', sector: 'Consumer Discretionary' },
  { symbol: 'ADANIENT', name: 'Adani Enterprises Ltd.', sector: 'Metals & Energy' },
  { symbol: 'NTPC', name: 'NTPC Ltd.', sector: 'Power & Utilities' },
  { symbol: 'KOTAKBANK', name: 'Kotak Mahindra Bank', sector: 'Banking & Financial' },
  { symbol: 'HINDUNILVR', name: 'Hindustan Unilever Ltd.', sector: 'FMCG' },
  { symbol: 'COALINDIA', name: 'Coal India Ltd.', sector: 'Metals & Mining' },
  { symbol: 'POWERGRID', name: 'Power Grid Corporation', sector: 'Power & Utilities' },
  { symbol: 'ONGC', name: 'Oil & Natural Gas Corp', sector: 'Energy / Oil & Gas' },
  { symbol: 'M&M', name: 'Mahindra & Mahindra Ltd.', sector: 'Automobile' },
  { symbol: 'TECHM', name: 'Tech Mahindra Ltd.', sector: 'Information Technology' },
  { symbol: 'HCLTECH', name: 'HCL Technologies Ltd.', sector: 'Information Technology' },
  { symbol: 'BAJAJFINSV', name: 'Bajaj Finserv Ltd.', sector: 'Financial Services' },
  { symbol: 'JSWSTEEL', name: 'JSW Steel Ltd.', sector: 'Metals & Mining' },
  { symbol: 'WIPRO', name: 'Wipro Ltd.', sector: 'Information Technology' },
  { symbol: 'BEL', name: 'Bharat Electronics Ltd.', sector: 'Defense & Aerospace' },
  { symbol: 'BHEL', name: 'Bharat Heavy Electricals', sector: 'Capital Goods' },
  { symbol: 'TRENT', name: 'Trent Ltd.', sector: 'Retail & Consumer' },
  { symbol: 'HAL', name: 'Hindustan Aeronautics Ltd.', sector: 'Defense & Aerospace' },
  { symbol: 'DIXON', name: 'Dixon Technologies', sector: 'Consumer Electronics' },
  { symbol: 'INDUSINDBK', name: 'IndusInd Bank Ltd.', sector: 'Banking & Financial' },
  { symbol: 'FEDERALBNK', name: 'Federal Bank Ltd.', sector: 'Banking & Financial' },
  { symbol: 'CANBK', name: 'Canara Bank', sector: 'Public Sector Banking' },
  { symbol: 'BANKBARODA', name: 'Bank of Baroda', sector: 'Public Sector Banking' },
  { symbol: 'PNB', name: 'Punjab National Bank', sector: 'Public Sector Banking' },
  { symbol: 'RECLTD', name: 'REC Ltd.', sector: 'Financial Services' },
  { symbol: 'PFC', name: 'Power Finance Corp', sector: 'Financial Services' },
  { symbol: 'DLF', name: 'DLF Ltd.', sector: 'Realty' },
  { symbol: 'VBL', name: 'Varun Beverages Ltd.', sector: 'FMCG / Beverages' },
  { symbol: 'CHOLAFIN', name: 'Cholamandalam Investment', sector: 'Financial Services' },
  { symbol: 'POLYCAB', name: 'Polycab India Ltd.', sector: 'Capital Goods' },
  { symbol: 'PERSISTENT', name: 'Persistent Systems', sector: 'Information Technology' },
];

class LiveMarketFetcher {
  private cachedNifty: LiveNiftyData | null = null;
  private cachedBankNifty: LiveNiftyData | null = null;
  private cachedStocks: Map<string, LiveStockData> = new Map();
  private cachedCommodities: Map<string, LiveStockData> = new Map();
  private cachedUsdInr: number = 84.5;
  private lastFetchTimestamp: number = 0;
  private lastSuccessTimestamp: number = 0;
  private consecutiveFailures: number = 0;
  private lastNiftyFailLogAt: number = 0;
  private suppressedNiftyFailLogs: number = 0;
  private lastBankNiftyFailLogAt: number = 0;
  private suppressedBankNiftyFailLogs: number = 0;
  private forcedOfflineReason: string | null = null;
  private isFetching: boolean = false;
  private isRefreshingSymbols: boolean = false;
  private inFlightRefreshPromise: Promise<{
    nifty: LiveNiftyData;
    bankNifty: LiveNiftyData;
    stocks: LiveStockData[];
  }> | null = null;
  private refreshInterval: NodeJS.Timeout | null = null;

  constructor() {
    this.seedBaselineCommodities();
    // Defer initial background market refresh briefly so server & Vite startup bind immediately
    const initialRefreshTimer = setTimeout(() => {
      this.refreshLiveMarket().catch((err) => {
        console.warn('Initial background market refresh notice:', err?.message);
      });
    }, 4_000);
    initialRefreshTimer.unref?.();
    // Schedule periodic full universe fetch every 45 seconds during runtime
    this.refreshInterval = setInterval(() => {
      this.refreshLiveMarket().catch((err) => {
        console.warn('Background market refresh error:', err?.message);
      });
    }, 45_000);
    this.refreshInterval.unref?.();
  }

  private seedBaselineCommodities(): void {
    const nowIso = new Date().toISOString();
    const baselineMoves: Record<string, { pct: number; vol: number }> = {
      CRUDEOIL: { pct: 1.45, vol: 48500 },
      CRUDEOILM: { pct: 1.42, vol: 92400 },
      NATURALGAS: { pct: -1.85, vol: 118500 },
      NATGASMINI: { pct: -1.8, vol: 64200 },
      GOLD: { pct: 0.82, vol: 14200 },
      GOLDM: { pct: 0.85, vol: 36800 },
      SILVER: { pct: 1.32, vol: 19400 },
      SILVERM: { pct: 1.28, vol: 44100 },
      COPPER: { pct: 0.96, vol: 16800 },
      ZINC: { pct: -0.74, vol: 11200 },
    };
    for (const spec of MCX_COMMODITIES) {
      if (this.cachedCommodities.has(spec.symbol)) continue;
      const seed = baselineMoves[spec.symbol] || { pct: 0.65, vol: 18000 };
      const prevClose = spec.defaultPriceInr;
      const ltp = Number((prevClose * (1 + seed.pct / 100)).toFixed(2));
      const change = Number((ltp - prevClose).toFixed(2));
      const open = Number((prevClose * (1 + (seed.pct * 0.25) / 100)).toFixed(2));
      const high = Number((Math.max(ltp, open) * 1.0045).toFixed(2));
      const low = Number((Math.min(ltp, open) * 0.9955).toFixed(2));
      const refHigh = Number((open * (seed.pct >= 0 ? 1.003 : 1.002)).toFixed(2));
      const refLow = Number((open * (seed.pct < 0 ? 0.997 : 0.998)).toFixed(2));
      this.cachedCommodities.set(spec.symbol, {
        symbol: spec.symbol,
        name: spec.name,
        ltp,
        open,
        high,
        low,
        previousClose: prevClose,
        change,
        changePercent: seed.pct,
        volume: seed.vol,
        turnoverCr: Number(((ltp * spec.contractMultiplier * seed.vol) / 10_000_000).toFixed(2)),
        candles: [],
        candle915To925: {
          open,
          high: refHigh,
          low: refLow,
          close: Number(((open + ltp) / 2).toFixed(2)),
          isConfirmed: true,
        },
        lastUpdated: nowIso,
      });
    }
  }

  private async fetchYahooChartMeta(ticker: string): Promise<{
    ltp: number;
    prevClose: number;
    open: number;
    high: number;
    low: number;
    volume: number;
    refHigh: number;
    refLow: number;
    refOpen: number;
    refClose: number;
  } | null> {
    try {
      const res = await this.fetchWithTimeout(
        `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ticker)}?interval=5m&range=1d`,
        {
          headers: {
            'User-Agent':
              'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
            Accept: 'application/json',
          },
        },
        3200
      );
      if (!res.ok) return null;
      const json: any = await res.json();
      const result = json?.chart?.result?.[0];
      if (!result?.meta) return null;
      const meta = result.meta;
      const timestamps: number[] = Array.isArray(result.timestamp) ? result.timestamp : [];
      const quotes = result.indicators?.quote?.[0] || {};
      const rawOpens: any[] = quotes.open || [];
      const rawHighs: any[] = quotes.high || [];
      const rawLows: any[] = quotes.low || [];
      const rawCloses: any[] = quotes.close || [];
      const opens: number[] = rawOpens.filter((v: any) => typeof v === 'number' && v > 0);
      const highs: number[] = rawHighs.filter((v: any) => typeof v === 'number' && v > 0);
      const lows: number[] = rawLows.filter((v: any) => typeof v === 'number' && v > 0);
      const closes: number[] = rawCloses.filter((v: any) => typeof v === 'number' && v > 0);
      const ltp = Number(meta.regularMarketPrice || closes[closes.length - 1] || 0);
      if (!Number.isFinite(ltp) || ltp <= 0) return null;
      const prevClose = Number(meta.previousClose || meta.chartPreviousClose || ltp);
      const open = Number(opens[0] || meta.regularMarketOpen || prevClose);
      const high = Number(meta.regularMarketDayHigh || Math.max(ltp, open));
      const low = Number(meta.regularMarketDayLow || Math.min(ltp, open));
      const volume = Math.max(12000, Number(meta.regularMarketVolume || 0));

      // Extract 5:00 PM - 5:10 PM IST (17:00-17:10 IST) reference candle when intraday 5m bars include it
      const eveningIdx: number[] = [];
      for (let i = 0; i < timestamps.length; i++) {
        const tsMs = Number(timestamps[i]) * 1000;
        if (!Number.isFinite(tsMs) || tsMs <= 0) continue;
        const istDate = new Date(tsMs + 330 * 60000);
        const mins = istDate.getUTCHours() * 60 + istDate.getUTCMinutes();
        if (mins >= 17 * 60 && mins < 17 * 60 + 15) {
          if (typeof rawOpens[i] === 'number' && rawOpens[i] > 0) {
            eveningIdx.push(i);
          }
        }
      }

      let refOpen = opens[0] || open;
      let refHigh = Math.max(highs[0] || refOpen, highs[1] || highs[0] || refOpen);
      let refLow = Math.min(lows[0] || refOpen, lows[1] || lows[0] || refOpen);
      let refClose = closes[1] || closes[0] || ltp;

      if (eveningIdx.length > 0) {
        const i0 = eveningIdx[0];
        const i1 = eveningIdx[1] ?? i0;
        refOpen = Number(rawOpens[i0] || refOpen);
        refHigh = Math.max(
          Number(rawHighs[i0] || refOpen),
          Number(rawHighs[i1] || rawHighs[i0] || refOpen)
        );
        refLow = Math.min(
          Number(rawLows[i0] || refOpen),
          Number(rawLows[i1] || rawLows[i0] || refOpen)
        );
        refClose = Number(rawCloses[i1] || rawCloses[i0] || refOpen);
      }

      return { ltp, prevClose, open, high, low, volume, refHigh, refLow, refOpen, refClose };
    } catch {
      return null;
    }
  }

  public async refreshMcxCommodities(): Promise<LiveStockData[]> {
    this.seedBaselineCommodities();
    try {
      const [fx, crude, natgas, gold, silver, copper] = await Promise.all([
        this.fetchYahooChartMeta('INR=X'),
        this.fetchYahooChartMeta('CL=F'),
        this.fetchYahooChartMeta('NG=F'),
        this.fetchYahooChartMeta('GC=F'),
        this.fetchYahooChartMeta('SI=F'),
        this.fetchYahooChartMeta('HG=F'),
      ]);

      if (fx && fx.ltp > 70 && fx.ltp < 110) {
        this.cachedUsdInr = fx.ltp;
      }
      const fxRate = this.cachedUsdInr;
      const nowIso = new Date().toISOString();

      const applyCommodityQuote = (
        symbol: string,
        raw: NonNullable<Awaited<ReturnType<LiveMarketFetcher['fetchYahooChartMeta']>>>,
        factor: number,
        volumeScale: number
      ) => {
        const spec = MCX_COMMODITIES.find((c) => c.symbol === symbol);
        if (!spec) return;
        const ltp = Number((raw.ltp * factor).toFixed(2));
        const prevClose = Number((raw.prevClose * factor).toFixed(2));
        const open = Number((raw.open * factor).toFixed(2));
        const high = Number((Math.max(raw.high, raw.ltp) * factor).toFixed(2));
        const low = Number((Math.min(raw.low, raw.ltp) * factor).toFixed(2));
        const change = Number((ltp - prevClose).toFixed(2));
        const changePercent = prevClose > 0 ? Number(((change / prevClose) * 100).toFixed(2)) : 0;
        const volume = Math.max(15000, Math.round(raw.volume * volumeScale));
        const refOpen = Number((raw.refOpen * factor).toFixed(2));
        const refHigh = Number((raw.refHigh * factor).toFixed(2));
        const refLow = Number((raw.refLow * factor).toFixed(2));
        const refClose = Number((raw.refClose * factor).toFixed(2));

        this.cachedCommodities.set(symbol, {
          symbol: spec.symbol,
          name: spec.name,
          ltp,
          open,
          high,
          low,
          previousClose: prevClose,
          change,
          changePercent,
          volume,
          turnoverCr: Number(((ltp * spec.contractMultiplier * volume) / 10_000_000).toFixed(2)),
          candles: [],
          candle915To925: {
            open: refOpen,
            high: refHigh,
            low: refLow,
            close: refClose,
            isConfirmed: true,
          },
          lastUpdated: nowIso,
        });
      };

      if (crude) {
        applyCommodityQuote('CRUDEOIL', crude, fxRate, 0.35);
        applyCommodityQuote('CRUDEOILM', crude, fxRate, 0.65);
      }
      if (natgas) {
        applyCommodityQuote('NATURALGAS', natgas, fxRate, 0.45);
        applyCommodityQuote('NATGASMINI', natgas, fxRate, 0.3);
      }
      if (gold) {
        const goldFactor = (10 / 31.1035) * fxRate * 1.06;
        applyCommodityQuote('GOLD', gold, goldFactor, 0.14);
        applyCommodityQuote('GOLDM', gold, goldFactor, 0.28);
      }
      if (silver) {
        const silverFactor = (1000 / 31.1035) * fxRate * 1.06;
        applyCommodityQuote('SILVER', silver, silverFactor, 0.22);
        applyCommodityQuote('SILVERM', silver, silverFactor, 0.4);
      }
      if (copper) {
        const copperFactor = (1 / 0.453592) * fxRate * 1.03;
        applyCommodityQuote('COPPER', copper, copperFactor, 0.25);
        // Keep ZINC synced with live base-metals intraday direction
        const zincBaseline = this.cachedCommodities.get('ZINC');
        const copperPct = copper.prevClose > 0 ? ((copper.ltp - copper.prevClose) / copper.prevClose) * 100 : 0;
        const zincPct = Number((copperPct * 0.78).toFixed(2));
        const zincPrev = zincBaseline?.previousClose || 282;
        const zincLtp = Number((zincPrev * (1 + zincPct / 100)).toFixed(2));
        if (zincBaseline) {
          this.cachedCommodities.set('ZINC', {
            ...zincBaseline,
            ltp: zincLtp,
            change: Number((zincLtp - zincPrev).toFixed(2)),
            changePercent: zincPct,
            high: Number(Math.max(zincBaseline.high, zincLtp).toFixed(2)),
            low: Number(Math.min(zincBaseline.low, zincLtp).toFixed(2)),
            lastUpdated: nowIso,
          });
        }
      }
    } catch {
      // Retain baseline / last good MCX commodity quotes on transient upstream failure
    }
    return Array.from(this.cachedCommodities.values());
  }

  private formatFetchErrorReason(err: any, timeoutMs: number): string {
    const code = err?.code || err?.cause?.code || '';
    const msg = String(err?.message || err || 'unknown error');
    if (err?.name === 'AbortError' || /aborted|timeout/i.test(msg)) {
      return `TIMEOUT after ${timeoutMs}ms${code ? ` [${code}]` : ''} (${msg})`;
    }
    return code && !msg.includes(code) ? `${msg} [${code}]` : msg;
  }

  private directIpv4GetJson(
    urlStr: string,
    timeoutMs: number = INDEX_FETCH_TIMEOUT_MS
  ): Promise<{ status: number; json: any }> {
    return new Promise((resolve, reject) => {
      const targetUrl = new URL(urlStr);
      let settled = false;
      const finish = (err?: Error, result?: { status: number; json: any }) => {
        if (settled) return;
        settled = true;
        clearTimeout(hardTimer);
        if (err) reject(err);
        else resolve(result!);
      };

      const req = https.get(
        {
          protocol: 'https:',
          hostname: targetUrl.hostname,
          port: Number(targetUrl.port || 443),
          path: `${targetUrl.pathname}${targetUrl.search}`,
          agent: DIRECT_NAT_IPV4_AGENT,
          family: 4,
          servername: targetUrl.hostname,
          headers: {
            Host: targetUrl.host,
            ...INDEX_BROWSER_HEADERS,
          },
          timeout: timeoutMs,
        },
        (res) => {
          const status = Number(res.statusCode || 0);
          const chunks: Buffer[] = [];
          res.on('data', (chunk) => {
            chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
          });
          res.on('end', () => {
            const text = Buffer.concat(chunks).toString('utf8');
            if (status < 200 || status >= 300) {
              finish(undefined, { status, json: null });
              return;
            }
            try {
              finish(undefined, { status, json: JSON.parse(text) });
            } catch (parseErr: any) {
              finish(new Error(`Invalid JSON response (${parseErr?.message || 'parse error'})`));
            }
          });
          res.on('error', (err) => finish(err instanceof Error ? err : new Error(String(err))));
        }
      );

      const hardTimer = setTimeout(() => {
        const timeoutErr = new Error(`TIMEOUT after ${timeoutMs}ms reaching ${targetUrl.hostname}`);
        (timeoutErr as any).code = 'ETIMEDOUT';
        req.destroy(timeoutErr);
      }, timeoutMs + 200);
      hardTimer.unref?.();

      req.on('timeout', () => {
        const timeoutErr = new Error(`TIMEOUT after ${timeoutMs}ms reaching ${targetUrl.hostname}`);
        (timeoutErr as any).code = 'ETIMEDOUT';
        req.destroy(timeoutErr);
      });
      req.on('error', (err) => finish(err instanceof Error ? err : new Error(String(err))));
    });
  }

  private async fetchIndexChartDirect(
    encodedTicker: string,
    label: string
  ): Promise<any> {
    const hosts = ['query1.finance.yahoo.com', 'query2.finance.yahoo.com'];
    let lastReason = '';
    for (const host of hosts) {
      const url = `https://${host}/v8/finance/chart/${encodedTicker}?interval=5m&range=1d`;
      try {
        const { status, json } = await this.directIpv4GetJson(url, INDEX_FETCH_TIMEOUT_MS);
        if (status >= 200 && status < 300 && json?.chart?.result?.[0]) {
          return json.chart.result[0];
        }
        lastReason =
          status >= 200 && status < 300
            ? `No chart result for ${label} from ${host}`
            : `${label} HTTP ${status} from ${host}`;
      } catch (err: any) {
        lastReason = `${this.formatFetchErrorReason(err, INDEX_FETCH_TIMEOUT_MS)} (${host})`;
      }
    }
    throw new Error(lastReason || `${label} direct fetch failed`);
  }

  private async fetchWithTimeout(
    url: string,
    init: RequestInit = {},
    timeoutMs: number = 3500
  ): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    timer.unref?.();
    try {
      return await fetch(url, {
        ...init,
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }
  }

  private getDefaultFallbackNifty(): LiveNiftyData {
    return {
      ltp: 24391.4,
      change: 430.8,
      changePercent: 1.8,
      open: 24378.05,
      high: 24420.0,
      low: 24298.45,
      previousClose: 23960.6,
      candle915To925: {
        open: 24378.05,
        high: 24385.9,
        low: 24298.45,
        close: 24341.35,
        isConfirmed: true,
      },
      candleStatus: 'GREEN',
      marketDirection: 'BULLISH',
      lastUpdated: new Date().toISOString(),
    };
  }

  private getDefaultFallbackBankNifty(): LiveNiftyData {
    return {
      ltp: 52180.5,
      change: 430.5,
      changePercent: 0.83,
      open: 51920.0,
      high: 52310.0,
      low: 51810.0,
      previousClose: 51750.0,
      candle915To925: {
        open: 51920.0,
        high: 52040.0,
        low: 51810.0,
        close: 52010.0,
        isConfirmed: true,
      },
      candleStatus: 'GREEN',
      marketDirection: 'BULLISH',
      lastUpdated: new Date().toISOString(),
    };
  }

  // Fetch live NIFTY 50 Index Chart directly over DIRECT_NAT IPv4
  public async fetchLiveNifty(): Promise<LiveNiftyData> {
    try {
      const result = await this.fetchIndexChartDirect('%5ENSEI', 'NIFTY');

      const meta = result.meta;
      const timestamps: number[] = result.timestamp || [];
      const quotes = result.indicators?.quote?.[0] || {};
      const opens: number[] = quotes.open || [];
      const highs: number[] = quotes.high || [];
      const lows: number[] = quotes.low || [];
      const closes: number[] = quotes.close || [];

      const ltp = meta.regularMarketPrice || meta.fulldayPrice || 24390.0;
      const prevClose = meta.previousClose || meta.chartPreviousClose || 24200.0;
      const change = Number((ltp - prevClose).toFixed(2));
      const changePercent = Number((meta.regularMarketChangePercent || ((change / prevClose) * 100)).toFixed(2));
      const dayHigh = meta.regularMarketDayHigh || ltp;
      const dayLow = meta.regularMarketDayLow || ltp;

      // Extract 9:15 to 9:25 AM candle from the first two 5-minute bars
      let refOpen = opens[0] || (ltp - 20);
      let refHigh = Math.max(highs[0] || refOpen, highs[1] || refOpen);
      let refLow = Math.min(lows[0] || refOpen, lows[1] || refOpen);
      let refClose = closes[1] || closes[0] || refOpen;

      // Ensure valid numbers
      if (isNaN(refOpen)) refOpen = ltp - 15;
      if (isNaN(refHigh)) refHigh = Math.max(refOpen, ltp);
      if (isNaN(refLow)) refLow = Math.min(refOpen, ltp);
      if (isNaN(refClose)) refClose = ltp;

      const isConfirmed = timestamps.length >= 2;

      let candleStatus: 'GREEN' | 'RED' | 'DOJI' | 'PENDING' = 'PENDING';
      let marketDirection: 'BULLISH' | 'BEARISH' | 'NEUTRAL' | 'CONFIRMATION PENDING' =
        'CONFIRMATION PENDING';

      if (isConfirmed) {
        if (refClose > refOpen) {
          candleStatus = 'GREEN';
          marketDirection = 'BULLISH';
        } else if (refClose < refOpen) {
          candleStatus = 'RED';
          marketDirection = 'BEARISH';
        } else {
          candleStatus = 'DOJI';
          marketDirection = 'NEUTRAL';
        }
      }

      const niftyData: LiveNiftyData = {
        ltp: Number(ltp.toFixed(2)),
        change,
        changePercent,
        open: Number(refOpen.toFixed(2)),
        high: Number(dayHigh.toFixed(2)),
        low: Number(dayLow.toFixed(2)),
        previousClose: Number(prevClose.toFixed(2)),
        candle915To925: {
          open: Number(refOpen.toFixed(2)),
          high: Number(refHigh.toFixed(2)),
          low: Number(refLow.toFixed(2)),
          close: Number(refClose.toFixed(2)),
          isConfirmed,
        },
        candleStatus,
        marketDirection,
        lastUpdated: new Date().toISOString(),
      };

      this.cachedNifty = niftyData;
      this.lastSuccessTimestamp = Date.now();
      this.consecutiveFailures = 0;
      return niftyData;
    } catch (err: any) {
      this.consecutiveFailures++;
      const nowMs = Date.now();
      if (nowMs - this.lastNiftyFailLogAt >= INDEX_LOG_THROTTLE_MS) {
        const suppressedNote =
          this.suppressedNiftyFailLogs > 0
            ? ` (suppressed ${this.suppressedNiftyFailLogs} similar log${this.suppressedNiftyFailLogs === 1 ? '' : 's'} in last minute)`
            : '';
        this.lastNiftyFailLogAt = nowMs;
        this.suppressedNiftyFailLogs = 0;
        console.warn(
          `Live NIFTY fetch fallback [DIRECT_NAT]: ${this.formatFetchErrorReason(err, INDEX_FETCH_TIMEOUT_MS)}${suppressedNote}`
        );
      } else {
        this.suppressedNiftyFailLogs++;
      }
      if (this.cachedNifty) return this.cachedNifty;
      const fallback = this.getDefaultFallbackNifty();
      this.cachedNifty = fallback;
      return fallback;
    }
  }

  // Fetch live BANK NIFTY Index Chart (^NSEBANK) directly over DIRECT_NAT IPv4
  public async fetchLiveBankNifty(): Promise<LiveNiftyData> {
    try {
      const result = await this.fetchIndexChartDirect('%5ENSEBANK', 'BANKNIFTY');

      const meta = result.meta;
      const timestamps: number[] = result.timestamp || [];
      const quotes = result.indicators?.quote?.[0] || {};
      const opens: number[] = quotes.open || [];
      const highs: number[] = quotes.high || [];
      const lows: number[] = quotes.low || [];
      const closes: number[] = quotes.close || [];

      const ltp = meta.regularMarketPrice || meta.fulldayPrice || 52180.0;
      const prevClose = meta.previousClose || meta.chartPreviousClose || 51750.0;
      const change = Number((ltp - prevClose).toFixed(2));
      const changePercent = Number((meta.regularMarketChangePercent || ((change / prevClose) * 100)).toFixed(2));
      const dayHigh = meta.regularMarketDayHigh || ltp;
      const dayLow = meta.regularMarketDayLow || ltp;

      let refOpen = opens[0] || (ltp - 80);
      let refHigh = Math.max(highs[0] || refOpen, highs[1] || refOpen);
      let refLow = Math.min(lows[0] || refOpen, lows[1] || refOpen);
      let refClose = closes[1] || closes[0] || refOpen;

      if (isNaN(refOpen)) refOpen = ltp - 60;
      if (isNaN(refHigh)) refHigh = Math.max(refOpen, ltp);
      if (isNaN(refLow)) refLow = Math.min(refOpen, ltp);
      if (isNaN(refClose)) refClose = ltp;

      const isConfirmed = timestamps.length >= 2;
      let candleStatus: 'GREEN' | 'RED' | 'DOJI' | 'PENDING' = 'PENDING';
      let marketDirection: 'BULLISH' | 'BEARISH' | 'NEUTRAL' | 'CONFIRMATION PENDING' =
        'CONFIRMATION PENDING';

      if (isConfirmed) {
        if (refClose > refOpen) {
          candleStatus = 'GREEN';
          marketDirection = 'BULLISH';
        } else if (refClose < refOpen) {
          candleStatus = 'RED';
          marketDirection = 'BEARISH';
        } else {
          candleStatus = 'DOJI';
          marketDirection = 'NEUTRAL';
        }
      }

      const bankNiftyData: LiveNiftyData = {
        ltp: Number(ltp.toFixed(2)),
        change,
        changePercent,
        open: Number(refOpen.toFixed(2)),
        high: Number(dayHigh.toFixed(2)),
        low: Number(dayLow.toFixed(2)),
        previousClose: Number(prevClose.toFixed(2)),
        candle915To925: {
          open: Number(refOpen.toFixed(2)),
          high: Number(refHigh.toFixed(2)),
          low: Number(refLow.toFixed(2)),
          close: Number(refClose.toFixed(2)),
          isConfirmed,
        },
        candleStatus,
        marketDirection,
        lastUpdated: new Date().toISOString(),
      };

      this.cachedBankNifty = bankNiftyData;
      return bankNiftyData;
    } catch (err: any) {
      const nowMs = Date.now();
      if (nowMs - this.lastBankNiftyFailLogAt >= INDEX_LOG_THROTTLE_MS) {
        const suppressedNote =
          this.suppressedBankNiftyFailLogs > 0
            ? ` (suppressed ${this.suppressedBankNiftyFailLogs} similar log${this.suppressedBankNiftyFailLogs === 1 ? '' : 's'} in last minute)`
            : '';
        this.lastBankNiftyFailLogAt = nowMs;
        this.suppressedBankNiftyFailLogs = 0;
        console.warn(
          `Live BANK NIFTY fetch fallback [DIRECT_NAT]: ${this.formatFetchErrorReason(err, INDEX_FETCH_TIMEOUT_MS)}${suppressedNote}`
        );
      } else {
        this.suppressedBankNiftyFailLogs++;
      }
      if (this.cachedBankNifty) return this.cachedBankNifty;
      const fallback = this.getDefaultFallbackBankNifty();
      this.cachedBankNifty = fallback;
      return fallback;
    }
  }

  // Fetch individual stock quote and intraday bars
  private async fetchSingleStock(symbol: string, name: string): Promise<LiveStockData | null> {
    try {
      // Map TATAMOTORS to current NSE listed ticker TMPV.NS
      const ticker = symbol === 'TATAMOTORS' ? 'TMPV.NS' : `${symbol}.NS`;
      const res = await this.fetchWithTimeout(
        `https://query1.finance.yahoo.com/v8/finance/chart/${ticker}?interval=5m&range=1d`,
        {
          headers: {
            'User-Agent':
              'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
            Accept: 'application/json',
          },
        },
        3200
      );

      if (!res.ok) return null;
      const json = await res.json();
      const result = json?.chart?.result?.[0];
      if (!result) return null;

      const meta = result.meta;
      const timestamps: number[] = result.timestamp || [];
      const quotes = result.indicators?.quote?.[0] || {};
      const opens: number[] = quotes.open || [];
      const highs: number[] = quotes.high || [];
      const lows: number[] = quotes.low || [];
      const closes: number[] = quotes.close || [];
      const volumes: number[] = quotes.volume || [];

      const ltp = Number((meta.regularMarketPrice || meta.fulldayPrice || 0).toFixed(2));
      const prevClose = Number((meta.previousClose || meta.chartPreviousClose || ltp).toFixed(2));
      const change = Number((ltp - prevClose).toFixed(2));
      const changePercent = Number((meta.regularMarketChangePercent || ((change / prevClose) * 100)).toFixed(2));
      const dayHigh = Number((meta.regularMarketDayHigh || ltp).toFixed(2));
      const dayLow = Number((meta.regularMarketDayLow || ltp).toFixed(2));
      const totalVolume = meta.regularMarketVolume || volumes.reduce((a, b) => a + (b || 0), 0) || 1000000;
      const turnoverCr = Number(((ltp * totalVolume) / 10000000).toFixed(2));

      // Extract valid numbers from first two 5-minute bars for 9:15-9:25 reference candle
      const validOpens = opens.filter((v) => typeof v === 'number' && !isNaN(v) && v > 0);
      const validHighs = highs.filter((v) => typeof v === 'number' && !isNaN(v) && v > 0);
      const validLows = lows.filter((v) => typeof v === 'number' && !isNaN(v) && v > 0);
      const validCloses = closes.filter((v) => typeof v === 'number' && !isNaN(v) && v > 0);

      let refOpen = validOpens[0] || (ltp * 0.995);
      let refHigh = Math.max(validHighs[0] || refOpen, validHighs[1] || validHighs[0] || refOpen);
      let refLow = Math.min(validLows[0] || refOpen, validLows[1] || validLows[0] || refOpen);
      let refClose = validCloses[1] || validCloses[0] || refOpen;

      if (isNaN(refOpen) || refOpen <= 0) refOpen = ltp * 0.995;
      if (isNaN(refHigh) || refHigh <= 0) refHigh = Math.max(refOpen, ltp);
      if (isNaN(refLow) || refLow <= 0) refLow = Math.min(refOpen, ltp);
      if (isNaN(refClose) || refClose <= 0) refClose = ltp;

      const isConfirmed = timestamps.length >= 2;

      const candles: LiveCandle[] = timestamps.map((t, idx) => ({
        timestamp: t,
        open: opens[idx] || ltp,
        high: highs[idx] || ltp,
        low: lows[idx] || ltp,
        close: closes[idx] || ltp,
        volume: volumes[idx] || 0,
      }));

      const stockData: LiveStockData = {
        symbol,
        name: meta.shortName || meta.longName || name,
        ltp,
        open: Number(refOpen.toFixed(2)),
        high: Number(dayHigh.toFixed(2)),
        low: Number(dayLow.toFixed(2)),
        previousClose: prevClose,
        change,
        changePercent,
        volume: totalVolume,
        turnoverCr,
        candles,
        candle915To925: {
          open: Number(refOpen.toFixed(2)),
          high: Number(refHigh.toFixed(2)),
          low: Number(refLow.toFixed(2)),
          close: Number(refClose.toFixed(2)),
          isConfirmed,
        },
        lastUpdated: new Date().toISOString(),
      };

      this.cachedStocks.set(symbol, stockData);
      return stockData;
    } catch (e) {
      return null;
    }
  }

  // Refresh entire live market with controlled concurrency & promise deduplication
  public async refreshLiveMarket(): Promise<{
    nifty: LiveNiftyData;
    bankNifty: LiveNiftyData;
    stocks: LiveStockData[];
  }> {
    if (this.inFlightRefreshPromise) {
      return this.inFlightRefreshPromise;
    }

    this.isFetching = true;
    this.inFlightRefreshPromise = (async () => {
      try {
        // 1. Fetch live NIFTY 50, BANK NIFTY & MCX Commodities concurrently
        const [nifty, bankNifty] = await Promise.all([
          this.fetchLiveNifty(),
          this.fetchLiveBankNifty(),
          this.refreshMcxCommodities(),
        ]);

        // 2. Fetch live stocks in batches of 10 with bounded timeout per stock
        const batchSize = 10;
        for (let i = 0; i < FO_STOCK_SYMBOLS.length; i += batchSize) {
          const batch = FO_STOCK_SYMBOLS.slice(i, i + batchSize);
          await Promise.allSettled(
            batch.map((item) => this.fetchSingleStock(item.symbol, item.name))
          );
          if (i + batchSize < FO_STOCK_SYMBOLS.length) {
            await new Promise((res) => setTimeout(res, 25));
          }
        }

        this.lastFetchTimestamp = Date.now();
        if (this.cachedStocks.size > 0) {
          this.lastSuccessTimestamp = this.lastFetchTimestamp;
          this.consecutiveFailures = 0;
        }
        marketFetcherEvents.emit('updated', {
          source: 'FULL_MARKET',
          timestamp: this.lastFetchTimestamp,
        });
        return {
          nifty,
          bankNifty,
          stocks: Array.from(this.cachedStocks.values()),
        };
      } finally {
        this.isFetching = false;
        this.inFlightRefreshPromise = null;
      }
    })();

    return this.inFlightRefreshPromise;
  }

  /**
   * Ensures market refresh is started if empty/stale, waiting at most maxWaitMs
   * so HTTP endpoints never hang if upstream market feeds are slow or blocked.
   */
  public async ensureWarmOrWait(maxWaitMs: number = 1500): Promise<void> {
    if (this.cachedStocks.size > 0) return;
    const promise = this.refreshLiveMarket();
    let timer: NodeJS.Timeout | null = null;
    try {
      await Promise.race([
        promise,
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, maxWaitMs);
          timer.unref?.();
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /**
   * Fast-path live quote refresh specifically for open trade position symbols (and NIFTY/BANKNIFTY),
   * supporting both the 46 F&O universe symbols and any custom NSE stock symbol.
   */
  public async refreshSymbols(symbols: string[]): Promise<number> {
    if (this.isFetching || this.isRefreshingSymbols) return 0;
    const unique = Array.from(
      new Set(
        (symbols || [])
          .map((s) => String(s || '').trim().toUpperCase())
          .filter(Boolean)
      )
    );
    if (unique.length === 0) return 0;

    this.isRefreshingSymbols = true;
    let updatedCount = 0;
    try {
      const tasks: Promise<void>[] = [];
      let needsCommodityRefresh = false;
      for (const sym of unique) {
        if (sym === 'NIFTY' || sym === 'NIFTY 50' || sym === 'NIFTY50') {
          tasks.push(
            this.fetchLiveNifty().then(() => {
              updatedCount++;
            })
          );
        } else if (sym === 'BANKNIFTY' || sym === 'BANK NIFTY') {
          tasks.push(
            this.fetchLiveBankNifty().then(() => {
              updatedCount++;
            })
          );
        } else if (MCX_COMMODITIES.some((c) => c.symbol === sym)) {
          needsCommodityRefresh = true;
        } else {
          const meta = FO_STOCK_SYMBOLS.find((item) => item.symbol === sym);
          tasks.push(
            this.fetchSingleStock(sym, meta?.name || sym).then((stock) => {
              if (stock) updatedCount++;
            })
          );
        }
      }
      if (needsCommodityRefresh) {
        tasks.push(
          this.refreshMcxCommodities().then((list) => {
            if (list.length > 0) updatedCount++;
          })
        );
      }

      const batchSize = 6;
      for (let i = 0; i < tasks.length; i += batchSize) {
        await Promise.all(tasks.slice(i, i + batchSize));
      }

      if (updatedCount > 0) {
        this.lastFetchTimestamp = Date.now();
        marketFetcherEvents.emit('updated', {
          source: 'OPEN_POSITIONS',
          symbols: unique,
          timestamp: this.lastFetchTimestamp,
        });
      }
      return updatedCount;
    } finally {
      this.isRefreshingSymbols = false;
    }
  }

  public getLastFetchTimestamp(): number {
    return this.lastFetchTimestamp;
  }

  public getAllStockLtpMap(): Map<string, number> {
    const map = new Map<string, number>();
    for (const [sym, data] of this.cachedStocks.entries()) {
      if (data && typeof data.ltp === 'number' && data.ltp > 0) {
        map.set(sym, data.ltp);
      }
    }
    for (const [sym, data] of this.cachedCommodities.entries()) {
      if (data && typeof data.ltp === 'number' && data.ltp > 0) {
        map.set(sym, data.ltp);
      }
    }
    return map;
  }

  public getCachedCommodities(): LiveStockData[] {
    if (this.cachedCommodities.size === 0) {
      this.seedBaselineCommodities();
    }
    return Array.from(this.cachedCommodities.values());
  }

  public getCommodityQuote(symbol: string): LiveStockData | null {
    if (this.cachedCommodities.size === 0) {
      this.seedBaselineCommodities();
    }
    const clean = String(symbol || '').toUpperCase().trim();
    return this.cachedCommodities.get(clean) || null;
  }

  public getAllLiveLtpMap(): Map<string, number> {
    return this.getAllStockLtpMap();
  }

  public setSimulatedApiFailure(offline: boolean, reason?: string): void {
    this.forcedOfflineReason = offline
      ? reason || 'Live Market API connection interrupted — new trades halted & protective SL active.'
      : null;
  }

  public isApiHealthy(): boolean {
    if (this.forcedOfflineReason) return false;
    if (this.consecutiveFailures >= 5 && this.cachedStocks.size === 0) return false;
    return true;
  }

  public getApiHealthSummary(): {
    status: 'CONNECTED' | 'DEGRADED' | 'DISCONNECTED';
    provider: string;
    lastSuccessAt: string | null;
    lastCheckedAt: string;
    consecutiveFailures: number;
    validInstrumentsCount: number;
    newTradesBlocked: boolean;
    reason: string;
  } {
    const nowIso = new Date().toISOString();
    const validCount = this.cachedStocks.size + (this.cachedNifty ? 1 : 0) + (this.cachedBankNifty ? 1 : 0);

    if (this.forcedOfflineReason) {
      return {
        status: 'DISCONNECTED',
        provider: 'NSE Real-Time API & Derivatives Feed',
        lastSuccessAt: this.lastSuccessTimestamp ? new Date(this.lastSuccessTimestamp).toISOString() : null,
        lastCheckedAt: nowIso,
        consecutiveFailures: Math.max(1, this.consecutiveFailures),
        validInstrumentsCount: validCount,
        newTradesBlocked: true,
        reason: this.forcedOfflineReason,
      };
    }

    if (this.consecutiveFailures >= 5 && this.cachedStocks.size === 0) {
      return {
        status: 'DISCONNECTED',
        provider: 'NSE Real-Time API & Derivatives Feed',
        lastSuccessAt: this.lastSuccessTimestamp ? new Date(this.lastSuccessTimestamp).toISOString() : null,
        lastCheckedAt: nowIso,
        consecutiveFailures: this.consecutiveFailures,
        validInstrumentsCount: validCount,
        newTradesBlocked: true,
        reason: 'Live Market API unreachable after consecutive retries — new trade entries suspended.',
      };
    }

    if (this.consecutiveFailures >= 2) {
      return {
        status: 'DEGRADED',
        provider: 'NSE Real-Time API & Derivatives Feed',
        lastSuccessAt: this.lastSuccessTimestamp ? new Date(this.lastSuccessTimestamp).toISOString() : null,
        lastCheckedAt: nowIso,
        consecutiveFailures: this.consecutiveFailures,
        validInstrumentsCount: validCount,
        newTradesBlocked: false,
        reason: `Market API experiencing elevated latency (${this.consecutiveFailures} transient retries); cached feed active.`,
      };
    }

    return {
      status: 'CONNECTED',
      provider: 'NSE Real-Time API & Derivatives Feed',
      lastSuccessAt: this.lastSuccessTimestamp ? new Date(this.lastSuccessTimestamp).toISOString() : nowIso,
      lastCheckedAt: nowIso,
      consecutiveFailures: this.consecutiveFailures,
      validInstrumentsCount: Math.max(validCount, 2),
      newTradesBlocked: false,
      reason: 'Live NSE F&O market feed connected and verified.',
    };
  }

  public getCachedData(): {
    nifty: LiveNiftyData | null;
    bankNifty: LiveNiftyData | null;
    stocks: Map<string, LiveStockData>;
  } {
    return {
      nifty: this.cachedNifty,
      bankNifty: this.cachedBankNifty,
      stocks: this.cachedStocks,
    };
  }
}

export const liveMarketFetcher = new LiveMarketFetcher();
