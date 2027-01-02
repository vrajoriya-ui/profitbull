export type GammaBlastIndexSymbol =
  | 'NIFTY'
  | 'BANKNIFTY'
  | 'FINNIFTY'
  | 'MIDCPNIFTY'
  | 'NIFTYNXT50'
  | 'SENSEX'
  | 'BANKEX'
  | 'SENSEX50';

export type GammaBlastExchangeGroup = 'NSE' | 'BSE';
export type GammaBlastExpiryCycle = 'WEEKLY' | 'MONTHLY';

export interface GammaBlastIndexMeta {
  key: GammaBlastIndexSymbol;
  label: string;
  shortLabel: string;
  exchangeGroup: GammaBlastExchangeGroup;
  optionExchange: 'NFO' | 'BFO';
  spotExchange: 'NSE' | 'BSE';
  spotToken: string;
  spotSymbol: string;
  strikeStep: number;
  defaultLotSize: number;
  hasWeekly: boolean;
  expiryWeekday: 2 | 4; // 2 = Tuesday (NSE), 4 = Thursday (BSE)
  scheduleLabel: string;
  liquidityRank: number; // Lower = higher priority on tied expiry dates
}

export const GAMMA_BLAST_NSE_INDICES: GammaBlastIndexSymbol[] = [
  'NIFTY',
  'BANKNIFTY',
  'FINNIFTY',
  'MIDCPNIFTY',
  'NIFTYNXT50',
];

export const GAMMA_BLAST_BSE_INDICES: GammaBlastIndexSymbol[] = [
  'SENSEX',
  'BANKEX',
  'SENSEX50',
];

export const GAMMA_BLAST_ALL_INDICES: GammaBlastIndexSymbol[] = [
  ...GAMMA_BLAST_NSE_INDICES,
  ...GAMMA_BLAST_BSE_INDICES,
];

export const GAMMA_BLAST_INDEX_META: Record<GammaBlastIndexSymbol, GammaBlastIndexMeta> = {
  NIFTY: {
    key: 'NIFTY',
    label: 'NIFTY',
    shortLabel: 'NIFTY',
    exchangeGroup: 'NSE',
    optionExchange: 'NFO',
    spotExchange: 'NSE',
    spotToken: '99926000',
    spotSymbol: 'NIFTY',
    strikeStep: 50,
    defaultLotSize: 75,
    hasWeekly: true,
    expiryWeekday: 2,
    scheduleLabel: 'Weekly Tue • Last Tue',
    liquidityRank: 1,
  },
  BANKNIFTY: {
    key: 'BANKNIFTY',
    label: 'BANKNIFTY',
    shortLabel: 'BNF',
    exchangeGroup: 'NSE',
    optionExchange: 'NFO',
    spotExchange: 'NSE',
    spotToken: '99926009',
    spotSymbol: 'BANKNIFTY',
    strikeStep: 100,
    defaultLotSize: 30,
    hasWeekly: false,
    expiryWeekday: 2,
    scheduleLabel: 'Monthly • Last Tue',
    liquidityRank: 2,
  },
  FINNIFTY: {
    key: 'FINNIFTY',
    label: 'FINNIFTY',
    shortLabel: 'FIN',
    exchangeGroup: 'NSE',
    optionExchange: 'NFO',
    spotExchange: 'NSE',
    spotToken: '99926037',
    spotSymbol: 'Nifty Fin Service',
    strikeStep: 50,
    defaultLotSize: 65,
    hasWeekly: false,
    expiryWeekday: 2,
    scheduleLabel: 'Monthly • Last Tue',
    liquidityRank: 3,
  },
  MIDCPNIFTY: {
    key: 'MIDCPNIFTY',
    label: 'MIDCPNIFTY',
    shortLabel: 'MID',
    exchangeGroup: 'NSE',
    optionExchange: 'NFO',
    spotExchange: 'NSE',
    spotToken: '99926074',
    spotSymbol: 'NIFTY MID SELECT',
    strikeStep: 25,
    defaultLotSize: 120,
    hasWeekly: false,
    expiryWeekday: 2,
    scheduleLabel: 'Monthly • Last Tue',
    liquidityRank: 4,
  },
  NIFTYNXT50: {
    key: 'NIFTYNXT50',
    label: 'NIFTYNXT50',
    shortLabel: 'NXT50',
    exchangeGroup: 'NSE',
    optionExchange: 'NFO',
    spotExchange: 'NSE',
    spotToken: '99926013',
    spotSymbol: 'Nifty Next 50',
    strikeStep: 100,
    defaultLotSize: 25,
    hasWeekly: false,
    expiryWeekday: 2,
    scheduleLabel: 'Monthly • Last Tue',
    liquidityRank: 5,
  },
  SENSEX: {
    key: 'SENSEX',
    label: 'SENSEX',
    shortLabel: 'SNX',
    exchangeGroup: 'BSE',
    optionExchange: 'BFO',
    spotExchange: 'BSE',
    spotToken: '99919000',
    spotSymbol: 'SENSEX',
    strikeStep: 100,
    defaultLotSize: 20,
    hasWeekly: true,
    expiryWeekday: 4,
    scheduleLabel: 'Weekly Thu • Last Thu',
    liquidityRank: 1,
  },
  BANKEX: {
    key: 'BANKEX',
    label: 'BANKEX',
    shortLabel: 'BKX',
    exchangeGroup: 'BSE',
    optionExchange: 'BFO',
    spotExchange: 'BSE',
    spotToken: '99919012',
    spotSymbol: 'BANKEX',
    strikeStep: 100,
    defaultLotSize: 30,
    hasWeekly: false,
    expiryWeekday: 4,
    scheduleLabel: 'Monthly • Last Thu',
    liquidityRank: 2,
  },
  SENSEX50: {
    key: 'SENSEX50',
    label: 'SENSEX 50',
    shortLabel: 'SNX50',
    exchangeGroup: 'BSE',
    optionExchange: 'BFO',
    spotExchange: 'BSE',
    spotToken: '99919082',
    spotSymbol: 'SNSX50',
    strikeStep: 50,
    defaultLotSize: 60,
    hasWeekly: false,
    expiryWeekday: 4,
    scheduleLabel: 'Monthly • Last Thu',
    liquidityRank: 3,
  },
};

