export type NiftyCandleStatus = 'GREEN' | 'RED' | 'DOJI' | 'PENDING';
export type MarketSessionStatus = 'OPEN' | 'PRE_MARKET' | 'CLOSED' | 'WEEKEND';
export type OIQualification = 'QUALIFIED' | 'NOT QUALIFIED' | 'DATA UNAVAILABLE';
export type TradingBias = 'BULLISH WATCHLIST' | 'BEARISH WATCHLIST';
export type AlertType = 'BUY CALL BREAKOUT' | 'BUY PUT BREAKDOWN';

export interface StockQuote {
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
  
  // Derivatives / OI data
  oi: number; // in contracts or shares
  oiChange: number;
  oiChangePercent: number | null; // null if missing
  oiQualification: OIQualification;

  // Reference 10-min candle (9:15 - 9:25 AM IST)
  referenceCandle: {
    open: number;
    high: number;
    low: number;
    close: number;
    isConfirmed: boolean;
  };

  // Pipeline qualification flags
  step1GainerRank?: number;
  step1LoserRank?: number;
  step2PriceQualified: boolean;
  step3OiQualified: boolean;
  step4NiftyQualified: boolean;
  isFullyQualified: boolean;

  // Top 2 Ranking Score (based on Price Momentum, OI Change %, Volume)
  momentumScore: number;
  rankCategory?: 'BULLISH' | 'BEARISH';
  rankPosition?: number; // 1 or 2

  // Breakout live state
  breakoutStatus: 'NONE' | 'BUY_CALL_TRIGGERED' | 'BUY_PUT_TRIGGERED' | 'RESET_ARMED';
  lastBreakoutPrice?: number;
  lastBreakoutTime?: string;
  breakoutDistancePct?: number; // % above ref high or below ref low

  // ATM Option Metrics (Bullish: BUY CALL / Bearish: BUY PUT)
  atmStrike?: number;
  atmOptionType?: 'CE' | 'PE';
  atmContractSymbol?: string;
  atmEstimatedPremium?: number;
  lotSize?: number;
}

export interface Nifty50Data {
  ltp: number;
  change: number;
  changePercent: number;
  open: number;
  high: number;
  low: number;
  previousClose?: number;
  candle915To925: {
    open: number;
    high: number;
    low: number;
    close: number;
    isConfirmed: boolean;
  };
  candleStatus: NiftyCandleStatus;
  marketDirection: 'BULLISH' | 'BEARISH' | 'NEUTRAL' | 'CONFIRMATION PENDING';
}

export interface BreakoutAlert {
  id: string;
  symbol: string;
  name: string;
  type: AlertType;
  currentLtp: number;
  referenceLevel: number;
  breakoutPrice: number;
  changePercent: number;
  oiChangePercent: number;
  breakoutTime: string;
  isPriorityTop2: boolean;
  mode: 'LTP_INSTANT' | 'CANDLE_CONFIRMED';
  activeFlash: boolean;
}

export interface DailyPerformanceRecord {
  id: string;
  date: string;
  symbol: string;
  name: string;
  bias: TradingBias;
  alertType: AlertType;
  alertTime: string;
  alertPrice: number;
  referenceLevel: number;
  dayHigh: number;
  dayLow: number;
  maxFavorableGainPct: number;
  closePrice: number;
  quantity?: number;
  pnl?: number;
  outcome: 'TARGET HIT' | 'PARTIAL GAIN' | 'SCRATCH / STOP' | 'TRAILED';
}

export interface MarketSentimentData {
  ratio: number; // Top 10 Gainers Vol / Top 10 Losers Vol
  sentiment: 'STRONGLY BULLISH' | 'BULLISH' | 'NEUTRAL' | 'BEARISH' | 'STRONGLY BEARISH';
  gainersVolume: number;
  losersVolume: number;
  gainersPercentage: number;
  losersPercentage: number;
  gainersTurnoverCr: number;
  losersTurnoverCr: number;
  dominantSide: 'BUYERS' | 'SELLERS' | 'BALANCED';
}

export interface AlgoTradeOrder {
  id: string;
  symbol: string;
  name: string;
  side: 'BUY' | 'SELL'; // BUY for Call Breakout, SELL for Put Breakdown
  quantity: number;
  entryPrice: number;
  currentPrice: number;
  targetPrice: number;
  stopLossPrice: number;
  status: 'OPEN' | 'TARGET_HIT' | 'SL_HIT' | 'SQUARED_OFF' | 'MANUAL_EXIT';
  entryTime: string;
  exitTime?: string;
  exitPrice?: number;
  pnl: number; // in INR
  pnlPercent: number;
  matchedCriteria: string[];
  executionMode: 'PAPER_TRADING' | 'BROKER_LIVE';
  brokerOrderId?: string;
  brokerName?: string;
  symbolToken?: string;

  // ATM Option / Commodity F&O Contract Details
  instrumentType?: 'ATM_OPTION' | 'EQUITY';
  exchange?: 'NFO' | 'MCX' | 'NSE';
  optionType?: 'CE' | 'PE' | 'FUT'; // CE = Call Option, PE = Put Option, FUT = Commodity/Index Future
  strikePrice?: number; // ATM Strike (e.g. 1320)
  optionSymbol?: string; // Formatted symbol: e.g. "RELIANCE 1320 CE" or "TITAN 3500 PE"
  lotSize?: number;
  numberOfLots?: number;
  underlyingSpotPrice?: number;
  liveSpotPrice?: number;
  optionPremium?: number; // Entry option premium in ₹
  currentOptionPremium?: number; // Live option premium in ₹
  premiumTarget?: number; // Target price on option premium in ₹
  premiumStopLoss?: number; // Stop Loss price on option premium in ₹
  trailingHighWaterMark?: number; // Highest favorable premium/price achieved
  trailingStopActivated?: boolean; // True once trailing SL has stepped up to lock/protect gains
  profitProtectionTrailing?: boolean; // True when trailing under Daily Profit Protection Mode (max 10 pts)
  trailingDistancePoints?: number; // Current distance in points between live/peak price and trailing SL
  brokerSlOrderId?: string | null; // Angel One SmartAPI protective SL order ID
  brokerSlSyncedAt?: string | null; // Last timestamp SL was synced with Angel One SmartAPI
  brokerSlSyncStatus?: 'SYNCED' | 'SYNCING' | 'FAILED' | 'LOCAL';
  riskRewardRatio?: number;
  grossPnl?: number;
  chargesTotal?: number;
  netPnl?: number;
  isRecoveryTrade?: boolean;
  underlyingCategory?: FOInstrumentCategory;
  productType?: 'INTRADAY';
  priceUpdatedAt?: string;
  orderBookStatus?: AngelOrderBookStatus;
  orderBookSyncedAt?: string | null;
  orderBookText?: string | null;
}

export interface AngelBrokerStatus {
  brokerName: string;
  apiKeyMasked: string;
  isConnected: boolean;
  clientCode?: string;
  accountName?: string;
  lastLoginTime?: string;
  availableMargin?: number;
  availableCash?: number;
  collateral?: number;
  marginUsed?: number;
  isRealMoneyActive?: boolean;
  isRealSessionAuthenticated?: boolean;
  lastAuthError?: string | null;
  scripMasterLoaded?: boolean;
  lastFundsSyncTime?: string;
  feedStatus?: 'CONNECTED' | 'DISCONNECTED';
  message?: string;
  serverOutboundIp?: string | null;
  lastRejectedIp?: string | null;
  usingStaticProxy?: boolean;
  angelConnectivityStatus?: AngelApiConnectivityStatus;
}

export type StaticIpVerificationStatus = 'VERIFIED' | 'MISMATCH' | 'PENDING';

export interface AngelIpVerificationAuditEntry {
  id: string;
  timestamp: string;
  eventType: string;
  endpoint: string | null;
  activeIp: string | null;
  approvedIps: string[];
  matched: boolean;
  actionTaken: 'ALLOWED' | 'BLOCKED' | 'VERIFIED' | 'ALERT';
  detail: string;
  actorEmail?: string | null;
}

export interface AngelOutboundIpHistoryEntry {
  id: string;
  oldIp: string | null;
  newIp: string;
  changedAt: string;
  connectionStatus: 'CONNECTED' | 'RECONNECTING' | 'AWAITING_WHITELIST' | 'FAILED' | 'DISCONNECTED';
  recoveryStatus: 'IDLE' | 'AUTO_RECOVERED' | 'AWAITING_ADMIN_APPROVAL' | 'FAILED';
  approvalStatus: 'AUTO_ACTIVE' | 'PENDING_ADMIN_APPROVAL' | 'APPROVED_BY_ADMIN';
  detail: string;
  approvedBy?: string | null;
  approvedAt?: string | null;
}

export interface AngelApiErrorLogEntry {
  id: string;
  timestamp: string;
  operation: string;
  endpoint: string | null;
  activeIp: string | null;
  errorCode: string | null;
  message: string;
  recoveryAction: string;
}

export type IpChangeDetectionStatus =
  | 'STABLE'
  | 'IP_CHANGED_AUTO_RECOVERED'
  | 'IP_CHANGED_RECONNECTING'
  | 'WHITELIST_REQUIRED'
  | 'DETECTING';

export type AutoReconnectStatus =
  | 'IDLE'
  | 'RECONNECTING'
  | 'RECOVERED'
  | 'AWAITING_IP_WHITELIST'
  | 'FAILED';

export interface CloudStaticIpCheckItem {
  key: string;
  label: string;
  passed: boolean;
  detail: string;
}

export interface CloudStaticIpDeploymentReport {
  generatedAt: string;
  verdict: 'VERIFIED_PERMANENT_STATIC_IP' | 'NOT_VERIFIED_ORDERS_BLOCKED';
  verified: boolean;
  enforcementMode: 'PERMANENT_SINGLE_STATIC_IP';
  autoIpSwitchingDisabled: true;
  reservedStaticIp: string | null;
  reservedStaticIpSource: 'ENV' | 'ADMIN_DB' | 'UNCONFIGURED';
  verifiedOutboundIp: string | null;
  ipExactMatch: boolean;
  ipProbeSource: string | null;
  lastVerifiedAt: string | null;
  liveOrdersBlocked: boolean;
  blockReason: string | null;
  cloudRun: {
    serviceName: string | null;
    revision: string | null;
    region: string;
    runtimeDetected: boolean;
  };
  vpc: {
    egressMode: string;
    egressAllTrafficVerified: boolean;
    network: string | null;
    subnet: string | null;
    connector: string | null;
    routingType: 'DIRECT_VPC_EGRESS' | 'SERVERLESS_VPC_CONNECTOR' | 'STATIC_PROXY' | 'UNCONFIGURED';
  };
  cloudNat: {
    status: 'ACTIVE_MANUAL_STATIC_IP' | 'ACTIVE_STATIC_PROXY' | 'NOT_CONFIGURED' | 'MISMATCH_DETECTED';
    allocationMode: 'MANUAL_ONLY' | 'UNCONFIGURED';
    routerName: string | null;
    natName: string | null;
    staticIpResourceName: string | null;
  };
  angelSmartApi: {
    connectionStatus: 'CONNECTED' | 'DISCONNECTED';
    clientCode: string | null;
    credentialsServerSideOnly: true;
    unifiedEgressRoute: boolean;
    edgeReachable: boolean | null;
    edgeLatencyMs: number | null;
    endpointsCovered: string[];
  };
  checks: CloudStaticIpCheckItem[];
  remediationSteps: string[];
}

export interface AngelApiConnectivityStatus {
  apiConnectionStatus: 'CONNECTED' | 'DISCONNECTED';
  brokerClientCode: string | null;
  enforcementMode?: 'PERMANENT_SINGLE_STATIC_IP';
  autoIpSwitchingDisabled?: boolean;
  reservedStaticIp?: string | null;
  reservedStaticIpSource?: 'ENV' | 'ADMIN_DB' | 'UNCONFIGURED';
  registeredStaticIp: string;
  registeredSecondaryIp?: string | null;
  approvedOutboundIps: string[];
  ipLockEnforced: boolean;
  actualOutgoingIp: string | null;
  previousOutgoingIp?: string | null;
  ipChangeDetectionStatus?: IpChangeDetectionStatus;
  lastIpChangeAt?: string | null;
  lastSuccessfulApiConnectionAt?: string | null;
  autoReconnectStatus?: AutoReconnectStatus;
  autoReconnectAttempts?: number;
  lastAutoReconnectAt?: string | null;
  lastAutoReconnectDetail?: string | null;
  pendingIpApprovalRequired?: boolean;
  pendingApprovalIp?: string | null;
  duplicateOrdersPreventedCount?: number;
  staticIpVerificationStatus: StaticIpVerificationStatus;
  natGatewayStatus:
    | 'ACTIVE_STATIC_PROXY'
    | 'DIRECT_CLOUD_EGRESS_VERIFIED'
    | 'DYNAMIC_CLOUD_EGRESS_UNROUTED'
    | 'VERIFICATION_PENDING';
  natGatewayDetail: string;
  lastIpVerificationAt: string | null;
  lastSuccessfulIpVerificationAt: string | null;
  lastAuthError?: string | null;
  lastAuthErrorCode?: string | null;
  lastAuthHttpStatus?: number | null;
  lastLoginAttemptAt?: string | null;
  lastIpifyEgressIp?: string | null;
  lastIpifyCheckedAt?: string | null;
  lastIpifyError?: string | null;
  lastRoute?: 'DIRECT_NAT' | 'PROXY' | null;
  lastOrderApiResponse: {
    received: boolean;
    status: boolean | null;
    errorCode: string | null;
    message: string | null;
    orderId: string | null;
    timestamp: string | null;
  };
  ipMismatchErrorDetails: string | null;
  liveOrdersBlocked: boolean;
  circuitBreakerTripped: boolean;
  periodicMonitorIntervalSec: number;
  cloudRunService?: string | null;
  cloudRunRevision?: string | null;
  cloudRegion?: string | null;
  vpcNetwork?: string | null;
  vpcSubnet?: string | null;
  vpcEgressMode?: string | null;
  cloudRouterName?: string | null;
  cloudNatName?: string | null;
  cloudNatAllocationMode?: string | null;
  staticProxyConfigured?: boolean;
  staticProxyMasked?: string | null;
  staticProxySource?: 'ENV' | 'ADMIN_DB' | null;
  isPermanentStaticIp?: boolean;
  deploymentReport?: CloudStaticIpDeploymentReport;
  ipVerificationAuditLog?: AngelIpVerificationAuditEntry[];
  ipHistoryLog?: AngelOutboundIpHistoryEntry[];
  apiErrorLogs?: AngelApiErrorLogEntry[];
}

export type AngelOrderBookStatus =
  | 'OPEN'
  | 'COMPLETE'
  | 'REJECTED'
  | 'CANCELLED'
  | 'PARTIALLY FILLED'
  | 'NOT_FOUND'
  | 'NOT_CHECKED';

