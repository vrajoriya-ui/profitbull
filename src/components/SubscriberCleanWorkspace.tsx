import React, { Suspense, lazy, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  Bell,
  Bot,
  BriefcaseBusiness,
  ChartCandlestick,
  CheckCircle2,
  CircleUser,
  History,
  IndianRupee,
  LayoutDashboard,
  Link2,
  Lock,
  LogOut,
  Pencil,
  Radar,
  RefreshCw,
  Settings,
  ShieldAlert,
  Target,
  TrendingDown,
  TrendingUp,
  Volume2,
  VolumeX,
  X,
  Zap,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { IconBadge, PB_ICON_STROKE } from './ui/PremiumIcon';
import {
  AlgoTradeOrder,
  FOSignal,
  ScannerState,
  SubscriptionSessionResponse,
  UserSubscriptionRecord,
} from '../types/scanner';
import type { AppTab } from './Header';
import { authFetch, safeJsonResponse } from '../utils/authClient';
import { CombinedEnginePnlCard } from './CombinedEnginePnlCard';
// PART B: Synced read-only Engine-by-Engine Performance History on Main Page
import { EnginePerformanceHistoryCard } from './EnginePerformanceHistoryCard';
import { DailyProfitLockSettingsCard } from './DailyProfitLockSettingsCard';
import { SubscriberProxySettingsCard } from './SubscriberProxySettingsCard';
import { TradeInitiationMonitor } from './TradeInitiationMonitor';
import { ErrorBoundary } from './ErrorBoundary';
import { OfflineIndicator } from './OfflineIndicator';
import { ProfitBullLogo } from './ProfitBullLogo';
import { TradingModeBadge } from './TradingModeBadge';
import {
  subscribeGlobalAutoTradingState,
  subscribeSubscriberExecutionState,
  type GlobalAutoTradingRealtimeSnapshot,
  type SubscriberExecutionRealtimeSnapshot,
} from '../services/firebaseConfigService';

const SubscriptionPage = lazy(() =>
  import('./SubscriptionPage').then((m) => ({ default: m.SubscriptionPage }))
);
const SubscriberPerformanceView = lazy(() =>
  import('./SubscriberPerformanceView').then((m) => ({ default: m.SubscriberPerformanceView }))
);
const AngelOrderBookPanel = lazy(() =>
  import('./AngelOrderBookPanel').then((m) => ({ default: m.AngelOrderBookPanel }))
);
const SensexOptionsDashboard = lazy(() =>
  import('./SensexOptionsDashboard').then((m) => ({ default: m.SensexOptionsDashboard }))
);
const HighVolumeOptionsPanel = lazy(() =>
  import('./HighVolumeOptionsPanel').then((m) => ({ default: m.HighVolumeOptionsPanel }))
);
const DirectionalMomentumPanel = lazy(() =>
  import('./DirectionalMomentumPanel').then((m) => ({ default: m.DirectionalMomentumPanel }))
);
const PrecisionTradingPanel = lazy(() =>
  import('./PrecisionTradingPanel').then((m) => ({ default: m.PrecisionTradingPanel }))
);
const Nifty50SectorOptionsPanel = lazy(() =>
  import('./Nifty50SectorOptionsPanel').then((m) => ({ default: m.Nifty50SectorOptionsPanel }))
);

const PanelLoadingFallback: React.FC = () => (
  <div className="flex items-center justify-center gap-2 py-10 text-xs text-slate-400">
    <RefreshCw size={14} strokeWidth={PB_ICON_STROKE} className="animate-spin text-emerald-400" />
    <span>Loading view...</span>
  </div>
);

type SubscriberNavKey = 'dashboard' | 'signals' | 'positions' | 'history';

interface SubscriberCleanWorkspaceProps {
  authSession: SubscriptionSessionResponse;
  setAuthSession: React.Dispatch<React.SetStateAction<SubscriptionSessionResponse | null>>;
  activeSubscriber: UserSubscriptionRecord | null;
  scannerState: ScannerState | null;
  activeTab: AppTab;
  setActiveTab: (tab: AppTab) => void;
  isRefreshing: boolean;
  onRefreshMarket: (isManual?: boolean) => void;
  onRefreshPerformance: () => void;
  soundEnabled: boolean;
  onToggleSound: () => void;
  onOpenSettings: () => void;
  onLogout: () => void;
  showRenewalBanner: boolean;
  isCriticalExpiry: boolean;
  expiryCountdownText: string;
}

function mapAppTabToSubscriberNav(tab: AppTab): SubscriberNavKey {
  switch (tab) {
    case 'alerts':
      return 'signals';
    case 'algo':
    case 'paper-trading':
      return 'positions';
    case 'performance':
      return 'history';
    case 'dashboard':
    default:
      return 'dashboard';
  }
}

function mapSubscriberNavToAppTab(key: SubscriberNavKey): AppTab {
  switch (key) {
    case 'signals':
      return 'alerts';
    case 'positions':
      return 'algo';
    case 'history':
      return 'performance';
    case 'dashboard':
    default:
      return 'dashboard';
  }
}

function fmtInr(val: number, signed = false): string {
  const abs = Math.abs(val).toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  if (signed) {
    if (val > 0) return `+₹${abs}`;
    if (val < 0) return `-₹${abs}`;
    return `₹${abs}`;
  }
  return `₹${abs}`;
}

type SmartApiState = 'CONNECTED' | 'DISCONNECTED' | 'ERROR';

export const SubscriberCleanWorkspace: React.FC<SubscriberCleanWorkspaceProps> = ({
  authSession,
  setAuthSession,
  activeSubscriber,
  scannerState,
  activeTab,
  setActiveTab,
  isRefreshing,
  onRefreshMarket,
  onRefreshPerformance,
  soundEnabled,
  onToggleSound,
  onOpenSettings,
  onLogout,
  showRenewalBanner,
  isCriticalExpiry,
  expiryCountdownText,
}) => {
  const navKey = mapAppTabToSubscriberNav(activeTab);

  // Account & Angel One API slide-over drawer (keeps main nav strictly 4 items)
  const [accountDrawerOpen, setAccountDrawerOpen] = useState<boolean>(
    activeTab === 'my-subscription'
  );

  // Interactive states for Signals & Positions
  const [signalSource, setSignalSource] = useState<
    'OPTIONS' | 'PRECISION' | 'NIFTY50_SECTOR' | 'DIRECTIONAL' | 'HIGH_VOL_OPTIONS' | 'SENSEX' | 'STOCKS'
  >('OPTIONS');
  const [categoryFilter, setCategoryFilter] = useState<
    'ALL' | 'NIFTY' | 'BANKNIFTY' | 'SENSEX' | 'FO_STOCK' | 'COMMODITY'
  >('ALL');
  const [positionsSubTab, setPositionsSubTab] = useState<'OPEN' | 'ORDER_BOOK'>('OPEN');

  const [executingSignalId, setExecutingSignalId] = useState<string | null>(null);
  const [autoExecutingTop2, setAutoExecutingTop2] = useState<boolean>(false);
  const [closingTradeId, setClosingTradeId] = useState<string | null>(null);
  const [confirmSquareOff, setConfirmSquareOff] = useState<boolean>(false);
  const [isSquaringOff, setIsSquaringOff] = useState<boolean>(false);
  const [isVerifyingBroker, setIsVerifyingBroker] = useState<boolean>(false);
  const [isSyncingApi, setIsSyncingApi] = useState<boolean>(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  useEffect(() => {
    if (activeTab === 'my-subscription') {
      setAccountDrawerOpen(true);
    }
  }, [activeTab]);

  useEffect(() => {
    if (!accountDrawerOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setAccountDrawerOpen(false);
        if (activeTab === 'my-subscription') setActiveTab('dashboard');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [accountDrawerOpen, activeTab, setActiveTab]);

  const foDashboard = scannerState?.algoEngine?.foDashboard;
  const foSession = foDashboard?.session;
  const foConfig = foDashboard?.config;

  // Deduplicated active open positions
  const activePositions = useMemo<AlgoTradeOrder[]>(() => {
    const raw = foDashboard?.openPositions?.length
      ? foDashboard.openPositions
      : scannerState?.algoEngine?.activePositions || [];
    const seen = new Set<string>();
    return raw.filter((p) => {
      if (!p?.id || seen.has(p.id)) return false;
      seen.add(p.id);
      return true;
    });
  }, [foDashboard?.openPositions, scannerState?.algoEngine?.activePositions]);

  // Deduplicated today's trade history
  const todayTrades = useMemo(() => {
    const raw = foDashboard?.todayTrades || [];
    const seen = new Set<string>();
    return raw.filter((t) => {
      if (!t?.id || seen.has(t.id)) return false;
      seen.add(t.id);
      return true;
    });
  }, [foDashboard?.todayTrades]);

  // Strictly qualified option signals (filtered by category)
  const qualifiedOptions = useMemo<FOSignal[]>(() => {
    const raw = foDashboard?.signals || [];
    const seen = new Set<string>();
    return raw.filter((s) => {
      if (!s?.signalId || !s.isValidSignal || seen.has(s.signalId)) return false;
      seen.add(s.signalId);
      if (categoryFilter !== 'ALL' && s.category !== categoryFilter) return false;
      return true;
    });
  }, [foDashboard?.signals, categoryFilter]);

  const allQualifiedOptionsCount = useMemo<number>(() => {
    const raw = foDashboard?.signals || [];
    const seen = new Set<string>();
    let count = 0;
    for (const s of raw) {
      if (s?.signalId && s.isValidSignal && !seen.has(s.signalId)) {
        seen.add(s.signalId);
        count++;
      }
    }
    return count;
  }, [foDashboard?.signals]);

  const qualifiedStocks = useMemo(
    () => scannerState?.finalShortlist || [],
    [scannerState?.finalShortlist]
  );

  // Core daily metrics
  const fallbackRealizedPnl = scannerState?.algoEngine?.totalRealizedPnl ?? 0;
  const fallbackUnrealizedPnl = scannerState?.algoEngine?.totalUnrealizedPnl ?? 0;
  const fallbackEnginePnl = Number((fallbackRealizedPnl + fallbackUnrealizedPnl).toFixed(2));
  const todayPnl = foSession?.liveNetPnl ?? fallbackEnginePnl;
  const liveUnrealizedPnl = foSession?.unrealizedNetPnl ?? fallbackUnrealizedPnl;
  const realizedPnl = foSession?.realizedNetPnl ?? fallbackRealizedPnl;
  const totalTrades = foSession?.totalTrades ?? 0;
  const maxDailyTrades = foConfig?.maxNormalTrades ?? 2;
  const successfulTrades = foSession?.targetHits ?? 0;
  const failedTrades = foSession?.slHits ?? 0;
  const maxActiveTrades = foDashboard?.maxActiveTrades ?? foConfig?.maxOpenPositions ?? 2;

  const brokerCfg = authSession.brokerApiConfig;
  const apiHealth = foDashboard?.apiHealth;

  const smartApiStatus: SmartApiState = useMemo(() => {
    if (brokerCfg?.connectionStatus === 'ERROR') return 'ERROR';
    if (
      brokerCfg?.connectionStatus === 'CONNECTED' ||
      apiHealth?.brokerConnected ||
      (apiHealth?.status === 'CONNECTED' && apiHealth?.brokerFeedStatus === 'CONNECTED')
    ) {
      return 'CONNECTED';
    }
    if (
      apiHealth?.status === 'DEGRADED' ||
      ((apiHealth?.consecutiveFailures ?? 0) > 0 && !apiHealth?.brokerConnected) ||
      scannerState?.dataSource?.status === 'STALE'
    ) {
      return 'ERROR';
    }
    return 'DISCONNECTED';
  }, [
    brokerCfg?.connectionStatus,
    apiHealth?.brokerConnected,
    apiHealth?.brokerFeedStatus,
    apiHealth?.status,
    apiHealth?.consecutiveFailures,
    scannerState?.dataSource?.status,
  ]);

  const isBrokerConnected = smartApiStatus === 'CONNECTED';
  const isScannerOff = foConfig?.scannerEnabled === false;
  const dailyProfitTargetInr =
    foSession?.dailyTargetAmount ??
    foSession?.dailyProfitTargetInr ??
    foConfig?.dailyTargetAmount ??
    foConfig?.dailyProfitTargetInr ??
    5000;
  const isProfitTargetAchieved = Boolean(
    foSession?.isProfitLocked ||
      foSession?.profitTargetAchieved ||
      (dailyProfitTargetInr > 0 && todayPnl >= dailyProfitTargetInr)
  );
  const maxTrailingSlPoints = foSession?.maxTrailingSlPoints ?? 10;
  const protectedMinProfitInr =
    foSession?.activeProfitFloorInr ?? foSession?.protectedMinProfitInr ?? dailyProfitTargetInr;
  const peakMtmInr =
    foSession?.peakMtmInr ??
    foSession?.trailingPeakNetPnl ??
    (isProfitTargetAchieved ? Math.max(todayPnl, dailyProfitTargetInr) : Math.max(0, todayPnl));
  const profitTrailMode: 'STEP_TRAIL' | 'FIXED_BUFFER' =
    foSession?.profitTrailMode ?? foConfig?.profitTrailMode ?? 'STEP_TRAIL';
  const adminTargetEnforced = Boolean(
    foSession?.adminTargetEnforced ?? foConfig?.adminTargetEnforced
  );
  const isExitingProfitFloor = Boolean(foSession?.isExiting);
  const trailingSlStatus =
    foSession?.trailingSlStatus ??
    (isProfitTargetAchieved
      ? activePositions.length > 0
        ? 'ACTIVE'
        : 'COMPLETED'
      : 'STANDBY');
  const isProfitProtectionActive = Boolean(
    foSession?.profitProtectionActive || (isProfitTargetAchieved && activePositions.length > 0)
  );
  const finalRealizedNetPnl = foSession?.finalRealizedNetPnl ?? realizedPnl;
  const trailingSlStatusLabel = isExitingProfitFloor
    ? 'Exiting (Square-Off)'
    : trailingSlStatus === 'ACTIVE'
    ? protectedMinProfitInr > dailyProfitTargetInr
      ? 'Locked · Trailing Up'
      : 'Profit Locked'
    : trailingSlStatus === 'TRIGGERED'
    ? 'Floor Hit · Exiting'
    : trailingSlStatus === 'COMPLETED'
    ? 'Locked & Closed'
    : 'Standby';
  const remainingProfitTargetInr = Math.max(
    0,
    Number((dailyProfitTargetInr - Math.max(0, todayPnl)).toFixed(2))
  );
  const profitTargetPct =
    dailyProfitTargetInr > 0
      ? Math.max(
          0,
          Math.min(100, Number(((Math.max(0, todayPnl) / dailyProfitTargetInr) * 100).toFixed(1)))
        )
      : 0;

  // Subscriber editable Daily Target Amount (₹) & TSL mode
  const [isEditingProfitTarget, setIsEditingProfitTarget] = useState<boolean>(false);
  const [subscriberTargetInput, setSubscriberTargetInput] = useState<string>(() =>
    String(dailyProfitTargetInr)
  );
  const [subscriberTrailMode, setSubscriberTrailMode] = useState<'STEP_TRAIL' | 'FIXED_BUFFER'>(
    profitTrailMode
  );
  const [savingSubscriberTarget, setSavingSubscriberTarget] = useState<boolean>(false);

  useEffect(() => {
    if (!isEditingProfitTarget) {
      setSubscriberTargetInput(String(dailyProfitTargetInr));
      setSubscriberTrailMode(profitTrailMode);
    }
  }, [dailyProfitTargetInr, profitTrailMode, isEditingProfitTarget]);

  const handleSaveSubscriberProfitTarget = async (e: React.FormEvent) => {
    e.preventDefault();
    const parsed = Number(subscriberTargetInput);
    if (!Number.isFinite(parsed) || parsed < 100 || parsed > 10000000) {
      setFeedback({
        type: 'error',
        text: 'Enter a Daily Target Amount between ₹100 and ₹1,00,00,000.',
      });
      return;
    }
    setSavingSubscriberTarget(true);
    setFeedback(null);
    try {
      const res = await authFetch('/api/fo/daily-profit-target', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          dailyTargetAmount: parsed,
          dailyProfitTargetInr: parsed,
          trailingMode: subscriberTrailMode,
        }),
      });
      const json = await safeJsonResponse(res);
      if (!res.ok || !json?.success) {
        throw new Error(json?.error || 'Unable to update Daily Target Amount.');
      }
      setIsEditingProfitTarget(false);
      setFeedback({
        type: 'success',
        text: `Daily Target Amount updated to ₹${Number(json.dailyProfitTargetInr).toLocaleString('en-IN')} (${subscriberTrailMode === 'FIXED_BUFFER' ? 'Fixed-Buffer' : 'Step-Trail'}).`,
      });
      onRefreshMarket(true);
    } catch (err: any) {
      setFeedback({
        type: 'error',
        text: err?.message || 'Failed to save Daily Target Amount.',
      });
    } finally {
      setSavingSubscriberTarget(false);
    }
  };

  const handleRefreshAll = async () => {
    setIsSyncingApi(true);
    try {
      const res = await authFetch('/api/subscriber/broker-api');
      if (res.ok) {
        const data = await safeJsonResponse(res);
        if (data?.success && 'config' in data) {
          setAuthSession((prev) =>
            prev ? { ...prev, brokerApiConfig: data.config || null } : prev
          );
        }
      }
    } catch {
      // Proceed to market refresh
    } finally {
      onRefreshMarket(true);
      setIsSyncingApi(false);
    }
  };

  // Real-time Firestore subscriptions for Admin-controlled Auto-Trading state (zero refresh required)
  const [realtimeGlobalAuto, setRealtimeGlobalAuto] =
    useState<GlobalAutoTradingRealtimeSnapshot | null>(null);
  const [realtimeSubExecution, setRealtimeSubExecution] =
    useState<SubscriberExecutionRealtimeSnapshot | null>(null);

  // Candidate Firestore document IDs matching webhook execution & Admin sync (usr_..., appr_..., clientId e.g. AABP960143)
  const subscriberExecutionIdsKey = useMemo(() => {
    const ids = [
      authSession?.subscriberId,
      authSession?.approvedId,
      authSession?.brokerClientCode,
      authSession?.brokerApiConfig?.clientCode,
    ]
      .map((v) => String(v || '').trim())
      .filter(Boolean);
    return Array.from(new Set(ids)).join('|');
  }, [
    authSession?.subscriberId,
    authSession?.approvedId,
    authSession?.brokerClientCode,
    authSession?.brokerApiConfig?.clientCode,
  ]);

  useEffect(() => {
    const unsubGlobal = subscribeGlobalAutoTradingState((snap) => {
      setRealtimeGlobalAuto(snap);
    });
    const candidateIds = subscriberExecutionIdsKey ? subscriberExecutionIdsKey.split('|') : [];
    const unsubSub = subscribeSubscriberExecutionState(candidateIds, (snap) => {
      setRealtimeSubExecution(snap);
    });
    return () => {
      unsubGlobal();
      unsubSub();
    };
  }, [subscriberExecutionIdsKey]);

  const isAnyMarketOpenNow = useMemo(() => {
    if (scannerState?.marketStatus === 'OPEN') return true;
    const now = new Date();
    const istMs = now.getTime() + 5.5 * 60 * 60 * 1000;
    const ist = new Date(istMs);
    const day = ist.getUTCDay();
    if (day === 0 || day === 6) return false;
    const mins = ist.getUTCHours() * 60 + ist.getUTCMinutes();
    const nseBfoOpen = mins >= 9 * 60 + 15 && mins < 15 * 60 + 30;
    const mcxOpen = mins >= 9 * 60 && mins < 23 * 60 + 30;
    return nseBfoOpen || mcxOpen;
  }, [scannerState?.marketStatus, foDashboard?.istTime, scannerState?.istTime]);

  const marketLive = scannerState?.marketStatus === 'OPEN';
  const remainingTrades = foSession?.remainingTrades ?? 0;

  // Never default emergencyStop to true on client side
  const isEmergencyStop = Boolean(
    foConfig?.emergencyStopActive === true || realtimeGlobalAuto?.emergencyStopActive === true
  );

  // Unified Firestore source fields via real-time onSnapshot across BOTH `subscriber_execution_status`
  // and `subscriber_execution_state` (using usr_..., appr_..., and clientId candidates):
  // Only show "AUTO-TRADING OFF (Admin Controlled)" when explicitly disabled by Admin.
  const diag = foDashboard?.autoTradingDiagnostic;
  const effectiveExecutionMode: 'LIVE' | 'PAPER' =
    realtimeSubExecution?.executionMode === 'LIVE' ||
    realtimeGlobalAuto?.globalTradingMode === 'LIVE' ||
    scannerState?.globalTradingMode === 'LIVE' ||
    foConfig?.executionMode === 'BROKER_LIVE'
      ? 'LIVE'
      : 'PAPER';
  const masterAutoExplicitlyFalse =
    realtimeSubExecution !== null
      ? realtimeSubExecution.globalAutoTradingEnabled === false
      : realtimeGlobalAuto !== null
      ? realtimeGlobalAuto.isExplicitlyFalse
      : diag?.adminGlobalAutoEnabled === false;
  const subscriberAutoExplicitlyFalse =
    realtimeSubExecution !== null
      ? realtimeSubExecution.isExplicitlyFalse
      : diag?.subscriberAutoEnabled === false;

  const isAdminAutoTradingOn = !masterAutoExplicitlyFalse && !subscriberAutoExplicitlyFalse;
  const isAutoTradingLiveNow = isAdminAutoTradingOn && !isEmergencyStop && isAnyMarketOpenNow;
  const isAutoTradingArmedClosed =
    isAdminAutoTradingOn && !isEmergencyStop && !isAnyMarketOpenNow;

  // Existing fail-closed safeguards: Broker API, Static IP, or market data failure keeps live auto-orders paused even when Admin enables Auto-Trading
  const failClosedPauseReason = useMemo(() => {
    if (!isAdminAutoTradingOn || isEmergencyStop || !isAnyMarketOpenNow) return null;
    if (isProfitTargetAchieved) return 'Daily profit target achieved';
    if (smartApiStatus !== 'CONNECTED') return 'Broker API not connected';
    if (foDashboard?.apiHealth?.newTradesBlocked) {
      return foDashboard.apiHealth.reason || 'Static IP / Broker safeguard active';
    }
    if (scannerState?.dataSource && scannerState.dataSource.status !== 'CONNECTED') {
      return 'Market data feed disconnected';
    }
    return null;
  }, [
    isAdminAutoTradingOn,
    isEmergencyStop,
    isAnyMarketOpenNow,
    isProfitTargetAchieved,
    smartApiStatus,
    foDashboard?.apiHealth?.newTradesBlocked,
    foDashboard?.apiHealth?.reason,
    scannerState?.dataSource,
  ]);

  const tradingLocked = Boolean(
    foSession?.tradingLocked || isEmergencyStop || isScannerOff || !isAdminAutoTradingOn
  );

  const planLabel = activeSubscriber
    ? `${activeSubscriber.planCode === 'QUARTERLY' ? 'Quarterly' : 'Monthly'} · ${activeSubscriber.daysRemaining}d left`
    : 'Active Plan';

  const navigateTo = (key: SubscriberNavKey) => {
    setFeedback(null);
    setConfirmSquareOff(false);
    setAccountDrawerOpen(false);
    setActiveTab(mapSubscriberNavToAppTab(key));
    try {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch {
      // ignore
    }
  };

  const openAccountDrawer = () => {
    setAccountDrawerOpen(true);
  };

  const closeAccountDrawer = () => {
    setAccountDrawerOpen(false);
    if (activeTab === 'my-subscription') {
      setActiveTab('dashboard');
    }
  };

  // Existing backend execution handlers (preserved untouched)
  const handleExecuteSignal = async (signal: FOSignal) => {
    if (!signal.isValidSignal) {
      setFeedback({ type: 'error', text: 'Signal is not currently active for execution.' });
      return;
    }
    const chosenSide: 'BUY' | 'SELL' = signal.optionType === 'FUT' ? signal.tradeSide : 'BUY';
    setExecutingSignalId(signal.signalId);
    setFeedback(null);
    try {
      const res = await authFetch('/api/fo/execute-signal', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          signalId: signal.signalId,
          symbol: signal.symbol,
          name: signal.name,
          optionType: signal.optionType,
          tradeSide: chosenSide,
          strikePrice: signal.strikePrice,
          optionSymbol: signal.optionSymbol,
          lotSize: signal.lotSize,
          underlyingSpot: signal.underlyingSpot,
          entryPrice: signal.entryPrice,
          isValidSignal: signal.isValidSignal,
          lots: foSession?.lockedLots || foConfig?.fixedLots || 1,
        }),
      });
      const json = await safeJsonResponse(res);
      if (!res.ok || !json?.success) {
        setFeedback({ type: 'error', text: json?.error || 'Order blocked by risk rules.' });
        return;
      }
      const tr = json.trade;
      setFeedback({
        type: 'success',
        text: `Order placed: ${chosenSide} ${tr?.optionSymbol || signal.optionSymbol} @ ₹${Number(
          tr?.entryPrice || signal.entryPrice
        ).toFixed(2)}`,
      });
      onRefreshMarket(true);
      onRefreshPerformance();
    } catch (err: any) {
      setFeedback({ type: 'error', text: err?.message || 'Unable to execute signal.' });
    } finally {
      setExecutingSignalId(null);
    }
  };

  const handleAutoExecuteTop2 = async () => {
    setAutoExecutingTop2(true);
    setFeedback(null);
    try {
      const res = await authFetch('/api/fo/auto-execute-top2', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tradeSide: 'BUY' }),
      });
      const json = await safeJsonResponse(res);
      if (!res.ok || !json?.success) {
        setFeedback({
          type: 'error',
          text: json?.error || 'Auto-execution blocked by risk or market rules.',
        });
        return;
      }
      const executed = Array.isArray(json.executedTrades) ? json.executedTrades : [];
      setFeedback({
        type: executed.length > 0 ? 'success' : 'error',
        text:
          executed.length > 0
            ? `Executed ${executed.length} trade(s).`
            : 'No eligible signals to execute right now.',
      });
      onRefreshMarket(true);
      onRefreshPerformance();
    } catch (err: any) {
      setFeedback({ type: 'error', text: err?.message || 'Auto-execution failed.' });
    } finally {
      setAutoExecutingTop2(false);
    }
  };

  const handleClosePosition = async (tradeId: string) => {
    setClosingTradeId(tradeId);
    setFeedback(null);
    try {
      const res = await authFetch('/api/fo/close-position', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tradeId }),
      });
      const json = await safeJsonResponse(res);
      if (!res.ok || !json?.success) {
        setFeedback({ type: 'error', text: json?.error || 'Unable to exit position.' });
        return;
      }
      setFeedback({ type: 'success', text: 'Position closed.' });
      onRefreshMarket(true);
      onRefreshPerformance();
    } catch (err: any) {
      setFeedback({ type: 'error', text: err?.message || 'Exit request failed.' });
    } finally {
      setClosingTradeId(null);
    }
  };

  const handleSquareOffAll = async () => {
    setIsSquaringOff(true);
    setFeedback(null);
    try {
      const res = await authFetch('/api/fo/square-off', { method: 'POST' });
      const json = await safeJsonResponse(res);
      if (!res.ok || !json?.success) {
        setFeedback({ type: 'error', text: json?.error || 'Square-off failed.' });
        return;
      }
      setConfirmSquareOff(false);
      const rem = json.verification?.remainingCount || 0;
      setFeedback({
        type: rem === 0 ? 'success' : 'error',
        text:
          rem === 0
            ? 'All open positions squared off.'
            : `${rem} open position(s) still active on broker.`,
      });
      onRefreshMarket(true);
      onRefreshPerformance();
    } catch (err: any) {
      setFeedback({ type: 'error', text: err?.message || 'Square-off failed.' });
    } finally {
      setIsSquaringOff(false);
    }
  };

  const handleVerifyBroker = async () => {
    setIsVerifyingBroker(true);
    setFeedback(null);
    try {
      const res = await authFetch('/api/fo/verify-squareoff', { method: 'POST' });
      const json = await safeJsonResponse(res);
      if (!res.ok || !json?.success) {
        setFeedback({ type: 'error', text: json?.error || 'Broker verification failed.' });
        return;
      }
      const rem = json.verification?.remainingCount || 0;
      setFeedback({
        type: rem === 0 ? 'success' : 'error',
        text:
          rem === 0
            ? 'Broker synced: 0 open positions.'
            : `${rem} open position(s) active on broker.`,
      });
      onRefreshMarket(true);
    } catch (err: any) {
      setFeedback({ type: 'error', text: err?.message || 'Broker verification failed.' });
    } finally {
      setIsVerifyingBroker(false);
    }
  };

  // Exactly 4 main navigation options
  const navItems: {
    key: SubscriberNavKey;
    label: string;
    mobileLabel: string;
    icon: LucideIcon;
    count?: number;
  }[] = [
    { key: 'dashboard', label: 'Dashboard', mobileLabel: 'Dashboard', icon: LayoutDashboard },
    {
      key: 'signals',
      label: 'Live Signals',
      mobileLabel: 'Signals',
      icon: Radar,
      count:
        allQualifiedOptionsCount > 0
          ? allQualifiedOptionsCount
          : qualifiedStocks.length > 0
          ? qualifiedStocks.length
          : undefined,
    },
    {
      key: 'positions',
      label: 'Positions',
      mobileLabel: 'Positions',
      icon: BriefcaseBusiness,
      count: activePositions.length > 0 ? activePositions.length : undefined,
    },
    { key: 'history', label: 'Trade History', mobileLabel: 'History', icon: History },
  ];

  // Clean flat renderer for Active Positions
  const renderPositionsSection = (compact = false) => {
    return (
      <section className="rounded-xl bg-[#0D1322] border border-slate-800/80 overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-800/80 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <IconBadge
              icon={BriefcaseBusiness}
              tone={activePositions.length > 0 ? 'green' : 'navy'}
              size="sm"
            />
            <h2 className="font-display text-sm font-semibold text-white">
              Active Positions
              {activePositions.length > 0 && (
                <span className="ml-1.5 font-mono text-xs text-slate-400 tabular-nums">
                  ({activePositions.length})
                </span>
              )}
            </h2>
          </div>

          {compact ? (
            activePositions.length > 0 && (
              <button
                type="button"
                onClick={() => navigateTo('positions')}
                className="text-xs font-medium text-orange-400 hover:text-orange-300 cursor-pointer whitespace-nowrap transition-colors"
              >
                Manage
              </button>
            )
          ) : (
            activePositions.length > 0 && (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleVerifyBroker}
                  disabled={isVerifyingBroker}
                  className="px-3 py-1.5 rounded-lg border border-slate-700 hover:bg-slate-800 text-xs font-medium text-slate-200 whitespace-nowrap cursor-pointer disabled:opacity-50 transition-colors"
                >
                  {isVerifyingBroker ? 'Syncing...' : 'Sync Broker'}
                </button>
                {!confirmSquareOff ? (
                  <button
                    type="button"
                    onClick={() => setConfirmSquareOff(true)}
                    disabled={isSquaringOff}
                    className="px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-semibold whitespace-nowrap cursor-pointer disabled:opacity-50 transition-colors"
                  >
                    Square-Off All
                  </button>
                ) : (
                  <div className="inline-flex items-center gap-1.5 text-xs">
                    <button
                      type="button"
                      onClick={handleSquareOffAll}
                      disabled={isSquaringOff}
                      className="px-2.5 py-1 rounded-md bg-rose-600 hover:bg-rose-500 text-white font-semibold cursor-pointer"
                    >
                      {isSquaringOff ? 'Exiting...' : 'Confirm Exit'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmSquareOff(false)}
                      className="px-2.5 py-1 rounded-md bg-slate-800 text-slate-300 hover:text-white cursor-pointer"
                    >
                      Cancel
                    </button>
                  </div>
                )}
              </div>
            )
          )}
        </div>

        {activePositions.length === 0 ? (
          <div className="px-5 py-6 text-xs text-slate-400 flex items-center justify-between gap-3">
            <span>No active positions right now.</span>
            {compact && (
              <button
                type="button"
                onClick={() => navigateTo('signals')}
                className="text-xs font-medium text-orange-400 hover:text-orange-300 cursor-pointer whitespace-nowrap"
              >
                View Live Signals
              </button>
            )}
          </div>
        ) : (
          <div className="divide-y divide-slate-800/70">
            {activePositions.map((pos) => {
              const netPnl = pos.netPnl ?? pos.pnl;
              const liveLtp = pos.currentOptionPremium ?? pos.currentPrice;
              const isProfit = netPnl >= 0;
              const isBuy = pos.side === 'BUY';
              return (
                <div
                  key={pos.id}
                  className="px-5 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 hover:bg-slate-800/25 transition-colors"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 text-sm">
                      <span className="font-semibold text-white truncate">
                        {pos.optionSymbol || pos.symbol}
                      </span>
                      <span
                        className={`font-mono text-xs font-semibold shrink-0 ${
                          isBuy ? 'text-emerald-400' : 'text-rose-400'
                        }`}
                      >
                        {pos.side}
                      </span>
                      <span className="text-xs text-slate-500 font-mono tabular-nums shrink-0">
                        · Qty {pos.quantity}
                      </span>
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 font-mono text-xs tabular-nums text-slate-400">
                      <span>
                        LTP <strong className="text-white">₹{liveLtp.toFixed(1)}</strong>
                      </span>
                      <span>Entry ₹{pos.entryPrice.toFixed(1)}</span>
                      <span
                        className={`inline-flex items-center gap-1 ${
                          pos.profitProtectionTrailing ? 'text-amber-400 font-semibold' : 'text-rose-400'
                        }`}
                      >
                        <ShieldAlert size={12} strokeWidth={PB_ICON_STROKE} className="shrink-0" />
                        <span>
                          {pos.profitProtectionTrailing ? 'Trailing SL' : 'SL'} ₹{pos.stopLossPrice.toFixed(1)}
                          {pos.profitProtectionTrailing && typeof pos.trailingDistancePoints === 'number'
                            ? ` (${Math.min(maxTrailingSlPoints, pos.trailingDistancePoints).toFixed(1)} pts)`
                            : ''}
                        </span>
                      </span>
                      <span className="inline-flex items-center gap-1 text-emerald-400">
                        <Target size={12} strokeWidth={PB_ICON_STROKE} className="shrink-0" />
                        <span>Tgt ₹{pos.targetPrice.toFixed(1)}</span>
                      </span>
                    </div>
                  </div>

                  <div className="flex items-center justify-between sm:justify-end gap-4 shrink-0">
                    <div className="text-left sm:text-right font-mono tabular-nums">
                      <div
                        className={`text-sm font-bold ${
                          isProfit ? 'text-emerald-400' : 'text-rose-400'
                        }`}
                      >
                        {fmtInr(netPnl, true)}
                      </div>
                      <div
                        className={`text-[11px] ${
                          isProfit ? 'text-emerald-400/90' : 'text-rose-400/90'
                        }`}
                      >
                        {pos.pnlPercent >= 0 ? '+' : ''}
                        {pos.pnlPercent.toFixed(1)}%
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleClosePosition(pos.id)}
                      disabled={closingTradeId === pos.id}
                      className="min-h-[36px] px-3.5 py-1.5 rounded-lg border border-rose-500/35 text-rose-300 hover:bg-rose-500/15 text-xs font-semibold whitespace-nowrap cursor-pointer disabled:opacity-50 transition-colors"
                    >
                      {closingTradeId === pos.id ? 'Exiting...' : 'Exit'}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>
    );
  };

  // Clean flat renderer for Qualified Options & Stocks Signals
  const renderSignalsTable = (
    optionsList: FOSignal[],
    stocksList: typeof qualifiedStocks,
    mode: 'OPTIONS' | 'STOCKS',
    limit?: number
  ) => {
    const shownOptions = limit ? optionsList.slice(0, limit) : optionsList;
    const shownStocks = limit ? stocksList.slice(0, limit) : stocksList;

    if (mode === 'OPTIONS') {
      if (shownOptions.length === 0) {
        return (
          <div className="px-5 py-7 text-xs text-slate-400 text-center">
            {isProfitTargetAchieved
              ? `Daily profit target ₹${dailyProfitTargetInr.toLocaleString('en-IN')} achieved.`
              : isScannerOff
              ? 'Trading is currently paused.'
              : 'No active option signals right now.'}
          </div>
        );
      }

      return (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-800/80 text-[11px] text-slate-400">
              <tr>
                <th className="py-2.5 px-5 font-medium">Contract</th>
                <th className="py-2.5 px-3 font-medium">Signal</th>
                <th className="py-2.5 px-3 font-medium text-right">Live LTP</th>
                <th className="py-2.5 px-3 font-medium text-right">Stop Loss</th>
                <th className="py-2.5 px-3 font-medium text-right">Target</th>
                <th className="py-2.5 px-5 font-medium text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/60 font-mono">
              {shownOptions.map((sig) => {
                const isBull =
                  sig.optionType === 'CE' || (sig.optionType === 'FUT' && sig.tradeSide === 'BUY');
                const movePct = Number(sig.premiumMove1mPct ?? 0);
                const canExec =
                  sig.isValidSignal &&
                  !tradingLocked &&
                  remainingTrades > 0 &&
                  activePositions.length < maxActiveTrades &&
                  sig.orderExecutionStatus !== 'API_DISCONNECTED';
                return (
                  <tr key={sig.signalId} className="hover:bg-slate-800/25 transition-colors">
                    <td className="py-3 px-5 font-sans font-semibold text-white whitespace-nowrap">
                      {sig.optionSymbol}
                    </td>
                    <td className="py-3 px-3 whitespace-nowrap">
                      <span
                        className={`inline-flex items-center gap-1.5 font-semibold ${
                          isBull ? 'text-emerald-400' : 'text-rose-400'
                        }`}
                      >
                        {isBull ? (
                          <TrendingUp size={14} strokeWidth={PB_ICON_STROKE} />
                        ) : (
                          <TrendingDown size={14} strokeWidth={PB_ICON_STROKE} />
                        )}
                        <span>{sig.optionType} BUY</span>
                      </span>
                    </td>
                    <td className="py-3 px-3 text-right tabular-nums whitespace-nowrap">
                      <span className="font-semibold text-white">₹{sig.entryPrice.toFixed(1)}</span>
                      {movePct !== 0 && (
                        <span
                          className={`ml-1.5 text-[11px] ${
                            movePct >= 0 ? 'text-emerald-400' : 'text-rose-400'
                          }`}
                        >
                          {movePct >= 0 ? '+' : ''}
                          {movePct.toFixed(1)}%
                        </span>
                      )}
                    </td>
                    <td className="py-3 px-3 text-right text-rose-400 tabular-nums whitespace-nowrap">
                      ₹{sig.stopLossPrice.toFixed(1)}
                    </td>
                    <td className="py-3 px-3 text-right text-emerald-400 tabular-nums whitespace-nowrap">
                      ₹{sig.targetPrice.toFixed(1)}
                    </td>
                    <td className="py-3 px-5 text-right font-sans whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => handleExecuteSignal(sig)}
                        disabled={!canExec || executingSignalId === sig.signalId}
                        className={`min-h-[32px] px-3 py-1 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed transition-colors pb-icon-press ${
                          canExec
                            ? 'bg-emerald-500 hover:bg-emerald-400 text-slate-950'
                            : 'bg-slate-800 text-slate-400'
                        }`}
                      >
                        <Zap size={12} strokeWidth={2} />
                        <span>
                          {executingSignalId === sig.signalId
                            ? 'Placing...'
                            : tradingLocked
                            ? 'Locked'
                            : 'BUY'}
                        </span>
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      );
    }

    // Qualified Stocks View
    if (shownStocks.length === 0) {
      return (
        <div className="px-5 py-7 text-xs text-slate-400 text-center">
          No qualified stocks available right now.
        </div>
      );
    }

    return (
      <div className="overflow-x-auto">
        <table className="w-full text-left text-xs">
          <thead className="border-b border-slate-800/80 text-[11px] text-slate-400">
            <tr>
              <th className="py-2.5 px-5 font-medium">Stock</th>
              <th className="py-2.5 px-3 font-medium">Signal</th>
              <th className="py-2.5 px-3 font-medium text-right">Live LTP</th>
              <th className="py-2.5 px-3 font-medium text-right">Move</th>
              <th className="py-2.5 px-3 font-medium text-right">Stop Loss</th>
              <th className="py-2.5 px-5 font-medium text-right">Target</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800/60 font-mono">
            {shownStocks.map((st) => {
              const isBuy = st.rankCategory
                ? st.rankCategory === 'BULLISH'
                : st.changePercent >= 0;
              const sl = isBuy ? st.ltp * 0.985 : st.ltp * 1.015;
              const tgt = isBuy ? st.ltp * 1.03 : st.ltp * 0.97;
              return (
                <tr key={st.symbol} className="hover:bg-slate-800/25 transition-colors">
                  <td className="py-3 px-5 font-sans font-semibold text-white whitespace-nowrap">
                    {st.symbol}
                  </td>
                  <td className="py-3 px-3 whitespace-nowrap">
                    <span
                      className={`inline-flex items-center gap-1.5 font-semibold ${
                        isBuy ? 'text-emerald-400' : 'text-rose-400'
                      }`}
                    >
                      {isBuy ? (
                        <TrendingUp size={14} strokeWidth={PB_ICON_STROKE} />
                      ) : (
                        <TrendingDown size={14} strokeWidth={PB_ICON_STROKE} />
                      )}
                      <span>{isBuy ? 'BUY' : 'SELL'}</span>
                    </span>
                  </td>
                  <td className="py-3 px-3 text-right font-semibold text-white tabular-nums whitespace-nowrap">
                    ₹{st.ltp.toFixed(1)}
                  </td>
                  <td
                    className={`py-3 px-3 text-right tabular-nums whitespace-nowrap ${
                      st.changePercent >= 0 ? 'text-emerald-400' : 'text-rose-400'
                    }`}
                  >
                    {st.changePercent >= 0 ? '+' : ''}
                    {st.changePercent.toFixed(2)}%
                  </td>
                  <td className="py-3 px-3 text-right text-rose-400 tabular-nums whitespace-nowrap">
                    ₹{sl.toFixed(1)}
                  </td>
                  <td className="py-3 px-5 text-right text-emerald-400 tabular-nums whitespace-nowrap">
                    ₹{tgt.toFixed(1)}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    );
  };

  // Dashboard default signal source: show Options if any exist, otherwise Stocks if stocks exist
  const dashboardDefaultSource: 'OPTIONS' | 'STOCKS' =
    allQualifiedOptionsCount > 0 ? 'OPTIONS' : qualifiedStocks.length > 0 ? 'STOCKS' : 'OPTIONS';
  const [dashboardSignalView, setDashboardSignalView] = useState<'OPTIONS' | 'HIGH_VOL_OPTIONS' | 'SENSEX' | 'STOCKS' | null>(null);
  const activeDashboardSignalMode = dashboardSignalView ?? dashboardDefaultSource;

  return (
    <div className="min-h-screen bg-[#070B14] text-slate-100 flex flex-col">
      <OfflineIndicator />

      {/* Clean Single-Row 3-Zone Top Bar (Brand — 4 Nav Links — Account/API Status) */}
      <header className="sticky top-0 z-40 bg-[#070B14]/95 backdrop-blur-md border-b border-slate-800/80">
        <div className="max-w-5xl mx-auto px-4 sm:px-6 h-14 flex items-center justify-between gap-6">
          {/* Zone 1: Brand Wordmark */}
          <button
            type="button"
            onClick={() => navigateTo('dashboard')}
            className="whitespace-nowrap shrink-0 inline-flex items-center cursor-pointer"
          >
            <ProfitBullLogo variant="lockup" size="sm" />
          </button>

          {/* Zone 2: Exactly 4 Main Navigation Links */}
          <nav
            aria-label="Primary Navigation"
            className="hidden md:flex items-center gap-6 h-full"
          >
            {navItems.map((item) => {
              const Icon = item.icon;
              const isActive = navKey === item.key && !accountDrawerOpen;
              return (
                <button
                  key={item.key}
                  type="button"
                  onClick={() => navigateTo(item.key)}
                  className={`relative h-full inline-flex items-center gap-2 text-sm whitespace-nowrap shrink-0 cursor-pointer transition-colors pb-icon-press ${
                    isActive
                      ? 'text-white font-semibold'
                      : 'text-slate-400 hover:text-slate-100 font-medium'
                  }`}
                >
                  <Icon
                    size={16}
                    strokeWidth={PB_ICON_STROKE}
                    className={isActive ? 'text-orange-400' : 'text-slate-400'}
                  />
                  <span>{item.label}</span>
                  {item.count !== undefined && (
                    <span className="font-mono text-[11px] text-slate-400 tabular-nums">
                      ({item.count})
                    </span>
                  )}
                  {isActive && (
                    <span
                      aria-hidden="true"
                      className="absolute inset-x-0 bottom-0 h-[2px] bg-orange-500 rounded-t-full"
                    />
                  )}
                </button>
              );
            })}
          </nav>

          {/* Zone 3: Single Clean Action Cluster — Refresh, Angel One API & Profile */}
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handleRefreshAll}
              disabled={isRefreshing || isSyncingApi}
              aria-label="Refresh live data"
              title="Refresh live data"
              className="min-h-[36px] min-w-[36px] rounded-lg border border-slate-800/80 bg-[#0D1322] text-slate-400 hover:text-white hover:border-slate-700 inline-flex items-center justify-center cursor-pointer disabled:opacity-50 transition-colors pb-icon-press"
            >
              <RefreshCw
                size={15}
                strokeWidth={PB_ICON_STROKE}
                className={isRefreshing || isSyncingApi ? 'animate-spin text-orange-400' : ''}
              />
            </button>
            <button
              type="button"
              onClick={openAccountDrawer}
              className="min-h-[36px] px-3 py-1.5 rounded-lg border border-slate-800 hover:border-slate-700 bg-[#0D1322] text-xs font-medium inline-flex items-center gap-2 whitespace-nowrap cursor-pointer transition-colors pb-icon-press"
            >
              <Link2
                size={15}
                strokeWidth={PB_ICON_STROKE}
                className={
                  smartApiStatus === 'CONNECTED'
                    ? 'text-emerald-400'
                    : smartApiStatus === 'ERROR'
                    ? 'text-rose-400'
                    : 'text-orange-400'
                }
              />
              <span
                className={
                  smartApiStatus === 'CONNECTED'
                    ? 'text-emerald-400'
                    : smartApiStatus === 'ERROR'
                    ? 'text-rose-400'
                    : 'text-slate-200'
                }
              >
                {smartApiStatus === 'CONNECTED'
                  ? 'API Connected'
                  : smartApiStatus === 'ERROR'
                  ? 'API Error'
                  : 'Connect API'}
              </span>
              <CircleUser size={15} strokeWidth={PB_ICON_STROKE} className="text-slate-400 hidden sm:inline" />
            </button>
          </div>
        </div>
      </header>

      {/* Main Responsive Content Container */}
      <main className="flex-1 max-w-5xl w-full mx-auto px-4 sm:px-6 pt-5 pb-24 md:pb-10 space-y-6">
        {/* Quiet Contextual Status Line (Market · NIFTY 50 · Angel One API · Mode) */}
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 text-xs text-slate-400">
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
            <span className="inline-flex items-center gap-1.5">
              <Activity
                size={14}
                strokeWidth={PB_ICON_STROKE}
                className={marketLive ? 'text-emerald-400' : 'text-slate-500'}
              />
              <span className={marketLive ? 'text-emerald-400 font-medium' : 'text-slate-400'}>
                {marketLive ? 'NSE Open' : 'NSE Closed'}
              </span>
            </span>
            <span aria-hidden="true" className="text-slate-700">·</span>
            <span className="font-mono tabular-nums text-slate-300">
              {(() => {
                const rawTime = String(foDashboard?.istTime || scannerState?.istTime || '').trim();
                if (!rawTime) return '—';
                return `${rawTime.replace(/\s+IST$/i, '').trim()} IST`;
              })()}
            </span>
            <span aria-hidden="true" className="text-slate-700">·</span>
            <span
              title={
                isEmergencyStop
                  ? 'Emergency Stop is active. All automated entries are paused by Admin.'
                  : !isAdminAutoTradingOn
                  ? 'Auto-trading is explicitly turned OFF by Admin. Auto-trading is managed by Admin only.'
                  : isAutoTradingLiveNow
                  ? failClosedPauseReason
                    ? `Enabled by Admin, currently paused by fail-closed safeguard: ${failClosedPauseReason}. Auto-trading is managed by Admin only.`
                    : `Master Auto-Trading and your subscriber toggle are ON (${effectiveExecutionMode}). Market is open. Managed by Admin only.`
                  : `Master Auto-Trading and your subscriber toggle are ON (${effectiveExecutionMode}). Waiting for NSE/BFO/MCX market hours to open. Managed by Admin only.`
              }
              className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full border text-[11px] font-semibold tracking-wide select-none ${
                isEmergencyStop
                  ? 'bg-rose-500/15 border-rose-500/40 text-rose-300'
                  : isAutoTradingLiveNow
                  ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                  : isAutoTradingArmedClosed
                  ? effectiveExecutionMode === 'LIVE'
                    ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                    : 'bg-sky-500/15 border-sky-500/40 text-sky-300'
                  : 'bg-amber-500/10 border-amber-500/35 text-amber-300'
              }`}
            >
              <Lock size={11} strokeWidth={2.2} className="shrink-0 opacity-85" />
              <span>
                {isEmergencyStop
                  ? 'EMERGENCY STOP ACTIVE'
                  : isAutoTradingLiveNow
                  ? effectiveExecutionMode === 'LIVE'
                    ? 'AUTO-TRADING ON (LIVE)'
                    : 'AUTO-TRADING ON (PAPER)'
                  : isAutoTradingArmedClosed
                  ? effectiveExecutionMode === 'LIVE'
                    ? 'AUTO-TRADING ON (LIVE)'
                    : 'AUTO-TRADING ARMED (Market Closed)'
                  : 'AUTO-TRADING OFF (Admin Controlled)'}
              </span>
            </span>
            {isAutoTradingLiveNow && failClosedPauseReason && (
              <span
                title={`Fail-closed safeguard active: ${failClosedPauseReason}`}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-slate-800/90 border border-slate-700 text-[10px] font-medium text-amber-300"
              >
                <ShieldAlert size={11} strokeWidth={2} className="shrink-0" />
                <span>Paused ({failClosedPauseReason})</span>
              </span>
            )}
            <span className="inline-flex items-center gap-1 text-[11px] text-slate-500">
              <Lock size={10} strokeWidth={2} className="shrink-0" />
              <span>Auto-trading is managed by Admin only.</span>
            </span>
            <span aria-hidden="true" className="text-slate-700">·</span>
            <TradingModeBadge
              mode={effectiveExecutionMode}
              compact
            />
          </div>

          <div className="flex items-center gap-3 font-mono tabular-nums">
            {scannerState?.nifty50 && (
              <span className="inline-flex items-center gap-1">
                {scannerState.nifty50.changePercent >= 0 ? (
                  <TrendingUp size={13} strokeWidth={PB_ICON_STROKE} className="text-emerald-400" />
                ) : (
                  <TrendingDown size={13} strokeWidth={PB_ICON_STROKE} className="text-rose-400" />
                )}
                <span className="font-sans text-slate-500">NIFTY</span>
                <strong className="text-slate-200">
                  {scannerState.nifty50.ltp.toLocaleString('en-IN', { maximumFractionDigits: 1 })}
                </strong>
                <span
                  className={
                    scannerState.nifty50.changePercent >= 0 ? 'text-emerald-400' : 'text-rose-400'
                  }
                >
                  {scannerState.nifty50.changePercent >= 0 ? '+' : ''}
                  {scannerState.nifty50.changePercent.toFixed(2)}%
                </span>
              </span>
            )}
          </div>
        </div>

        {/* Essential Alerts Only (Subscription Expiry / Emergency Stop / Target Hit / Action Feedback) */}
        {showRenewalBanner && activeSubscriber && (
          <div
            className={`rounded-xl px-4 py-2.5 border flex items-center justify-between gap-3 text-xs ${
              isCriticalExpiry
                ? 'bg-rose-500/10 border-rose-500/30 text-rose-200'
                : 'bg-amber-500/10 border-amber-500/30 text-amber-200'
            }`}
          >
            <div className="flex items-center gap-2.5 min-w-0">
              <Bell
                size={15}
                strokeWidth={PB_ICON_STROKE}
                className={`shrink-0 ${isCriticalExpiry ? 'text-rose-400' : 'text-orange-400'}`}
              />
              <span className="truncate">
                Plan expires in <strong className="font-mono text-white">{expiryCountdownText}</strong>
              </span>
            </div>
            <button
              type="button"
              onClick={openAccountDrawer}
              className="px-3 py-1 rounded-lg bg-orange-500 hover:bg-orange-400 text-slate-950 font-semibold whitespace-nowrap shrink-0 cursor-pointer pb-icon-press"
            >
              Renew
            </button>
          </div>
        )}

        {isEmergencyStop && (
          <div className="rounded-xl px-4 py-2.5 bg-rose-500/15 border border-rose-500/35 text-rose-200 flex items-center gap-2.5 text-xs font-medium">
            <ShieldAlert size={16} strokeWidth={PB_ICON_STROKE} className="shrink-0 text-rose-400" />
            <span>Trading is halted by administrator.</span>
          </div>
        )}

        {isProfitTargetAchieved && (
          <div className="rounded-xl px-4 py-2.5 bg-emerald-500/10 border border-emerald-500/30 text-emerald-200 flex items-center justify-between gap-3 text-xs font-medium">
            <div className="flex items-center gap-2.5">
              <CheckCircle2 size={16} strokeWidth={PB_ICON_STROKE} className="shrink-0 text-emerald-400" />
              <span>
                {isProfitProtectionActive && trailingSlStatus === 'ACTIVE'
                  ? `Daily Profit Target ₹${dailyProfitTargetInr.toLocaleString('en-IN')} achieved · Trailing Stop-Loss active (Max ${maxTrailingSlPoints} pts · Min ₹${protectedMinProfitInr.toLocaleString('en-IN')} protected). No new entries allowed.`
                  : trailingSlStatus === 'TRIGGERED'
                  ? `Trailing Stop-Loss triggered · Squaring off remaining positions and confirming broker execution.`
                  : `Daily Profit Target ₹${dailyProfitTargetInr.toLocaleString('en-IN')} achieved · All positions closed (Final Realised Net ${fmtInr(finalRealizedNetPnl, true)}). Automated trading stopped for today.`}
              </span>
            </div>
          </div>
        )}

        {feedback && (
          <div
            className={`rounded-xl px-4 py-2.5 border text-xs font-medium flex items-center justify-between gap-2 pb-fade-in ${
              feedback.type === 'success'
                ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
                : 'bg-rose-500/10 border-rose-500/30 text-rose-300'
            }`}
          >
            <span>{feedback.text}</span>
            <button
              type="button"
              onClick={() => setFeedback(null)}
              aria-label="Dismiss notification"
              className="text-current opacity-70 hover:opacity-100 px-1 cursor-pointer"
            >
              ×
            </button>
          </div>
        )}

        {/* ==================== 1. DASHBOARD ==================== */}
        {navKey === 'dashboard' && (
          <div className="space-y-6 pb-fade-in">
            {/* Combined Real-Time P/L Across All Trading Engines */}
            <ErrorBoundary compact sectionTitle="Combined Engine P/L">
              <CombinedEnginePnlCard scope="SUBSCRIBER" />
            </ErrorBoundary>

            {/* At-a-Glance Summary: Today's Net P&L + Daily Profit Target & Progress */}
            <section className="rounded-xl bg-[#0D1322] border border-slate-800/80 p-5 sm:p-6">
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
                {/* Left: Today's Net Profit / Loss */}
                <div className="lg:col-span-6 lg:pr-6 lg:border-r lg:border-slate-800/80 space-y-4">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-start gap-3">
                      <IconBadge
                        icon={IndianRupee}
                        tone={todayPnl >= 0 ? 'green' : 'red'}
                        size="lg"
                        className="mt-0.5"
                      />
                      <div>
                        <div className="text-xs font-medium text-slate-400">
                          Today&apos;s Net Profit / Loss
                        </div>
                        <div
                          className={`font-mono text-3xl sm:text-4xl font-bold tabular-nums tracking-tight mt-1 ${
                            todayPnl >= 0 ? 'text-emerald-400' : 'text-rose-400'
                          }`}
                        >
                          {fmtInr(todayPnl, true)}
                        </div>
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={handleAutoExecuteTop2}
                      title={
                        !isAdminAutoTradingOn
                          ? 'AUTO-TRADING OFF (Admin Controlled) — Auto-trading is managed by Admin only.'
                          : isAutoTradingArmedClosed
                          ? 'AUTO-TRADING ARMED (Market Closed) — Waiting for NSE/BFO/MCX hours.'
                          : undefined
                      }
                      disabled={
                        autoExecutingTop2 ||
                        tradingLocked ||
                        !isAdminAutoTradingOn ||
                        activePositions.length >= maxActiveTrades ||
                        allQualifiedOptionsCount === 0
                      }
                      className="min-h-[38px] px-3.5 py-2 rounded-lg bg-orange-500 hover:bg-orange-400 disabled:opacity-40 disabled:cursor-not-allowed text-slate-950 text-xs font-bold inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer transition-colors shrink-0 pb-icon-press"
                    >
                      {autoExecutingTop2 ? (
                        <RefreshCw size={14} strokeWidth={2} className="animate-spin" />
                      ) : (
                        <Zap size={14} strokeWidth={2} />
                      )}
                      <span>{autoExecutingTop2 ? 'Running...' : 'Execute Top 2'}</span>
                    </button>
                  </div>

                  {/* Flat Inline Metrics Row (Zero Nested Boxes) */}
                  <div className="flex flex-wrap items-center gap-x-5 gap-y-2 pt-3 border-t border-slate-800/70 text-xs font-mono tabular-nums">
                    <div>
                      <span className="font-sans text-slate-500 mr-1.5">Unrealized</span>
                      <span className={liveUnrealizedPnl >= 0 ? 'text-emerald-400' : 'text-rose-400'}>
                        {fmtInr(liveUnrealizedPnl, true)}
                      </span>
                    </div>
                    <div>
                      <span className="font-sans text-slate-500 mr-1.5">Realized</span>
                      <span className={realizedPnl >= 0 ? 'text-emerald-400' : 'text-rose-400'}>
                        {fmtInr(realizedPnl, true)}
                      </span>
                    </div>
                    <div className="text-slate-300">
                      <span className="font-sans text-slate-500 mr-1.5">Trades</span>
                      {totalTrades}/{maxDailyTrades}
                      <span className="text-slate-600 mx-1">·</span>
                      <span className="text-emerald-400">{successfulTrades}W</span>
                      <span className="text-slate-600 mx-1">/</span>
                      <span className="text-rose-400">{failedTrades}L</span>
                    </div>
                  </div>
                </div>

                {/* Right: Daily Target Amount (₹) & Progress */}
                <div className="lg:col-span-6 space-y-4">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2.5 text-xs">
                      <IconBadge
                        icon={Target}
                        tone={isProfitTargetAchieved ? 'green' : 'orange'}
                        size="sm"
                      />
                      <span className="font-medium text-slate-300">Daily Target Amount (₹)</span>
                      <span aria-hidden="true" className="text-slate-700">·</span>
                      <span
                        className={`font-semibold ${
                          isProfitTargetAchieved ? 'text-emerald-400' : 'text-orange-400'
                        }`}
                      >
                        {isProfitTargetAchieved ? 'Profit Locked' : 'Pending'}
                      </span>
                    </div>

                    {!isEditingProfitTarget && !adminTargetEnforced && (
                      <button
                        type="button"
                        onClick={() => {
                          setSubscriberTargetInput(String(dailyProfitTargetInr));
                          setSubscriberTrailMode(profitTrailMode);
                          setIsEditingProfitTarget(true);
                        }}
                        className="text-xs font-medium text-slate-400 hover:text-white inline-flex items-center gap-1 cursor-pointer transition-colors"
                      >
                        <Pencil size={12} strokeWidth={PB_ICON_STROKE} />
                        <span>Edit</span>
                      </button>
                    )}
                    {adminTargetEnforced && (
                      <span className="px-2 py-0.5 rounded bg-amber-500/15 border border-amber-500/40 text-[10px] font-semibold text-amber-300">
                        Managed by Admin
                      </span>
                    )}
                  </div>

                  {isEditingProfitTarget ? (
                    <form onSubmit={handleSaveSubscriberProfitTarget} className="space-y-2.5">
                      <div className="flex items-center gap-2">
                        <div className="flex-1 flex items-center rounded-lg border border-slate-700 bg-[#070B14] focus-within:border-orange-500 overflow-hidden">
                          <span className="px-3 text-xs font-semibold text-slate-400">₹</span>
                          <input
                            type="number"
                            min={100}
                            max={10000000}
                            step={100}
                            value={subscriberTargetInput}
                            onChange={(e) => setSubscriberTargetInput(e.target.value)}
                            aria-label="Daily Target Amount (₹)"
                            className="w-full h-9 pr-3 text-sm font-mono font-semibold text-white tabular-nums bg-transparent focus:outline-none"
                            required
                          />
                        </div>
                        <button
                          type="submit"
                          disabled={savingSubscriberTarget}
                          className="h-9 px-3.5 rounded-lg bg-orange-500 hover:bg-orange-400 text-slate-950 text-xs font-bold cursor-pointer disabled:opacity-50"
                        >
                          {savingSubscriberTarget ? '...' : 'Save'}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setIsEditingProfitTarget(false);
                            setSubscriberTargetInput(String(dailyProfitTargetInr));
                            setSubscriberTrailMode(profitTrailMode);
                          }}
                          className="h-9 px-3 rounded-lg border border-slate-800 text-slate-400 hover:text-white text-xs cursor-pointer"
                        >
                          Cancel
                        </button>
                      </div>
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5">
                          {[2000, 3000, 5000, 10000].map((preset) => (
                            <button
                              key={preset}
                              type="button"
                              onClick={() => setSubscriberTargetInput(String(preset))}
                              className={`px-2 py-1 rounded text-[11px] font-mono tabular-nums cursor-pointer transition-colors ${
                                Number(subscriberTargetInput) === preset
                                  ? 'bg-orange-500 text-slate-950 font-semibold'
                                  : 'bg-slate-800/70 text-slate-300 hover:text-white'
                              }`}
                            >
                              ₹{preset.toLocaleString('en-IN')}
                            </button>
                          ))}
                        </div>
                        <div className="flex items-center gap-1 text-[11px]">
                          <button
                            type="button"
                            onClick={() => setSubscriberTrailMode('STEP_TRAIL')}
                            className={`px-2 py-1 rounded cursor-pointer transition-colors ${
                              subscriberTrailMode === 'STEP_TRAIL'
                                ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 font-semibold'
                                : 'bg-slate-800/70 text-slate-400 hover:text-white'
                            }`}
                          >
                            Step-Trail
                          </button>
                          <button
                            type="button"
                            onClick={() => setSubscriberTrailMode('FIXED_BUFFER')}
                            className={`px-2 py-1 rounded cursor-pointer transition-colors ${
                              subscriberTrailMode === 'FIXED_BUFFER'
                                ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 font-semibold'
                                : 'bg-slate-800/70 text-slate-400 hover:text-white'
                            }`}
                          >
                            Fixed-Buffer
                          </button>
                        </div>
                      </div>
                    </form>
                  ) : (
                    <>
                      <div className="grid grid-cols-3 gap-4 font-mono tabular-nums">
                        <div>
                          <div className="font-sans text-[11px] text-slate-500">Target</div>
                          <div className="text-lg font-bold text-white mt-0.5">
                            ₹{dailyProfitTargetInr.toLocaleString('en-IN')}
                          </div>
                        </div>
                        <div>
                          <div className="font-sans text-[11px] text-slate-500">Achieved</div>
                          <div
                            className={`text-lg font-bold mt-0.5 ${
                              todayPnl >= 0 ? 'text-emerald-400' : 'text-rose-400'
                            }`}
                          >
                            {fmtInr(todayPnl, true)}
                          </div>
                        </div>
                        <div className="text-right">
                          <div className="font-sans text-[11px] text-slate-500">Remaining</div>
                          <div className="text-lg font-semibold text-slate-200 mt-0.5">
                            {fmtInr(remainingProfitTargetInr)}
                          </div>
                        </div>
                      </div>

                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between text-[11px]">
                          <span className="text-slate-500">Target Progress</span>
                          <span
                            className={`font-mono font-semibold tabular-nums ${
                              isProfitTargetAchieved ? 'text-emerald-400' : 'text-slate-200'
                            }`}
                          >
                            {profitTargetPct.toFixed(1)}%
                          </span>
                        </div>
                        <div className="w-full h-1.5 rounded-full bg-slate-800 overflow-hidden">
                          <div
                            className={`h-full rounded-full transition-all duration-300 ${
                              isProfitTargetAchieved ? 'bg-emerald-500' : 'bg-orange-500'
                            }`}
                            style={{ width: `${Math.min(100, Math.max(0, profitTargetPct))}%` }}
                          />
                        </div>
                      </div>
                    </>
                  )}
                </div>
              </div>

              {/* Compact Daily Profit-Lock & Dynamic Trailing Stop-Loss Strip */}
              <div className="mt-5 pt-4 border-t border-slate-800/70 grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-x-5 gap-y-3 text-xs">
                <div>
                  <div className="text-[11px] text-slate-500 flex items-center gap-1">
                    <ShieldAlert size={11} strokeWidth={PB_ICON_STROKE} className="text-slate-400" />
                    <span>Profit Lock Status</span>
                  </div>
                  <div
                    className={`font-semibold mt-0.5 ${
                      isExitingProfitFloor || trailingSlStatus === 'TRIGGERED'
                        ? 'text-amber-400'
                        : isProfitTargetAchieved
                        ? 'text-emerald-400'
                        : 'text-slate-300'
                    }`}
                  >
                    {trailingSlStatusLabel}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-slate-500">Peak MTM</div>
                  <div
                    className={`font-mono font-semibold tabular-nums mt-0.5 ${
                      peakMtmInr > 0 ? 'text-emerald-400' : 'text-slate-200'
                    }`}
                  >
                    {fmtInr(peakMtmInr, true)}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-slate-500">Active Profit Floor (₹)</div>
                  <div className="font-mono font-semibold text-emerald-400 tabular-nums mt-0.5">
                    ₹{protectedMinProfitInr.toLocaleString('en-IN')}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-slate-500">Trailing Mode</div>
                  <div className="font-semibold text-slate-200 mt-0.5">
                    {profitTrailMode === 'FIXED_BUFFER' ? 'Fixed-Buffer' : 'Step-Trail'}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-slate-500">Open Positions</div>
                  <div className="font-mono font-semibold text-white tabular-nums mt-0.5">
                    {activePositions.length}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-slate-500">Final Realised Net Profit</div>
                  <div
                    className={`font-mono font-semibold tabular-nums mt-0.5 ${
                      finalRealizedNetPnl >= 0 ? 'text-emerald-400' : 'text-rose-400'
                    }`}
                  >
                    {fmtInr(finalRealizedNetPnl, true)}
                  </div>
                </div>
              </div>
            </section>

            {/* Configurable Daily Profit Lock & Dynamic Trailing Stop-Loss Card */}
            <ErrorBoundary compact sectionTitle="Daily Profit Lock & Trailing Stop-Loss">
              <DailyProfitLockSettingsCard onConfigSaved={() => onRefreshMarket(true)} />
            </ErrorBoundary>

            {/* Isolated Self-Service Static IP / Proxy Settings Card */}
            <ErrorBoundary compact sectionTitle="My Static IP / Proxy Settings">
              <SubscriberProxySettingsCard />
            </ErrorBoundary>

            {/* Real-Time Trade Initiation Monitor (Strictly Scoped to Logged-In Subscriber) */}
            <ErrorBoundary compact sectionTitle="Trade Initiation Monitor">
              <TradeInitiationMonitor
                role="SUBSCRIBER"
                scannerState={scannerState}
                subscriberId={activeSubscriber?.userId || activeSubscriber?.id || null}
                subscriberName={activeSubscriber?.fullName || activeSubscriber?.email || 'My Account'}
                subscriberOpenPositions={activePositions}
                subscriberTodayTrades={todayTrades}
                subscriberOrderLogs={foDashboard?.orderExecutionLogs || []}
                subscriberSignals={foDashboard?.signals || []}
                subscriberAutoTradingOn={isAdminAutoTradingOn}
                subscriberMasterAutoOn={!masterAutoExplicitlyFalse}
                subscriberEmergencyStop={isEmergencyStop}
                subscriberBrokerConnected={isBrokerConnected}
                subscriberTradingLocked={Boolean(foSession?.tradingLocked)}
                subscriberLockReason={foSession?.lockReason || null}
                subscriberFailClosedReason={failClosedPauseReason}
              />
            </ErrorBoundary>

            {/* Active Positions */}
            {renderPositionsSection(true)}

            {/* PART B: Engine-by-Engine Performance History (Synced with Admin Page) */}
            <ErrorBoundary compact sectionTitle="Engine-by-Engine Performance History">
              <EnginePerformanceHistoryCard isAdmin={false} />
            </ErrorBoundary>

            {/* Upgraded Precision Auto-Trading Rules Engine Live Dashboard Summary */}
            <Suspense fallback={<PanelLoadingFallback />}>
              <PrecisionTradingPanel
                compact
                onTradeChanged={onRefreshPerformance}
                onOpenFullSection={() => {
                  setSignalSource('PRECISION');
                  navigateTo('signals');
                }}
              />
            </Suspense>

            {/* Qualified Stocks / Options & BUY / SELL Signals Preview */}
            <section className="rounded-xl bg-[#0D1322] border border-slate-800/80 overflow-hidden">
              <div className="px-5 py-3.5 border-b border-slate-800/80 flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-3">
                  <IconBadge icon={Radar} tone="blue" size="sm" />
                  <h2 className="font-display text-sm font-semibold text-white">Live Signals</h2>
                  <div className="inline-flex items-center p-0.5 rounded-lg bg-[#070B14] border border-slate-800 text-[11px]">
                    <button
                      type="button"
                      onClick={() => setDashboardSignalView('OPTIONS')}
                      className={`px-2.5 py-1 rounded-md font-medium inline-flex items-center gap-1.5 cursor-pointer transition-colors ${
                        activeDashboardSignalMode === 'OPTIONS'
                          ? 'bg-slate-800 text-white'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      <ChartCandlestick size={12} strokeWidth={PB_ICON_STROKE} />
                      <span>Options ({allQualifiedOptionsCount})</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setDashboardSignalView('HIGH_VOL_OPTIONS')}
                      className={`px-2.5 py-1 rounded-md font-medium inline-flex items-center gap-1.5 cursor-pointer transition-colors ${
                        activeDashboardSignalMode === 'HIGH_VOL_OPTIONS'
                          ? 'bg-emerald-500 text-slate-950 font-semibold'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      <Activity size={12} strokeWidth={PB_ICON_STROKE} />
                      <span>High Vol Options</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setDashboardSignalView('SENSEX')}
                      className={`px-2.5 py-1 rounded-md font-medium inline-flex items-center gap-1.5 cursor-pointer transition-colors ${
                        activeDashboardSignalMode === 'SENSEX'
                          ? 'bg-orange-500 text-slate-950 font-semibold'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      <Zap size={12} strokeWidth={PB_ICON_STROKE} />
                      <span>SENSEX Options</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setDashboardSignalView('STOCKS')}
                      className={`px-2.5 py-1 rounded-md font-medium inline-flex items-center gap-1.5 cursor-pointer transition-colors ${
                        activeDashboardSignalMode === 'STOCKS'
                          ? 'bg-slate-800 text-white'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      <TrendingUp size={12} strokeWidth={PB_ICON_STROKE} />
                      <span>Stocks ({qualifiedStocks.length})</span>
                    </button>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => {
                    if (activeDashboardSignalMode === 'SENSEX') {
                      setSignalSource('SENSEX');
                    } else if (activeDashboardSignalMode === 'HIGH_VOL_OPTIONS') {
                      setSignalSource('HIGH_VOL_OPTIONS');
                    }
                    navigateTo('signals');
                  }}
                  className="text-xs font-medium text-orange-400 hover:text-orange-300 cursor-pointer whitespace-nowrap"
                >
                  View all
                </button>
              </div>

              {activeDashboardSignalMode === 'SENSEX' ? (
                <div className="p-4">
                  <Suspense fallback={<PanelLoadingFallback />}>
                    <SensexOptionsDashboard compact onTradeChanged={onRefreshPerformance} />
                  </Suspense>
                </div>
              ) : activeDashboardSignalMode === 'HIGH_VOL_OPTIONS' ? (
                <div className="p-4">
                  <Suspense fallback={<PanelLoadingFallback />}>
                    <HighVolumeOptionsPanel compact onTradeChanged={onRefreshPerformance} />
                  </Suspense>
                </div>
              ) : (
                renderSignalsTable(
                  (foDashboard?.signals || []).filter((s) => s.isValidSignal),
                  qualifiedStocks,
                  activeDashboardSignalMode,
                  4
                )
              )}
            </section>

            {/* Today's Trade History Preview */}
            <section className="rounded-xl bg-[#0D1322] border border-slate-800/80 overflow-hidden">
              <div className="px-5 py-3.5 border-b border-slate-800/80 flex items-center justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <IconBadge icon={History} tone="navy" size="sm" />
                  <h2 className="font-display text-sm font-semibold text-white">
                    Today&apos;s Trade History
                    {todayTrades.length > 0 && (
                      <span className="ml-1.5 font-mono text-xs text-slate-400 tabular-nums">
                        ({todayTrades.length})
                      </span>
                    )}
                  </h2>
                </div>
                <button
                  type="button"
                  onClick={() => navigateTo('history')}
                  className="text-xs font-medium text-orange-400 hover:text-orange-300 cursor-pointer whitespace-nowrap"
                >
                  Full history
                </button>
              </div>

              {todayTrades.length === 0 ? (
                <div className="px-5 py-6 text-xs text-slate-400">
                  No trades executed today.
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-slate-800/80 text-[11px] text-slate-400">
                      <tr>
                        <th className="py-2.5 px-5 font-medium">Contract</th>
                        <th className="py-2.5 px-3 font-medium">Signal</th>
                        <th className="py-2.5 px-3 font-medium">Entry / Exit</th>
                        <th className="py-2.5 px-3 font-medium">Status</th>
                        <th className="py-2.5 px-5 font-medium text-right">Net P&amp;L</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/60 font-mono">
                      {todayTrades.slice(0, 5).map((tr) => {
                        const meta = (tr.metadata || {}) as Record<string, any>;
                        const pnlVal = Number(meta.netPnl ?? tr.pnl ?? 0);
                        const isProfit = pnlVal >= 0;
                        const statusLabel =
                          tr.tradeStatus === 'TARGET_HIT'
                            ? 'Target Hit'
                            : tr.tradeStatus === 'SL_HIT'
                            ? 'Stop Loss'
                            : tr.tradeStatus === 'PENDING_BROKER'
                            ? 'Pending'
                            : tr.tradeStatus.replace(/_/g, ' ');
                        return (
                          <tr key={tr.id} className="hover:bg-slate-800/25 transition-colors">
                            <td className="py-2.5 px-5 font-sans font-semibold text-white whitespace-nowrap">
                              {tr.optionSymbol || tr.symbol}
                            </td>
                            <td className="py-2.5 px-3 whitespace-nowrap">
                              <span
                                className={`font-semibold ${
                                  tr.optionType === 'CE' || tr.tradeType === 'BUY'
                                    ? 'text-emerald-400'
                                    : 'text-rose-400'
                                }`}
                              >
                                {tr.tradeType} {tr.optionType || ''}
                              </span>
                            </td>
                            <td className="py-2.5 px-3 text-slate-300 tabular-nums whitespace-nowrap">
                              ₹{Number(tr.entryPrice || 0).toFixed(1)}
                              {typeof tr.exitPrice === 'number' && tr.exitPrice > 0
                                ? ` → ₹${tr.exitPrice.toFixed(1)}`
                                : ''}
                            </td>
                            <td className="py-2.5 px-3 font-sans whitespace-nowrap">
                              <span
                                className={
                                  tr.tradeStatus === 'TARGET_HIT'
                                    ? 'text-emerald-400 font-medium'
                                    : tr.tradeStatus === 'SL_HIT'
                                    ? 'text-rose-400 font-medium'
                                    : 'text-slate-300'
                                }
                              >
                                {statusLabel}
                              </span>
                            </td>
                            <td
                              className={`py-2.5 px-5 text-right font-semibold tabular-nums whitespace-nowrap ${
                                isProfit ? 'text-emerald-400' : 'text-rose-400'
                              }`}
                            >
                              {fmtInr(pnlVal, true)}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          </div>
        )}

        {/* ==================== 2. LIVE SIGNALS ==================== */}
        {navKey === 'signals' && (
          <div className="space-y-4 pb-fade-in">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="inline-flex items-center p-1 rounded-lg bg-[#0D1322] border border-slate-800/80 text-xs overflow-x-auto max-w-full">
                <button
                  type="button"
                  onClick={() => {
                    setSignalSource('OPTIONS');
                    if (categoryFilter === 'SENSEX') setCategoryFilter('ALL');
                  }}
                  className={`px-3 py-1.5 rounded-md font-medium inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer transition-colors ${
                    signalSource === 'OPTIONS'
                      ? 'bg-slate-800 text-white'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <ChartCandlestick size={14} strokeWidth={PB_ICON_STROKE} />
                  <span>Options ({allQualifiedOptionsCount})</span>
                </button>
                <button
                  type="button"
                  onClick={() => setSignalSource('PRECISION')}
                  className={`px-3 py-1.5 rounded-md font-medium inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer transition-colors ${
                    signalSource === 'PRECISION'
                      ? 'bg-emerald-500 text-slate-950 font-semibold'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <Target size={14} strokeWidth={PB_ICON_STROKE} />
                  <span>Precision Engine</span>
                </button>
                <button
                  type="button"
                  onClick={() => setSignalSource('NIFTY50_SECTOR')}
                  className={`px-3 py-1.5 rounded-md font-medium inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer transition-colors ${
                    signalSource === 'NIFTY50_SECTOR'
                      ? 'bg-emerald-500 text-slate-950 font-semibold'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <TrendingUp size={14} strokeWidth={PB_ICON_STROKE} />
                  <span>Nifty 50 Sector ATM</span>
                </button>
                <button
                  type="button"
                  onClick={() => setSignalSource('DIRECTIONAL')}
                  className={`px-3 py-1.5 rounded-md font-medium inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer transition-colors ${
                    signalSource === 'DIRECTIONAL'
                      ? 'bg-sky-500 text-slate-950 font-semibold'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <Radar size={14} strokeWidth={PB_ICON_STROKE} />
                  <span>Directional Momentum</span>
                </button>
                <button
                  type="button"
                  onClick={() => setSignalSource('HIGH_VOL_OPTIONS')}
                  className={`px-3 py-1.5 rounded-md font-medium inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer transition-colors ${
                    signalSource === 'HIGH_VOL_OPTIONS'
                      ? 'bg-emerald-500 text-slate-950 font-semibold'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <Activity size={14} strokeWidth={PB_ICON_STROKE} />
                  <span>HIGH VOL OPTIONS</span>
                </button>
                <button
                  type="button"
                  onClick={() => setSignalSource('SENSEX')}
                  className={`px-3 py-1.5 rounded-md font-medium inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer transition-colors ${
                    signalSource === 'SENSEX'
                      ? 'bg-orange-500 text-slate-950 font-semibold'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <Zap size={14} strokeWidth={PB_ICON_STROKE} />
                  <span>SENSEX OPTIONS</span>
                </button>
                <button
                  type="button"
                  onClick={() => setSignalSource('STOCKS')}
                  className={`px-3 py-1.5 rounded-md font-medium inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer transition-colors ${
                    signalSource === 'STOCKS'
                      ? 'bg-slate-800 text-white'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <TrendingUp size={14} strokeWidth={PB_ICON_STROKE} />
                  <span>Stocks ({qualifiedStocks.length})</span>
                </button>
              </div>

              {signalSource === 'OPTIONS' && (
                <div className="flex flex-wrap items-center gap-2">
                  <div className="flex items-center gap-1 overflow-x-auto no-scrollbar">
                    {(
                      [
                        { id: 'ALL', label: 'All' },
                        { id: 'NIFTY', label: 'NIFTY' },
                        { id: 'BANKNIFTY', label: 'BANK NIFTY' },
                        { id: 'SENSEX', label: 'SENSEX OPTIONS' },
                        { id: 'FO_STOCK', label: 'F&O' },
                        { id: 'COMMODITY', label: 'MCX' },
                      ] as const
                    ).map((cat) => (
                      <button
                        key={cat.id}
                        type="button"
                        onClick={() => {
                          if (cat.id === 'SENSEX') {
                            setSignalSource('SENSEX');
                          } else {
                            setCategoryFilter(cat.id);
                          }
                        }}
                        className={`px-2.5 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap cursor-pointer transition-colors ${
                          categoryFilter === cat.id
                            ? 'bg-slate-800 text-white'
                            : 'text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        {cat.label}
                      </button>
                    ))}
                  </div>

                  <button
                    type="button"
                    onClick={handleAutoExecuteTop2}
                    title={
                      !isAdminAutoTradingOn
                        ? 'AUTO-TRADING OFF (Admin Controlled) — Auto-trading is managed by Admin only.'
                        : isAutoTradingArmedClosed
                        ? 'AUTO-TRADING ARMED (Market Closed) — Waiting for NSE/BFO/MCX hours.'
                        : undefined
                    }
                    disabled={
                      autoExecutingTop2 ||
                      tradingLocked ||
                      !isAdminAutoTradingOn ||
                      activePositions.length >= maxActiveTrades ||
                      qualifiedOptions.length === 0
                    }
                    className="min-h-[34px] px-3.5 py-1.5 rounded-lg bg-orange-500 hover:bg-orange-400 disabled:opacity-40 disabled:cursor-not-allowed text-slate-950 text-xs font-bold inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer transition-colors pb-icon-press"
                  >
                    <Zap size={13} strokeWidth={2} />
                    <span>{autoExecutingTop2 ? 'Running...' : 'Execute Top 2'}</span>
                  </button>
                </div>
              )}
            </div>

            {signalSource === 'SENSEX' ? (
              <Suspense fallback={<PanelLoadingFallback />}>
                <SensexOptionsDashboard onTradeChanged={onRefreshPerformance} />
              </Suspense>
            ) : signalSource === 'PRECISION' ? (
              <Suspense fallback={<PanelLoadingFallback />}>
                <PrecisionTradingPanel onTradeChanged={onRefreshPerformance} />
              </Suspense>
            ) : signalSource === 'NIFTY50_SECTOR' ? (
              <Suspense fallback={<PanelLoadingFallback />}>
                <Nifty50SectorOptionsPanel onTradeChanged={onRefreshPerformance} />
              </Suspense>
            ) : signalSource === 'DIRECTIONAL' ? (
              <Suspense fallback={<PanelLoadingFallback />}>
                <DirectionalMomentumPanel />
              </Suspense>
            ) : signalSource === 'HIGH_VOL_OPTIONS' ? (
              <Suspense fallback={<PanelLoadingFallback />}>
                <HighVolumeOptionsPanel onTradeChanged={onRefreshPerformance} />
              </Suspense>
            ) : (
              <section className="rounded-xl bg-[#0D1322] border border-slate-800/80 overflow-hidden">
                {renderSignalsTable(qualifiedOptions, qualifiedStocks, signalSource)}
              </section>
            )}
          </div>
        )}

        {/* ==================== 3. POSITIONS ==================== */}
        {navKey === 'positions' && (
          <div className="space-y-4 pb-fade-in">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="inline-flex items-center p-1 rounded-lg bg-[#0D1322] border border-slate-800/80 text-xs">
                <button
                  type="button"
                  onClick={() => setPositionsSubTab('OPEN')}
                  className={`px-3 py-1.5 rounded-md font-medium inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer transition-colors ${
                    positionsSubTab === 'OPEN'
                      ? 'bg-slate-800 text-white'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <BriefcaseBusiness size={13} strokeWidth={PB_ICON_STROKE} />
                  <span>Active ({activePositions.length})</span>
                </button>
                <button
                  type="button"
                  onClick={() => setPositionsSubTab('ORDER_BOOK')}
                  className={`px-3 py-1.5 rounded-md font-medium inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer transition-colors ${
                    positionsSubTab === 'ORDER_BOOK'
                      ? 'bg-slate-800 text-white'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <History size={13} strokeWidth={PB_ICON_STROKE} />
                  <span>Order Book</span>
                </button>
              </div>
              <TradingModeBadge
                mode={scannerState?.globalTradingMode || foConfig?.executionMode}
                compact
              />
            </div>

            {positionsSubTab === 'OPEN' && renderPositionsSection(false)}

            {positionsSubTab === 'ORDER_BOOK' && (
              <div className="rounded-xl bg-[#0D1322] border border-slate-800/80 p-4 text-slate-100">
                <Suspense fallback={<PanelLoadingFallback />}>
                  <AngelOrderBookPanel
                    isConnectedHint={isBrokerConnected}
                    onOpenBrokerConfig={openAccountDrawer}
                    onReconciled={() => onRefreshMarket(true)}
                  />
                </Suspense>
              </div>
            )}
          </div>
        )}

        {/* ==================== 4. TRADE HISTORY ==================== */}
        {navKey === 'history' && (
          <Suspense fallback={<PanelLoadingFallback />}>
            <SubscriberPerformanceView algoEngine={scannerState?.algoEngine} />
          </Suspense>
        )}
      </main>

      {/* Account & Angel One SmartAPI Slide-Over Drawer */}
      {accountDrawerOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Account and Angel One API"
          className="fixed inset-0 z-50 flex justify-end bg-black/65 backdrop-blur-xs"
          onClick={closeAccountDrawer}
        >
          <div
            className="w-full max-w-xl bg-[#070B14] border-l border-slate-800 h-full overflow-y-auto p-5 sm:p-6 space-y-5"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-3 pb-4 border-b border-slate-800/80">
              <div className="flex items-center gap-3 min-w-0">
                <IconBadge icon={CircleUser} tone="blue" size="lg" />
                <div className="min-w-0">
                  <div className="text-sm font-semibold text-white truncate">
                    {authSession.fullName || 'Profit Bull Subscriber'}
                  </div>
                  <div className="text-xs text-slate-400 font-mono truncate">
                    {authSession.mobileNumber || authSession.email} · {planLabel}
                  </div>
                </div>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={onToggleSound}
                  aria-label={soundEnabled ? 'Mute sound alerts' : 'Enable sound alerts'}
                  title={soundEnabled ? 'Sound On' : 'Sound Off'}
                  className="min-h-[34px] min-w-[34px] rounded-lg border border-slate-800 bg-[#0D1322] text-slate-300 hover:text-white inline-flex items-center justify-center cursor-pointer pb-icon-press"
                >
                  {soundEnabled ? (
                    <Volume2 size={15} strokeWidth={PB_ICON_STROKE} className="text-emerald-400" />
                  ) : (
                    <VolumeX size={15} strokeWidth={PB_ICON_STROKE} className="text-slate-500" />
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    closeAccountDrawer();
                    onOpenSettings();
                  }}
                  aria-label="Open settings"
                  title="Settings"
                  className="min-h-[34px] min-w-[34px] rounded-lg border border-slate-800 bg-[#0D1322] text-slate-300 hover:text-white inline-flex items-center justify-center cursor-pointer pb-icon-press"
                >
                  <Settings size={15} strokeWidth={PB_ICON_STROKE} />
                </button>
                <button
                  type="button"
                  onClick={onLogout}
                  className="min-h-[34px] px-3 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer pb-icon-press"
                >
                  <LogOut size={14} strokeWidth={PB_ICON_STROKE} />
                  <span>Sign Out</span>
                </button>
                <button
                  type="button"
                  onClick={closeAccountDrawer}
                  aria-label="Close account panel"
                  className="min-h-[34px] min-w-[34px] rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 inline-flex items-center justify-center cursor-pointer pb-icon-press"
                >
                  <X size={16} strokeWidth={PB_ICON_STROKE} />
                </button>
              </div>
            </div>

            <Suspense fallback={<PanelLoadingFallback />}>
              <SubscriptionPage
                session={authSession}
                onSessionUpdated={setAuthSession}
                onLogout={onLogout}
                onOpenScanner={closeAccountDrawer}
              />
            </Suspense>

            <div className="flex items-center justify-end gap-4 pt-2 border-t border-slate-800/70 text-[11px] text-slate-500">
              <a
                href="/privacy-policy"
                target="_blank"
                rel="noopener noreferrer"
                className="hover:text-slate-300"
              >
                Privacy Policy
              </a>
              <a
                href="/account-deletion"
                target="_blank"
                rel="noopener noreferrer"
                className="hover:text-slate-300"
              >
                Data Deletion
              </a>
            </div>
          </div>
        </div>
      )}

      {/* Modern Mobile Bottom Navigation (Exactly 4 Tabs) */}
      <nav
        aria-label="Mobile Navigation"
        className="md:hidden fixed bottom-0 inset-x-0 z-40 bg-[#070B14]/95 backdrop-blur-md border-t border-slate-800/80 pb-[env(safe-area-inset-bottom,0px)]"
      >
        <div className="grid grid-cols-4 h-16 max-w-md mx-auto px-2">
          {navItems.map((item) => {
            const Icon = item.icon;
            const isActive = navKey === item.key && !accountDrawerOpen;
            return (
              <button
                key={item.key}
                type="button"
                onClick={() => navigateTo(item.key)}
                aria-current={isActive ? 'page' : undefined}
                className={`relative flex flex-col items-center justify-center gap-1 min-h-[44px] cursor-pointer select-none transition-colors pb-icon-press ${
                  isActive ? 'text-orange-400' : 'text-slate-400 active:text-white'
                }`}
              >
                <span
                  className={`relative flex items-center justify-center w-10 h-7 rounded-xl border transition-colors ${
                    isActive
                      ? 'bg-orange-500/15 border-orange-500/30 text-orange-400 pb-nav-pop'
                      : 'bg-transparent border-transparent text-slate-400'
                  }`}
                >
                  <Icon size={18} strokeWidth={PB_ICON_STROKE} />
                  {item.count !== undefined && (
                    <span className="absolute -top-1 -right-1 min-w-[16px] h-4 px-1 rounded-md bg-orange-500 text-slate-950 font-mono text-[9px] font-bold flex items-center justify-center leading-none tabular-nums">
                      {item.count > 99 ? '99+' : item.count}
                    </span>
                  )}
                </span>
                <span
                  className={`text-[10px] leading-none ${
                    isActive ? 'font-semibold text-orange-300' : 'font-medium text-slate-400'
                  }`}
                >
                  {item.mobileLabel}
                </span>
              </button>
            );
          })}
        </div>
      </nav>
    </div>
  );
};