export interface GammaBlastSymbolsConfig {
  NIFTY: boolean;
  BANKNIFTY: boolean;
  FINNIFTY: boolean;
  MIDCPNIFTY: boolean;
  NIFTYNXT50: boolean;
  SENSEX: boolean;
  BANKEX: boolean;
  SENSEX50: boolean;
}

export const DEFAULT_GAMMA_BLAST_SYMBOLS: GammaBlastSymbolsConfig = {
  NIFTY: true,
  BANKNIFTY: false,
  FINNIFTY: false,
  MIDCPNIFTY: false,
  NIFTYNXT50: false,
  SENSEX: true,
  BANKEX: false,
  SENSEX50: false,
};

export interface GammaBlastConfig {
  enabled: boolean; // default: false (fail-closed on startup)
  symbols: GammaBlastSymbolsConfig;
  autoSelectNearestExpiry: boolean; // default: true
  activeTargetIndex: string; // computed/updated automatically by engine
  activeTargetExpiry: string; // YYYY-MM-DD (IST), computed from Angel One SmartAPI master
  lots: number; // default: 1 (isolated Gamma Blast lot size; ignores global lots)
  maxDailyAttempts: number; // default: 2
  dailyAttemptsUsed: number; // auto-reset daily at 09:00 IST
  lastResetIstDate: string; // YYYY-MM-DD (IST)
  timeWindowStart: string; // "13:15" IST
  timeWindowEnd: string; // "14:45" IST
  hardSquareOffTime: string; // "15:12" IST
  squeezeLookbackCandles: number; // default: 6
  volumeSpikeMultiplier: number; // default: 1.8
  entryBufferPercent: number; // default: 1.5
  gammaInitialSlPercent: number; // default: 25
  gammaBreakevenTriggerPercent: number; // default: 25
  gammaTrailStartPercent: number; // default: 50
  gammaTrailGapPercent: number; // default: 20
  statusMessage: string;
  liveLogs: string[];
  updatedBy?: string;
  updatedAt?: string;
}

export const DEFAULT_GAMMA_BLAST_CONFIG: GammaBlastConfig = {
  enabled: false,
  symbols: { ...DEFAULT_GAMMA_BLAST_SYMBOLS },
  autoSelectNearestExpiry: true,
  activeTargetIndex: 'NIFTY',
  activeTargetExpiry: '',
  lots: 1,
  maxDailyAttempts: 2,
  dailyAttemptsUsed: 0,
  lastResetIstDate: '',
  timeWindowStart: '13:15',
  timeWindowEnd: '14:45',
  hardSquareOffTime: '15:12',
  squeezeLookbackCandles: 6,
  volumeSpikeMultiplier: 1.8,
  entryBufferPercent: 1.5,
  gammaInitialSlPercent: 25,
  gammaBreakevenTriggerPercent: 25,
  gammaTrailStartPercent: 50,
  gammaTrailGapPercent: 20,
  statusMessage: 'STOPPED — Engine disabled (fail-closed default).',
  liveLogs: [],
};

