/**
 * NSE NFO & MCX Commodity F&O Option/Futures Pricing & ATM Strike Selection Utility
 * Bullish side: BUY CALL (CE) / BUY FUT
 * Bearish side: BUY PUT (PE) / SELL FUT
 */

export interface McxCommoditySpec {
  symbol: string;
  name: string;
  segment: 'ENERGY' | 'BULLION' | 'BASE_METALS';
  unitLabel: string;
  quoteUnit: string;
  contractMultiplier: number; // Units per 1 MCX lot for P&L & contract value
  strikeStep: number;
  supportsOptions: boolean;
  premiumRatio: number; // Approximate ATM option premium % of futures price
  defaultPriceInr: number;
}

export const MCX_COMMODITIES: McxCommoditySpec[] = [
  {
    symbol: 'CRUDEOIL',
    name: 'MCX Crude Oil (100 BBL)',
    segment: 'ENERGY',
    unitLabel: '100 BBL / Lot',
    quoteUnit: '₹/BBL',
    contractMultiplier: 100,
    strikeStep: 50,
    supportsOptions: true,
    premiumRatio: 0.024,
    defaultPriceInr: 6050,
  },
  {
    symbol: 'CRUDEOILM',
    name: 'MCX Crude Oil Mini (10 BBL)',
    segment: 'ENERGY',
    unitLabel: '10 BBL / Lot',
    quoteUnit: '₹/BBL',
    contractMultiplier: 10,
    strikeStep: 50,
    supportsOptions: true,
    premiumRatio: 0.024,
    defaultPriceInr: 6050,
  },
  {
    symbol: 'NATURALGAS',
    name: 'MCX Natural Gas (1250 mmBtu)',
    segment: 'ENERGY',
    unitLabel: '1250 mmBtu / Lot',
    quoteUnit: '₹/mmBtu',
    contractMultiplier: 1250,
    strikeStep: 5,
    supportsOptions: true,
    premiumRatio: 0.045,
    defaultPriceInr: 265,
  },
  {
    symbol: 'NATGASMINI',
    name: 'MCX Natural Gas Mini (250 mmBtu)',
    segment: 'ENERGY',
    unitLabel: '250 mmBtu / Lot',
    quoteUnit: '₹/mmBtu',
    contractMultiplier: 250,
    strikeStep: 5,
    supportsOptions: true,
    premiumRatio: 0.045,
    defaultPriceInr: 265,
  },
  {
    symbol: 'GOLD',
    name: 'MCX Gold (1 Kg)',
    segment: 'BULLION',
    unitLabel: '100 × 10g (1 Kg)',
    quoteUnit: '₹/10g',
    contractMultiplier: 100,
    strikeStep: 100,
    supportsOptions: true,
    premiumRatio: 0.012,
    defaultPriceInr: 77200,
  },
  {
    symbol: 'GOLDM',
    name: 'MCX Gold Mini (100g)',
    segment: 'BULLION',
    unitLabel: '10 × 10g (100g)',
    quoteUnit: '₹/10g',
    contractMultiplier: 10,
    strikeStep: 100,
    supportsOptions: true,
    premiumRatio: 0.012,
    defaultPriceInr: 77200,
  },
  {
    symbol: 'SILVER',
    name: 'MCX Silver (30 Kg)',
    segment: 'BULLION',
    unitLabel: '30 Kg / Lot',
    quoteUnit: '₹/Kg',
    contractMultiplier: 30,
    strikeStep: 250,
    supportsOptions: true,
    premiumRatio: 0.018,
    defaultPriceInr: 91250,
  },
  {
    symbol: 'SILVERM',
    name: 'MCX Silver Mini (5 Kg)',
    segment: 'BULLION',
    unitLabel: '5 Kg / Lot',
    quoteUnit: '₹/Kg',
    contractMultiplier: 5,
    strikeStep: 250,
    supportsOptions: true,
    premiumRatio: 0.018,
    defaultPriceInr: 91250,
  },
  {
    symbol: 'COPPER',
    name: 'MCX Copper (2.5 MT)',
    segment: 'BASE_METALS',
    unitLabel: '2500 Kg / Lot',
    quoteUnit: '₹/Kg',
    contractMultiplier: 2500,
    strikeStep: 5,
    supportsOptions: true,
    premiumRatio: 0.016,
    defaultPriceInr: 815,
  },
  {
    symbol: 'ZINC',
    name: 'MCX Zinc (5 MT)',
    segment: 'BASE_METALS',
    unitLabel: '5000 Kg / Lot',
    quoteUnit: '₹/Kg',
    contractMultiplier: 5000,
    strikeStep: 2.5,
    supportsOptions: true,
    premiumRatio: 0.018,
    defaultPriceInr: 282,
  },
];

