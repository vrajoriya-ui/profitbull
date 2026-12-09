import type {
  BrokerMarketDataConfigPublic,
  BrokerMarketDataProvider,
  NseOptionChainSnapshot,
  NseOptionChainStrikeData,
  OptionChainSegment,
} from '../src/types/scanner.js';
import { getDb } from './db.js';
import { decryptSensitivePayload, encryptSensitivePayload } from './security.js';
import { angelBrokerService } from './angelBrokerService.js';
import { subscriptionService } from './subscriptionService.js';

const VALID_PROVIDERS = new Set<BrokerMarketDataProvider>([
  'ANGEL_ONE',
  'DHAN',
  'KITE_CONNECT',
  'UPSTOX',
  'PUBLIC_ONLY',
]);

const ALLOWED_BROKER_HOSTS = new Set<string>([
  'api.dhan.co',
  'api.kite.trade',
  'api.upstox.com',
]);

// Official Dhan underlying security IDs for primary NSE Indices
const DHAN_INDEX_SECURITY_IDS: Record<string, { scripId: number; seg: string }> = {
  NIFTY: { scripId: 13, seg: 'IDX_I' },
  BANKNIFTY: { scripId: 25, seg: 'IDX_I' },
  FINNIFTY: { scripId: 27, seg: 'IDX_I' },
  MIDCPNIFTY: { scripId: 442, seg: 'IDX_I' },
};

// Official Upstox instrument keys for primary NSE Indices
const UPSTOX_INDEX_KEYS: Record<string, string> = {
  NIFTY: 'NSE_INDEX|Nifty 50',
  BANKNIFTY: 'NSE_INDEX|Nifty Bank',
  FINNIFTY: 'NSE_INDEX|Nifty Fin Service',
  MIDCPNIFTY: 'NSE_INDEX|NIFTY MID SELECT',
};

interface BrokerMarketDataRow {
  id: number;
  provider: string;
  enabled: number;
  client_id_encrypted: string | null;
  api_key_encrypted: string | null;
  access_token_encrypted: string | null;
  updated_by: string;
  updated_at: string;
}

export interface DecryptedBrokerMarketDataConfig {
  provider: BrokerMarketDataProvider;
  enabled: boolean;
  clientId: string | null;
  apiKey: string | null;
  accessToken: string | null;
  updatedBy: string;
  updatedAt: string | null;
}

function maskSecret(raw: string | null): string | null {
  if (!raw) return null;
  const clean = raw.trim();
  if (!clean) return null;
  if (clean.length <= 4) return '****';
  return `${clean.slice(0, 2)}****${clean.slice(-4)}`;
}

function safeDecrypt(cipher: string | null): string | null {
  if (!cipher) return null;
  try {
    return decryptSensitivePayload(cipher);
  } catch {
    return null;
  }
}

class BrokerMarketDataService {
  private schemaReady = false;

  private ensureSchema(): void {
    if (this.schemaReady) return;
    const db = getDb();
    db.exec(`
      CREATE TABLE IF NOT EXISTS Broker_Market_Data_Config (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        provider TEXT NOT NULL DEFAULT 'ANGEL_ONE',
        enabled INTEGER NOT NULL DEFAULT 1,
        client_id_encrypted TEXT,
        api_key_encrypted TEXT,
        access_token_encrypted TEXT,
        updated_by TEXT NOT NULL DEFAULT 'system',
        updated_at TEXT NOT NULL
      );
    `);

    const row = db
      .prepare('SELECT id FROM Broker_Market_Data_Config WHERE id = 1')
      .get() as { id?: number } | undefined;

    if (!row) {
      db.prepare(
        `INSERT INTO Broker_Market_Data_Config
         (id, provider, enabled, client_id_encrypted, api_key_encrypted, access_token_encrypted, updated_by, updated_at)
         VALUES (1, 'ANGEL_ONE', 1, NULL, NULL, NULL, 'system', ?)`
      ).run(new Date().toISOString());
    }

    this.schemaReady = true;
  }