export interface AutoTradingDiagnosticField {
  status: 'PASS' | 'WARN' | 'FAIL' | 'IDLE';
  value: string;
  detail: string;
}

export interface AutoTradingDiagnosticReport {
  checkedAt: string;
  isConfirmedAutoTradingActive: boolean;
  adminGlobalAutoEnabled?: boolean;
  subscriberAutoEnabled?: boolean;
  effectiveAutoEnabled?: boolean;
  brokerSessionVerified: boolean;
  executionMode: 'PAPER_TRADING' | 'BROKER_LIVE';
  verdict: 'AUTO TRADING ACTIVE' | 'SIGNAL ONLY — NOT EXECUTING LIVE' | 'PAPER TRADING MODE' | 'BROKER NOT AUTHENTICATED';
  summary: string;
  manualBlockers: string[];
  fields: {
    scannerStatus: AutoTradingDiagnosticField;
    signalGenerated: AutoTradingDiagnosticField;
    autoExecutionFunctionTriggered: AutoTradingDiagnosticField;
    angelOneApiRequestSent: AutoTradingDiagnosticField;
    angelOneApiResponse: AutoTradingDiagnosticField;
    orderId: AutoTradingDiagnosticField;
    orderBookStatus: AutoTradingDiagnosticField;
    tradeBookExecution: AutoTradingDiagnosticField;
    stopLossAutomation: AutoTradingDiagnosticField;
    targetAutomation: AutoTradingDiagnosticField;
    automaticExitStatus: AutoTradingDiagnosticField;
  };
  lastOrderSnapshot?: {
    orderId: string | null;
    tradingsymbol: string | null;
    symboltoken: string | null;
    exchange: string | null;
    side: 'BUY' | 'SELL' | null;
    quantity: number | null;
    apiStatus: string | null;
    orderBookStatus: AngelOrderBookStatus;
    executedQuantity: number | null;
    averagePrice: number | null;
    rejectionReason: string | null;
    timestamp: string | null;
  } | null;
}

export interface AlgoDecisionLog {
  id: string;
  timestamp: string;
  symbol: string;
  action: 'ORDER_PLACED' | 'TARGET_REACHED' | 'SL_TRIGGERED' | 'EVALUATING' | 'REJECTED_RISK' | 'AUTO_SQUAREOFF' | 'MANUAL_EXIT';
  message: string;
  details: string;
}

export interface SmartApiRoutingContract {
  variety: 'NORMAL' | 'STOPLOSS' | 'AMO' | 'ROBO';
  exchange: 'AUTO' | 'NFO' | 'NSE' | 'BSE' | 'BFO' | 'MCX';
  producttype: 'INTRADAY' | 'CARRYFORWARD' | 'DELIVERY';
  ordertype: 'MARKET' | 'LIMIT' | 'STOPLOSS_LIMIT' | 'STOPLOSS_MARKET';
  duration: 'DAY' | 'IOC';
}

export interface AlgoEngineState {
  isEnabled: boolean; // Auto-trading active or paused
  executionMode: 'PAPER_TRADING' | 'BROKER_LIVE';
  useRealAccountMoney?: boolean;
  realMoneyBalance?: number;
  realMoneyAllocatedPct?: number;
  initialCapital: number;
  availableCapital: number;
  usedMargin: number;
  totalRealizedPnl: number;
  totalUnrealizedPnl: number;
  maxOpenPositions: number;
  capitalPerTrade: number;
  targetPct: number;
  stopLossPct: number;
  trailingStopLossEnabled: boolean;
  routingContract?: SmartApiRoutingContract;
  brokerStatus: AngelBrokerStatus;
  activePositions: AlgoTradeOrder[];
  tradeHistory: AlgoTradeOrder[];
  decisionLogs: AlgoDecisionLog[];
  foDashboard?: FOTradingDashboardData;
  autoTradingDiagnostic?: AutoTradingDiagnosticReport;
}

export interface ScannerState {
  timestamp: string;
  istTime: string;
  marketStatus: MarketSessionStatus;
  lastRefreshTime: string;
  screeningActive: boolean; // >= 9:20 AM IST
  niftyConfirmed: boolean; // >= 9:25 AM IST
  mode: 'LIVE' | 'REPLAY';
  globalTradingMode?: GlobalTradingMode;
  activeSimulationTime?: string;
  
  nifty50: Nifty50Data;
  bankNifty?: Nifty50Data;
  marketSentiment: MarketSentimentData;
  algoEngine: AlgoEngineState;
  
  // Step 1: Top 10 Gainers and Losers
  step1Gainers: StockQuote[];
  step1Losers: StockQuote[];
  
  // Step 2: 2% Price Filter
  step2QualifiedGainers: StockQuote[];
  step2QualifiedLosers: StockQuote[];
  
  // Step 3: OI Spurt Filter (>7%)
  step3QualifiedList: StockQuote[];
  
  // Step 4 & 5: Final Shortlist Dashboard
  finalShortlist: StockQuote[];
  
  // Step 6: Top 2 Selections
  top2Bullish: StockQuote[];
  top2Bearish: StockQuote[];
  
  // Step 7: Live Breakout Alerts
  activeAlerts: BreakoutAlert[];
  alertHistory: BreakoutAlert[];
  
  // Technical / Data source status
  dataSource: {
    provider: string;
    status: 'CONNECTED' | 'RECONNECTING' | 'STALE' | 'OFFLINE';
    latencyMs: number;
    feedType: 'NSE REAL-TIME DERIVATIVES' | 'OFFLINE SIMULATOR';
    lastHeartbeat: string;
  };
}

export type SubscriptionPlanCode = 'MONTHLY' | 'QUARTERLY';
export type ApprovedEmailStatus = 'APPROVED' | 'BLOCKED' | 'PENDING' | 'REJECTED';
export type UserSubscriptionStatus = 'ACTIVE' | 'EXPIRED' | 'SUSPENDED' | 'CANCELLED';
export type UserAccessLevel =
  | 'ADMIN_FULL'
  | 'ACTIVE_FULL'
  | 'APPROVED_NO_SUBSCRIPTION'
  | 'APPROVED_EXPIRED'
  | 'UNAPPROVED_DENIED';

export interface SubscriberLatestSubscriptionSummary {
  id: string;
  planCode: SubscriptionPlanCode;
  planName: string;
  validityMonths: 1 | 3;
  status: UserSubscriptionStatus;
  startDate: string;
  expiryDate: string;
  daysRemaining: number;
}

export interface SubscriberSessionSummary {
  isOnline: boolean;
  activeSessionId: string | null;
  activeDeviceId: string | null;
  activeDeviceLabel: string | null;
  sessionStartedAt: string | null;
  sessionExpiresAt: string | null;
  lastLoginAt: string | null;
  lastSeenAt: string | null;
  lastLoginIp: string | null;
  lastTerminatedReason: string | null;
  lastTerminatedAt: string | null;
}

export interface ApprovedEmailRecord {
  id: string;
  subscriberId?: string | null;
  email: string;
  mobileNumber?: string | null;
  fullName: string | null;
  status: ApprovedEmailStatus;
  isActive: boolean;
  approvedAt: string | null;
  addedBy: string;
  notes: string | null;
  createdAt: string;
  updatedAt: string;
  latestSubscription?: SubscriberLatestSubscriptionSummary | null;
  sessionInfo?: SubscriberSessionSummary | null;
  hasPassword?: boolean;
  passwordUpdatedAt?: string | null;
  autoTradingEnabled?: boolean;
  autoTradingUpdatedAt?: string | null;
  autoTradingUpdatedBy?: string | null;
}

export type SubscriptionRequestStatus = 'PENDING' | 'APPROVED' | 'REJECTED';