const MCX_COMMODITY_MAP = new Map<string, McxCommoditySpec>(
  MCX_COMMODITIES.map((item) => [item.symbol, item])
);

export function getMcxCommoditySpec(symbol?: string | null): McxCommoditySpec | null {
  if (!symbol) return null;
  const clean = String(symbol).toUpperCase().trim();
  const base = clean.split(' ')[0];
  if (MCX_COMMODITY_MAP.has(base)) return MCX_COMMODITY_MAP.get(base) || null;
  // Also recognize formatted MCX broker tradingsymbols like CRUDEOIL19DEC266100CE or GOLDM05DEC26FUT
  for (const spec of MCX_COMMODITIES) {
    if (clean.startsWith(spec.symbol) && /^\d/.test(clean.slice(spec.symbol.length))) {
      return spec;
    }
  }
  return null;
}

export function isMcxCommoditySymbol(symbol?: string | null): boolean {
  return Boolean(getMcxCommoditySpec(symbol));
}

export function getExchangeForSymbol(symbol?: string | null): 'MCX' | 'NFO' {
  return isMcxCommoditySymbol(symbol) ? 'MCX' : 'NFO';
}

export const FO_LOT_SIZES: Record<string, number> = {
  NIFTY: 65,
  'NIFTY 50': 65,
  BANKNIFTY: 30,
  'BANK NIFTY': 30,
  FINNIFTY: 65,
  CRUDEOIL: 100,
  CRUDEOILM: 10,
  NATURALGAS: 1250,
  NATGASMINI: 250,
  GOLD: 100,
  GOLDM: 10,
  SILVER: 30,
  SILVERM: 5,
  COPPER: 2500,
  ZINC: 5000,
  RELIANCE: 500,
  HDFCBANK: 550,
  ICICIBANK: 700,
  INFY: 400,
  TCS: 175,
  TATAMOTORS: 1600,
  TMPV: 1600,
  SBIN: 750,
  BAJFINANCE: 125,
  BHARTIARTL: 475,
  LT: 150,
  AXISBANK: 625,
  MARUTI: 50,
  TATASTEEL: 2750,
  SUNPHARMA: 350,
  ITC: 1600,
  TITAN: 175,
  ADANIENT: 300,
  NTPC: 1500,
  KOTAKBANK: 400,
  HINDUNILVR: 300,
  COALINDIA: 2100,
  POWERGRID: 1800,
  ONGC: 3850,
  'M&M': 200,
  TECHM: 300,
  HCLTECH: 350,
  BAJAJFINSV: 250,
  JSWSTEEL: 675,
  WIPRO: 1500,
  ULTRACEMCO: 50,
  EICHERMOT: 150,
  HINDALCO: 1400,
  DRREDDY: 125,
  CIPLA: 650,
  APOLLOHOSP: 125,
  TRENT: 100,
  BEL: 2850,
  BHEL: 2625,
  VBL: 750,
  DLF: 825,
  HAL: 150,
  INDUSINDBK: 500,
  CHOLAFIN: 625,
  POLYCAB: 100,
  PERSISTENT: 100,
  COFORGE: 75,
  FEDERALBNK: 5000,
  CANBK: 6750,
  BANKBARODA: 2925,
  PNB: 8000,
  RECLTD: 1000,
  PFC: 1300,
  DIXON: 50,
  AUROPHARMA: 550,
  LTIM: 150,
  HEROMOTOCO: 150,
  TVSMOTOR: 250,
  VOLTAS: 600,
  HDFCLIFE: 1100,
  SBILIFE: 750,
};