  private assertOfficialBrokerUrl(urlStr: string): URL {
    const parsed = new URL(urlStr);
    if (parsed.protocol !== 'https:' || !ALLOWED_BROKER_HOSTS.has(parsed.hostname.toLowerCase())) {
      throw new Error(`Disallowed broker API host: ${parsed.hostname}`);
    }
    return parsed;
  }

  private async fetchBrokerJson(
    urlStr: string,
    init: { method?: 'GET' | 'POST'; headers: Record<string, string>; body?: string },
    timeoutMs = 7000
  ): Promise<{ ok: boolean; status: number; json: any | null }> {
    this.assertOfficialBrokerUrl(urlStr);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    timer.unref?.();
    try {
      const res = await fetch(urlStr, {
        method: init.method || 'GET',
        headers: init.headers,
        body: init.body,
        signal: controller.signal,
      });
      const text = await res.text();
      let json: any = null;
      try {
        json = text ? JSON.parse(text) : null;
      } catch {
        json = null;
      }
      return { ok: res.ok, status: res.status, json };
    } finally {
      clearTimeout(timer);
    }
  }

  public getInternalConfig(): DecryptedBrokerMarketDataConfig {
    this.ensureSchema();
    const db = getDb();
    const row = db
      .prepare('SELECT * FROM Broker_Market_Data_Config WHERE id = 1')
      .get() as unknown as BrokerMarketDataRow | undefined;

    if (!row) {
      return {
        provider: 'ANGEL_ONE',
        enabled: true,
        clientId: null,
        apiKey: null,
        accessToken: null,
        updatedBy: 'system',
        updatedAt: null,
      };
    }

    const provider: BrokerMarketDataProvider = VALID_PROVIDERS.has(
      row.provider as BrokerMarketDataProvider
    )
      ? (row.provider as BrokerMarketDataProvider)
      : 'ANGEL_ONE';

    return {
      provider,
      enabled: Boolean(row.enabled),
      clientId: safeDecrypt(row.client_id_encrypted),
      apiKey: safeDecrypt(row.api_key_encrypted),
      accessToken: safeDecrypt(row.access_token_encrypted),
      updatedBy: String(row.updated_by || 'system'),
      updatedAt: row.updated_at ? String(row.updated_at) : null,
    };
  }

  public getPublicConfig(): BrokerMarketDataConfigPublic {
    const internal = this.getInternalConfig();
    const angelStatus = angelBrokerService.getStatus();
    const angelSessionActive = Boolean(
      angelStatus.isConnected && angelStatus.isRealSessionAuthenticated
    );

    const priorityOrder: string[] = [];
    if (internal.enabled && internal.provider !== 'PUBLIC_ONLY') {
      if (internal.provider === 'ANGEL_ONE') {
        priorityOrder.push('Angel One SmartAPI (NFO + MCX Primary)');
      } else if (internal.provider === 'DHAN') {
        priorityOrder.push('Dhan HQ Market Data API (Primary)');
        if (angelSessionActive) priorityOrder.push('Angel One SmartAPI (Secondary)');
      } else if (internal.provider === 'KITE_CONNECT') {
        priorityOrder.push('Kite Connect API (Primary)');
        if (angelSessionActive) priorityOrder.push('Angel One SmartAPI (Secondary)');
      } else if (internal.provider === 'UPSTOX') {
        priorityOrder.push('Upstox Market Data API (Primary)');
        if (angelSessionActive) priorityOrder.push('Angel One SmartAPI (Secondary)');
      }
    } else if (angelSessionActive) {
      priorityOrder.push('Angel One SmartAPI (Active Session)');
    }
    priorityOrder.push('Public Exchange Option Chain (NSE / MCX Cookie Session)');
    priorityOrder.push('Last Traded EOD Snapshot (After-Hours Only, Orders Disabled)');

    return {
      provider: internal.provider,
      enabled: internal.enabled,
      clientIdMasked: maskSecret(internal.clientId),
      apiKeyMasked: maskSecret(internal.apiKey),
      hasAccessToken: Boolean(internal.accessToken),
      angelSessionActive,
      priorityOrder,
      updatedBy: internal.updatedBy,
      updatedAt: internal.updatedAt,
    };
  }