export interface SubscriptionRequestRecord {
  id: string;
  mobileNumber: string;
  subscriberName: string | null;
  email: string | null;
  status: SubscriptionRequestStatus;
  selectedPlanCode: SubscriptionPlanCode | null;
  selectedPlanName: string | null;
  validityMonths: 1 | 3 | null;
  requestedAt: string;
  approvalDate: string | null;
  startDate: string | null;
  expiryDate: string | null;
  reviewedByAdminId: string | null;
  reviewedByAdminEmail: string | null;
  rejectionReason: string | null;
  notes: string | null;
  subscriptionId: string | null;
  approvalPopupAcknowledged: boolean;
  approvalPopupAcknowledgedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface SubscriberApprovalPopupData {
  requestId: string;
  subscriptionId: string | null;
  mobileNumber: string;
  planCode: SubscriptionPlanCode;
  planLabel: '1 Month' | '3 Months';
  planName: string;
  startDate: string;
  expiryDate: string;
  approvalDate: string;
  status: 'Active';
}

export interface SubscriptionActivityLogRecord {
  id: string;
  mobileNumber: string;
  requestId: string | null;
  subscriptionId: string | null;
  action: string;
  previousStatus: string | null;
  newStatus: string | null;
  planCode: string | null;
  actorId: string | null;
  actorEmail: string | null;
  actorRole: string;
  detailsJson: string | null;
  ipAddress: string | null;
  createdAt: string;
}

export interface MobileAccessStatusResponse {
  mobileNumber: string | null;
  approvalStatus: ApprovedEmailStatus | 'NOT_LISTED';
  isActive: boolean;
  fullName: string | null;
  approvedAt: string | null;
  subscriptionStatus: UserSubscriptionStatus | 'NONE';
  planCode: SubscriptionPlanCode | null;
  planName: string | null;
  startDate: string | null;
  expiryDate: string | null;
  daysRemaining: number;
  hasActiveSubscription: boolean;
  canAccess: boolean;
  accessMessage: string;
  pendingRequest?: SubscriptionRequestRecord | null;
  latestRequest?: SubscriptionRequestRecord | null;
  approvalPopup?: SubscriberApprovalPopupData | null;
}

export type InviteTargetPlan = 'ALL' | 'MONTHLY' | 'QUARTERLY';

export interface SubscriberInviteLinkRecord {
  id: string;
  code: string;
  campaignName: string;
  targetPlan: InviteTargetPlan;
  targetMobile: string | null;
  welcomeNote: string | null;
  isActive: boolean;
  clicksCount: number;
  approvalRequestsCount: number;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface PublicInviteContext {
  code: string;
  campaignName: string;
  targetPlan: InviteTargetPlan;
  targetMobile: string | null;
  welcomeNote: string | null;
}

export interface SubscriptionPlanRecord {
  id: string;
  code: SubscriptionPlanCode;
  name: string;
  validityMonths: 1 | 3;
  priceInr: number;
  description: string;
  isActive: boolean;
  updatedAt: string;
}

export interface UserSubscriptionRecord {
  id: string;
  userId: string;
  email: string;
  mobileNumber?: string | null;
  fullName?: string;
  planId: string;
  planCode: SubscriptionPlanCode;
  planName: string;
  validityMonths: 1 | 3;
  status: UserSubscriptionStatus;
  startDate: string;
  expiryDate: string;
  daysRemaining: number;
  paymentId: string | null;
  transactionId: string | null;
  amountPaid: number;
  createdBy: string;
  approvedByAdminId?: string | null;
  approvalDate?: string | null;
  notes: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PaymentRecord {
  id: string;
  userId: string;
  email: string;
  planId: string;
  planCode: SubscriptionPlanCode;
  amountInr: number;
  currency: string;
  gateway: string;
  paymentLink: string;
  razorpayOrderId: string | null;
  razorpayPaymentId: string | null;
  transactionId: string | null;
  invoiceNumber: string;
  status: 'CREATED' | 'PAID' | 'FAILED' | 'DUPLICATE_IGNORED';
  failureReason: string | null;
  createdAt: string;
  verifiedAt: string | null;
}

export interface SubscriptionNotificationRecord {
  id: string;
  userId: string | null;
  email: string;
  subscriptionId: string | null;
  notificationType: string;
  subject: string;
  body: string;
  channel: 'SMTP' | 'OUTBOX_LOG';
  deliveryStatus: 'SENT' | 'LOGGED' | 'FAILED';
  errorMessage: string | null;
  sentAt: string;
}

export interface AuditLogRecord {
  id: string;
  actorEmail: string;
  actorRole: string;
  action: string;
  targetEmail: string | null;
  entityType: string;
  entityId: string | null;
  detailsJson: string;
  ipAddress: string | null;
  createdAt: string;
}

export type SubscriberBrokerConnectionStatus = 'SAVED' | 'CONNECTED' | 'DISCONNECTED' | 'ERROR';

export interface SubscriberBrokerApiConfig {
  id: string;
  brokerName: string;
  clientCode: string;
  apiKeyMasked: string;
  hasMpin: boolean;
  hasTotpSecret: boolean;
  connectionStatus: SubscriberBrokerConnectionStatus;
  lastStatusMessage: string | null;
  lastTestedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export type SubscriberLanguageCode = 'en' | 'hi' | 'mr' | 'gu' | 'ta';

export interface SubscriptionSessionResponse {
  authenticated: boolean;
  subscriberId?: string | null;
  approvedId?: string | null;
  brokerClientCode?: string | null;
  role: 'ADMIN' | 'SUBSCRIBER';
  accessLevel: UserAccessLevel;
  email: string;
  mobileNumber?: string | null;
  fullName: string;
  approvedStatus: ApprovedEmailStatus | 'NONE';
  isMobileActive?: boolean;
  preferredLanguage?: SubscriberLanguageCode;
  sessionId?: string | null;
  deviceId?: string | null;
  deviceLabel?: string | null;
  sessionStartedAt?: string | null;
  sessionExpiresAt?: string | null;
  activeSubscription: UserSubscriptionRecord | null;
  latestSubscription: UserSubscriptionRecord | null;
  plans: SubscriptionPlanRecord[];
  payments: PaymentRecord[];
  razorpayBaseLink: string;
  brokerApiConfig?: SubscriberBrokerApiConfig | null;
  latestDisclaimerVersion?: string | null;
  acceptedDisclaimerVersion?: string | null;
  disclaimerAccepted?: boolean;
  disclaimerAcceptedAt?: string | null;
  activeDisclaimer?: DisclaimerVersionRecord | null;
  pendingApprovalPopup?: SubscriberApprovalPopupData | null;
  pendingRenewalRequest?: SubscriptionRequestRecord | null;
}

export interface DisclaimerSection {
  id: string;
  number?: number;
  title: string;
  content: string;
}

export interface DisclaimerVersionRecord {
  id: string;
  version: string;
  title: string;
  subtitle?: string;
  sections: DisclaimerSection[];
  footerNote?: string;
  mandatoryCheckboxText: string;
  publishedBy: string;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface DisclaimerAcceptanceRecord {
  id: string;
  subscriberId?: string | null;
  userId: string;
  email: string;
  mobileNumber?: string | null;
  subscriberName?: string | null;
  disclaimerVersionId: string;
  disclaimerVersion: string;
  status: 'ACCEPTED';
  acceptedAt: string;
  ipAddress?: string | null;
  userAgent?: string | null;
  createdAt: string;
}

export interface AdminSubscriptionSummary {
  totalApprovedEmails: number;
  pendingApprovalCount: number;
  blockedEmailCount: number;
  rejectedCount: number;
  activeMobileCount: number;
  inactiveMobileCount: number;
  activeSessionCount: number;
  activeSubscriptionsCount: number;
  monthlyActiveCount: number;
  quarterlyActiveCount: number;
  expiringSoonCount: number;
  expiredSubscriptionsCount: number;
  suspendedOrCancelledCount: number;
  totalRevenueInr: number;
  failedPaymentsCount: number;
  pendingRequestsCount: number;
  rejectedRequestsCount: number;
}

export interface AdminDashboardData {
  adminEmail: string;
  razorpayBaseLink: string;
  smtpConfigured: boolean;
  razorpayKeysConfigured: boolean;
  plans: SubscriptionPlanRecord[];
  approvedEmails: ApprovedEmailRecord[];
  inviteLinks: SubscriberInviteLinkRecord[];
  subscriptions: UserSubscriptionRecord[];
  subscriptionRequests: SubscriptionRequestRecord[];
  subscriptionActivityLog: SubscriptionActivityLogRecord[];
  payments: PaymentRecord[];
  notifications: SubscriptionNotificationRecord[];
  auditLogs: AuditLogRecord[];
  summary: AdminSubscriptionSummary;
}

export type TradeDirectionType = 'BUY' | 'SELL';
export type TradePnlFilterType = 'ALL' | 'PROFIT' | 'LOSS' | 'BREAKEVEN';

export interface SubscriberTradeRecord {
  id: string;
  subscriberId: string;
  subscriberName: string;
  subscriberEmail?: string | null;
  subscriberMobile?: string | null;
  symbol: string;
  stockName: string;
  optionSymbol?: string | null;
  tradeType: TradeDirectionType;
  quantity: number;
  entryPrice: number;
  exitPrice: number | null;
  pnl: number;
  pnlPercent: number;
  tradeDate: string;
  tradeTime: string;
  tradeStatus: string;
  executionMode: string;
  brokerOrderId?: string | null;
  instrumentType?: string | null;
  optionType?: string | null;
  isArchivedPreReset: boolean;
  metadata?: Record<string, unknown> | null;
  createdAt: string;
  updatedAt: string;
}

export interface TradingHistorySummary {
  totalTrades: number;
  openTrades: number;
  closedTrades: number;
  winningTrades: number;
  losingTrades: number;
  totalPnl: number;
}

export interface AdminTradeHistoryFilter {
  search?: string;
  subscriberId?: string;
  symbol?: string;
  tradeType?: 'ALL' | TradeDirectionType;
  dateFrom?: string;
  dateTo?: string;
  pnlFilter?: TradePnlFilterType;
}

export interface AdminTradeHistorySubscriberOption {
  subscriberId: string;
  subscriberName: string;
  mobileNumber?: string | null;
}

export interface AdminTradeHistoryResponse {
  trades: SubscriberTradeRecord[];
  summary: TradingHistorySummary;
  subscribers: AdminTradeHistorySubscriberOption[];
  symbols: string[];
}

export type FOInstrumentCategory = 'NIFTY' | 'BANKNIFTY' | 'FO_STOCK' | 'COMMODITY';

export type DailyTradingStatus =
  | 'READY'
  | 'ACTIVE'
  | 'RECOVERY MODE'
  | 'LOSS RECOVERED'
  | 'PROFIT LOCKED'
  | 'DAILY LOSS LIMIT'
  | 'SQUARE-OFF'
  | 'DAY CLOSED';

export type DailySessionTradingStatus = DailyTradingStatus;

export interface FOStrategyConfig {
  id: string;
  isAutoEnabled: boolean;
  scannerEnabled: boolean;
  executionMode: 'PAPER_TRADING' | 'BROKER_LIVE';
  instruments: {
    NIFTY: boolean;
    BANKNIFTY: boolean;
    FO_STOCKS: boolean;
    COMMODITY: boolean;
  };
  riskRewardRatio: number;
  fixedLots: number;
  riskAmountPerTradeInr: number;
  maxOpenPositions: number;
  stopLossPct: number;
  targetPct: number;
  dailyLossLimitInr: number;
  dailyProfitTargetInr: number;
  dailyTargetAmount?: number;
  profitTrailMode?: 'STEP_TRAIL' | 'FIXED_BUFFER';
  adminTargetEnforced?: boolean;
  maxNormalTrades: number;
  maxRecoveryTrades: number;
  noRecoveryAveraging: boolean;
  emergencyStopActive: boolean;
  emergencyStoppedAt?: string | null;
  emergencyStoppedBy?: string | null;
  squareOffTime: string;
  commodityStartTime?: string;
  commoditySquareOffTime?: string;
  trailingSlEnabled: boolean;
  intradayOnly: boolean;
  updatedBy: string;
  updatedAt: string;
}

export interface FOPreLiveTestCheckItem {
  key: string;
  label: string;
  passed: boolean;
  detail: string;
}

export interface FOPreLiveTestingStatus {
  historicalBacktestPassed: boolean;
  paperTradingPassed: boolean;
  cePeExecutionPassed: boolean;
  partialRejectApiPassed: boolean;
  targetSlPassed: boolean;
  riskEmergencyPassed: boolean;
  allPassed: boolean;
  lastRunAt: string | null;
  lastRunBy: string | null;
  checks: FOPreLiveTestCheckItem[];
}

export interface FOOrderExecutionLogEntry {
  id: string;
  tradeId: string | null;
  subscriberId: string;
  optionSymbol: string;
  exchange: string;
  side: string;
  requestedQty: number;
  executedQty: number;
  averagePrice: number;
  brokerOrderId: string | null;
  orderStatus: string;
  eventType: string;
  message: string;
  createdAt: string;
}

export interface MarketApiHealthStatus {
  status: 'CONNECTED' | 'DEGRADED' | 'DISCONNECTED';
  provider: string;
  lastSuccessAt: string | null;
  lastCheckedAt: string;
  consecutiveFailures: number;
  validInstrumentsCount: number;
  brokerConnected: boolean;
  brokerFeedStatus: 'CONNECTED' | 'DISCONNECTED';
  newTradesBlocked: boolean;
  protectiveOrdersActive: number;
  reason: string;
}

export interface FOSignal {
  signalId: string;
  symbol: string;
  name: string;
  category: FOInstrumentCategory;
  exchange?: 'NFO' | 'MCX';
  contractType?: 'OPTION' | 'FUTURE';
  commodityUnit?: string;
  optionType: 'CE' | 'PE' | 'FUT';
  tradeSide: 'BUY' | 'SELL';
  actionLabel: string;
  strikePrice: number;
  optionSymbol: string;
  lotSize: number;
  fixedLots: number;
  quantity: number;
  underlyingSpot: number;
  entryPrice: number;
  stopLossPrice: number;
  targetPrice: number;
  sellStopLossPrice?: number;
  sellTargetPrice?: number;
  riskRewardRatio: number;
  isValidSignal: boolean;
  reason: string;
  generatedAt: string;
  // High-volume, 1m/5m momentum & liquidity qualification metrics
  volume?: number;
  optionVolume?: number;
  openInterest?: number;
  oiChangePercent?: number | null;
  bidAskSpreadPct?: number;
  priceMovePct?: number;
  momentum1mPct?: number;
  momentum5mPct?: number;
  momentumScore?: number;
  volumeSpikeRatio?: number;
  premiumBreakoutConfirmed?: boolean;
  oiConfirmed?: boolean;
  spreadAcceptable?: boolean;
  riskRewardValidated?: boolean;
  suggestedRiskLots?: number;
  trendConfirmed?: boolean;
  liquidityScore?: number;
  abnormalSpikeRejected?: boolean;
  isTop2HighVolume?: boolean;
  volumeRank?: 1 | 2 | null;
  qualificationNotes?: string[];
  // Fast-Moving ATM F&O Options Momentum Scanner fields
  moneyness?: 'ATM' | 'ITM' | 'OTM';
  premiumMove1mPct?: number;
  volumeIncreasePct?: number;
  consecutive1mCandles?: number;
  momentumStrength?: 'STRONG' | 'MODERATE' | 'WEAK';
  buySignalStatus?: 'QUALIFIED BUY' | 'NO TRADE';
  orderExecutionStatus?:
    | 'EXECUTED'
    | 'OPEN'
    | 'READY'
    | 'API_DISCONNECTED'
    | 'BLOCKED'
    | 'NOT_QUALIFIED';
  comparisonStrikes?: {
    strikeStep: number;
    itmStrike: number;
    atmStrike: number;
    otmStrike: number;
    itmPremium: number;
    otmPremium: number;
    atmLeadsComparison: boolean;
  };
}

export type FOSignalCandidate = FOSignal;

export type DailyTradeDisplayStatus = 'Open' | 'Target Hit' | 'Stop Loss' | 'Closed';

export interface DailyTradingRecordItem {
  id: string;
  subscriberId: string;
  subscriberName: string;
  subscriberMobile: string | null;
  tradeDate: string;
  tradeTime: string;
  entryTime: string;
  exitTime: string | null;
  instrumentCategory: 'NIFTY' | 'BANK NIFTY' | 'Stock F&O' | 'Commodity F&O';
  instrumentName: string;
  symbol: string;
  optionSymbol: string | null;
  optionType: 'CE' | 'PE' | 'FUT' | 'EQ';
  direction: 'BUY' | 'SELL';
  entryPrice: number;
  exitPrice: number | null;
  quantity: number;
  lots: number;
  lotSize: number;
  tradeVolume: number;
  targetPrice: number | null;
  stopLossPrice: number | null;
  pnl: number;
  grossPnl: number;
  chargesTotal: number;
  pnlPercent: number;
  riskRewardRatio: number;
  tradeStatus: string;
  displayStatus: DailyTradeDisplayStatus;
  durationSeconds: number | null;
  tradeDuration: string;
  executionMode: string;
  brokerOrderId: string | null;
  exitBrokerOrderId: string | null;
  exitBrokerVerified: boolean;
  isTop2HighVolume: boolean;
  volumeRank: number | null;
  isRecoveredHistorical?: boolean;
  orderBookStatus?: AngelOrderBookStatus | null;
  orderBookSyncedAt?: string | null;
  orderBookText?: string | null;
}

export interface PaperTradingDashboardResponse {
  todayDate: string;
  startingCapital: number;
  usedMargin: number;
  availableCapital: number;
  totalRealizedPnl: number;
  totalUnrealizedPnl: number;
  netPnl: number;
  winRatePct: number;
  totalTrades: number;
  openCount: number;
  closedCount: number;
  winningTrades: number;
  losingTrades: number;
  activePositions: AlgoTradeOrder[];
  tradeHistory: AlgoTradeOrder[];
  signals: FOSignal[];
  fixedLots: number;
  riskRewardRatio: number;
  stopLossPct: number;
  targetPct: number;
}

export interface DailyPerformanceSummaryMetrics {
  period: 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'ALL';
  dateLabel: string;
  totalTrades: number;
  openTrades: number;
  closedTrades: number;
  winningTrades: number;
  losingTrades: number;
  targetHitTrades: number;
  stopLossTrades: number;
  winRatePct: number;
  totalProfit: number;
  totalLoss: number;
  realizedPnl?: number;
  unrealizedPnl?: number;
  netPnl: number;
  avgRiskRewardRatio: number;
  totalTradedVolume: number;
}

export interface PerformanceDayAggregate {
  date: string;
  totalTrades: number;
  winningTrades: number;
  losingTrades: number;
  targetHits: number;
  slHits: number;
  winRatePct: number;
  totalProfit: number;
  totalLoss: number;
  netPnl: number;
  totalVolume: number;
}

export interface PerformanceDashboardResponse {
  todayDate: string;
  firstTradeDate: string | null;
  period: 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'ALL';
  selectedDate: string | null;
  todaySummary: DailyPerformanceSummaryMetrics;
  periodSummary: DailyPerformanceSummaryMetrics;
  allTimeSummary: DailyPerformanceSummaryMetrics;
  dailyBreakdown: PerformanceDayAggregate[];
  records: DailyTradingRecordItem[];
  apiHealth: MarketApiHealthStatus;
  top2HighVolumeSignals: FOSignal[];
}

export interface DailyTradingSessionSummary {
  subscriberId: string;
  tradingDate: string;
  status: DailyTradingStatus;
  totalTrades: number;
  targetHits: number;
  slHits: number;
  firstTradeOutcome: 'TARGET_HIT' | 'SL_HIT' | 'OTHER' | null;
  recoveryModeActive: boolean;
  recoveryTradesUsed: number;
  maxRecoveryTrades: number;
  recoveryTargetInr: number;
  recoveryProgressPct: number;
  remainingTrades: number;
  lockedLots: number | null;
  realizedGrossPnl: number;
  realizedCharges: number;
  realizedNetPnl: number;
  unrealizedGrossPnl: number;
  unrealizedCharges: number;
  unrealizedNetPnl: number;
  liveNetPnl: number;
  dailyLossLimitInr: number;
  dailyProfitTargetInr: number;
  dailyTargetAmount?: number;
  isProfitLocked?: boolean;
  activeProfitFloorInr?: number | null;
  peakMtmInr?: number | null;
  profitTrailMode?: 'STEP_TRAIL' | 'FIXED_BUFFER';
  adminTargetEnforced?: boolean;
  isExiting?: boolean;
  profitTargetAchieved: boolean;
  profitTargetAchievedAt: string | null;
  actualProfitAchieved: number | null;
  profitTargetSquareOffStatus: 'IDLE' | 'IN_PROGRESS' | 'COMPLETED' | 'RETRYING' | 'FAILED';
  profitTargetSquareOffTime: string | null;
  profitProtectionActive: boolean;
  trailingSlStatus: 'STANDBY' | 'ACTIVE' | 'TRIGGERED' | 'COMPLETED';
  maxTrailingSlPoints: number;
  protectedMinProfitInr: number;
  trailingPeakNetPnl: number | null;
  trailingTriggeredAt: string | null;
  openPositionsCount: number;
  finalRealizedNetPnl: number;
  tradingLocked: boolean;
  lockReason: string | null;
  squareOffTime: string;
  squareOffVerified: boolean;
  squareOffVerifiedAt: string | null;
  brokerOpenPositionsRemaining: number;
  adminAlertSent: boolean;
  updatedAt: string;
}

export interface BrokerLivePositionItem {
  symbol: string;
  tradingsymbol: string;
  exchange: string;
  producttype: string;
  netqty: number;
  averagePrice: number;
  ltp: number;
  pnl: number;
}

export interface BrokerPositionAlert {
  id: string;
  subscriberId: string;
  subscriberName: string | null;
  tradingDate: string;
  symbol: string;
  remainingQty: number;
  severity: 'CRITICAL' | 'WARNING';
  message: string;
  isResolved: boolean;
  createdAt: string;
  resolvedAt: string | null;
}

export interface DailyProfitTargetHistoryEntry {
  id: string;
  scope: 'GLOBAL' | 'SUBSCRIBER';
  subscriberId: string | null;
  subscriberName: string | null;
  previousTargetInr: number;
  updatedTargetInr: number;
  changedByRole: 'ADMIN' | 'SUBSCRIBER';
  changedByIdentifier: string;
  changeDate: string;
  changeTime: string;
  createdAt: string;
}

export interface FOTradingDashboardData {
  tradingDate: string;
  istTime: string;
  config: FOStrategyConfig;
  session: DailyTradingSessionSummary;
  signals: FOSignal[];
  top2HighVolumeSignals?: FOSignal[];
  apiHealth?: MarketApiHealthStatus;
  maxActiveTrades?: number;
  openPositions: AlgoTradeOrder[];
  todayTrades: SubscriberTradeRecord[];
  brokerPositions: BrokerLivePositionItem[];
  unresolvedAlerts: BrokerPositionAlert[];
  orderExecutionLogs?: FOOrderExecutionLogEntry[];
  preLiveTesting?: FOPreLiveTestingStatus;
  autoTradingDiagnostic?: AutoTradingDiagnosticReport;
  dailyProfitTargetHistory?: DailyProfitTargetHistoryEntry[];
}

export interface AdminSubscriberFOMonitorRow {
  subscriberId: string;
  subscriberName: string;
  mobileNumber: string | null;
  role: 'ADMIN' | 'SUBSCRIBER';
  isMobileActive: boolean;
  brokerConnected: boolean;
  brokerClientCode: string | null;
  session: DailyTradingSessionSummary;
  openPositionsCount: number;
  unresolvedAlertCount: number;
}

export interface AdminFOMonitorOverview {
  tradingDate: string;
  istTime: string;
  config: FOStrategyConfig;
  apiHealth?: MarketApiHealthStatus;
  angelConnectivityStatus?: AngelApiConnectivityStatus;
  top2HighVolumeSignals?: FOSignal[];
  signals?: FOSignal[];
  preLiveTesting?: FOPreLiveTestingStatus;
  orderExecutionLogs?: FOOrderExecutionLogEntry[];
  dailyProfitTargetHistory?: DailyProfitTargetHistoryEntry[];
  subscribers: AdminSubscriberFOMonitorRow[];
  unresolvedAlerts: BrokerPositionAlert[];
  aggregate: {
    activeAccounts: number;
    openPositionsTotal: number;
    recoveryModeCount: number;
    lockedAccountsCount: number;
    totalNetPnl: number;
    unresolvedAlertsCount: number;
    totalTradesToday?: number;
    targetHitTradesToday?: number;
    stopLossTradesToday?: number;
    totalVolumeToday?: number;
  };
}

export interface AngelOrderBookItem {
  orderId: string;
  uniqueOrderId?: string;
  tradingsymbol: string;
  symboltoken: string;
  transactiontype: string;
  exchange: string;
  producttype: string;
  ordertype: string;
  variety?: string;
  quantity: number;
  filledShares: number;
  unfilledShares: number;
  averagePrice: number;
  price: number;
  triggerPrice: number;
  status: AngelOrderBookStatus;
  rawStatus: string;
  text: string;
  updateTime: string;
}

export interface AngelTradeBookItem {
  orderId: string;
  fillId: string;
  tradingsymbol: string;
  transactiontype: string;
  exchange: string;
  producttype: string;
  fillSize: number;
  fillPrice: number;
  fillTime: string;
}

export interface AngelBookSnapshot {
  connected: boolean;
  isRealSessionAuthenticated: boolean;
  brokerName: string;
  clientCode: string | null;
  accountName: string;
  lastSyncedAt: string;
  error: string | null;
  funds: {
    net: number;
    availableCash: number;
    collateral: number;
    marginUsed: number;
  };
  orders: AngelOrderBookItem[];
  trades: AngelTradeBookItem[];
  positions: BrokerLivePositionItem[];
  summary: {
    totalOrders: number;
    openOrders: number;
    completeOrders: number;
    rejectedOrders: number;
    cancelledOrders: number;
    partialOrders: number;
    totalTrades: number;
    openPositions: number;
    totalPositionPnl: number;
  };
}

// ============================================================================
// BSE SENSEX OPTIONS TRADING SEGMENT TYPES
// ============================================================================

export type SensexOptionDirectionMode = 'BOTH' | 'CE_ONLY' | 'PE_ONLY';
export type SensexStrikePreference = 'ATM' | 'ITM' | 'OTM';
export type SensexOrderType = 'MARKET' | 'LIMIT';
export type SensexExecutionMode = 'PAPER_TRADING' | 'LIVE';
export type SensexSignalAction = 'BUY_CE' | 'BUY_PE' | 'NO_TRADE';
export type SensexExpiryKind = 'WEEKLY' | 'MONTHLY';
export type SensexSlMode = 'ATR_1X' | 'FIXED_POINTS';

export type SensexReasonTag =
  | 'QUALIFIED_ENTRY'
  | 'SKIPPED_LOW_SCORE'
  | 'SKIPPED_SPREAD'
  | 'SKIPPED_COOLDOWN'
  | 'SKIPPED_OUTSIDE_SESSION'
  | 'SKIPPED_CHOP_ADX'
  | 'SKIPPED_TREND_MISMATCH'
  | 'SKIPPED_RSI_BAND'
  | 'SKIPPED_VOLUME'
  | 'SKIPPED_STRIKE_FILTER'
  | 'SKIPPED_DIRECTION_FILTER'
  | 'SKIPPED_DISABLED'
  | 'SKIPPED_DAILY_LOSS_LIMIT'
  | 'SKIPPED_DAILY_PROFIT_LOCK'
  | 'SKIPPED_MAX_TRADES'
  | 'SKIPPED_MAX_OPEN_POSITIONS'
  | 'SKIPPED_DUPLICATE_POSITION'
  | 'TOKEN_MISSING_OR_EXPIRED'
  | 'API_REJECTED_MARGIN'
  | 'API_REJECTED_ORDER_TYPE'
  | 'API_REJECTED_LOT_SIZE'
  | 'API_REJECTED_IP'
  | 'API_REJECTED_AUTH'
  | 'API_REJECTED_OTHER';

export interface SensexExpiryInfo {
  expiryRaw: string; // e.g. "28NOV2026"
  expiryIso: string; // YYYY-MM-DD
  expiryLabel: string; // e.g. "28 Nov (Weekly)"
  kind: SensexExpiryKind;
  daysToExpiry: number;
  contractCount: number;
}

export interface SensexOptionContract {
  exchange: 'BFO';
  tradingsymbol: string;
  symboltoken: string;
  underlying: 'SENSEX';
  strike: number;
  optionType: 'CE' | 'PE';
  expiryRaw: string;
  expiryIso: string;
  expiryKind: SensexExpiryKind;
  lotSize: number;
  tickSize: number;
  freezeQty: number;
  moneyness: 'ATM' | 'ITM' | 'OTM';
  verifiedFromScripMaster: boolean;
}

export interface SensexOptionQuote {
  contract: SensexOptionContract;
  ltp: number;
  open: number;
  high: number;
  low: number;
  prevClose: number;
  changePct: number;
  premiumMove1mPct: number;
  premiumMove5mPct: number;
  volume: number;
  volumeSpikeRatio: number;
  openInterest: number;
  oiChangePct: number;
  bidPrice: number;
  askPrice: number;
  bidQty: number;
  askQty: number;
  spreadPct: number;
  spreadPoints?: number;
  dataSource: 'ANGEL_SMARTAPI_BFO' | 'ESTIMATED_FALLBACK';
  updatedAt: string;
}

export interface SensexOptionChainRow {
  strike: number;
  moneynessCe: 'ATM' | 'ITM' | 'OTM';
  moneynessPe: 'ATM' | 'ITM' | 'OTM';
  isAtm: boolean;
  ce: SensexOptionQuote | null;
  pe: SensexOptionQuote | null;
}

export interface SensexScalpingIndicators {
  timeframeExec: '1m' | '3m';
  ema9_5m: number;
  ema21_5m: number;
  vwap_5m: number;
  spotAboveVwap: boolean;
  trend5mDirection: 'BULLISH' | 'BEARISH' | 'SIDEWAYS';
  adx14: number;
  rsi14: number;
  atr14: number;
  volumeRatio20: number;
  ema9_exec: number;
  prev1mSwingLow: number;
  prev1mSwingHigh: number;
  activeSessionWindow: 'MORNING_0920_1145' | 'AFTERNOON_1315_1510' | 'OUTSIDE_WINDOW';
}

export interface SensexScannerSignal {
  signalId: string;
  action: SensexSignalAction;
  optionType: 'CE' | 'PE';
  strike: number;
  moneyness: 'ATM' | 'ITM' | 'OTM';
  tradingsymbol: string;
  symboltoken: string;
  exchange: 'BFO';
  expiryRaw: string;
  expiryKind: SensexExpiryKind;
  lotSize: number;
  spotPrice: number;
  currentPremium: number;
  entryPrice: number;
  protectiveLimitPrice?: number;
  stopLossPrice: number;
  targetPrice: number;
  partialTargetPrice?: number;
  riskPerTradeInr: number;
  suggestedLots: number;
  quantity: number;
  riskRewardRatio: number;
  volume: number;
  volumeRatio20?: number;
  openInterest: number;
  oiChangePct: number;
  bidPrice: number;
  askPrice: number;
  spreadPct: number;
  spreadPoints?: number;
  premiumMove1mPct: number;
  premiumMove5mPct: number;
  candle1mConfirmed: boolean;
  candle5mConfirmed: boolean;
  liquidityPassed: boolean;
  spreadPassed: boolean;
  oiPassed: boolean;
  adx14?: number;
  rsi14?: number;
  atr14?: number;
  momentumScore: number;
  confidenceLabel: 'HIGH' | 'MODERATE' | 'LOW';
  qualified: boolean;
  reasonTag?: SensexReasonTag;
  reasons: string[];
  rejectionReasons: string[];
  dataSource: 'ANGEL_SMARTAPI_BFO' | 'ESTIMATED_FALLBACK';
  verifiedFromScripMaster: boolean;
  generatedAt: string;
}

export interface SensexAdminConfig {
  enabled: boolean;
  directionMode: SensexOptionDirectionMode;
  strikePreference: SensexStrikePreference;
  lotQuantity: number;
  useRiskBasedLots: boolean;
  riskPerTradeInr: number;
  riskRewardRatio: number;
  stopLossPct: number;
  targetPct: number;
  slMode?: SensexSlMode;
  fixedSlPoints?: number; // Configurable Sensex option premium SL (15-25 pts default 20)
  partialExitEnabled?: boolean; // Optional 50% booking at 1:1.5 R:R
  partialExitRr?: number; // Default 1.5
  postSlCooldownMinutes?: number; // 5-10 minutes post-SL cooldown (default 7)
  maxSpreadPoints?: number; // Max bid-ask spread in points (default 2.5)
  limitBufferPoints?: number; // Protective LIMIT order buffer in points (default 1.5)
  adxMinThreshold?: number; // Default 18
  volumeMultiplierMin?: number; // Default 1.2x 20-candle average
  scalpingTimeframe?: '1m' | '3m'; // Default '1m'
  trailingStopLossEnabled: boolean;
  trailingTriggerPct: number;
  trailingStepPct: number;
  maxDailyLossInr: number;
  maxDailyTrades: number;
  maxOpenPositions: number;
  tradingStartTime: string; // HH:MM IST e.g. "09:20"
  tradingEndTime: string; // HH:MM IST e.g. "15:10"
  mandatorySquareOffTime: string; // HH:MM IST e.g. "15:15"
  orderType: SensexOrderType;
  autoTradingEnabled: boolean;
  executionMode: SensexExecutionMode;
  paperValidationPassed: boolean;
  paperValidatedAt: string | null;
  liveModeAuthorized: boolean;
  liveModeAuthorizedBy: string | null;
  liveModeAuthorizedAt: string | null;
  minVolume: number;
  minOpenInterest: number;
  maxSpreadPct: number;
  preferredExpiryKind: 'NEAREST' | 'WEEKLY' | 'MONTHLY';
  updatedBy: string;
  updatedAt: string;
}

export interface SensexTradeRecord {
  id: string;
  subscriberId: string;
  subscriberEmail: string;
  subscriberName: string;
  tradeDate: string; // YYYY-MM-DD IST
  executionMode: SensexExecutionMode;
  exchange: 'BFO';
  tradingsymbol: string;
  symboltoken: string;
  optionType: 'CE' | 'PE';
  strike: number;
  moneyness: 'ATM' | 'ITM' | 'OTM';
  expiryRaw: string;
  expiryKind: SensexExpiryKind;
  side: 'BUY';
  orderType: SensexOrderType;
  lots: number;
  lotSize: number;
  quantity: number;
  entryPrice: number;
  currentPremium: number;
  exitPrice: number | null;
  stopLossPrice: number;
  initialStopLossPrice: number;
  targetPrice: number;
  highestPremiumSeen: number;
  trailingSlActive: boolean;
  partialExitBooked?: boolean;
  partialExitQty?: number;
  partialExitRealizedPnl?: number;
  riskPerTradeInr: number;
  riskRewardRatio: number;
  grossPnl: number;
  chargesInr: number;
  netPnl: number;
  pnlPercent: number;
  status: 'OPEN' | 'TARGET_HIT' | 'SL_HIT' | 'TRAILING_SL_HIT' | 'SQUARED_OFF' | 'MANUAL_EXIT' | 'REJECTED';
  orderStatus: 'PAPER_FILLED' | 'PENDING_VERIFICATION' | 'CONFIRMED' | 'REJECTED' | 'EXIT_CONFIRMED';
  brokerOrderId: string | null;
  exitBrokerOrderId: string | null;
  signalId: string | null;
  entryTime: string;
  exitTime: string | null;
  exitReason: string | null;
  notes: string | null;
}

export interface SensexBacktestTradeItem {
  timestamp: string;
  optionType: 'CE' | 'PE';
  strike: number;
  entryPremium: number;
  exitPremium: number;
  stopLoss: number;
  target: number;
  lots: number;
  quantity: number;
  outcome: 'TARGET_HIT' | 'SL_HIT' | 'TRAILING_SL' | 'EOD_SQUARE_OFF';
  grossPnl: number;
  chargesInr: number;
  netPnl: number;
}

export interface SensexBacktestResult {
  runAt: string;
  source: string;
  candlesAnalyzed: number;
  spotRange: { low: number; high: number; start: number; end: number };
  lotSize: number;
  riskPerTradeInr: number;
  riskRewardRatio: number;
  totalTrades: number;
  winningTrades: number;
  losingTrades: number;
  winRatePct: number;
  netPnl: number;
  maxDrawdownInr: number;
  profitFactor: number;
  trades: SensexBacktestTradeItem[];
}

export interface SensexAuditLogEntry {
  id: string;
  createdAt: string;
  actorEmail: string;
  subscriberId: string | null;
  eventType: string;
  executionMode: SensexExecutionMode;
  tradingsymbol: string | null;
  orderId: string | null;
  status: 'OK' | 'BLOCKED' | 'ERROR';
  reasonTag?: SensexReasonTag | null;
  errorCode?: string | null;
  requestPayloadJson?: string | null;
  detail: string;
}

export interface SensexDashboardData {
  segmentName: 'SENSEX OPTIONS';
  exchange: 'BSE / BFO';
  istDate: string;
  istTime: string;
  marketOpen: boolean;
  withinTradingWindow: boolean;
  pastSquareOffTime: boolean;
  refreshIntervalSeconds: number;
  lastRefreshedAt: string;
  nextRefreshAt: string;
  indexQuote: {
    symbol: 'SENSEX';
    symboltoken: '99919000';
    ltp: number;
    open: number;
    high: number;
    low: number;
    prevClose: number;
    change: number;
    changePercent: number;
    atmStrike: number;
    strikeStep: number;
    trend1m: 'BULLISH' | 'BEARISH' | 'SIDEWAYS';
    trend5m: 'BULLISH' | 'BEARISH' | 'SIDEWAYS';
    momentum1mPct: number;
    momentum5mPct: number;
    indicators?: SensexScalpingIndicators;
    dataSource: 'ANGEL_SMARTAPI_BSE' | 'YAHOO_BSESN' | 'FALLBACK_REF';
    updatedAt: string;
  };
  contractMaster: {
    loaded: boolean;
    verifiedBfoContracts: number;
    activeLotSize: number;
    strikeStep: number;
    selectedExpiry: SensexExpiryInfo | null;
    availableExpiries: SensexExpiryInfo[];
    lastLoadedAt: string | null;
    error: string | null;
  };
  config: SensexAdminConfig;
  liveSafety: {
    staticIpVerified: boolean;
    brokerAuthenticated: boolean;
    paperValidationPassed: boolean;
    liveModeAuthorized: boolean;
    canPlaceLiveOrders: boolean;
    blockingReasons: string[];
  };
  scanner: {
    buyCeSignals: SensexScannerSignal[];
    buyPeSignals: SensexScannerSignal[];
    noTradeSignals: SensexScannerSignal[];
    totalScanned: number;
  };
  optionChain: SensexOptionChainRow[];
  summary: {
    openPositionsCount: number;
    todayTradesCount: number;
    remainingTrades: number;
    realizedPnl: number;
    unrealizedPnl: number;
    liveNetPnl: number;
    winningTrades: number;
    losingTrades: number;
    dailyLossLimitReached: boolean;
    dailyTradeLimitReached: boolean;
    cooldownActive?: boolean;
    cooldownRemainingSec?: number;
    tradingBlockedReason: string | null;
    tradingBlockedTag?: SensexReasonTag | null;
  };
  openPositions: SensexTradeRecord[];
  todayTrades: SensexTradeRecord[];
  recentHistory: SensexTradeRecord[];
  lastBacktest: SensexBacktestResult | null;
}

// ============================================================================
// ADMIN CONSOLE: MANUAL STATIC OUTBOUND IP MANAGEMENT & GOOGLE CLOUD NAT
// ============================================================================

export type StaticIpTrafficLight = 'GREEN' | 'YELLOW' | 'RED';

export type StaticIpConfigStatusCode =
  | 'CONNECTED_VERIFIED'
  | 'UPDATE_PENDING'
  | 'CONNECTION_FAILED'
  | 'UNCONFIGURED';

export interface StaticIpHistoryRecord {
  id: string;
  createdAt: string;
  actorEmail: string;
  actorRole: 'SUPER_ADMIN' | 'ADMIN';
  actionType:
    | 'UPDATE_IP'
    | 'ROLLBACK_IP'
    | 'AUTO_ROLLBACK'
    | 'TEST_CONNECTION'
    | 'INFRA_SYNC';
  previousIp: string | null;
  requestedIp: string | null;
  verifiedOutgoingIp: string | null;
  status: 'VERIFIED' | 'FAILED_ROLLED_BACK' | 'FAILED' | 'PENDING';
  gcpInfraSynced: boolean;
  gcpOperationName: string | null;
  reason: string | null;
  detail: string;
}

export interface GcpStaticIpInfraStatus {
  gcpApiConfigured: boolean;
  authMode: 'CLOUD_RUN_METADATA_ADC' | 'SERVICE_ACCOUNT_ENV' | 'MANUAL_INFRA_ONLY';
  projectId: string | null;
  region: string;
  cloudRunService: string | null;
  cloudRunRevision: string | null;
  vpcNetwork: string | null;
  vpcSubnet: string | null;
  vpcConnector: string | null;
  vpcEgressMode: string;
  routingMode: 'DIRECT_VPC_EGRESS' | 'SERVERLESS_VPC_CONNECTOR' | 'STATIC_PROXY' | 'UNCONFIGURED';
  cloudRouterName: string | null;
  cloudNatName: string | null;
  cloudNatAllocationMode: 'MANUAL_ONLY' | 'AUTO_ONLY' | 'UNCONFIGURED';
  reservedAddressName: string | null;
  cloudNatLight: StaticIpTrafficLight;
  cloudNatStatusLabel: string;
  liveGcpNatIps: string[];
  lastInfraCheckAt: string | null;
  infraCheckNote: string;
}

export interface StaticIpManagementOverview {
  isSuperAdmin: boolean;
  updateInProgress: boolean;
  currentStaticIp: string | null;
  previousStaticIp: string | null;
  actualOutgoingIp: string | null;
  ipSource: 'ADMIN_DB' | 'ENV' | 'UNCONFIGURED';
  probeSource: string | null;
  ipConfigStatus: StaticIpConfigStatusCode;
  ipConfigLight: StaticIpTrafficLight;
  ipConfigStatusLabel: string;
  cloudNatStatus: GcpStaticIpInfraStatus;
  backendConnectionLight: StaticIpTrafficLight;
  backendConnectionLabel: string;
  angelApiLight: StaticIpTrafficLight;
  angelApiStatusLabel: string;
  angelApiReachable: boolean;
  angelApiAuthenticated: boolean;
  angelApiLatencyMs: number | null;
  liveOrdersBlocked: boolean;
  ipMismatchErrorDetails: string | null;
  lastIpUpdateAt: string | null;
  lastIpUpdateBy: string | null;
  lastVerificationAt: string | null;
  canRollback: boolean;
  rollbackTargetIp: string | null;
  history: StaticIpHistoryRecord[];
}

export interface StaticIpUpdateResponse {
  success: boolean;
  status:
    | 'VERIFIED'
    | 'SAVED_FIXED_PENDING_EGRESS'
    | 'VERIFICATION_FAILED_ROLLED_BACK'
    | 'FAILED';
  message: string;
  rolledBack: boolean;
  previousStaticIp: string | null;
  activeStaticIp: string | null;
  measuredOutgoingIp: string | null;
  gcpInfraSynced: boolean;
  overview: StaticIpManagementOverview;
}

// ============================================================================
// HIGH VOLUME OPTIONS TRADING & STRIKE PREMIUM-WISE TRAILING SL
// ============================================================================

export type HighVolumeOptionAction = 'BUY_CE' | 'BUY_PE' | 'NO_TRADE';

export interface NseOptionChainStrikeData {
  symbol: string;
  expiryDate: string;
  strikePrice: number;
  optionType: 'CE' | 'PE';
  tradingsymbol: string;
  symboltoken: string | null;
  lotSize: number;
  ltp: number;
  change: number;
  changePercent: number;
  volume: number;
  openInterest: number;
  changeInOpenInterest: number;
  pchangeInOpenInterest: number;
  bidPrice: number;
  askPrice: number;
  bidQty: number;
  askQty: number;
  impliedVolatility: number;
}

export type OptionChainSegment = 'NSE_INDEX' | 'NSE_STOCK_FO' | 'MCX_COMMODITIES';

export interface SegmentMarketSessionStatus {
  segment: OptionChainSegment;
  exchange: 'NSE' | 'MCX';
  isOpen: boolean;
  sessionLabel: string;
  marketHoursLabel: string;
  istTime: string;
  isWeekend: boolean;
}

export type BrokerMarketDataProvider =
  | 'ANGEL_ONE'
  | 'DHAN'
  | 'KITE_CONNECT'
  | 'UPSTOX'
  | 'PUBLIC_ONLY';

export interface BrokerMarketDataConfigPublic {
  provider: BrokerMarketDataProvider;
  enabled: boolean;
  clientIdMasked: string | null;
  apiKeyMasked: string | null;
  hasAccessToken: boolean;
  angelSessionActive: boolean;
  priorityOrder: string[];
  updatedBy: string;
  updatedAt: string | null;
}

export type OptionChainDataSource =
  | 'NSE_OPTION_CHAIN'
  | 'MCX_OPTION_CHAIN'
  | 'ANGEL_SMARTAPI_LIVE'
  | 'DHAN_LIVE'
  | 'UPSTOX_LIVE'
  | 'KITE_CONNECT_LIVE'
  | 'EOD_SNAPSHOT'
  | 'UNAVAILABLE';

export interface NseOptionChainSnapshot {
  symbol: string;
  isIndex: boolean;
  segment?: OptionChainSegment;
  exchange?: 'NFO' | 'MCX';
  isEodSnapshot?: boolean;
  marketSession?: SegmentMarketSessionStatus;
  spotPrice: number;
  spotChange: number;
  spotChangePercent: number;
  expiryDates: string[];
  activeExpiry: string | null;
  timestamp: string;
  fetchedAt: string;
  source: OptionChainDataSource;
  liveDataAvailable: boolean;
  error: string | null;
  strikes: NseOptionChainStrikeData[];
}

export interface HighVolumeOptionSignal {
  signalId: string;
  symbol: string;
  isIndex: boolean;
  action: HighVolumeOptionAction;
  optionType: 'CE' | 'PE' | null;
  strikePrice: number | null;
  expiryDate: string | null;
  tradingsymbol: string | null;
  symboltoken: string | null;
  lotSize: number;
  spotPrice: number;
  spotChangePercent: number;
  spotDirection: 'RISING' | 'FALLING' | 'RANGE_BOUND';
  entryPrice: number;
  premiumChangePercent: number;
  volume: number;
  averageChainVolume: number;
  volumeSurgeRatio: number;
  openInterest: number;
  oiChange: number;
  oiChangePercent: number;
  bidPrice: number;
  askPrice: number;
  spreadPercent: number;
  liquidityScore: number;
  strengthScore: number;
  trailingSlPoints: number;
  trailingSlTierLabel: string;
  initialStopLoss: number;
  dataSource: OptionChainDataSource;
  exchange?: 'NFO' | 'MCX';
  isEodSnapshot?: boolean;
  confirmed: boolean;
  rejectionReasons: string[];
  confirmationNotes: string[];
  scannedAt: string;
}

export interface HighVolumeOptionPosition {
  id: string;
  subscriberId: string;
  subscriberEmail: string;
  tradeDate: string;
  executionMode: 'PAPER_TRADING' | 'LIVE';
  symbol: string;
  tradingsymbol: string;
  symboltoken: string | null;
  exchange: 'NFO';
  optionType: 'CE' | 'PE';
  strikePrice: number;
  expiryDate: string;
  lots: number;
  lotSize: number;
  quantity: number;
  volumeAtEntry: number;
  oiAtEntry: number;
  oiChangePctAtEntry: number;
  entryPrice: number;
  currentPremium: number;
  highestPremium: number;
  trailingSlPoints: number;
  trailingSlTierLabel: string;
  initialStopLoss: number;
  activeTrailingSl: number;
  slRaisedCount: number;
  grossPnl: number;
  netPnl: number;
  pnlPercent: number;
  status: 'OPEN' | 'TRAILING_SL_EXIT' | 'MANUAL_EXIT' | 'SQUARED_OFF' | 'REJECTED';
  orderStatus: 'PAPER_FILLED' | 'CONFIRMED' | 'PENDING_VERIFICATION' | 'REJECTED' | 'EXIT_CONFIRMED';
  brokerOrderId: string | null;
  exitBrokerOrderId: string | null;
  entryTime: string;
  exitTime: string | null;
  exitPrice: number | null;
  exitReason: string | null;
}

export interface HighVolumeOptionsConfig {
  enabled: boolean;
  autoExecuteEnabled: boolean;
  executionMode: 'PAPER_TRADING' | 'LIVE';
  minVolumeSurgeRatio: number;
  minVolumeContracts: number;
  minOiChangePercent: number;
  minSpotMovePercent: number;
  minPremiumMomentumPercent: number;
  maxSpreadPercent: number;
  defaultLots: number;
  maxOpenPositions: number;
  maxDailyTrades: number;
  updatedBy: string;
  updatedAt: string;
}

export interface HighVolumeOptionsDashboardData {
  liveDataAvailable: boolean;
  liveDataSourceUrl: 'https://www.nseindia.in/option-chain' | string;
  activeDataProvider: OptionChainDataSource;
  liveDataStatusMessage: string;
  lastRefreshedAt: string | null;
  istTime: string;
  segment?: OptionChainSegment;
  isEodFallbackMode?: boolean;
  marketSession?: SegmentMarketSessionStatus;
  brokerMarketData?: BrokerMarketDataConfigPublic;
  config: HighVolumeOptionsConfig;
  trailingSlTable: Array<{ label: string; points: number }>;
  qualifiedSignals: HighVolumeOptionSignal[];
  noTradeSignals: HighVolumeOptionSignal[];
  openPositions: HighVolumeOptionPosition[];
  closedToday: HighVolumeOptionPosition[];
  summary: {
    qualifiedCount: number;
    buyCeCount: number;
    buyPeCount: number;
    noTradeCount: number;
    openPositionsCount: number;
    todayTradesCount: number;
    liveNetPnl: number;
  };
}

// ============================================================================
// 24/7 LOGIN-INDEPENDENT AUTONOMOUS BACKEND AUTO TRADING DAEMON TYPES
// ============================================================================

export type AutonomousDaemonExecutionMode = 'PAPER_TRADING' | 'LIVE';

export type AutonomousDaemonStateLabel =
  | 'RUNNING'
  | 'PAUSED'
  | 'DISABLED'
  | 'EMERGENCY_STOPPED'
  | 'SAFETY_HALTED';

export interface AutonomousSafetyGateItem {
  key: string;
  label: string;
  passed: boolean;
  blockingLive: boolean;
  detail: string;
}

export interface AutonomousExecutionLogEntry {
  id: string;
  timestamp: string;
  triggerSource: 'INTERNAL_TIMER' | 'CLOUD_SCHEDULER' | 'STARTUP_RECOVERY' | 'ADMIN_MANUAL';
  eventType:
    | 'HEARTBEAT'
    | 'SCAN_CYCLE'
    | 'ORDER_DISPATCH'
    | 'RECOVERY'
    | 'RECONCILIATION'
    | 'SAFETY_BLOCK'
    | 'ADMIN_CONTROL'
    | 'EMERGENCY_STOP'
    | 'ERROR';
  mode: AutonomousDaemonExecutionMode;
  message: string;
  details: string | null;
}

export interface AutonomousTradingDaemonStatus {
  state: AutonomousDaemonStateLabel;
  enabled: boolean;
  paused: boolean;
  emergencyStopActive: boolean;
  emergencyStoppedAt: string | null;
  emergencyStoppedBy: string | null;
  emergencyStopReason: string | null;
  executionMode: AutonomousDaemonExecutionMode;
  paperVerified: boolean;
  paperVerifiedAt: string | null;
  paperVerifiedCycles: number;
  loginIndependent: true;
  activeDashboardSessionsCount: number;
  isMarketHours: boolean;
  istTime: string;
  scanIntervalSec: number;
  uptimeSeconds: number;
  startedAt: string;
  lastHeartbeatAt: string | null;
  lastScanAt: string | null;
  lastReconciliationAt: string | null;
  lastRecoveryAt: string | null;
  totalCycles: number;
  totalOrdersPlaced: number;
  totalErrors: number;
  consecutiveErrors: number;
  lastCycleSummary: string | null;
  lastError: string | null;
  safetyBlockedReason: string | null;
  safetyGates: AutonomousSafetyGateItem[];
  engines: {
    foAutoEnabled: boolean;
    foExecutionMode: string;
    foOpenPositions: number;
    foDailyProfitTargetInr: number;
    sensexAutoEnabled: boolean;
    sensexExecutionMode: string;
    sensexOpenPositions: number;
    highVolumeAutoEnabled: boolean;
    highVolumeExecutionMode: string;
    highVolumeOpenPositions: number;
  };
  cloudReadiness: {
    schedulerEndpointConfigured: boolean;
    staticIpConfigured: boolean;
    staticIpVerified: boolean;
    secretManagerCredentialsPresent: boolean;
    recommendedMinInstances: number;
    cpuThrottlingDisabledRequired: true;
  };
  recentLogs: AutonomousExecutionLogEntry[];
  updatedBy: string;
  updatedAt: string;
}

// ============================================================================
// STRICT DIRECTIONAL MOMENTUM STRATEGY (1m & 5m VWAP + EMA 9/21 + HH/HL + RSI)
// ============================================================================

export type DirectionalMomentumAction = 'BUY_CE' | 'BUY_PE' | 'NO_TRADE';

export type DirectionalMarketStructure = 'HH_HL' | 'LH_LL' | 'SIDEWAYS';

export interface DirectionalCheckItem {
  key: string;
  label: string;
  passed: boolean;
  detail: string;
}

export interface DirectionalMomentumIndicators {
  spotPrice: number;
  spotChangePercent: number;
  vwap: number;
  vwapTrend: 'RISING' | 'FALLING' | 'FLAT';
  spotVsVwap: 'ABOVE' | 'BELOW' | 'AT_VWAP';
  ema9_1m: number;
  ema21_1m: number;
  ema9_5m: number;
  ema21_5m: number;
  emaAlignment: 'BULLISH' | 'BEARISH' | 'CONFLICTING';
  marketStructure: DirectionalMarketStructure;
  rsi14: number;
  volumeSurgeRatio: number;
  sustainedVolumeConfirmed: boolean;
  resistanceLevel: number;
  supportLevel: number;
  breakoutConfirmedByClose: boolean;
  retestOrFollowThroughConfirmed: boolean;
  candleCount1m: number;
  candleCount5m: number;
}

export interface DirectionalOptionStrikeSelection {
  exchange: 'NFO' | 'BFO';
  optionType: 'CE' | 'PE';
  moneyness: 'ATM' | 'ITM_1';
  strikePrice: number;
  expiryDate: string;
  tradingsymbol: string;
  symboltoken: string | null;
  lotSize: number;
  ltp: number;
  premiumChangePercent: number;
  volume: number;
  openInterest: number;
  oiChange: number;
  oiChangePercent: number;
  bidPrice: number;
  askPrice: number;
  spreadPercent: number;
  trailingSlPoints: number;
  trailingSlTierLabel: string;
  initialStopLoss: number;
  targetPrice: number;
  dataSource: 'NSE_OPTION_CHAIN' | 'ANGEL_SMARTAPI_LIVE' | 'SENSEX_BFO_LIVE' | 'UNAVAILABLE';
}

export interface DirectionalMomentumSignal {
  signalId: string;
  symbol: string;
  instrumentGroup: 'INDEX' | 'FO_STOCK';
  exchange: 'NSE' | 'BSE';
  action: DirectionalMomentumAction;
  qualified: boolean;
  statusLabel: 'QUALIFIED' | 'NO TRADE';
  indicators: DirectionalMomentumIndicators;
  selectedStrike: DirectionalOptionStrikeSelection | null;
  confirmationChecks: DirectionalCheckItem[];
  falseBreakoutGuards: DirectionalCheckItem[];
  rejectionReasons: string[];
  confirmationNotes: string[];
  confidenceScore: number;
  dataSource: string;
  scannedAt: string;
}

export interface DirectionalMomentumConfig {
  enabled: boolean;
  autoExecuteEnabled: boolean;
  executionMode: 'PAPER_TRADING' | 'LIVE';
  minVolumeSurgeRatio: number;
  bullishRsiMin: number;
  bearishRsiMax: number;
  maxSpreadPercent: number;
  minOptionVolume: number;
  minOptionOiChangePercent: number;
  preferItmOneStrike: boolean;
  riskRewardRatio: number;
  defaultLots: number;
  maxOpenPositions: number;
  maxDailyTrades: number;
  paperVerified: boolean;
  paperVerifiedAt: string | null;
  updatedBy: string;
  updatedAt: string;
}

export interface DirectionalMomentumTrade {
  id: string;
  subscriberId: string;
  subscriberEmail: string;
  tradeDate: string;
  executionMode: 'PAPER_TRADING' | 'LIVE';
  symbol: string;
  exchange: 'NFO' | 'BFO';
  tradingsymbol: string;
  symboltoken: string | null;
  optionType: 'CE' | 'PE';
  moneyness: 'ATM' | 'ITM_1';
  strikePrice: number;
  expiryDate: string;
  lots: number;
  lotSize: number;
  quantity: number;
  entryPrice: number;
  currentPremium: number;
  highestPremium: number;
  trailingSlPoints: number;
  initialStopLoss: number;
  activeTrailingSl: number;
  targetPrice: number;
  grossPnl: number;
  netPnl: number;
  pnlPercent: number;
  status: 'OPEN' | 'TARGET_HIT' | 'TRAILING_SL_EXIT' | 'MANUAL_EXIT' | 'SQUARED_OFF' | 'REJECTED';
  orderStatus: 'PAPER_FILLED' | 'CONFIRMED' | 'EXIT_CONFIRMED' | 'REJECTED';
  brokerOrderId: string | null;
  exitBrokerOrderId: string | null;
  entryTime: string;
  exitTime: string | null;
  exitPrice: number | null;
  exitReason: string | null;
}

export interface DirectionalMomentumPaperMetrics {
  totalPaperTrades: number;
  closedPaperTrades: number;
  winningPaperTrades: number;
  losingPaperTrades: number;
  winRatePct: number;
  netPaperPnl: number;
  paperVerified: boolean;
  paperVerifiedAt: string | null;
}

export interface DirectionalMomentumDashboardData {
  istTime: string;
  lastRefreshedAt: string | null;
  config: DirectionalMomentumConfig;
  paperMetrics: DirectionalMomentumPaperMetrics;
  qualifiedSignals: DirectionalMomentumSignal[];
  noTradeSignals: DirectionalMomentumSignal[];
  openPositions: DirectionalMomentumTrade[];
  closedToday: DirectionalMomentumTrade[];
  summary: {
    totalScanned: number;
    qualifiedCount: number;
    buyCeCount: number;
    buyPeCount: number;
    noTradeCount: number;
    openPositionsCount: number;
    todayTradesCount: number;
    liveNetPnl: number;
  };
}

export type GlobalTradingMode = 'PAPER' | 'LIVE';

export interface GlobalTradingModeStatus {
  tradingMode: GlobalTradingMode;
  foExecutionMode: 'PAPER_TRADING' | 'BROKER_LIVE';
  simpleExecutionMode: 'PAPER_TRADING' | 'LIVE';
  updatedBy: string;
  updatedAt: string;
  switchCount: number;
  switchingInProgress: boolean;
  liveReadiness: {
    canEnableLive: boolean;
    angelConnected: boolean;
    angelAuthenticated: boolean;
    staticIpVerified: boolean;
    liveOrdersBlocked: boolean;
    actualOutgoingIp: string | null;
    configuredStaticIp: string | null;
    blockingReasons: string[];
  };
}

export interface DrawdownTradeSettingsStatus {
  is_enabled: boolean;
  drawdown_trade_count: number;
  drawdown_lot_size: number;
  updatedBy: string;
  updatedAt: string;
}

// ============================================================================
// UPGRADED PRECISION AUTO-TRADING ENGINE, SIGNAL SCANNER & 3-STAGE EXIT TYPES
// ============================================================================

export type PrecisionTradingMode = 'PAPER_FIRST_5_DAYS' | 'LIVE';

export type PrecisionExitStage =
  | 'INITIAL_ATR_SL'
  | 'STAGE_1_BREAKEVEN_PLUS_2'
  | 'STAGE_2_PARTIAL_50PCT_BOOKED'
  | 'STAGE_3_5M_EMA9_RUNNER';

export type PrecisionSessionWindowCode =
  | 'MORNING_ACTIVE'
  | 'AFTERNOON_ACTIVE'
  | 'OPENING_VOLATILITY_BLOCKED'
  | 'MIDDAY_THETA_BLOCKED'
  | 'SQUARE_OFF_CUTOFF'
  | 'MARKET_CLOSED';

export interface PrecisionTradingConfig {
  trading_mode: PrecisionTradingMode;
  auto_trading_enabled: boolean;
  max_trades_per_day: number;
  max_concurrent_trades?: number;
  max_consecutive_losses: number;
  max_risk_per_trade_inr: number;
  account_capital_inr: number;
  risk_per_trade_pct: number;
  daily_max_loss_inr: number;
  daily_profit_lock_trigger_inr: number;
  daily_profit_floor_inr: number;
  daily_profit_lock_trigger_pct: number;
  daily_profit_lock_protect_pct: number;
  cooldown_minutes_after_sl: number;
  cooldown_after_2_losses_min: number;
  min_signal_score: number;
  adx_min_threshold: number;
  breakout_body_atr_multiplier: number;
  require_candle_close_confirmation: boolean;
  require_vwap_alignment: boolean;
  sideways_market_filter_enabled: boolean;
  min_risk_reward_ratio: number;
  trailing_sl_enabled: boolean;
  custom_lot_size_override: number | null;
  quantity_multiplier: number;
  rsi_bullish_min: number;
  rsi_bullish_max: number;
  rsi_bearish_min: number;
  rsi_bearish_max: number;
  volume_surge_multiplier: number;
  max_bid_ask_spread: number;
  max_bid_ask_spread_pct: number;
  target_delta_min: number;
  target_delta_max: number;
  expiry_rollover_time_ist: string;
  expiry_rollover_to_next_week: boolean;
  order_execution_type: 'LIMIT_WITH_CHASE' | 'MARKET';
  limit_chase_tick_offset: number;
  limit_chase_max_pct: number;
  limit_chase_timeout_sec: number;
  sl_atr_multiplier: number;
  breakeven_plus_inr: number;
  partial_book_50pct_at_rr: number;
  trail_remaining_with: '5m_EMA_9' | 'EMA9_OR_CHANDELIER_1ATR';
  chandelier_atr_multiplier: number;
  time_exit_enabled: boolean;
  time_exit_candles: number;
  time_exit_min_rr: number;
  morning_session_start: string;
  morning_session_end: string;
  afternoon_session_start: string;
  afternoon_session_end: string;
  nse_last_entry_time_ist: string;
  mcx_last_entry_time_ist: string;
  auto_square_off_time: string;
  expiry_afternoon_strike_mode: '2_STEP_ITM_ONLY' | 'NEXT_WEEK_EXPIRY';
  fo_entry_confluence?: FoEntryConfluenceConfig;
  updatedBy: string;
  updatedAt: string;
}

export interface PrecisionSessionWindowStatus {
  code: PrecisionSessionWindowCode;
  label: string;
  entriesAllowed: boolean;
  shouldSquareOff: boolean;
  isAfternoonSession: boolean;
  isExpiryRolloverWindow: boolean;
  mcxEntriesAllowed: boolean;
  istTime: string;
  istDate: string;
  activeWindowLabel: string;
  strikeRuleLabel: string;
  reason: string;
}

export interface PrecisionIndicatorSnapshot {
  spotPrice: number;
  spotChangePercent: number;
  close15m: number;
  ema21_15m: number;
  vwap_15m: number;
  trend15m: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  close5m: number;
  open5m: number;
  candleBody5m: number;
  candleBodyAtrRatio: number;
  candleCloseConfirmed: boolean;
  spotVsVwapAligned: boolean;
  ema9_5m: number;
  ema21_5m: number;
  ema50_5m: number;
  emaStack5m: 'BULLISH' | 'BEARISH' | 'MIXED';
  supertrend10_2: 'GREEN' | 'RED' | 'NEUTRAL';
  supertrendValue: number;
  adx14_5m: number;
  plusDi14: number;
  minusDi14: number;
  rsi14_5m: number;
  atr14_5m: number;
  volumeRatio10: number;
  current5mVolume: number;
  avg10Volume: number;
  candleCount5m: number;
  candleCount15m: number;
  ema50_15m?: number;
  supertrend15m?: 'GREEN' | 'RED' | 'NEUTRAL';
  adx14_15m?: number;
  atrSqueezeRatio?: number;
  inNoTradeDeadZone?: boolean;
  opposingOiChange?: number;
  opposingOiUnwinding?: boolean;
  atmIv?: number;
  ivCrushDetected?: boolean;
  volumeRatio20?: number;
  avg20Volume?: number;
  adx14_5m_prev?: number;
  adxRising?: boolean;
  extensionAtr?: number;
  wickRejectionPct?: number;
  ema9SlopeAligned?: boolean;
}

export interface PrecisionStrikeCandidate {
  symbol: string;
  exchange: 'NFO' | 'BFO';
  tradingsymbol: string;
  symboltoken: string | null;
  optionType: 'CE' | 'PE';
  strikePrice: number;
  moneyness: 'ATM' | '1_STEP_ITM' | '2_STEP_ITM';
  expiryDate: string;
  isExpiryDay: boolean;
  isExpiryAfternoonRuleApplied: boolean;
  rolledToNextWeekExpiry: boolean;
  estimatedDelta: number;
  deltaInRange: boolean;
  lotSize: number;
  ltp: number;
  bidPrice: number;
  askPrice: number;
  bidAskSpreadInr: number;
  bidAskSpreadPct: number;
  limitEntryPrice: number;
  limitChaseMaxPrice: number;
  volume: number;
  openInterest: number;
  oiChangePercent: number;
  oiConfirmed: boolean;
  suggestedLots: number;
  suggestedQuantity: number;
  initialSlPremium: number;
  initialRiskPerUnit: number;
  maxRiskInr: number;
  stage1BreakevenTrigger: number;
  stage1BreakevenSl: number;
  stage2PartialTrigger: number;
  stage2SlLevel: number;
  targetPremium?: number;
  riskRewardRatio?: number;
}

export interface PrecisionRuleCheckItem {
  key: string;
  label: string;
  passed: boolean;
  weight: number;
  scoreEarned: number;
  detail: string;
}

export interface PrecisionSignalEvaluation {
  signalId: string;
  symbol: string;
  exchange: 'NFO' | 'BFO';
  direction: 'BUY_CE' | 'BUY_PE' | 'NO_TRADE';
  qualified: boolean;
  signalScore: number;
  minScoreRequired: number;
  statusLabel: 'QUALIFIED' | 'BLOCKED' | 'NO_TRADE';
  indicators: PrecisionIndicatorSnapshot;
  selectedStrike: PrecisionStrikeCandidate | null;
  ruleChecks: PrecisionRuleCheckItem[];
  rejectionReasons: string[];
  foEntryConfluence?: FoEntryConfluenceEvaluation;
  cooldownActiveUntil: string | null;
  dataSource: string;
  scannedAt: string;
}

export interface PrecisionTradePosition {
  id: string;
  subscriberId: string;
  subscriberEmail: string;
  tradeDate: string;
  tradingMode: PrecisionTradingMode;
  symbol: string;
  exchange: 'NFO' | 'BFO';
  tradingsymbol: string;
  symboltoken: string | null;
  optionType: 'CE' | 'PE';
  strikePrice: number;
  moneyness: 'ATM' | '1_STEP_ITM' | '2_STEP_ITM';
  expiryDate: string;
  lotSize: number;
  initialLots: number;
  initialQuantity: number;
  remainingLots: number;
  remainingQuantity: number;
  bookedPartialLots: number;
  bookedPartialQuantity: number;
  entryPrice: number;
  currentPremium: number;
  highestPremium: number;
  atr14AtEntry: number;
  initialStopLoss: number;
  initialRiskPerUnit: number;
  activeStopLoss: number;
  targetPrice?: number | null;
  trailingSlEnabled?: boolean;
  chandelierStopPrice: number | null;
  stage1TriggerPrice: number;
  stage2TriggerPrice: number;
  exitStage: PrecisionExitStage;
  candlesElapsed: number;
  reachedHalfR: boolean;
  executionMethod: 'LIMIT_WITH_CHASE' | 'MARKET' | 'PAPER_LIMIT_CHASE';
  partialBookedAt: string | null;
  partialBookedPrice: number | null;
  realizedPartialPnl: number;
  currentEma9_5m: number | null;
  lastClosed5mClose: number | null;
  signalScore: number;
  unrealizedPnl: number;
  totalPnl: number;
  pnlPercent: number;
  status:
    | 'OPEN'
    | 'SL_EXIT'
    | 'STAGE_1_BE_EXIT'
    | 'STAGE_2_1R_SL_EXIT'
    | 'STAGE_3_EMA9_EXIT'
    | 'STAGE_3_CHANDELIER_EXIT'
    | 'TIME_EXIT_8_CANDLES'
    | 'DAILY_LOSS_LOCK_EXIT'
    | 'PROFIT_LOCK_FLOOR_EXIT'
    | 'AUTO_SQUARE_OFF_1515'
    | 'MANUAL_EXIT';
  brokerOrderId: string | null;
  partialBrokerOrderId: string | null;
  exitBrokerOrderId: string | null;
  entryTime: string;
  exitTime: string | null;
  exitPrice: number | null;
  exitReason: string | null;
  isSimulation?: boolean;
  protectiveSlOrderId?: string | null;
}

export interface PrecisionCooldownItem {
  key: string;
  symbol: string;
  direction: 'CE' | 'PE' | 'ALL';
  triggeredAt: string;
  expiresAt: string;
  remainingMinutes: number;
}

export interface PrecisionDailyGuardrailState {
  tradeDate: string;
  tradesCompleted: number;
  maxTradesPerDay: number;
  tradeCapReached: boolean;
  consecutiveLosses: number;
  maxConsecutiveLosses: number;
  consecutiveLossLocked: boolean;
  portfolioCooldownUntil: string | null;
  portfolioCooldownRemainingMin: number;
  dailyRealizedPnl: number;
  dailyUnrealizedPnl: number;
  dailyMtmPnl: number;
  dailyMtmPct: number;
  accountCapitalInr: number;
  dailyMaxLossInr: number;
  dailyLossLocked: boolean;
  profitLockTriggerInr: number;
  profitLockFloorInr: number;
  profitLockTriggerPct: number;
  profitLockProtectPct: number;
  profitLockArmed: boolean;
  profitLockPeakPnl: number;
  profitLockTriggered: boolean;
  autoTradingLocked: boolean;
  lockReason: string | null;
  activeCooldowns: PrecisionCooldownItem[];
  capitalLossKillSwitchInr?: number;
  profitSizingReduced50Pct?: boolean;
  liveAutoPausedToPaper?: boolean;
}

export interface PrecisionAlertEntry {
  id: string;
  timestamp: string;
  severity: 'INFO' | 'WARNING' | 'CRITICAL';
  category:
    | 'CIRCUIT_BREAKER'
    | 'PROFIT_LOCK'
    | 'COOLDOWN'
    | 'EXIT_STAGE'
    | 'GUARDRAIL'
    | 'SIMULATION'
    | 'RULE_BLOCKED'
    | 'AUTO_EXECUTION'
    | 'MANUAL_OVERRIDE';
  message: string;
  details: string | null;
}

export interface PrecisionDashboardData {
  istTime: string;
  lastRefreshedAt: string | null;
  config: PrecisionTradingConfig;
  sessionWindow: PrecisionSessionWindowStatus;
  guardrails: PrecisionDailyGuardrailState;
  liveSafety: {
    masterMode: GlobalTradingMode;
    staticIpVerified: boolean;
    smartApiAuthenticated: boolean;
    liveOrderExecutionAllowed: boolean;
    blockingReasons: string[];
  };
  evaluations: PrecisionSignalEvaluation[];
  openPositions: PrecisionTradePosition[];
  closedToday: PrecisionTradePosition[];
  recentAlerts: PrecisionAlertEntry[];
  foSkippedDiagnostics?: FoSkippedSignalDiagnostic[];
  summary: {
    scannedCount: number;
    qualifiedCount: number;
    openPositionsCount: number;
    closedTodayCount: number;
    totalDailyPnl: number;
  };
}

// ============================================================================
// UNIFIED PERSISTENT MASTER TRADING CONTROL PANEL (system_trading_config)
// ============================================================================

export interface StrategyModulesConfig {
  precision_rules_engine: boolean;
  qualified_stocks_options: boolean;
  directional_momentum: boolean;
  high_vol_options_trail_sl: boolean;
  sensex_options_scalping: boolean;
}

export type StrategyModuleKey = keyof StrategyModulesConfig;

export interface SensexScalpingSettingsConfig {
  sl_mode: 'FIXED_POINTS' | 'ATR_1X';
  fixed_sl_points: number;
  limit_buffer_points: number;
  max_spread_points: number;
  post_sl_cooldown_min: number;
  scalping_timeframe: '1m' | '3m';
  adx_min_threshold: number;
  volume_multiplier_min: number;
  partial_exit_enabled: boolean;
}

export interface FoEntryConfluenceConfig {
  enabled: boolean;
  breakout_body_atr_min: number;
  wick_rejection_min_pct: number;
  max_extension_atr: number;
  require_vwap_alignment: boolean;
  volume_lookback_candles: number;
  volume_surge_multiplier: number;
  pullback_contraction_max_ratio: number;
  adx_min_threshold: number;
  require_adx_rising: boolean;
  rsi_ce_min: number;
  rsi_ce_max: number;
  rsi_pe_min: number;
  rsi_pe_max: number;
  require_ema9_ema21_alignment: boolean;
  swing_lookback_candles: number;
}

export interface FoEntryConfluenceEvaluation {
  applied: boolean;
  passed: boolean;
  direction: 'CE' | 'PE';
  entrySetupType: 'BREAKOUT' | 'PULLBACK_REJECTION' | 'NONE';
  priceActionPassed: boolean;
  volumePassed: boolean;
  momentumPassed: boolean;
  bodyAtrRatio: number;
  wickRejectionPct: number;
  extensionAtr: number;
  volumeRatio20: number;
  avg20Volume: number;
  pullbackContractingVol: boolean;
  adx14: number;
  adx14Prev: number;
  adxRising: boolean;
  rsi14: number;
  ema9: number;
  ema9Prev: number;
  ema21: number;
  emaAligned: boolean;
  vwapAligned: boolean;
  summary: string;
  skippedReasons: string[];
}

export interface FoSkippedSignalDiagnostic {
  id: string;
  timestamp: string;
  istTime: string;
  symbol: string;
  exchange: 'NFO' | 'BFO';
  direction: 'CE' | 'PE';
  entrySetupType: 'BREAKOUT' | 'PULLBACK_REJECTION' | 'NONE';
  failedPillars: Array<'PRICE_ACTION' | 'VOLUME' | 'MOMENTUM' | 'OTHER'>;
  primaryReason: string;
  allReasons: string[];
  metrics: {
    spotPrice: number;
    vwap: number;
    bodyAtrRatio: number;
    wickRejectionPct: number;
    extensionAtr: number;
    volumeRatio20: number;
    adx14: number;
    adx14Prev: number;
    rsi14: number;
  };
}

export type ActiveRuleSetMode = 'OLD_RULES' | 'NEW_RULES' | 'BOTH' | 'NONE';

export interface RuleSetsConfig {
  old_rules_enabled: boolean;
  new_rules_enabled: boolean;
  active_rule_set: ActiveRuleSetMode;
  new_rules_items: {
    fo_price_action_confluence: boolean;
    first_5m_orb?: boolean;
    tradingview_jay_ganesh_v3?: boolean;
  };
}

export interface SystemTradingConfig {
  // 0. Centralized Strategy Module Master Switches (Single Source of Truth)
  strategy_modules?: StrategyModulesConfig;
  sensex_scalping?: SensexScalpingSettingsConfig;
  fo_entry_confluence?: FoEntryConfluenceConfig;
  rule_sets?: RuleSetsConfig;