const liveScripMasterLotSizes = new Map<string, number>();

/**
 * Sync official NSE NFO lot sizes downloaded from Angel One OpenAPIScripMaster.json
 * so every order quantity matches the broker's exact live lot size.
 */
export function updateLiveOptionLotSizes(entries: Map<string, number>): void {
  entries.forEach((lotsize, underlying) => {
    const clean = String(underlying || '').toUpperCase().trim();
    if (clean && Number.isFinite(lotsize) && lotsize > 0) {
      liveScripMasterLotSizes.set(clean, Math.floor(lotsize));
    }
  });
  const niftyLot = liveScripMasterLotSizes.get('NIFTY');
  if (niftyLot) liveScripMasterLotSizes.set('NIFTY 50', niftyLot);
  const bankNiftyLot = liveScripMasterLotSizes.get('BANKNIFTY');
  if (bankNiftyLot) liveScripMasterLotSizes.set('BANK NIFTY', bankNiftyLot);
  const tmpvLot = liveScripMasterLotSizes.get('TMPV');
  if (tmpvLot && !liveScripMasterLotSizes.has('TATAMOTORS')) {
    liveScripMasterLotSizes.set('TATAMOTORS', tmpvLot);
  }
}

/**
 * Returns the exchange strike interval step for an Indian index, stock, or MCX commodity.
 */
export function getStrikeStep(ltp: number, symbol?: string): number {
  if (!ltp || ltp <= 0) return 10;
  const cleanSym = (symbol || '').toUpperCase().trim();
  const mcxSpec = getMcxCommoditySpec(cleanSym);
  if (mcxSpec) {
    return mcxSpec.strikeStep;
  }
  if (cleanSym === 'NIFTY' || cleanSym === 'NIFTY 50' || cleanSym === 'FINNIFTY') {
    return 50;
  }
  if (cleanSym === 'BANKNIFTY' || cleanSym === 'BANK NIFTY') {
    return 100;
  }
  if (ltp < 100) return 2.5;
  if (ltp < 250) return 5;
  if (ltp < 500) return 10;
  if (ltp < 1000) return 20;
  if (ltp < 2500) return 50;
  if (ltp < 5000) return 100;
  if (ltp < 10000) return 100;
  return 250;
}

/**
 * Calculates the exact At-The-Money (ATM) strike price for an Indian index or stock
 * based on standard exchange strike interval steps.
 */
export function calculateATMStrike(ltp: number, symbol?: string): number {
  if (!ltp || ltp <= 0) return 100;
  const step = getStrikeStep(ltp, symbol);
  return Number((Math.round(ltp / step) * step).toFixed(step < 1 || !Number.isInteger(step) ? 1 : 0));
}

export interface ATMStrikeComparison {
  strikeStep: number;
  atmStrike: number;
  itmStrike: number;
  otmStrike: number;
  itmPremium: number;
  atmPremium: number;
  otmPremium: number;
  atmLeadsComparison: boolean;
}

/**
 * Computes live ATM strike along with 1 ITM and 1 OTM comparison strikes on the given CE/PE side
 * and realistic relative premiums so ATM gamma/liquidity leadership can be compared continuously.
 */
export function getATMStrikeComparison(
  ltp: number,
  symbol: string,
  optionType: 'CE' | 'PE'
): ATMStrikeComparison {
  const step = getStrikeStep(ltp, symbol);
  const atmStrike = calculateATMStrike(ltp, symbol);
  const decimals = step < 1 || !Number.isInteger(step) ? 1 : 0;
  const itmStrike = Number(
    (optionType === 'CE' ? Math.max(step, atmStrike - step) : atmStrike + step).toFixed(decimals)
  );
  const otmStrike = Number(
    (optionType === 'CE' ? atmStrike + step : Math.max(step, atmStrike - step)).toFixed(decimals)
  );
  const atmPremium = estimateATMOptionPremium(ltp, symbol);
  // 1-step ITM carries intrinsic value (~0.55–0.65 of step) + time value; 1-step OTM carries pure lower time value
  const itmPremium = Number((atmPremium + step * 0.58).toFixed(2));
  const otmPremium = Number(Math.max(1, atmPremium * 0.56).toFixed(2));
  // ATM offers optimal gamma-to-premium acceleration and tightest institutional spread vs 1-ITM & 1-OTM
  const atmLeadsComparison = atmPremium > 0 && itmPremium > atmPremium && otmPremium < atmPremium;
  return {
    strikeStep: step,
    atmStrike,
    itmStrike,
    otmStrike,
    itmPremium,
    atmPremium,
    otmPremium,
    atmLeadsComparison,
  };
}