  public updateConfig(params: {
    provider?: BrokerMarketDataProvider;
    enabled?: boolean;
    clientId?: string | null;
    apiKey?: string | null;
    accessToken?: string | null;
    clearCredentials?: boolean;
    actorEmail: string;
    ipAddress?: string;
  }): BrokerMarketDataConfigPublic {
    this.ensureSchema();
    const current = this.getInternalConfig();

    const nextProvider: BrokerMarketDataProvider =
      params.provider && VALID_PROVIDERS.has(params.provider)
        ? params.provider
        : current.provider;
    const nextEnabled = typeof params.enabled === 'boolean' ? params.enabled : current.enabled;

    let nextClientId = current.clientId;
    let nextApiKey = current.apiKey;
    let nextAccessToken = current.accessToken;

    if (params.clearCredentials) {
      nextClientId = null;
      nextApiKey = null;
      nextAccessToken = null;
    } else {
      if (typeof params.clientId === 'string' && params.clientId.trim()) {
        nextClientId = params.clientId.trim().slice(0, 128);
      }
      if (typeof params.apiKey === 'string' && params.apiKey.trim()) {
        nextApiKey = params.apiKey.trim().slice(0, 256);
      }
      if (typeof params.accessToken === 'string' && params.accessToken.trim()) {
        nextAccessToken = params.accessToken.trim().slice(0, 2048);
      }
    }

    const nowIso = new Date().toISOString();
    const cleanActor = String(params.actorEmail || 'admin').trim().slice(0, 120);
    const db = getDb();
    db.prepare(
      `UPDATE Broker_Market_Data_Config
       SET provider = ?,
           enabled = ?,
           client_id_encrypted = ?,
           api_key_encrypted = ?,
           access_token_encrypted = ?,
           updated_by = ?,
           updated_at = ?
       WHERE id = 1`
    ).run(
      nextProvider,
      nextEnabled ? 1 : 0,
      nextClientId ? encryptSensitivePayload(nextClientId) : null,
      nextApiKey ? encryptSensitivePayload(nextApiKey) : null,
      nextAccessToken ? encryptSensitivePayload(nextAccessToken) : null,
      cleanActor,
      nowIso
    );

    try {
      subscriptionService.logAudit({
        actorEmail: cleanActor,
        actorRole: 'ADMIN',
        action: 'BROKER_MARKET_DATA_CONFIG_UPDATED',
        targetEmail: null,
        entityType: 'Broker_Market_Data_Config',
        entityId: '1',
        details: {
          provider: nextProvider,
          enabled: nextEnabled,
          hasClientId: Boolean(nextClientId),
          hasApiKey: Boolean(nextApiKey),
          hasAccessToken: Boolean(nextAccessToken),
          cleared: Boolean(params.clearCredentials),
        },
        ipAddress: params.ipAddress,
      });
    } catch {
      // Non-fatal audit fallback
    }

    return this.getPublicConfig();
  }

  /**
   * Attempts to fetch a live option chain snapshot via configured third-party Broker APIs
   * (Dhan HQ, Upstox, Kite Connect). Returns null if credentials are inactive or symbol unsupported,
   * allowing the caller to fall back cleanly to Angel One SmartAPI or official NSE/MCX endpoints.
   */
  public async fetchThirdPartyBrokerOptionChain(params: {
    symbol: string;
    isIndex: boolean;
    segment: OptionChainSegment;
    exchange: 'NFO' | 'MCX';
    lotSize: number;
    spotPriceHint?: number;
    spotChangePctHint?: number;
  }): Promise<NseOptionChainSnapshot | null> {
    const cfg = this.getInternalConfig();
    if (!cfg.enabled || cfg.provider === 'PUBLIC_ONLY' || cfg.provider === 'ANGEL_ONE') {
      return null;
    }

    if (cfg.provider === 'DHAN') {
      return this.fetchFromDhan(cfg, params);
    }
    if (cfg.provider === 'UPSTOX') {
      return this.fetchFromUpstox(cfg, params);
    }
    if (cfg.provider === 'KITE_CONNECT') {
      return this.fetchFromKiteConnect(cfg, params);
    }
    return null;
  }