export type GammaBlastTrailingStage = 'INITIAL_SL' | 'BREAKEVEN' | 'TRAILING';
export type GammaBlastPositionStatus = 'OPEN' | 'CLOSING' | 'CLOSED';

export interface GammaBlastPosition {
  id: string;
  strategyTag: 'GAMMA_BLAST';
  engineSource: 'GAMMA_BLAST_ENGINE';
  indexSymbol: GammaBlastIndexSymbol;
  exchange: 'NFO' | 'BFO';
  tradingsymbol: string;
  symboltoken: string;
  optionType: 'CE' | 'PE';
  strike: number;
  expiryRaw: string;
  dte: number;
  lots: number;
  lotSize: number;
  quantity: number;
  entryPrice: number;
  currentLtp: number;
  pnl: number;
  pnlPercent: number;
  initialSl: number;
  currentSl: number;
  peakProfit: number; // highest live unrealized profit in ₹ seen since entry
  peakProfitPercent: number; // highest live unrealized % seen since entry
  floorProfit: number | null; // locked-in ₹ profit floor (one-way upward ratchet)
  trailingStage: GammaBlastTrailingStage;
  status: GammaBlastPositionStatus;
  exitPrice: number | null;
  exitReason: string | null;
  orderId: string;
  exitOrderId?: string | null;
  slippageInr?: number | null;
  mfe?: number | null;
  mae?: number | null;
  istDate: string;
  openedAt: string;
  closedAt: string | null;
  updatedAt: string;
}

export interface GammaBlastCandle {
  timestamp: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface GammaBlastExpiryInfo {
  indexSymbol: GammaBlastIndexSymbol;
  exchange: 'NFO' | 'BFO';
  expiryRaw: string | null;
  expiryIso: string | null; // YYYY-MM-DD (IST)
  expiryMs: number | null;
  dte: number | null;
  isTodayExpiry: boolean;
  expiryCycle: GammaBlastExpiryCycle;
  source: 'SCRIP_MASTER' | 'SCHEDULE_FALLBACK';
  strikeStep: number;
  lotSize: number;
  badgeText: string;
}

export interface GammaBlastScanSnapshot {
  indexSymbol: GammaBlastIndexSymbol;
  exchange: 'NFO' | 'BFO';
  expiryInfo: GammaBlastExpiryInfo;
  spotLtp: number | null;
  candidateSymbol: string | null;
  candidateOptionType: 'CE' | 'PE' | null;
  candidateStrike: number | null;
  squeezeLookback: number;
  squeezeRange: number;
  avgRange20: number;
  rangeRatio: number; // squeezeRange / avgRange20 (< 3.5 = squeezed)
  squeezeThresholdRatio: number; // 3.5
  isSqueezed: boolean;
  volumeCurrent: number;
  avgVolume20: number;
  volumeMultiplier: number; // volumeCurrent / avgVolume20 (>= threshold = spike)
  hasVolumeSpike: boolean;
  rangeHigh: number;
  rangeLow: number;
  lastClose: number;
  breakoutState: 'NONE' | 'BULLISH_CE' | 'BEARISH_PE';
  candles: GammaBlastCandle[];
  updatedAt: string;
}

export interface GammaBlastStatusResponse {
  success: boolean;
  config: GammaBlastConfig;
  engineState: 'SCANNING' | 'POSITION_OPEN' | 'WAITING_WINDOW' | 'HALTED' | 'STOPPED';
  isWithinWindow: boolean;
  istTime: string;
  istDate: string;
  activePosition: GammaBlastPosition | null;
  positions: GammaBlastPosition[];
  recentClosedPositions: GammaBlastPosition[];
  expiryMap: Record<GammaBlastIndexSymbol, GammaBlastExpiryInfo>;
  snapshots: Record<GammaBlastIndexSymbol, GammaBlastScanSnapshot>;
  selectedScanIndex: GammaBlastIndexSymbol;
  activeTargetExpiry: string;
  tiedTargetIndices: GammaBlastIndexSymbol[];
  sessionReady: boolean;
  lastTickAt: string | null;
  lastError: string | null;
}