/**
 * Returns the official market lot size (contract multiplier for P&L) for the index/stock/commodity derivative.
 * Prefers live Angel One Scrip Master lot size for NSE NFO; preserves MCX contract multipliers for Commodity F&O.
 */
export function getOptionLotSize(symbol: string, ltp: number = 1000): number {
  const cleanSym = symbol ? symbol.toUpperCase().trim() : '';
  const mcxSpec = getMcxCommoditySpec(cleanSym);
  if (mcxSpec) {
    return mcxSpec.contractMultiplier;
  }
  const liveLot = liveScripMasterLotSizes.get(cleanSym);
  if (liveLot && liveLot > 0) {
    return liveLot;
  }
  if (FO_LOT_SIZES[cleanSym]) {
    return FO_LOT_SIZES[cleanSym];
  }
  return Math.max(25, Math.round(500000 / Math.max(10, ltp) / 25) * 25);
}

/**
 * Realistic intraday ATM option premium estimation (approx 0.65% for indices, 2.2% for stocks, commodity-specific for MCX).
 */
export function estimateATMOptionPremium(ltp: number, symbol?: string): number {
  if (!ltp || ltp <= 0) return 10;
  const cleanSym = (symbol || '').toUpperCase().trim();
  const mcxSpec = getMcxCommoditySpec(cleanSym);
  if (mcxSpec) {
    return Number(Math.max(4, ltp * mcxSpec.premiumRatio).toFixed(2));
  }
  if (cleanSym === 'NIFTY' || cleanSym === 'NIFTY 50') {
    return Number(Math.max(45, ltp * 0.0062).toFixed(2));
  }
  if (cleanSym === 'BANKNIFTY' || cleanSym === 'BANK NIFTY') {
    return Number(Math.max(120, ltp * 0.0072).toFixed(2));
  }
  return Number((ltp * 0.022).toFixed(2));
}

export interface ATMContractDetails {
  strike: number;
  optionType: 'CE' | 'PE';
  contractSymbol: string;
  action: 'BUY CALL (CE)' | 'BUY PUT (PE)';
  premium: number;
  lotSize: number;
  lotValue: number;
}

/**
 * Formats complete ATM Option details for shortlisted stocks & indices.
 */
export function getATMContractDetails(
  symbol: string,
  ltp: number,
  bias: 'BULLISH' | 'BEARISH' | 'BUY_CALL' | 'BUY_PUT' | string
): ATMContractDetails {
  const strike = calculateATMStrike(ltp, symbol);
  const isBullish = bias === 'BULLISH' || bias === 'BUY_CALL' || bias.includes('CALL') || bias.includes('BULL');
  const optionType: 'CE' | 'PE' = isBullish ? 'CE' : 'PE';
  const action = isBullish ? 'BUY CALL (CE)' : 'BUY PUT (PE)';
  const contractSymbol = `${symbol} ${strike} ${optionType}`;
  const premium = estimateATMOptionPremium(ltp, symbol);
  const lotSize = getOptionLotSize(symbol, ltp);
  const lotValue = Number((premium * lotSize).toFixed(2));

  return {
    strike,
    optionType,
    contractSymbol,
    action,
    premium,
    lotSize,
    lotValue,
  };
}

export interface RiskRewardLevels {
  entryPrice: number;
  stopLossPrice: number;
  targetPrice: number;
  riskPerUnit: number;
  rewardPerUnit: number;
  riskRewardRatio: number;
}

/**
 * Automatically calculates Entry, Stop Loss, and Target using the configured Risk-Reward Ratio (default 1:2).
 */
