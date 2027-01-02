export type GammaBlastIndexSymbol = 'NIFTY' | 'BANKNIFTY' | 'SENSEX';

export interface GammaBlastSymbolsConfig {
  NIFTY: boolean;
  BANKNIFTY: boolean;
  SENSEX: boolean;
}

export interface GammaBlastConfig {
  enabled: boolean; // default: false (fail-closed on startup)
  symbols: GammaBlastSymbolsConfig;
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
  symbols: {
    NIFTY: true,
    BANKNIFTY: true,
    SENSEX: true,
  },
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
  expiryMs: number | null;
  dte: number | null;
  isTodayExpiry: boolean;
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
  sessionReady: boolean;
  lastTickAt: string | null;
  lastError: string | null;
}