  // 1. Entry & Filters
  require_candle_close_confirmation: boolean;
  require_vwap_alignment: boolean;
  sideways_market_filter_enabled: boolean;
  min_risk_reward_ratio: number;
  adx_period: number;
  adx_min_threshold: number;
  breakout_body_atr_multiplier: number;
  min_signal_score: number;
  volume_surge_multiplier: number;
  rsi_bullish_min: number;
  rsi_bullish_max: number;
  rsi_bearish_min: number;
  rsi_bearish_max: number;
  block_opening_start_ist: string;
  block_opening_end_ist: string;
  nse_last_entry_time_ist: string;
  mcx_last_entry_time_ist: string;
  auto_square_off_time_ist: string;
  mcx_square_off_time_ist: string;
  enabled_segments: {
    NIFTY: boolean;
    BANKNIFTY: boolean;
    SENSEX: boolean;
    FINNIFTY: boolean;
    FO_STOCKS: boolean;
    MCX_COMMODITY: boolean;
  };

  // 2. Strike & Execution
  strike_selection_mode: 'ATM_OR_1_ITM';
  target_delta_min: number;
  target_delta_max: number;
  expiry_rollover_to_next_week: boolean;
  expiry_rollover_time_ist: string;
  max_bid_ask_spread_pct: number;
  order_execution_type: 'LIMIT_WITH_CHASE' | 'MARKET';
  limit_chase_tick_offset: number;
  limit_chase_max_pct: number;
  limit_chase_timeout_sec: number;
  enableSpreadGuard?: boolean;
  maxSpreadIndex?: number;
  maxSpreadMcx?: number;
  useLimitEntry?: boolean;
  limitEntryBuffer?: number;
  limitCancelTimeoutSec?: number;
  auto_trading_enabled: boolean;
  scanner_enabled: boolean;