export function calculateTradeRiskLevels(params: {
  entryPrice: number;
  side: 'BUY' | 'SELL';
  stopLossPct: number;
  riskRewardRatio?: number;
}): RiskRewardLevels {
  const entry = Math.max(0.5, Number(params.entryPrice || 0));
  const slPct = Math.max(1, Math.min(80, Number(params.stopLossPct || 15)));
  const rr = Math.max(1, Math.min(10, Number(params.riskRewardRatio || 2.0)));
  const riskPerUnit = Number(Math.max(0.25, entry * (slPct / 100)).toFixed(2));
  const rewardPerUnit = Number((riskPerUnit * rr).toFixed(2));

  if (params.side === 'SELL') {
    const stopLossPrice = Number((entry + riskPerUnit).toFixed(2));
    const targetPrice = Number(Math.max(0.05, entry - rewardPerUnit).toFixed(2));
    return {
      entryPrice: Number(entry.toFixed(2)),
      stopLossPrice,
      targetPrice,
      riskPerUnit,
      rewardPerUnit,
      riskRewardRatio: rr,
    };
  }

  const stopLossPrice = Number(Math.max(0.05, entry - riskPerUnit).toFixed(2));
  const targetPrice = Number((entry + rewardPerUnit).toFixed(2));
  return {
    entryPrice: Number(entry.toFixed(2)),
    stopLossPrice,
    targetPrice,
    riskPerUnit,
    rewardPerUnit,
    riskRewardRatio: rr,
  };
}

export interface FOChargesBreakdown {
  brokerage: number;
  stt: number;
  exchangeTxn: number;
  sebi: number;
  stampDuty: number;
  ipft: number;
  gst: number;
  total: number;
}

/**
 * Realistic NSE F&O Intraday Option statutory + brokerage charges calculator.
 * Ensures recovery mode tracks actual Net P&L after all charges.
 */
export function calculateFOCharges(params: {
  entryPrice: number;
  exitPrice: number;
  quantity: number;
  side: 'BUY' | 'SELL';
  isClosed?: boolean;
  exchange?: 'NFO' | 'MCX';
  contractType?: 'OPTION' | 'FUTURE';
}): FOChargesBreakdown {
  const qty = Math.max(0, Math.floor(Number(params.quantity || 0)));
  const entryVal = Math.max(0, Number(params.entryPrice || 0) * qty);
  const exitVal = Math.max(0, Number(params.exitPrice || 0) * qty);
  const isClosed = params.isClosed !== false;
  const isMcx = params.exchange === 'MCX';
  const isFuture = params.contractType === 'FUTURE';

  const buyVal = params.side === 'BUY' ? entryVal : isClosed ? exitVal : 0;
  const sellVal = params.side === 'SELL' ? entryVal : isClosed ? exitVal : 0;
  const turnover = buyVal + sellVal;

  const brokerage = isClosed ? 40 : 20; // ₹20 per executed order (Angel One / discount F&O standard)
  // MCX CTT: 0.01% on sell-side non-agri futures, 0.05% on sell-side commodity options; NSE STT: 0.1% options sell
  const stt = isMcx
    ? Number((sellVal * (isFuture ? 0.0001 : 0.0005)).toFixed(2))
    : Number((sellVal * 0.001).toFixed(2));
  const exchangeTxn = isMcx
    ? Number((turnover * (isFuture ? 0.000021 : 0.000418)).toFixed(2))
    : Number((turnover * 0.0003503).toFixed(2));
  const sebi = Number((turnover * 0.000001).toFixed(2)); // ₹10 / Cr
  const stampDuty = Number((buyVal * (isMcx ? 0.00002 : 0.00003)).toFixed(2));
  const ipft = isMcx ? 0 : Number((turnover * 0.000005).toFixed(2));
  const gst = Number(((brokerage + exchangeTxn + sebi) * 0.18).toFixed(2));

  const total = Number(
    (brokerage + stt + exchangeTxn + sebi + stampDuty + ipft + gst).toFixed(2)
  );

  return {
    brokerage,
    stt,
    exchangeTxn,
    sebi,
    stampDuty,
    ipft,
    gst,
    total,
  };
}