  private async fetchFromDhan(
    cfg: DecryptedBrokerMarketDataConfig,
    params: {
      symbol: string;
      isIndex: boolean;
      segment: OptionChainSegment;
      exchange: 'NFO' | 'MCX';
      lotSize: number;
      spotPriceHint?: number;
      spotChangePctHint?: number;
    }
  ): Promise<NseOptionChainSnapshot | null> {
    if (!cfg.accessToken || !cfg.clientId) return null;
    const mapping = DHAN_INDEX_SECURITY_IDS[params.symbol];
    if (!mapping) return null;

    try {
      // 1. Fetch expiry list from Dhan v2 Option Chain API
      const expRes = await this.fetchBrokerJson('https://api.dhan.co/v2/optionchain/expirylist', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'access-token': cfg.accessToken,
          'client-id': cfg.clientId,
        },
        body: JSON.stringify({
          UnderlyingScrip: mapping.scripId,
          UnderlyingSeg: mapping.seg,
        }),
      });
      const expiries: string[] = Array.isArray(expRes.json?.data)
        ? expRes.json.data.map((d: any) => String(d)).filter(Boolean)
        : [];
      const activeExpiry = expiries[0];
      if (!activeExpiry) return null;

      // 2. Fetch live option chain for nearest expiry
      const chainRes = await this.fetchBrokerJson('https://api.dhan.co/v2/optionchain', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'access-token': cfg.accessToken,
          'client-id': cfg.clientId,
        },
        body: JSON.stringify({
          UnderlyingScrip: mapping.scripId,
          UnderlyingSeg: mapping.seg,
          Expiry: activeExpiry,
        }),
      });

      const data = chainRes.json?.data;
      const spotPrice = Number(data?.last_price ?? params.spotPriceHint ?? 0);
      const oc = data?.oc;
      if (!oc || typeof oc !== 'object' || !Number.isFinite(spotPrice) || spotPrice <= 0) {
        return null;
      }

      const strikes: NseOptionChainStrikeData[] = [];
      for (const [strikeKey, pair] of Object.entries<any>(oc)) {
        const strikePrice = Number(strikeKey);
        if (!Number.isFinite(strikePrice) || strikePrice <= 0) continue;
        for (const [legKey, optType] of [
          ['ce', 'CE'],
          ['pe', 'PE'],
        ] as const) {
          const leg = pair?.[legKey];
          if (!leg) continue;
          const ltp = Number(leg.last_price ?? 0);
          if (!Number.isFinite(ltp) || ltp <= 0) continue;
          const prevClose = Number(leg.previous_close_price ?? ltp);
          const change = ltp - prevClose;
          const changePct = prevClose > 0 ? (change / prevClose) * 100 : 0;
          const oi = Math.max(0, Number(leg.oi ?? 0));
          const prevOi = Math.max(0, Number(leg.previous_oi ?? oi));
          const oiChange = oi - prevOi;
          const oiChangePct = prevOi > 0 ? (oiChange / prevOi) * 100 : 0;

          strikes.push({
            symbol: params.symbol,
            expiryDate: activeExpiry,
            strikePrice,
            optionType: optType,
            tradingsymbol: `${params.symbol}${activeExpiry.replace(/-/g, '')}${strikePrice}${optType}`,
            symboltoken: leg.security_id ? String(leg.security_id) : null,
            lotSize: params.lotSize,
            ltp: Number(ltp.toFixed(2)),
            change: Number(change.toFixed(2)),
            changePercent: Number(changePct.toFixed(2)),
            volume: Math.max(0, Math.round(Number(leg.volume ?? 0))),
            openInterest: Math.round(oi),
            changeInOpenInterest: Math.round(oiChange),
            pchangeInOpenInterest: Number(oiChangePct.toFixed(2)),
            bidPrice: Number(leg.top_bid_price ?? 0),
            askPrice: Number(leg.top_ask_price ?? 0),
            bidQty: Math.round(Number(leg.top_bid_quantity ?? 0)),
            askQty: Math.round(Number(leg.top_ask_quantity ?? 0)),
            impliedVolatility: Number(leg.implied_volatility ?? 0),
          });
        }
      }

      if (strikes.length === 0) return null;
      const spotChangePct = Number(params.spotChangePctHint || 0);
      return {
        symbol: params.symbol,
        isIndex: params.isIndex,
        segment: params.segment,
        exchange: params.exchange,
        isEodSnapshot: false,
        spotPrice: Number(spotPrice.toFixed(2)),
        spotChange: Number(((spotPrice * spotChangePct) / 100).toFixed(2)),
        spotChangePercent: Number(spotChangePct.toFixed(2)),
        expiryDates: expiries,
        activeExpiry,
        timestamp: new Date().toISOString(),
        fetchedAt: new Date().toISOString(),
        source: 'DHAN_LIVE',
        liveDataAvailable: true,
        error: null,
        strikes,
      };
    } catch {
      return null;
    }
  }

  private async fetchFromUpstox(
    cfg: DecryptedBrokerMarketDataConfig,
    params: {
      symbol: string;
      isIndex: boolean;
      segment: OptionChainSegment;
      exchange: 'NFO' | 'MCX';
      lotSize: number;
      spotPriceHint?: number;
      spotChangePctHint?: number;
    }
  ): Promise<NseOptionChainSnapshot | null> {
    if (!cfg.accessToken) return null;
    const instrumentKey = UPSTOX_INDEX_KEYS[params.symbol];
    if (!instrumentKey) return null;

    try {
      // Discover nearest expiry via Upstox option contract endpoint
      const contractsRes = await this.fetchBrokerJson(
        `https://api.upstox.com/v2/option/contract?instrument_key=${encodeURIComponent(instrumentKey)}`,
        {
          headers: {
            Accept: 'application/json',
            Authorization: `Bearer ${cfg.accessToken}`,
          },
        }
      );
      const contracts = Array.isArray(contractsRes.json?.data) ? contractsRes.json.data : [];
      const expiries: string[] = Array.from(
        new Set<string>(contracts.map((c: any) => String(c?.expiry || '')).filter(Boolean))
      ).sort();
      const activeExpiry = expiries[0];
      if (!activeExpiry) return null;

      const chainRes = await this.fetchBrokerJson(
        `https://api.upstox.com/v2/option/chain?instrument_key=${encodeURIComponent(instrumentKey)}&expiry_date=${encodeURIComponent(activeExpiry)}`,
        {
          headers: {
            Accept: 'application/json',
            Authorization: `Bearer ${cfg.accessToken}`,
          },
        }
      );
      const rows = Array.isArray(chainRes.json?.data) ? chainRes.json.data : [];
      if (rows.length === 0) return null;

      const spotPrice = Number(rows[0]?.underlying_spot_price ?? params.spotPriceHint ?? 0);
      if (!Number.isFinite(spotPrice) || spotPrice <= 0) return null;

      const strikes: NseOptionChainStrikeData[] = [];
      for (const row of rows) {
        const strikePrice = Number(row?.strike_price ?? 0);
        if (!Number.isFinite(strikePrice) || strikePrice <= 0) continue;
        for (const [legField, optType] of [
          ['call_options', 'CE'],
          ['put_options', 'PE'],
        ] as const) {
          const leg = row?.[legField];
          const md = leg?.market_data;
          if (!md) continue;
          const ltp = Number(md.ltp ?? 0);
          if (!Number.isFinite(ltp) || ltp <= 0) continue;
          const closePrice = Number(md.close_price ?? ltp);
          const change = ltp - closePrice;
          const changePct = closePrice > 0 ? (change / closePrice) * 100 : 0;
          const oi = Math.max(0, Number(md.oi ?? 0));
          const prevOi = Math.max(0, Number(md.prev_oi ?? oi));
          const oiChange = oi - prevOi;
          const oiChangePct = prevOi > 0 ? (oiChange / prevOi) * 100 : 0;

          strikes.push({
            symbol: params.symbol,
            expiryDate: activeExpiry,
            strikePrice,
            optionType: optType,
            tradingsymbol: String(
              leg?.instrument_key || `${params.symbol}${activeExpiry}${strikePrice}${optType}`
            ),
            symboltoken: leg?.instrument_key ? String(leg.instrument_key) : null,
            lotSize: params.lotSize,
            ltp: Number(ltp.toFixed(2)),
            change: Number(change.toFixed(2)),
            changePercent: Number(changePct.toFixed(2)),
            volume: Math.max(0, Math.round(Number(md.volume ?? 0))),
            openInterest: Math.round(oi),
            changeInOpenInterest: Math.round(oiChange),
            pchangeInOpenInterest: Number(oiChangePct.toFixed(2)),
            bidPrice: Number(md.bid_price ?? 0),
            askPrice: Number(md.ask_price ?? 0),
            bidQty: Math.round(Number(md.bid_qty ?? 0)),
            askQty: Math.round(Number(md.ask_qty ?? 0)),
            impliedVolatility: Number(leg?.option_greeks?.iv ?? 0),
          });
        }
      }

      if (strikes.length === 0) return null;
      const spotChangePct = Number(params.spotChangePctHint || 0);
      return {
        symbol: params.symbol,
        isIndex: params.isIndex,
        segment: params.segment,
        exchange: params.exchange,
        isEodSnapshot: false,
        spotPrice: Number(spotPrice.toFixed(2)),
        spotChange: Number(((spotPrice * spotChangePct) / 100).toFixed(2)),
        spotChangePercent: Number(spotChangePct.toFixed(2)),
        expiryDates: expiries,
        activeExpiry,
        timestamp: new Date().toISOString(),
        fetchedAt: new Date().toISOString(),
        source: 'UPSTOX_LIVE',
        liveDataAvailable: true,
        error: null,
        strikes,
      };
    } catch {
      return null;
    }
  }

  private async fetchFromKiteConnect(
    cfg: DecryptedBrokerMarketDataConfig,
    params: {
      symbol: string;
      isIndex: boolean;
      segment: OptionChainSegment;
      exchange: 'NFO' | 'MCX';
      lotSize: number;
      spotPriceHint?: number;
      spotChangePctHint?: number;
    }
  ): Promise<NseOptionChainSnapshot | null> {
    if (!cfg.apiKey || !cfg.accessToken) return null;
    if (!params.spotPriceHint || params.spotPriceHint <= 0) return null;

    // Kite Connect requires exact tradingsymbols from instruments master; resolve near-ATM via Angel master or fallback cleanly
    try {
      const step =
        params.symbol === 'NIFTY'
          ? 50
          : params.symbol === 'BANKNIFTY'
          ? 100
          : Math.max(10, Math.round((params.spotPriceHint * 0.01) / 10) * 10);
      const atm = Math.round(params.spotPriceHint / step) * step;
      const candidateStrikes = [-2, -1, 0, 1, 2].map((o) => atm + o * step);
      const resolved: Array<{
        strikePrice: number;
        optionType: 'CE' | 'PE';
        tradingsymbol: string;
        expiryDate: string;
      }> = [];

      for (const strike of candidateStrikes) {
        for (const optType of ['CE', 'PE'] as const) {
          const r = await angelBrokerService.resolveContractToken(
            `${params.symbol} ${strike} ${optType}`,
            params.exchange
          );
          if (r.resolved && r.tradingsymbol) {
            resolved.push({
              strikePrice: strike,
              optionType: optType,
              tradingsymbol: r.tradingsymbol,
              expiryDate: r.expiry || '',
            });
          }
        }
      }
      if (resolved.length === 0) return null;

      const query = resolved
        .map((c) => `i=${encodeURIComponent(`${params.exchange}:${c.tradingsymbol}`)}`)
        .join('&');
      const res = await this.fetchBrokerJson(`https://api.kite.trade/quote?${query}`, {
        headers: {
          'X-Kite-Version': '3',
          Authorization: `token ${cfg.apiKey}:${cfg.accessToken}`,
          Accept: 'application/json',
        },
      });
      const quotesMap = res.json?.data;
      if (!res.ok || !quotesMap || typeof quotesMap !== 'object') return null;

      const strikes: NseOptionChainStrikeData[] = [];
      for (const c of resolved) {
        const q = quotesMap[`${params.exchange}:${c.tradingsymbol}`];
        if (!q || !Number(q.last_price)) continue;
        const ltp = Number(q.last_price);
        const close = Number(q.ohlc?.close ?? ltp);
        const change = ltp - close;
        const changePct = close > 0 ? (change / close) * 100 : 0;
        const oi = Math.max(0, Number(q.oi ?? 0));
        const oiHigh = Math.max(0, Number(q.oi_day_low ?? oi));
        const oiChange = oi - oiHigh;
        const oiChangePct = oiHigh > 0 ? (oiChange / oiHigh) * 100 : 0;
        const bid = Number(q.depth?.buy?.[0]?.price ?? 0);
        const ask = Number(q.depth?.sell?.[0]?.price ?? 0);

        strikes.push({
          symbol: params.symbol,
          expiryDate: c.expiryDate,
          strikePrice: c.strikePrice,
          optionType: c.optionType,
          tradingsymbol: c.tradingsymbol,
          symboltoken: q.instrument_token ? String(q.instrument_token) : null,
          lotSize: params.lotSize,
          ltp: Number(ltp.toFixed(2)),
          change: Number(change.toFixed(2)),
          changePercent: Number(changePct.toFixed(2)),
          volume: Math.max(0, Math.round(Number(q.volume ?? 0))),
          openInterest: Math.round(oi),
          changeInOpenInterest: Math.round(oiChange),
          pchangeInOpenInterest: Number(oiChangePct.toFixed(2)),
          bidPrice: Number(bid.toFixed(2)),
          askPrice: Number(ask.toFixed(2)),
          bidQty: Math.round(Number(q.depth?.buy?.[0]?.quantity ?? 0)),
          askQty: Math.round(Number(q.depth?.sell?.[0]?.quantity ?? 0)),
          impliedVolatility: 0,
        });
      }

      if (strikes.length === 0) return null;
      const expiries = Array.from(new Set(strikes.map((s) => s.expiryDate).filter(Boolean)));
      const spotChangePct = Number(params.spotChangePctHint || 0);
      return {
        symbol: params.symbol,
        isIndex: params.isIndex,
        segment: params.segment,
        exchange: params.exchange,
        isEodSnapshot: false,
        spotPrice: Number(params.spotPriceHint.toFixed(2)),
        spotChange: Number(((params.spotPriceHint * spotChangePct) / 100).toFixed(2)),
        spotChangePercent: Number(spotChangePct.toFixed(2)),
        expiryDates: expiries,
        activeExpiry: expiries[0] || null,
        timestamp: new Date().toISOString(),
        fetchedAt: new Date().toISOString(),
        source: 'KITE_CONNECT_LIVE',
        liveDataAvailable: true,
        error: null,
        strikes,
      };
    } catch {
      return null;
    }
  }
}

export const brokerMarketDataService = new BrokerMarketDataService();