  // 3. Exits & Trailing
  initial_sl_atr_multiplier: number;
  breakeven_trigger_rr: number;
  breakeven_brokerage_buffer_inr: number;
  partial_book_pct: number;
  partial_book_rr: number;
  runner_trail_mode: 'EMA9_OR_CHANDELIER_1ATR' | '5m_EMA_9';
  chandelier_atr_multiplier: number;
  time_exit_enabled: boolean;
  time_exit_candles: number;
  time_exit_min_rr: number;
  trailing_sl_enabled: boolean;

  // 4. Risk, Capital & Manual Lot Overrides
  account_capital_inr: number;
  risk_per_trade_pct: number;
  max_risk_per_trade_inr: number;
  max_trades_per_day: number;
  max_open_positions: number;
  max_concurrent_trades?: number;
  max_consecutive_losses: number;
  cooldown_after_2_losses_min: number;
  daily_max_loss_inr: number;
  daily_profit_target_inr?: number;
  profit_trail_mode?: 'STEP_TRAIL' | 'FIXED_BUFFER';
  trail_step_trigger_inr?: number;
  trail_step_raise_inr?: number;
  trailing_buffer_inr?: number;
  slippage_buffer_inr?: number;
  admin_target_enforced?: boolean;
  daily_profit_lock_trigger_pct: number;
  daily_profit_lock_protect_pct: number;
  no_recovery_averaging: boolean;
  drawdown_mode_enabled: boolean;
  drawdown_trade_count: number;
  drawdown_lot_size: number;
  custom_lot_size_override: number | null;
  quantity_multiplier: number;

  // 5. System & Polling Preferences
  auto_refresh_interval_sec: number;
  notifications_audio_enabled: boolean;
  notifications_vibration_enabled: boolean;
  notifications_browser_enabled: boolean;

  // Audit metadata (persisted in backend DB — survives admin logout)
  version: number;
  updatedBy: string;
  updatedAt: string;
}

export interface CentralizedConfigReadiness {
  ready: boolean;
  failClosedBlocked: boolean;
  source: 'FIRESTORE_SYNCED' | 'FAIL_CLOSED_UNLOADED';
  lastSyncedAt: string | null;
  error: string | null;
  configVersion: number;
  dailyProfitTargetInr: number;
}

export interface EnginePnlBreakdownItem {
  engineId: string;
  engineName: string;
  shortLabel: string;
  isActive: boolean;
  executionMode: 'PAPER' | 'LIVE' | 'MIXED';
  openPositionsCount: number;
  closedTradesCount: number;
  realizedPnl: number;
  unrealizedPnl: number;
  netPnl: number;
  profitProtectionActive: boolean;
  protectedFloorInr: number | null;
  statusNote: string;
}

export interface CombinedPortfolioPnlSummary {
  scope: 'ADMIN_ALL' | 'SUBSCRIBER';
  tradingDate: string;
  totalRealizedPnl: number;
  totalUnrealizedPnl: number;
  totalCombinedPnl: number;
  totalOpenPositions: number;
  totalClosedTrades: number;
  activeEnginesCount: number;
  inactiveEnginesCount: number;
  dailyProfitTargetInr: number;
  dailyMaxLossInr: number;
  profitProtectionModeActive: boolean;
  profitProtectionFloorInr: number | null;
  peakCombinedPnlInr: number;
  configReadiness: CentralizedConfigReadiness;
  engines: EnginePnlBreakdownItem[];
  updatedAt: string;
}

export interface UnifiedActivePositionOverrideItem {
  id: string;
  source: 'precision' | 'algo';
  symbol: string;
  tradingsymbol: string;
  exchange: string;
  optionType: string;
  side: 'BUY' | 'SELL';
  lots: number;
  quantity: number;
  entryPrice: number;
  currentPrice: number;
  targetPrice: number;
  stopLossPrice: number;
  trailingSlEnabled: boolean;
  pnl: number;
  pnlPercent: number;
  executionMode: string;
  brokerOrderId: string | null;
  entryTime: string;
}

// ============================================================================
// INTRADAY NIFTY 50 STOCK SELECTION & ATM OPTIONS EXECUTION MODULE TYPES
// ============================================================================

export type Nifty50SectorKey =
  | 'NIFTY_BANK'
  | 'NIFTY_IT'
  | 'NIFTY_AUTO'
  | 'NIFTY_PHARMA'
  | 'NIFTY_FMCG'
  | 'NIFTY_METAL'
  | 'NIFTY_ENERGY'
  | 'NIFTY_REALTY'
  | 'NIFTY_FIN_SERVICE';

export type Nifty50MarketBias = 'BULLISH' | 'BEARISH' | 'SIDEWAYS_HALT' | 'PRE_925_WAIT';

export type Nifty50ProductType = 'INTRADAY' | 'CARRYFORWARD';

export interface Nifty50MarketTrendSnapshot {
  evaluatedAtIst: string;
  windowLabel: string;
  niftySpot: number;
  previousClose: number;
  vwap915To925: number;
  changePct: number;
  abovePrevClose: boolean;
  aboveVwap: boolean;
  bias: Nifty50MarketBias;
  entriesHalted: boolean;
  reason: string;
}

export interface Nifty50SectorScore {
  key: Nifty50SectorKey;
  name: string;
  yahooTicker: string;
  ltp: number;
  previousClose: number;
  changePct: number;
  rank: number;
  selected: boolean;
  dataSource: 'INDEX_FEED' | 'CONSTITUENT_PROXY';
}

export interface Nifty50LowestVolumeCandleSetup {
  candleTimestamp: number;
  candleTimeIst: string;
  candleType: 'PULLBACK_RED' | 'WEAK_BOUNCE_GREEN';
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  isLowestSessionVolumeEx915: boolean;
  entryTriggerPrice: number;
  entryTriggerBasis: 'OPEN' | 'EXTREME';
  stopLossPrice: number;
  stopLossBasis: 'CLOSE' | 'EXTREME';
  riskR: number;
  target1Price2R: number;
  triggerStatus: 'WAITING_SETUP' | 'ARMED_PENDING_BREAKOUT' | 'TRIGGERED' | 'INVALIDATED';
  triggerReason: string;
}

export interface Nifty50StockCandidate {
  symbol: string;
  name: string;
  sectorKey: Nifty50SectorKey;
  sectorName: string;
  ltp: number;
  previousClose: number;
  changePct925: number;
  absChangePct925: number;
  relativeScoreVsNifty: number;
  rank: number;
  passesMomentumBand: boolean;
  rejectionReason: string | null;
  atmStrike: number;
  optionType: 'CE' | 'PE';
  expiryLabel: string;
  contractSymbol: string;
  lotSize: number;
  estimatedAtmPremium: number;
  setup: Nifty50LowestVolumeCandleSetup | null;
}

export interface Nifty50SectorOptionsConfig {
  enabled: boolean;
  autoExecuteOnTrigger: boolean;
  productType: Nifty50ProductType; // INTRADAY (MIS -> 15:15 IST) or CARRYFORWARD (NRML -> 15:25 IST)
  topSectorCount: 1 | 2;
  maxCandidates: number;
  maxConcurrentTrades: number;
  minAbsChangePct: number; // 0.5%
  maxAbsChangePct: number; // 5.0%
  requestedLots: number; // Enforced >= 2 and even
  triggerBasis: 'OPEN' | 'EXTREME'; // OPEN (default) or High (Bullish)/Low (Bearish)
  stopLossBasis: 'CLOSE' | 'EXTREME'; // CLOSE (default) or Low (Bullish)/High (Bearish)
  partialExitRr: number; // 2.0 (1:2 R:R -> 2R)
  partialExitFraction: number; // 0.5 (50% quantity)
  eodSquareOffMisIst: string; // 15:15
  eodSquareOffNrmlIst: string; // 15:25
  updatedBy: string;
  updatedAt: string;
}

export interface Nifty50PendingTriggerOrder {
  id: string;
  symbol: string;
  sectorName: string;
  bias: 'BULLISH' | 'BEARISH';
  optionType: 'CE' | 'PE';
  atmStrike: number;
  contractSymbol: string;
  expiryLabel: string;
  triggerPrice: number;
  stopLossPrice: number;
  riskR: number;
  target1Price2R: number;
  lots: number;
  lotSize: number;
  totalQuantity: number;
  productType: Nifty50ProductType;
  setupCandleTimeIst: string;
  setupCandleVolume: number;
  status: 'PENDING' | 'TRIGGERED' | 'CANCELLED_EOD' | 'CANCELLED_BIAS_HALT' | 'CANCELLED_MANUAL';
  createdAt: string;
  updatedAt: string;
  note: string;
}

export interface Nifty50SectorOptionsPosition {
  id: string;
  symbol: string;
  sectorName: string;
  bias: 'BULLISH' | 'BEARISH';
  optionType: 'CE' | 'PE';
  atmStrike: number;
  expiryLabel: string;
  contractSymbol: string;
  tradingsymbol: string;
  symboltoken: string | null;
  productType: Nifty50ProductType;
  executionMode: 'PAPER_TRADING' | 'BROKER_LIVE';
  status: 'OPEN' | 'PARTIAL_BOOKED_BE' | 'CLOSED_SL' | 'CLOSED_BE_TRAIL' | 'CLOSED_EOD' | 'CLOSED_MANUAL';
  underlyingEntryPrice: number;
  underlyingCurrentPrice: number;
  underlyingInitialSl: number;
  underlyingActiveSl: number;
  riskR: number;
  underlyingTarget1_2R: number;
  optionEntryPrice: number;
  optionCurrentPrice: number;
  optionActiveSl: number;
  lotSize: number;
  initialLots: number;
  remainingLots: number;
  initialQuantity: number;
  remainingQuantity: number;
  partialBookedAt2R: boolean;
  partialBookedLots: number;
  partialExitOptionPrice: number | null;
  partialBookedPnlInr: number;
  breakevenSlActive: boolean;
  realizedPnlInr: number;
  unrealizedPnlInr: number;
  netPnlInr: number;
  brokerEntryOrderId: string | null;
  brokerPartialOrderId: string | null;
  brokerExitOrderId: string | null;
  brokerSlOrderId: string | null;
  entryTimeIst: string;
  exitTimeIst: string | null;
  exitReason: string | null;
  setupCandleTimeIst: string;
  setupCandleVolume: number;
}

export interface Nifty50SectorOptionsEvent {
  id: string;
  timestampIst: string;
  level: 'INFO' | 'TRIGGER' | 'ORDER' | 'PARTIAL_EXIT' | 'EOD_SQUAREOFF' | 'BLOCKED';
  symbol: string;
  message: string;
}

export interface Nifty50SectorOptionsDashboard {
  generatedAt: string;
  istTime: string;
  globalTradingMode: 'PAPER' | 'LIVE';
  config: Nifty50SectorOptionsConfig;
  marketTrend: Nifty50MarketTrendSnapshot;
  sectors: Nifty50SectorScore[];
  selectedSectors: Nifty50SectorScore[];
  candidates: Nifty50StockCandidate[];
  excludedStocksCount: number;
  pendingTriggers: Nifty50PendingTriggerOrder[];
  openPositions: Nifty50SectorOptionsPosition[];
  closedPositionsToday: Nifty50SectorOptionsPosition[];
  events: Nifty50SectorOptionsEvent[];
  summary: {
    openPositionsCount: number;
    pendingTriggersCount: number;
    closedTodayCount: number;
    totalRealizedPnlInr: number;
    totalUnrealizedPnlInr: number;
    totalNetPnlInr: number;
    eodSquareOffTimeIst: string;
    eodSquareOffTriggered: boolean;
  };
}

// ============================================================================
// MANUAL TRADE LIMITS, INTEGRATED QUALIFICATION, VAULT & SCHEDULER TYPES
// ============================================================================

export interface ManualTradeLimitsConfig {
  dailyTradeLimit: number;
  tradeQuantityLots: number;
  applyToAllRules: boolean;
  updatedBy: string;
  updatedAt: string;
  syncedEngines: {
    foStrategyMaxNormalTrades: number;
    foStrategyFixedLots: number;
    sensexMaxDailyTrades: number;
    sensexLotQuantity: number;
    highVolumeMaxDailyTrades: number;
    highVolumeDefaultLots: number;
    directionalMaxDailyTrades: number;
    directionalDefaultLots: number;
    algoDailyTradeLimit: number;
    algoConfiguredLots: number;
  };
}

export type IntegratedRuleEngineId =
  | 'STOCK_BREAKOUT_OI'
  | 'FO_ATM_MOMENTUM'
  | 'HIGH_VOLUME_OI'
  | 'DIRECTIONAL_MOMENTUM'
  | 'SENSEX_OPTIONS';

export interface IntegratedRuleContribution {
  engineId: IntegratedRuleEngineId;
  engineLabel: string;
  qualified: boolean;
  engineScore: number;
  summary: string;
}

export interface IntegratedTradeOpportunity {
  rank: number;
  opportunityId: string;
  symbol: string;
  displayName: string;
  instrumentCategory: 'NIFTY' | 'BANKNIFTY' | 'SENSEX' | 'COMMODITY' | 'STOCK_FO';
  optionType: 'CE' | 'PE' | 'FUT';
  actionLabel: string;
  contractSymbol: string;
  strikePrice: number | null;
  spotPrice: number;
  entryPrice: number;
  stopLossPrice: number;
  targetPrice: number;
  riskRewardRatio: number;
  changePercent: number;
  oiChangePercent: number | null;
  volume: number;
  qualificationScore: number;
  qualificationTier: 'TOP_QUALIFIED' | 'QUALIFIED' | 'WATCHLIST';
  confluenceCount: number;
  totalApplicableEngines: number;
  matchedEngines: IntegratedRuleContribution[];
  matchedRules: string[];
  dataSource: string;
  updatedAt: string;
}

export interface IntegratedOpportunitiesResponse {
  success: boolean;
  topOpportunities: IntegratedTradeOpportunity[];
  allAnalyzedCount: number;
  qualifiedCount: number;
  niftyDirection: string;
  marketStatus: string;
  istTime: string;
  enginesIntegrated: Array<{
    engineId: IntegratedRuleEngineId;
    label: string;
    totalSignals: number;
    qualifiedSignals: number;
  }>;
  updatedAt: string;
}

export interface BrokerStaticIpVaultInput {
  clientId?: string;
  apiKey?: string;
  mpin?: string;
  totpSecret?: string;
  verifiedStaticIpv4?: string;
  markStaticIpVerified?: boolean;
}

export interface BrokerStaticIpVaultPublic {
  clientId: string;
  hasApiKey: boolean;
  apiKeyMasked: string;
  hasMpin: boolean;
  hasTotpSecret: boolean;
  totpSecretMasked: string;
  verifiedStaticIpv4: string;
  staticIpVerified: boolean;
  verifiedAt: string | null;
  hasActiveSessionTokens: boolean;
  sessionUpdatedAt: string | null;
  lastAutoLoginAt: string | null;
  lastAutoLoginStatus: 'IDLE' | 'SUCCESS' | 'FAILED';
  lastAutoLoginError: string | null;
  autoLoginScheduleIst: string;
  updatedBy: string;
  updatedAt: string | null;
}

export interface UnattendedSchedulerStatus {
  running: boolean;
  autoAlgoEnabled: boolean;
  timezone: string;
  istTime: string;
  istDate: string;
  isWeekday: boolean;
  isNseSessionActive: boolean;
  isMcxSessionActive: boolean;
  schedules: {
    autoLoginIst: string;
    mcxOpenIst: string;
    nseOpenIst: string;
    nseSquareOffIst: string;
    mcxSquareOffIst: string;
  };
  lastAutoLoginRunAt: string | null;
  lastNseSquareOffAt: string | null;
  lastMcxSquareOffAt: string | null;
  lastScanTickAt: string | null;
  totalBackgroundTicks: number;
  lastEventMessage: string | null;
}

export interface PersistentSubscriberRecord {
  user_id: string;
  email: string;
  mobile_number: string | null;
  full_name: string | null;
  plan_type: '1_month' | '3_month';
  status: 'approved' | 'pending' | 'expired';
  approved_at: number | null;
  expires_at: number | null;
  days_remaining: number;
  updated_at: string;
}





