import React, { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  ArrowRight,
  Bell,
  Bot,
  BriefcaseBusiness,
  ChartCandlestick,
  ChartNoAxesCombined,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  CircleUser,
  ClipboardCheck,
  Compass,
  CreditCard,
  FileText,
  Globe,
  History,
  LayoutDashboard,
  Link2,
  LogOut,
  Menu,
  Network,
  OctagonX,
  Play,
  Radar,
  RefreshCw,
  ScanSearch,
  Settings,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Square,
  Target,
  TrendingDown,
  TrendingUp,
  UserCheck,
  Users,
  WifiOff,
  X,
  Zap,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { IconBadge, PB_ICON_STROKE } from '../ui/PremiumIcon';
import {
  AdminDashboardData,
  AdminFOMonitorOverview,
  ScannerState,
  SubscriptionSessionResponse,
} from '../../types/scanner';
import {
  authFetch,
  authFetchJsonWithEtag,
  AUTO_REFRESH_UPDATED_EVENT,
  DEFAULT_AUTO_REFRESH_SEC,
  getNetworkProfile,
  NetworkProfile,
  safeJsonResponse,
  subscribeAdminEvents,
  subscribeNetworkProfile,
} from '../../utils/authClient';
import { alertSoundManager } from '../../utils/audioAlert';
import { CombinedEnginePnlCard } from '../CombinedEnginePnlCard';
import { ErrorBoundary } from '../ErrorBoundary';
import { OfflineIndicator } from '../OfflineIndicator';
import { ProfitBullLogo } from '../ProfitBullLogo';
import { TradingModeBadge } from '../TradingModeBadge';
import { IntegratedTopOpportunitiesCard } from '../IntegratedTopOpportunitiesCard';
import {
  AdminConfirmDialog,
  AdminNavSection,
  ConfirmDialogState,
  InlineBanner,
  ToggleSwitch,
  formatInr,
} from './AdminConsoleShared';

const AdminSubscribersAndPlansView = lazy(() =>
  import('./AdminSubscribersAndPlansView').then((m) => ({
    default: m.AdminSubscribersAndPlansView,
  }))
);
const AdminTradingAndSystemViews = lazy(() =>
  import('./AdminTradingAndSystemViews').then((m) => ({
    default: m.AdminTradingAndSystemViews,
  }))
);
const AdminSensexControlsPanel = lazy(() =>
  import('../AdminSensexControlsPanel').then((m) => ({
    default: m.AdminSensexControlsPanel,
  }))
);
const AdminStaticIpManagementPanel = lazy(() =>
  import('./AdminStaticIpManagementPanel').then((m) => ({
    default: m.AdminStaticIpManagementPanel,
  }))
);
const HighVolumeOptionsPanel = lazy(() =>
  import('../HighVolumeOptionsPanel').then((m) => ({
    default: m.HighVolumeOptionsPanel,
  }))
);
const DirectionalMomentumPanel = lazy(() =>
  import('../DirectionalMomentumPanel').then((m) => ({
    default: m.DirectionalMomentumPanel,
  }))
);
const PrecisionTradingPanel = lazy(() =>
  import('../PrecisionTradingPanel').then((m) => ({
    default: m.PrecisionTradingPanel,
  }))
);
const AdminAutonomousTradingPanel = lazy(() =>
  import('./AdminAutonomousTradingPanel').then((m) => ({
    default: m.AdminAutonomousTradingPanel,
  }))
);
const MasterTradingControlPanel = lazy(() =>
  import('./MasterTradingControlPanel').then((m) => ({
    default: m.MasterTradingControlPanel,
  }))
);

const AdminSectionFallback: React.FC = () => (
  <div className="flex items-center justify-center gap-2 py-12 text-xs text-slate-400">
    <RefreshCw size={15} strokeWidth={PB_ICON_STROKE} className="animate-spin text-emerald-400" />
    <span>Loading admin section...</span>
  </div>
);

interface AdminCleanWorkspaceProps {
  authSession: SubscriptionSessionResponse;
  scannerState: ScannerState | null;
  isRefreshing: boolean;
  autoRefreshSec?: number;
  onRefreshMarket: (isManual?: boolean) => void;
  onLogout: () => void;
  soundEnabled: boolean;
  onToggleSound: () => void;
  vibrationEnabled: boolean;
  setVibrationEnabled: (v: boolean) => void;
  notificationsEnabled: boolean;
  setNotificationsEnabled: (v: boolean) => void;
  onSetSessionMode: (mode: 'LIVE' | 'REPLAY') => void;
  onPendingCountChange?: (count: number) => void;
}

const SIDEBAR_ITEMS: Array<{
  key: AdminNavSection;
  label: string;
  icon: LucideIcon;
}> = [
  { key: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
  { key: 'autonomous-trading', label: '24/7 Auto Trading', icon: Bot },
  { key: 'subscribers', label: 'Subscriber Management', icon: Users },
  { key: 'approvals', label: 'Subscription Approval', icon: ClipboardCheck },
  { key: 'plans', label: 'Subscription Plans', icon: CreditCard },
  { key: 'live-trading', label: 'Live Trading Monitor', icon: BriefcaseBusiness },
  { key: 'precision-engine', label: 'Precision Rules Engine', icon: Target },
  { key: 'qualified', label: 'Qualified Stocks / Options', icon: Radar },
  { key: 'directional-momentum', label: 'Directional Momentum', icon: Compass },
  { key: 'high-volume-options', label: 'High Vol Options & Trail SL', icon: Activity },
  { key: 'sensex-options', label: 'SENSEX Options (BSE)', icon: Zap },
  { key: 'trade-history', label: 'Trading History', icon: History },
  { key: 'api-status', label: 'API Connection Status', icon: Network },
  { key: 'static-ip', label: 'Static Outbound IP', icon: Globe },
  { key: 'reports', label: 'Reports & Performance', icon: ChartNoAxesCombined },
  { key: 'notifications', label: 'Notifications', icon: Bell },
  { key: 'settings', label: 'Settings Console', icon: SlidersHorizontal },
];

const MOBILE_ADMIN_TABS: Array<{
  key: AdminNavSection;
  label: string;
  icon: LucideIcon;
}> = [
  { key: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
  { key: 'live-trading', label: 'Monitor', icon: BriefcaseBusiness },
  { key: 'qualified', label: 'Scanner', icon: Radar },
  { key: 'approvals', label: 'Approvals', icon: CreditCard },
  { key: 'settings', label: 'Console', icon: SlidersHorizontal },
];

export const AdminCleanWorkspace: React.FC<AdminCleanWorkspaceProps> = ({
  authSession,
  scannerState,
  isRefreshing,
  autoRefreshSec = DEFAULT_AUTO_REFRESH_SEC,
  onRefreshMarket,
  onLogout,
  soundEnabled,
  onToggleSound,
  vibrationEnabled,
  setVibrationEnabled,
  notificationsEnabled,
  setNotificationsEnabled,
  onSetSessionMode,
  onPendingCountChange,
}) => {
  const [activeSection, setActiveSection] = useState<AdminNavSection>('dashboard');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [masterControlOpen, setMasterControlOpen] = useState(false);
  const [collapsedCards, setCollapsedCards] = useState<{
    engineStatus: boolean;
    riskTarget: boolean;
    subscribers: boolean;
    systemLogs: boolean;
  }>({
    engineStatus: false,
    riskTarget: false,
    subscribers: false,
    systemLogs: false,
  });

  const toggleDashboardCard = useCallback(
    (card: 'engineStatus' | 'riskTarget' | 'subscribers' | 'systemLogs') => {
      setCollapsedCards((prev) => ({ ...prev, [card]: !prev[card] }));
    },
    []
  );

  const [subData, setSubData] = useState<AdminDashboardData | null>(null);
  const [foOverview, setFoOverview] = useState<AdminFOMonitorOverview | null>(null);
  const [loadingSub, setLoadingSub] = useState(true);
  const [syncWarning, setSyncWarning] = useState<string | null>(null);
  const [banner, setBanner] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [confirmDialog, setConfirmDialog] = useState<ConfirmDialogState | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);
  const [controlBusy, setControlBusy] = useState<string | null>(null);
  const [autoSquareOffEnabled, setAutoSquareOffEnabled] = useState<boolean>(true);
  const [tradeSubFilter, setTradeSubFilter] = useState<{ id: string; label: string } | null>(null);
  const [effectiveRefreshSec, setEffectiveRefreshSec] = useState<number>(autoRefreshSec);

  const [networkProfile, setNetworkProfile] = useState<NetworkProfile>(() => getNetworkProfile());
  const subInFlightRef = useRef(false);
  const foInFlightRef = useRef(false);
  const lastValidSubDataRef = useRef<AdminDashboardData | null>(null);
  const lastValidFoOverviewRef = useRef<AdminFOMonitorOverview | null>(null);

  useEffect(() => {
    setEffectiveRefreshSec(autoRefreshSec);
  }, [autoRefreshSec]);

  useEffect(() => {
    const onIntervalUpdate = (evt: Event) => {
      const custom = evt as CustomEvent<{ intervalSec?: number }>;
      const sec = Number(custom.detail?.intervalSec);
      if (Number.isFinite(sec) && sec >= 5 && sec <= 60) {
        setEffectiveRefreshSec(Math.round(sec));
      }
    };
    window.addEventListener(AUTO_REFRESH_UPDATED_EVENT, onIntervalUpdate);
    return () => window.removeEventListener(AUTO_REFRESH_UPDATED_EVENT, onIntervalUpdate);
  }, []);

  useEffect(() => {
    const onOpenSettingsConsole = () => {
      setActiveSection('settings');
      setMobileMenuOpen(false);
    };
    window.addEventListener('profitbull:open-settings-console', onOpenSettingsConsole);
    return () =>
      window.removeEventListener('profitbull:open-settings-console', onOpenSettingsConsole);
  }, []);

  useEffect(() => {
    return subscribeNetworkProfile((next) => setNetworkProfile(next));
  }, []);

  const notify = useCallback((type: 'success' | 'error', text: string) => {
    setBanner({ type, text });
  }, []);

  const openConfirm = useCallback((dialog: ConfirmDialogState) => {
    setConfirmDialog({
      ...dialog,
      onConfirm: async () => {
        setConfirmBusy(true);
        try {
          await dialog.onConfirm();
          setConfirmDialog(null);
        } finally {
          setConfirmBusy(false);
        }
      },
    });
  }, []);

  const loadSubData = useCallback(async (silent = false) => {
    if (subInFlightRef.current && silent) return;
    if (navigator.onLine === false && silent) return;
    subInFlightRef.current = true;
    try {
      const result = await authFetchJsonWithEtag<AdminDashboardData>('/api/admin/subscriptions', {
        bypassEtag: !silent,
      });
      if (!result.ok) {
        if (lastValidSubDataRef.current) {
          setSyncWarning(
            'Temporary connection issue during auto-refresh. Preserving last verified subscriber and console data.'
          );
        }
        return;
      }
      if (result.notModified) {
        setSyncWarning(null);
        return;
      }

      const incoming = result.data;
      const isValidPayload = Boolean(
        incoming &&
          typeof incoming === 'object' &&
          incoming.summary &&
          Array.isArray(incoming.approvedEmails) &&
          Array.isArray(incoming.subscriptions) &&
          Array.isArray(incoming.plans)
      );

      if (!isValidPayload || !incoming) {
        if (lastValidSubDataRef.current) {
          setSyncWarning(
            'Received an empty or incomplete refresh response. Preserving existing subscriber rows until connection stabilizes.'
          );
        }
        return;
      }

      // Safeguard against transient empty container response wiping out loaded subscribers during 10s polling
      const prev = lastValidSubDataRef.current;
      const prevHadRecords =
        Boolean(prev) &&
        ((prev?.approvedEmails?.length || 0) > 0 || (prev?.subscriptions?.length || 0) > 0);
      const incomingIsUnexpectedlyEmpty =
        silent &&
        prevHadRecords &&
        incoming.approvedEmails.length === 0 &&
        incoming.subscriptions.length === 0 &&
        incoming.plans.length === 0;

      if (incomingIsUnexpectedlyEmpty) {
        setSyncWarning(
          'Backend returned an unexpectedly empty subscriber snapshot during auto-refresh. Preserving existing rows.'
        );
        return;
      }

      lastValidSubDataRef.current = incoming;
      setSubData(incoming);
      setSyncWarning(null);
      const pending =
        (incoming.summary?.pendingRequestsCount || 0) +
        (incoming.summary?.pendingApprovalCount || 0);
      onPendingCountChange?.(pending);
    } catch {
      if (lastValidSubDataRef.current) {
        setSyncWarning(
          'Auto-refresh connection interrupted. Preserving last verified subscriber and settings state.'
        );
      }
    } finally {
      subInFlightRef.current = false;
      if (!silent) setLoadingSub(false);
    }
  }, [onPendingCountChange]);

  const loadFoOverview = useCallback(async (silent = false) => {
    if (foInFlightRef.current && silent) return;
    if (navigator.onLine === false && silent) return;
    foInFlightRef.current = true;
    try {
      const result = await authFetchJsonWithEtag<{ overview?: AdminFOMonitorOverview }>(
        '/api/admin/fo/overview',
        { bypassEtag: !silent }
      );
      if (!result.ok) {
        if (lastValidFoOverviewRef.current) {
          setSyncWarning(
            'Temporary connection issue refreshing trading settings. Preserving last verified console state.'
          );
        }
        return;
      }
      if (result.notModified) {
        return;
      }
      const overview = result.data?.overview;
      const isValidOverview = Boolean(
        overview && typeof overview === 'object' && overview.config && typeof overview.config === 'object'
      );
      if (!isValidOverview || !overview) {
        if (lastValidFoOverviewRef.current) {
          setSyncWarning(
            'Received an empty or invalid settings payload during auto-refresh. Preserving active configuration.'
          );
        }
        return;
      }
      lastValidFoOverviewRef.current = overview;
      setFoOverview(overview);
      setAutoSquareOffEnabled(Boolean(overview.config?.intradayOnly !== false));
    } catch {
      if (lastValidFoOverviewRef.current) {
        setSyncWarning(
          'Auto-refresh connection interrupted. Preserving last verified settings and console state.'
        );
      }
    } finally {
      foInFlightRef.current = false;
    }
  }, []);

  const refreshAll = useCallback(
    (manual = false) => {
      onRefreshMarket(manual);
      loadSubData(!manual);
      loadFoOverview(!manual);
    },
    [onRefreshMarket, loadSubData, loadFoOverview]
  );

  useEffect(() => {
    loadSubData(false);
    loadFoOverview(false);

    const unsubscribe = subscribeAdminEvents((evt) => {
      if (evt.eventType === 'sync') {
        if (soundEnabled && Number(evt.data?.pendingRequestsCount || 0) > 0) {
          alertSoundManager.playBuyCallSound();
        }
        loadSubData(true);
      }
    });

    const onOnline = () => {
      if (document.visibilityState === 'visible') {
        loadSubData(true);
        loadFoOverview(true);
      }
    };
    window.addEventListener('online', onOnline);

    return () => {
      unsubscribe();
      window.removeEventListener('online', onOnline);
    };
  }, [loadSubData, loadFoOverview, soundEnabled]);

  // Visibility- and connectivity-aware background refresh timer for Admin Console (10s default)
  useEffect(() => {
    if (!networkProfile.isOnline) return;
    const configuredMs = Math.max(5_000, Math.min(60_000, effectiveRefreshSec * 1000));
    const pollMs = networkProfile.isSlow
      ? Math.max(configuredMs, networkProfile.recommendedAdminPollMs)
      : configuredMs;
    const interval = window.setInterval(() => {
      if (document.visibilityState === 'visible' && navigator.onLine !== false) {
        loadSubData(true);
        loadFoOverview(true);
      }
    }, pollMs);

    return () => {
      window.clearInterval(interval);
    };
  }, [
    loadSubData,
    loadFoOverview,
    networkProfile.isOnline,
    networkProfile.isSlow,
    networkProfile.recommendedAdminPollMs,
    effectiveRefreshSec,
  ]);

  const handleNavigate = (key: AdminNavSection) => {
    setActiveSection(key);
    setMobileMenuOpen(false);
    setBanner(null);
  };

  const handleViewSubscriberTrades = (subscriberId: string, label: string) => {
    setTradeSubFilter({ id: subscriberId, label });
    setActiveSection('trade-history');
    setMobileMenuOpen(false);
  };

  // Centralized Trading Control Panel Actions
  const patchFoConfig = async (
    patch: Record<string, unknown>,
    successMsg: string,
    busyTag: string
  ) => {
    setControlBusy(busyTag);
    try {
      const res = await authFetch('/api/admin/fo/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      const json = await safeJsonResponse(res);
      if (!res.ok || !json?.success) throw new Error(json?.error || 'Unable to update trading control.');
      if (json.overview) setFoOverview(json.overview);
      notify('success', successMsg);
      onRefreshMarket(false);
    } catch (err: any) {
      notify('error', err?.message || 'Control update failed.');
    } finally {
      setControlBusy(null);
    }
  };

  const handleStartAutoTrading = () => {
    openConfirm({
      title: 'Start Auto Trading?',
      message: `Enable automated trading in ${
        foOverview?.config?.executionMode === 'BROKER_LIVE' ? 'Live Trading (Angel One)' : 'Paper Trading'
      } mode. Eligible qualified signals will be managed under your configured risk limits.`,
      confirmLabel: 'Start Auto Trading',
      tone: 'primary',
      onConfirm: async () => {
        await authFetch('/api/algo/toggle', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ enabled: true }),
        }).catch(() => {});
        await patchFoConfig({ isAutoEnabled: true }, 'Auto Trading is now ON.', 'auto-start');
      },
    });
  };

  const handleStopAutoTrading = () => {
    openConfirm({
      title: 'Stop Auto Trading?',
      message: 'Pause automatic new trade entries. Existing open positions will still be monitored for Target and Stop-Loss.',
      confirmLabel: 'Stop Auto Trading',
      tone: 'warning',
      onConfirm: async () => {
        await authFetch('/api/algo/toggle', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ enabled: false }),
        }).catch(() => {});
        await patchFoConfig({ isAutoEnabled: false }, 'Auto Trading stopped (OFF).', 'auto-stop');
      },
    });
  };

  const handleToggleScanner = (next: boolean) => {
    void patchFoConfig(
      { scannerEnabled: next },
      `Options & Stock Scanner ${next ? 'enabled (ON)' : 'disabled (OFF)'}.`,
      'scanner'
    );
  };

  const handleToggleAutoSquareOff = (next: boolean) => {
    openConfirm({
      title: next ? 'Enable Auto Square-Off?' : 'Disable Auto Square-Off?',
      message: next
        ? `Automatic intraday square-off will run at ${foOverview?.config?.squareOffTime || '15:15'} IST.`
        : 'Automatic square-off will be paused; remember to monitor or close open intraday positions before market close.',
      confirmLabel: next ? 'Enable Auto Square-Off' : 'Disable Auto Square-Off',
      tone: 'warning',
      onConfirm: async () => {
        setAutoSquareOffEnabled(next);
        await patchFoConfig(
          { intradayOnly: next, squareOffTime: next ? foOverview?.config?.squareOffTime || '15:15' : '15:29' },
          `Auto Square-Off ${next ? 'enabled (ON)' : 'disabled (OFF)'}.`,
          'squareoff'
        );
      },
    });
  };

  const handleEmergencyStopAll = () => {
    openConfirm({
      title: 'Emergency Stop All Trading?',
      message:
        'Immediately stops Auto Trading and Scanner, prevents any new orders, and initiates safe square-off management for open positions within broker and exchange rules.',
      confirmLabel: 'Confirm Emergency Stop',
      tone: 'danger',
      onConfirm: async () => {
        setControlBusy('emergency');
        try {
          const res = await authFetch('/api/admin/fo/emergency-stop', { method: 'POST' });
          const json = await safeJsonResponse(res);
          if (!res.ok || !json?.success) throw new Error(json?.error || 'Emergency stop failed.');
          if (json.overview) setFoOverview(json.overview);
          notify(
            'success',
            `Emergency Stop activated. Closed ${json.result?.closedPositionsCount ?? 0} open position(s) and cancelled ${json.result?.cancelledPendingCount ?? 0} pending order(s).`
          );
          onRefreshMarket(true);
        } catch (err: any) {
          notify('error', err?.message || 'Emergency stop failed.');
        } finally {
          setControlBusy(null);
        }
      },
    });
  };

  const handleResumeAfterEmergencyStop = () => {
    openConfirm({
      title: 'Clear Emergency Stop?',
      message: 'Clears the Emergency Stop lock and re-enables the Scanner. Auto Trading stays OFF until you explicitly click Start Auto Trading.',
      confirmLabel: 'Clear Emergency Stop',
      tone: 'primary',
      onConfirm: async () => {
        setControlBusy('resume-stop');
        try {
          const res = await authFetch('/api/admin/fo/resume-after-stop', { method: 'POST' });
          const json = await safeJsonResponse(res);
          if (!res.ok || !json?.success) throw new Error(json?.error || 'Unable to resume.');
          if (json.overview) setFoOverview(json.overview);
          notify('success', 'Emergency Stop cleared. Auto Trading remains OFF until started.');
        } catch (err: any) {
          notify('error', err?.message || 'Unable to clear Emergency Stop.');
        } finally {
          setControlBusy(null);
        }
      },
    });
  };

  const handleConfirmLogout = () => {
    openConfirm({
      title: 'Sign Out of Admin Console?',
      message: 'You will be logged out of the Profit Bull Administrator workspace.',
      confirmLabel: 'Logout',
      tone: 'danger',
      onConfirm: () => {
        onLogout();
      },
    });
  };

  // Derived counters for badges & KPIs
  const pendingApprovalCount = useMemo(() => {
    if (!subData) return 0;
    return (subData.subscriptionRequests || []).filter((r) => r.status === 'PENDING').length;
  }, [subData]);

  const unresolvedAlertCount = foOverview?.unresolvedAlerts?.length ?? 0;
  const activePositions = scannerState?.algoEngine?.activePositions || [];
  const cfg = foOverview?.config;
  const conn = foOverview?.angelConnectivityStatus;
  const isBrokerConnected =
    conn?.apiConnectionStatus === 'CONNECTED' || Boolean(foOverview?.apiHealth?.brokerConnected);
  const ipVerified = conn?.staticIpVerificationStatus === 'VERIFIED';
  const todayNetPnl = foOverview?.aggregate?.totalNetPnl ?? 0;

  // Daily Target Amount (₹) & Dynamic TSL Profit-Lock management state
  const activeGlobalProfitTarget = cfg?.dailyTargetAmount ?? cfg?.dailyProfitTargetInr ?? 5000;
  const activeGlobalTrailMode: 'STEP_TRAIL' | 'FIXED_BUFFER' =
    cfg?.profitTrailMode === 'FIXED_BUFFER' ? 'FIXED_BUFFER' : 'STEP_TRAIL';
  const activeGlobalAdminEnforced = Boolean(cfg?.adminTargetEnforced);
  const targetSubscribersList = useMemo(
    () => (foOverview?.subscribers || []).filter((s) => s.role !== 'ADMIN'),
    [foOverview?.subscribers]
  );
  const [targetScopeSubscriberId, setTargetScopeSubscriberId] = useState<string>('ALL');

  const selectedScopeCurrentTarget = useMemo(() => {
    if (targetScopeSubscriberId === 'ALL') return activeGlobalProfitTarget;
    const match = targetSubscribersList.find((s) => s.subscriberId === targetScopeSubscriberId);
    return match?.session?.dailyTargetAmount ?? match?.session?.dailyProfitTargetInr ?? activeGlobalProfitTarget;
  }, [targetScopeSubscriberId, targetSubscribersList, activeGlobalProfitTarget]);

  const [adminDailyTargetInput, setAdminDailyTargetInput] = useState<string>(() =>
    String(activeGlobalProfitTarget)
  );
  const [adminTrailModeInput, setAdminTrailModeInput] = useState<'STEP_TRAIL' | 'FIXED_BUFFER'>(
    activeGlobalTrailMode
  );
  const [adminEnforceOverrideInput, setAdminEnforceOverrideInput] = useState<boolean>(
    activeGlobalAdminEnforced
  );
  const [savingAdminDailyTarget, setSavingAdminDailyTarget] = useState<boolean>(false);
  const [adminTargetFeedback, setAdminTargetFeedback] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  useEffect(() => {
    setAdminDailyTargetInput(String(selectedScopeCurrentTarget));
  }, [selectedScopeCurrentTarget]);

  useEffect(() => {
    setAdminTrailModeInput(activeGlobalTrailMode);
    setAdminEnforceOverrideInput(activeGlobalAdminEnforced);
  }, [activeGlobalTrailMode, activeGlobalAdminEnforced]);

  const handleSaveAdminDailyTarget = async (e: React.FormEvent) => {
    e.preventDefault();
    const parsed = Number(adminDailyTargetInput);
    if (!Number.isFinite(parsed) || parsed < 100 || parsed > 10000000) {
      setAdminTargetFeedback({
        type: 'error',
        text: 'Daily Target Amount must be between ₹100 and ₹1,00,00,000.',
      });
      return;
    }
    setSavingAdminDailyTarget(true);
    setAdminTargetFeedback(null);
    try {
      const payload: Record<string, any> = {
        dailyTargetAmount: parsed,
        dailyProfitTargetInr: parsed,
        trailingMode: adminTrailModeInput,
        applyToAllSubscribers: targetScopeSubscriberId === 'ALL',
      };
      if (targetScopeSubscriberId === 'ALL') {
        payload.adminTargetEnforced = adminEnforceOverrideInput;
      } else {
        payload.subscriberId = targetScopeSubscriberId;
      }
      const res = await authFetch('/api/admin/fo/daily-profit-target', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const json = await safeJsonResponse(res);
      if (!res.ok || !json?.success) {
        throw new Error(json?.error || 'Failed to save Daily Target Amount.');
      }
      setAdminTargetFeedback({
        type: 'success',
        text: `Daily Target updated to ₹${Number(json.dailyProfitTargetInr).toLocaleString('en-IN')} (${adminTrailModeInput === 'FIXED_BUFFER' ? 'Fixed-Buffer' : 'Step-Trail'}${targetScopeSubscriberId === 'ALL' && adminEnforceOverrideInput ? ' · Enforced' : ''}).`,
      });
      onRefreshMarket(true);
    } catch (err: any) {
      setAdminTargetFeedback({
        type: 'error',
        text: err?.message || 'Failed to save Daily Target Amount.',
      });
    } finally {
      setSavingAdminDailyTarget(false);
    }
  };

  const selectedProtectionOverview = useMemo(() => {
    const allMonitorRows = foOverview?.subscribers || [];
    const adminFoSession = scannerState?.algoEngine?.foDashboard?.session;
    if (targetScopeSubscriberId !== 'ALL') {
      const subRow = targetSubscribersList.find((s) => s.subscriberId === targetScopeSubscriberId);
      const sess = subRow?.session;
      const target = sess?.dailyTargetAmount ?? sess?.dailyProfitTargetInr ?? activeGlobalProfitTarget;
      const liveNet = sess?.liveNetPnl ?? 0;
      const realizedNet = sess?.finalRealizedNetPnl ?? sess?.realizedNetPnl ?? 0;
      const openPos = subRow?.openPositionsCount ?? sess?.openPositionsCount ?? 0;
      const achieved = Boolean(
        sess?.isProfitLocked || sess?.profitTargetAchieved || (target > 0 && liveNet >= target)
      );
      const trailStatus =
        sess?.trailingSlStatus ?? (achieved ? (openPos > 0 ? 'ACTIVE' : 'COMPLETED') : 'STANDBY');
      const activeFloor = sess?.activeProfitFloorInr ?? sess?.protectedMinProfitInr ?? target;
      const peakMtm = sess?.peakMtmInr ?? sess?.trailingPeakNetPnl ?? Math.max(0, liveNet);
      return {
        dailyTarget: target,
        currentNetProfit: liveNet,
        peakMtm,
        targetAchieved: achieved,
        isExiting: Boolean(sess?.isExiting),
        trailingSlStatus: trailStatus,
        trailMode: sess?.profitTrailMode ?? activeGlobalTrailMode,
        maxTrailingPoints: sess?.maxTrailingSlPoints ?? 10,
        protectedMinProfit: activeFloor,
        openPositions: openPos,
        finalRealizedNetProfit: realizedNet,
      };
    }

    // Global/Admin view: prioritize Admin session if present, else aggregate across all monitored accounts
    const totalRealized = allMonitorRows.reduce(
      (sum, r) => sum + Number(r.session?.finalRealizedNetPnl ?? r.session?.realizedNetPnl ?? 0),
      0
    );
    const totalOpen = foOverview?.aggregate?.openPositionsTotal ?? activePositions.length;
    const anyActiveTrailing = allMonitorRows.some((r) => r.session?.trailingSlStatus === 'ACTIVE');
    const anyTriggeredTrailing = allMonitorRows.some((r) => r.session?.trailingSlStatus === 'TRIGGERED');
    const anyCompletedTrailing = allMonitorRows.some((r) => r.session?.trailingSlStatus === 'COMPLETED');
    const anyExiting = Boolean(
      adminFoSession?.isExiting || allMonitorRows.some((r) => r.session?.isExiting)
    );
    const targetAchieved = Boolean(
      adminFoSession?.isProfitLocked ||
        adminFoSession?.profitTargetAchieved ||
        allMonitorRows.some((r) => r.session?.isProfitLocked || r.session?.profitTargetAchieved) ||
        (activeGlobalProfitTarget > 0 && todayNetPnl >= activeGlobalProfitTarget)
    );
    const trailingSlStatus: 'STANDBY' | 'ACTIVE' | 'TRIGGERED' | 'COMPLETED' = anyActiveTrailing
      ? 'ACTIVE'
      : anyTriggeredTrailing
      ? 'TRIGGERED'
      : anyCompletedTrailing || (targetAchieved && totalOpen === 0)
      ? 'COMPLETED'
      : adminFoSession?.trailingSlStatus ?? 'STANDBY';
    const maxFloor = Math.max(
      activeGlobalProfitTarget,
      Number(adminFoSession?.activeProfitFloorInr ?? adminFoSession?.protectedMinProfitInr ?? 0),
      ...allMonitorRows.map((r) =>
        Number(r.session?.activeProfitFloorInr ?? r.session?.protectedMinProfitInr ?? 0)
      )
    );
    const peakMtm = Math.max(
      0,
      todayNetPnl,
      Number(adminFoSession?.peakMtmInr ?? adminFoSession?.trailingPeakNetPnl ?? 0),
      ...allMonitorRows.map((r) =>
        Number(r.session?.peakMtmInr ?? r.session?.trailingPeakNetPnl ?? 0)
      )
    );
    return {
      dailyTarget: activeGlobalProfitTarget,
      currentNetProfit: todayNetPnl,
      peakMtm,
      targetAchieved,
      isExiting: anyExiting,
      trailingSlStatus,
      trailMode: adminFoSession?.profitTrailMode ?? activeGlobalTrailMode,
      maxTrailingPoints: adminFoSession?.maxTrailingSlPoints ?? 10,
      protectedMinProfit: maxFloor,
      openPositions: totalOpen,
      finalRealizedNetProfit:
        allMonitorRows.length > 0 ? Number(totalRealized.toFixed(2)) : adminFoSession?.realizedNetPnl ?? 0,
    };
  }, [
    targetScopeSubscriberId,
    targetSubscribersList,
    activeGlobalProfitTarget,
    activeGlobalTrailMode,
    foOverview,
    scannerState?.algoEngine?.foDashboard?.session,
    activePositions.length,
    todayNetPnl,
  ]);

  const profitTargetHistory = foOverview?.dailyProfitTargetHistory || [];
  const unresolvedAlertsList = foOverview?.unresolvedAlerts || [];
  const recentAuditLogs = useMemo(
    () => (subData?.auditLogs || []).slice(0, 6),
    [subData?.auditLogs]
  );

  const activeSidebarItem =
    SIDEBAR_ITEMS.find((i) => i.key === activeSection) || SIDEBAR_ITEMS[0];
  const activeSectionTitle = activeSidebarItem.label;
  const ActiveSectionIcon = activeSidebarItem.icon;

  const isMarketLive = scannerState?.marketStatus === 'OPEN';

  const renderSidebarNav = () => (
    <div className="flex flex-col h-full bg-[#080E1C] border-r border-slate-800/90 text-slate-100 select-none">
      {/* Brand Header */}
      <div className="h-14 px-4 flex items-center justify-between border-b border-slate-800/90 shrink-0">
        <ProfitBullLogo variant="lockup" size="sm" subtitle="Admin Console" />
        <button
          type="button"
          onClick={() => setMobileMenuOpen(false)}
          className="lg:hidden p-1.5 text-slate-400 hover:text-white cursor-pointer pb-icon-press"
          aria-label="Close navigation"
        >
          <X size={18} strokeWidth={PB_ICON_STROKE} />
        </button>
      </div>

      {/* Main Navigation Items */}
      <nav className="flex-1 overflow-y-auto px-3 py-3 space-y-1">
        {SIDEBAR_ITEMS.map((item) => {
          const Icon = item.icon;
          const isActive = activeSection === item.key;
          const countBadge =
            item.key === 'approvals' && pendingApprovalCount > 0
              ? pendingApprovalCount
              : item.key === 'notifications' && unresolvedAlertCount > 0
              ? unresolvedAlertCount
              : null;

          return (
            <button
              key={item.key}
              type="button"
              onClick={() => handleNavigate(item.key)}
              className={`w-full min-h-[40px] px-2.5 py-1.5 rounded-xl text-xs font-medium flex items-center justify-between gap-2 transition-colors cursor-pointer whitespace-nowrap pb-icon-press ${
                isActive
                  ? 'bg-orange-500/12 text-orange-200 border border-orange-500/35 font-semibold'
                  : 'text-slate-300 border border-transparent hover:bg-slate-800/60 hover:text-white'
              }`}
            >
              <span className="flex items-center gap-2.5 truncate">
                <span
                  aria-hidden="true"
                  className={`w-7 h-7 rounded-lg border flex items-center justify-center shrink-0 transition-colors ${
                    isActive
                      ? 'bg-orange-500/18 border-orange-500/40 text-orange-400 pb-nav-pop'
                      : 'bg-[#0E172A] border-slate-800 text-slate-400'
                  }`}
                >
                  <Icon size={15} strokeWidth={PB_ICON_STROKE} />
                </span>
                <span className="truncate">{item.label}</span>
              </span>
              {countBadge !== null && (
                <span
                  className={`font-mono tabular-nums text-[11px] font-bold px-1.5 py-0.5 rounded-md ${
                    isActive
                      ? 'bg-orange-500/25 text-orange-200'
                      : 'bg-orange-500/15 text-orange-400'
                  }`}
                >
                  {countBadge}
                </span>
              )}
            </button>
          );
        })}
      </nav>

      {/* Admin Profile & Logout */}
      <div className="p-3 border-t border-slate-800/90 shrink-0 space-y-2">
        <div className="px-2.5 py-1.5 flex items-center gap-2 text-[11px] text-slate-400 truncate font-mono">
          <CircleUser size={15} strokeWidth={PB_ICON_STROKE} className="text-slate-400 shrink-0" />
          <span className="truncate">{authSession.email}</span>
        </div>
        <button
          type="button"
          onClick={handleConfirmLogout}
          className="w-full min-h-[38px] px-3 py-2 rounded-xl text-xs font-medium text-rose-300 hover:bg-rose-500/15 hover:text-rose-200 flex items-center gap-2.5 cursor-pointer transition-colors pb-icon-press"
        >
          <LogOut size={15} strokeWidth={PB_ICON_STROKE} className="shrink-0" />
          <span>Logout</span>
        </button>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen bg-[#050914] text-slate-100 flex">
      <OfflineIndicator />

      {/* Desktop Fixed Sidebar */}
      <aside className="hidden lg:block w-[252px] shrink-0 sticky top-0 h-screen">
        {renderSidebarNav()}
      </aside>

      {/* Mobile Slide-Over Sidebar */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-40 lg:hidden flex">
          <div className="w-[264px] max-w-[82vw] h-full shadow-2xl shadow-black/70">
            {renderSidebarNav()}
          </div>
          <button
            type="button"
            aria-label="Close menu backdrop"
            onClick={() => setMobileMenuOpen(false)}
            className="flex-1 bg-black/65 backdrop-blur-xs"
          />
        </div>
      )}

      {/* Main Content Shell */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Clean 1-Row Top Bar with Live Market & API Telemetry */}
        <header className="sticky top-0 z-20 h-14 bg-[#080E1C]/95 backdrop-blur-md border-b border-slate-800/90 px-4 sm:px-6 flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Open menu"
              className="lg:hidden p-2 -ml-2 rounded-lg text-slate-300 hover:bg-slate-800 hover:text-white cursor-pointer transition-colors pb-icon-press"
            >
              <Menu size={20} strokeWidth={PB_ICON_STROKE} />
            </button>
            <IconBadge icon={ActiveSectionIcon} tone="orange" size="sm" className="hidden sm:inline-flex" />
            <h1 className="font-display text-sm sm:text-base font-bold text-white tracking-tight truncate">
              {activeSectionTitle}
            </h1>
            {activeSection === 'dashboard' && (
              <TradingModeBadge
                mode={scannerState?.globalTradingMode || cfg?.executionMode}
                compact
              />
            )}
          </div>

          <div className="flex items-center gap-2.5 sm:gap-3.5 shrink-0">
            {/* Live NSE Market Status */}
            <div className="hidden md:flex items-center gap-2 text-xs font-mono tabular-nums text-slate-300 whitespace-nowrap">
              <Activity
                size={14}
                strokeWidth={PB_ICON_STROKE}
                className={isMarketLive ? 'text-emerald-400' : 'text-slate-500'}
              />
              <span className={isMarketLive ? 'text-emerald-400 font-semibold' : 'text-slate-400'}>
                {isMarketLive
                  ? 'NSE LIVE'
                  : (scannerState?.marketStatus || 'NSE').replace('_', ' ')}
              </span>
              <span className="text-slate-600">·</span>
              <span className="text-slate-400">
                IST {scannerState?.istTime || foOverview?.istTime || '—'}
              </span>
              <span className="text-slate-600">·</span>
              <span
                className="text-slate-400"
                title="Active background auto-refresh interval (configurable in Settings)"
              >
                Auto {effectiveRefreshSec}s
              </span>
            </div>

            {/* Live Angel One API Status */}
            <button
              type="button"
              onClick={() => handleNavigate('api-status')}
              title="Inspect Angel One SmartAPI connectivity and static IP verification"
              aria-label="Angel One API connection status"
              className="hidden sm:inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-[#0F182B] border border-slate-800 hover:border-slate-700 text-[11px] font-mono cursor-pointer transition-colors pb-icon-press"
            >
              <Link2
                size={13}
                strokeWidth={PB_ICON_STROKE}
                className={
                  isBrokerConnected && ipVerified
                    ? 'text-emerald-400'
                    : isBrokerConnected
                    ? 'text-amber-400'
                    : 'text-rose-400'
                }
              />
              <span
                className={
                  isBrokerConnected && ipVerified
                    ? 'text-emerald-400'
                    : isBrokerConnected
                    ? 'text-amber-300'
                    : 'text-rose-400'
                }
              >
                {isBrokerConnected ? 'API Live' : 'API Off'}
              </span>
            </button>

            <button
              type="button"
              onClick={() => setMasterControlOpen(true)}
              title="Open centralized Settings Console modal (Single Source of Truth)"
              aria-label="Open Settings Console"
              className="min-h-[36px] px-3 py-1.5 rounded-lg bg-orange-500/15 hover:bg-orange-500/25 border border-orange-500/40 text-orange-300 text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer transition-colors pb-icon-press"
            >
              <SlidersHorizontal size={13} strokeWidth={PB_ICON_STROKE} />
              <span className="hidden sm:inline">Settings Console</span>
            </button>

            <button
              type="button"
              onClick={() => refreshAll(true)}
              disabled={isRefreshing}
              title="Refresh market data, broker feeds, and admin telemetry"
              aria-label="Refresh workspace telemetry"
              className="min-h-[36px] px-3 py-1.5 rounded-lg bg-[#0F182B] hover:bg-slate-800 border border-slate-700 text-slate-100 text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer disabled:opacity-60 transition-colors pb-icon-press"
            >
              <RefreshCw
                size={13}
                strokeWidth={PB_ICON_STROKE}
                className={isRefreshing ? 'animate-spin text-orange-400' : 'text-slate-300'}
              />
              <span className="hidden md:inline">Refresh</span>
            </button>
          </div>
        </header>

        {/* Main Viewport */}
        <main className="flex-1 w-full max-w-[1320px] mx-auto px-4 sm:px-6 pt-5 pb-24 lg:pb-6 space-y-5">
          {syncWarning && (
            <div className="rounded-xl px-3.5 py-2.5 bg-amber-500/10 border border-amber-500/30 text-amber-200 flex flex-wrap items-center justify-between gap-2 text-xs pb-fade-in">
              <div className="flex items-center gap-2">
                <WifiOff size={14} className="text-amber-400 shrink-0" />
                <span>{syncWarning}</span>
              </div>
              <button
                type="button"
                onClick={() => refreshAll(true)}
                className="px-2.5 py-1 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 text-amber-100 font-semibold text-[11px] cursor-pointer transition-colors"
              >
                Retry Sync
              </button>
            </div>
          )}
          <InlineBanner banner={banner} onDismiss={() => setBanner(null)} />

          {/* Emergency Stop Active Banner */}
          {cfg?.emergencyStopActive && (
            <div className="rounded-xl px-4 py-3 bg-rose-500/10 border border-rose-500/35 text-rose-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs pb-fade-in">
              <div className="flex items-center gap-2.5">
                <IconBadge icon={ShieldAlert} tone="red" size="sm" />
                <span>
                  <strong className="font-semibold text-white">Emergency Stop Active:</strong> All
                  new orders and auto trading are halted.
                </span>
              </div>
              <button
                type="button"
                disabled={controlBusy === 'resume-stop'}
                onClick={handleResumeAfterEmergencyStop}
                className="min-h-[34px] px-3.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold whitespace-nowrap cursor-pointer transition-colors pb-icon-press"
              >
                Clear Emergency Stop
              </button>
            </div>
          )}

          {/* ===============================================================
              1. MODERN DASHBOARD OVERVIEW (Combined P/L + 4 Collapsible Cards)
          =============================================================== */}
          {activeSection === 'dashboard' && (
            <div className="space-y-5 pb-fade-in">
              {/* Prominent Combined Engine P/L Aggregation Card across ALL 7 Engines */}
              <ErrorBoundary compact sectionTitle="Combined Engine P/L">
                <CombinedEnginePnlCard
                  scope="ADMIN_ALL"
                  onOpenSettingsConsole={() => handleNavigate('settings')}
                />
              </ErrorBoundary>

              {/* ===========================================================
                  CARD 1: ENGINE STATUS (Controls, Open Positions & Scanners)
              =========================================================== */}
              <section className="bg-[#0B1221] border border-slate-800/90 rounded-xl overflow-hidden">
                <div className="px-5 py-4 bg-[#0F182B]/70 border-b border-slate-800/90 flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-3 min-w-0">
                    <IconBadge
                      icon={Bot}
                      tone={cfg?.isAutoEnabled && !cfg?.emergencyStopActive ? 'green' : 'navy'}
                      size="md"
                    />
                    <div className="min-w-0">
                      <h2 className="font-display text-sm sm:text-base font-bold text-white flex items-center gap-2">
                        <span>Engine Status</span>
                        <span className="font-mono tabular-nums text-[11px] font-semibold text-slate-400">
                          · {activePositions.length} Open · {isBrokerConnected ? (ipVerified ? 'API & IP OK' : 'API IP Alert') : 'API Off'}
                        </span>
                      </h2>
                      <p className="text-xs text-slate-400 mt-0.5 truncate">
                        Master automation switches, Angel One broker health, active positions, and live scanners.
                      </p>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={Boolean(controlBusy) || Boolean(cfg?.isAutoEnabled) || Boolean(cfg?.emergencyStopActive)}
                      onClick={handleStartAutoTrading}
                      title="Start automated trading across all enabled engines"
                      aria-label="Start Auto Trading"
                      className="min-h-[36px] px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer transition-colors pb-icon-press"
                    >
                      <Play size={13} strokeWidth={PB_ICON_STROKE} />
                      <span>Start</span>
                    </button>
                    <button
                      type="button"
                      disabled={Boolean(controlBusy) || !cfg?.isAutoEnabled}
                      onClick={handleStopAutoTrading}
                      title="Pause automated trading without closing open positions"
                      aria-label="Stop Auto Trading"
                      className="min-h-[36px] px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 disabled:opacity-40 text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer transition-colors pb-icon-press"
                    >
                      <Square size={12} strokeWidth={PB_ICON_STROKE} />
                      <span>Pause</span>
                    </button>
                    <button
                      type="button"
                      disabled={Boolean(controlBusy)}
                      onClick={handleEmergencyStopAll}
                      title="Emergency Stop: Halt all engines immediately and square off open positions"
                      aria-label="Emergency Stop All Trading"
                      className="min-h-[36px] px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 disabled:opacity-40 text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer transition-colors pb-icon-press"
                    >
                      <OctagonX size={14} strokeWidth={PB_ICON_STROKE} />
                      <span>Emergency Stop</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => toggleDashboardCard('engineStatus')}
                      title={collapsedCards.engineStatus ? 'Expand Engine Status' : 'Collapse Engine Status'}
                      aria-label={collapsedCards.engineStatus ? 'Expand Engine Status' : 'Collapse Engine Status'}
                      aria-expanded={!collapsedCards.engineStatus}
                      className="min-h-[36px] w-9 rounded-lg bg-[#080E1B] hover:bg-slate-800 border border-slate-800 text-slate-300 inline-flex items-center justify-center cursor-pointer transition-colors"
                    >
                      {collapsedCards.engineStatus ? (
                        <ChevronDown size={16} strokeWidth={PB_ICON_STROKE} />
                      ) : (
                        <ChevronUp size={16} strokeWidth={PB_ICON_STROKE} />
                      )}
                    </button>
                  </div>
                </div>

                {!collapsedCards.engineStatus && (
                  <div className="divide-y divide-slate-800/90">
                    {/* Master ON/OFF Controls Strip */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-slate-800/90">
                      <div className="p-4 flex items-center justify-between gap-3">
                        <div className="flex items-center gap-2.5">
                          <IconBadge
                            icon={Bot}
                            tone={cfg?.isAutoEnabled && !cfg?.emergencyStopActive ? 'green' : 'navy'}
                            size="sm"
                          />
                          <div>
                            <div className="text-xs font-semibold text-slate-100">Auto Trading</div>
                            <div className="text-[11px] text-slate-400">Master automation</div>
                          </div>
                        </div>
                        <ToggleSwitch
                          checked={Boolean(cfg?.isAutoEnabled && !cfg?.emergencyStopActive)}
                          disabled={Boolean(controlBusy) || Boolean(cfg?.emergencyStopActive)}
                          onChange={(next) => (next ? handleStartAutoTrading() : handleStopAutoTrading())}
                          label="Toggle Auto Trading"
                        />
                      </div>

                      <div className="p-4 flex items-center justify-between gap-3">
                        <div className="flex items-center gap-2.5">
                          <IconBadge
                            icon={ScanSearch}
                            tone={cfg?.scannerEnabled !== false && !cfg?.emergencyStopActive ? 'blue' : 'navy'}
                            size="sm"
                          />
                          <div>
                            <div className="text-xs font-semibold text-slate-100">Live Scanner</div>
                            <div className="text-[11px] text-slate-400">NSE F&amp;O feed</div>
                          </div>
                        </div>
                        <ToggleSwitch
                          checked={Boolean(cfg?.scannerEnabled !== false && !cfg?.emergencyStopActive)}
                          disabled={Boolean(controlBusy) || Boolean(cfg?.emergencyStopActive)}
                          onChange={handleToggleScanner}
                          label="Toggle Scanner"
                        />
                      </div>

                      <div className="p-4 flex items-center justify-between gap-3">
                        <div className="flex items-center gap-2.5">
                          <IconBadge
                            icon={Link2}
                            tone={
                              isBrokerConnected && ipVerified
                                ? 'green'
                                : isBrokerConnected
                                ? 'orange'
                                : 'red'
                            }
                            size="sm"
                          />
                          <div className="min-w-0">
                            <div className="text-xs font-semibold text-slate-100">Broker &amp; Mode</div>
                            <div className="text-[11px] font-mono text-slate-400 truncate">
                              {conn?.actualOutgoingIp || 'IP Checking...'}
                            </div>
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => handleNavigate('settings')}
                          title="Manage trading mode and broker parameters in Settings Console"
                          className="cursor-pointer"
                        >
                          <TradingModeBadge
                            mode={scannerState?.globalTradingMode || cfg?.executionMode}
                            compact
                          />
                        </button>
                      </div>

                      <div className="p-4 flex items-center justify-between gap-3">
                        <div className="flex items-center gap-2.5">
                          <IconBadge
                            icon={ShieldAlert}
                            tone={autoSquareOffEnabled ? 'orange' : 'navy'}
                            size="sm"
                          />
                          <div>
                            <div className="text-xs font-semibold text-slate-100">Auto Square-Off</div>
                            <div className="text-[11px] font-mono text-slate-400">
                              {cfg?.squareOffTime || '15:15'} IST
                            </div>
                          </div>
                        </div>
                        <ToggleSwitch
                          checked={autoSquareOffEnabled}
                          disabled={Boolean(controlBusy)}
                          onChange={handleToggleAutoSquareOff}
                          label="Toggle Auto Square-Off"
                        />
                      </div>
                    </div>

                    {/* Active Open Positions Table */}
                    <div>
                      <div className="px-5 py-3 bg-[#080E1B] flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 text-xs font-semibold text-slate-200">
                          <BriefcaseBusiness size={14} strokeWidth={PB_ICON_STROKE} className="text-emerald-400" />
                          <span>Open Positions ({activePositions.length})</span>
                          <span className="font-mono text-[11px] text-slate-500">
                            · {foOverview?.aggregate?.totalTradesToday ?? 0} executed today
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => handleNavigate('live-trading')}
                          title="Open full Live Trading Monitor"
                          className="text-xs font-semibold text-orange-400 hover:text-orange-300 inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
                        >
                          <span>Monitor</span>
                          <ArrowRight size={13} strokeWidth={PB_ICON_STROKE} />
                        </button>
                      </div>
                      <div className="overflow-x-auto">
                        <table className="w-full text-left border-collapse text-xs">
                          <thead>
                            <tr className="bg-[#0F182B]/40 border-y border-slate-800/80 text-slate-400 font-semibold">
                              <th className="py-2 px-4">Contract</th>
                              <th className="py-2 px-4">Side</th>
                              <th className="py-2 px-4 text-right">Entry</th>
                              <th className="py-2 px-4 text-right">Current</th>
                              <th className="py-2 px-4 text-right">Target / SL</th>
                              <th className="py-2 px-4 text-right">P&amp;L</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-800/70">
                            {activePositions.length === 0 ? (
                              <tr>
                                <td colSpan={6} className="py-6 text-center text-slate-400">
                                  No open positions right now.
                                </td>
                              </tr>
                            ) : (
                              activePositions.slice(0, 5).map((pos) => {
                                const pnl = Number(pos.netPnl ?? pos.pnl ?? 0);
                                const curr = Number(
                                  pos.currentOptionPremium ?? pos.currentPrice ?? pos.entryPrice
                                );
                                return (
                                  <tr key={pos.id} className="hover:bg-[#0F182B]/70 transition-colors">
                                    <td className="py-2.5 px-4 font-semibold text-white whitespace-nowrap">
                                      {pos.optionSymbol || pos.symbol}
                                    </td>
                                    <td className="py-2.5 px-4">
                                      <span
                                        className={`font-semibold ${
                                          pos.side === 'BUY' ? 'text-emerald-400' : 'text-rose-400'
                                        }`}
                                      >
                                        {pos.side}
                                      </span>
                                    </td>
                                    <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-300">
                                      ₹{Number(pos.entryPrice).toFixed(2)}
                                    </td>
                                    <td className="py-2.5 px-4 text-right font-mono tabular-nums font-medium text-white">
                                      ₹{curr.toFixed(2)}
                                    </td>
                                    <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-400 whitespace-nowrap">
                                      <span className="text-emerald-400">₹{Number(pos.targetPrice).toFixed(1)}</span>
                                      {' / '}
                                      <span className="text-rose-400">₹{Number(pos.stopLossPrice).toFixed(1)}</span>
                                    </td>
                                    <td
                                      className={`py-2.5 px-4 text-right font-mono tabular-nums font-semibold whitespace-nowrap ${
                                        pnl >= 0 ? 'text-emerald-400' : 'text-rose-400'
                                      }`}
                                    >
                                      {formatInr(pnl, true)}
                                    </td>
                                  </tr>
                                );
                              })
                            )}
                          </tbody>
                        </table>
                      </div>
                    </div>

                    {/* Integrated Top Opportunities & Fast-Moving ATM Scanner */}
                    <div className="p-4 space-y-4 bg-[#080E1B]/50">
                      <IntegratedTopOpportunitiesCard
                        compact
                        onViewAll={() => handleNavigate('qualified')}
                        onRefreshMarket={() => onRefreshMarket(true)}
                      />

                      {(() => {
                        const adminQualifiedAtm = (
                          foOverview?.signals?.length
                            ? foOverview.signals
                            : foOverview?.top2HighVolumeSignals || []
                        ).filter((s) => s.isValidSignal === true);
                        return (
                          <div className="bg-[#0B1221] border border-slate-800/90 rounded-xl overflow-hidden">
                            <div className="px-4 py-3 bg-[#0F182B]/70 border-b border-slate-800/90 flex items-center justify-between gap-2">
                              <div className="flex items-center gap-2.5">
                                <IconBadge icon={ChartCandlestick} tone="blue" size="sm" />
                                <div>
                                  <h3 className="font-display text-xs sm:text-sm font-bold text-white">
                                    Fast-Moving ATM Options Momentum ({adminQualifiedAtm.length} Qualified)
                                  </h3>
                                </div>
                              </div>
                              <button
                                type="button"
                                onClick={() => handleNavigate('qualified')}
                                title="Open full Qualified Options Scanner"
                                className="text-xs font-semibold text-orange-400 hover:text-orange-300 inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
                              >
                                <span>Scanner</span>
                                <ArrowRight size={13} strokeWidth={PB_ICON_STROKE} />
                              </button>
                            </div>
                            <div className="overflow-x-auto">
                              <table className="w-full text-left border-collapse text-xs">
                                <thead>
                                  <tr className="bg-[#0F182B]/40 border-b border-slate-800/90 text-slate-400 font-semibold">
                                    <th className="py-2 px-4">Option &amp; Strike</th>
                                    <th className="py-2 px-3">Type</th>
                                    <th className="py-2 px-3 text-right">Premium</th>
                                    <th className="py-2 px-3 text-right">1m Move</th>
                                    <th className="py-2 px-3 text-right">OI Chg</th>
                                    <th className="py-2 px-3 text-right">Entry / SL / Target</th>
                                    <th className="py-2 px-4 text-right">Status</th>
                                  </tr>
                                </thead>
                                <tbody className="divide-y divide-slate-800/70">
                                  {adminQualifiedAtm.length === 0 ? (
                                    <tr>
                                      <td colSpan={7} className="py-6 px-4 text-center text-slate-400">
                                        NO HIGH-MOMENTUM ATM TRADE AVAILABLE
                                      </td>
                                    </tr>
                                  ) : (
                                    adminQualifiedAtm.slice(0, 5).map((sig) => {
                                      const premMove = Number(sig.premiumMove1mPct ?? 0);
                                      const oiChg = sig.oiChangePercent;
                                      return (
                                        <tr key={sig.signalId} className="hover:bg-[#0F182B]/70 transition-colors">
                                          <td className="py-2 px-4 font-semibold text-white whitespace-nowrap">
                                            {sig.optionSymbol}
                                          </td>
                                          <td className="py-2 px-3 whitespace-nowrap">
                                            <span
                                              className={`inline-flex items-center gap-1 font-semibold ${
                                                sig.optionType === 'CE' ? 'text-emerald-400' : 'text-rose-400'
                                              }`}
                                            >
                                              {sig.optionType === 'CE' ? (
                                                <TrendingUp size={13} strokeWidth={PB_ICON_STROKE} />
                                              ) : (
                                                <TrendingDown size={13} strokeWidth={PB_ICON_STROKE} />
                                              )}
                                              <span>{sig.moneyness || 'ATM'} {sig.optionType}</span>
                                            </span>
                                          </td>
                                          <td className="py-2 px-3 text-right font-mono font-semibold tabular-nums text-white">
                                            ₹{sig.entryPrice.toFixed(2)}
                                          </td>
                                          <td className="py-2 px-3 text-right font-mono font-bold tabular-nums text-emerald-400">
                                            +{premMove.toFixed(2)}%
                                          </td>
                                          <td className="py-2 px-3 text-right font-mono tabular-nums text-emerald-400">
                                            {oiChg !== null && oiChg !== undefined
                                              ? `+${oiChg.toFixed(1)}%`
                                              : 'N/A'}
                                          </td>
                                          <td className="py-2 px-3 text-right font-mono tabular-nums text-slate-300 whitespace-nowrap">
                                            ₹{sig.entryPrice.toFixed(1)} ·{' '}
                                            <span className="text-rose-400">₹{sig.stopLossPrice.toFixed(1)}</span> /{' '}
                                            <span className="text-emerald-400">₹{sig.targetPrice.toFixed(1)}</span>
                                          </td>
                                          <td className="py-2 px-4 text-right font-semibold text-slate-200 whitespace-nowrap">
                                            {sig.orderExecutionStatus === 'OPEN'
                                              ? 'Open'
                                              : sig.orderExecutionStatus === 'EXECUTED'
                                              ? 'Executed'
                                              : sig.orderExecutionStatus === 'API_DISCONNECTED'
                                              ? 'API Off'
                                              : 'Ready'}
                                          </td>
                                        </tr>
                                      );
                                    })
                                  )}
                                </tbody>
                              </table>
                            </div>
                          </div>
                        );
                      })()}

                      <ErrorBoundary compact sectionTitle="Precision Engine Summary">
                        <Suspense fallback={<AdminSectionFallback />}>
                          <PrecisionTradingPanel
                            isAdmin
                            compact
                            onNotify={notify}
                            onOpenFullSection={() => handleNavigate('precision-engine')}
                            onOpenMasterControl={() => handleNavigate('settings')}
                          />
                        </Suspense>
                      </ErrorBoundary>
                    </div>
                  </div>
                )}
              </section>

              {/* ===========================================================
                  CARD 2: RISK & TARGET CONTROLS (Profit-Protection TSL)
              =========================================================== */}
              <section className="bg-[#0B1221] border border-slate-800/90 rounded-xl overflow-hidden">
                <div className="px-5 py-4 bg-[#0F182B]/70 border-b border-slate-800/90 flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-3 min-w-0">
                    <IconBadge
                      icon={Target}
                      tone={selectedProtectionOverview.targetAchieved ? 'green' : 'orange'}
                      size="md"
                    />
                    <div className="min-w-0">
                      <h2 className="font-display text-sm sm:text-base font-bold text-white flex items-center gap-2">
                        <span>Risk &amp; Target Controls</span>
                        <span className="font-mono tabular-nums text-xs font-bold text-orange-400">
                          · Floor ₹{selectedScopeCurrentTarget.toLocaleString('en-IN')}
                        </span>
                      </h2>
                      <p className="text-xs text-slate-400 mt-0.5">
                        Profit-Protection Trailing Mode locks Set Target Limit as a mandatory minimum floor instead of auto-exiting.
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => handleNavigate('settings')}
                      title="Edit Daily Target Limit, Stop-Loss, R:R, and Lot Sizing in Settings Console"
                      className="min-h-[36px] px-3 py-1.5 rounded-lg bg-orange-500/15 hover:bg-orange-500/25 border border-orange-500/40 text-orange-300 text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer transition-colors pb-icon-press"
                    >
                      <SlidersHorizontal size={13} strokeWidth={PB_ICON_STROKE} />
                      <span>Settings Console</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => toggleDashboardCard('riskTarget')}
                      title={collapsedCards.riskTarget ? 'Expand Risk & Target Controls' : 'Collapse Risk & Target Controls'}
                      aria-label={collapsedCards.riskTarget ? 'Expand Risk & Target Controls' : 'Collapse Risk & Target Controls'}
                      aria-expanded={!collapsedCards.riskTarget}
                      className="min-h-[36px] w-9 rounded-lg bg-[#080E1B] hover:bg-slate-800 border border-slate-800 text-slate-300 inline-flex items-center justify-center cursor-pointer transition-colors"
                    >
                      {collapsedCards.riskTarget ? (
                        <ChevronDown size={16} strokeWidth={PB_ICON_STROKE} />
                      ) : (
                        <ChevronUp size={16} strokeWidth={PB_ICON_STROKE} />
                      )}
                    </button>
                  </div>
                </div>

                {!collapsedCards.riskTarget && (
                  <div className="divide-y divide-slate-800/90">
                    {/* Account Scope Selector + Inline Daily Target Amount (₹) & TSL Control */}
                    <div className="px-5 py-3 bg-[#080E1B] space-y-2.5">
                      <form
                        onSubmit={handleSaveAdminDailyTarget}
                        className="flex flex-wrap items-center justify-between gap-3"
                      >
                        <div className="flex flex-wrap items-center gap-2.5">
                          <label
                            htmlFor="admin-profit-target-scope"
                            className="text-xs font-semibold text-slate-300 whitespace-nowrap"
                          >
                            Account Scope:
                          </label>
                          <select
                            id="admin-profit-target-scope"
                            value={targetScopeSubscriberId}
                            onChange={(e) => setTargetScopeSubscriberId(e.target.value)}
                            className="min-h-[36px] px-3 rounded-lg border border-slate-700 bg-[#0B1221] text-xs text-slate-100 focus:outline-none focus:border-orange-500"
                          >
                            <option value="ALL">
                              All Accounts (Global · ₹{activeGlobalProfitTarget.toLocaleString('en-IN')})
                            </option>
                            {targetSubscribersList.map((sub) => (
                              <option key={sub.subscriberId} value={sub.subscriberId}>
                                {sub.subscriberName}
                                {sub.mobileNumber ? ` (${sub.mobileNumber})` : ''} · ₹
                                {(sub.session?.dailyProfitTargetInr ?? activeGlobalProfitTarget).toLocaleString('en-IN')}
                              </option>
                            ))}
                          </select>
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                          <label
                            htmlFor="admin-daily-target-amount"
                            className="text-xs font-medium text-slate-400 whitespace-nowrap"
                          >
                            Daily Target Amount (₹):
                          </label>
                          <div className="w-32 flex items-center rounded-lg border border-slate-700 bg-[#0B1221] focus-within:border-orange-500 overflow-hidden">
                            <span className="px-2 text-xs font-semibold text-slate-400">₹</span>
                            <input
                              id="admin-daily-target-amount"
                              type="number"
                              min={100}
                              max={10000000}
                              step={100}
                              value={adminDailyTargetInput}
                              onChange={(e) => setAdminDailyTargetInput(e.target.value)}
                              className="w-full h-9 pr-2 text-xs font-mono font-semibold text-white tabular-nums bg-transparent focus:outline-none"
                              required
                            />
                          </div>
                          <select
                            value={adminTrailModeInput}
                            onChange={(e) =>
                              setAdminTrailModeInput(
                                e.target.value === 'FIXED_BUFFER' ? 'FIXED_BUFFER' : 'STEP_TRAIL'
                              )
                            }
                            aria-label="Trailing Profit Mode"
                            className="h-9 px-2.5 rounded-lg border border-slate-700 bg-[#0B1221] text-xs text-slate-200 focus:outline-none focus:border-orange-500"
                          >
                            <option value="STEP_TRAIL">Step-Trail (+₹500 / ₹1k)</option>
                            <option value="FIXED_BUFFER">Fixed-Buffer (₹500)</option>
                          </select>
                          {targetScopeSubscriberId === 'ALL' && (
                            <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-300 cursor-pointer select-none px-1">
                              <input
                                type="checkbox"
                                checked={adminEnforceOverrideInput}
                                onChange={(e) => setAdminEnforceOverrideInput(e.target.checked)}
                                className="rounded border-slate-600 accent-orange-500"
                              />
                              <span>Enforce Override</span>
                            </label>
                          )}
                          <button
                            type="submit"
                            disabled={savingAdminDailyTarget}
                            className="h-9 px-3.5 rounded-lg bg-orange-500 hover:bg-orange-400 text-slate-950 text-xs font-bold cursor-pointer disabled:opacity-50"
                          >
                            {savingAdminDailyTarget ? 'Saving...' : 'Save Target'}
                          </button>
                        </div>
                      </form>
                      {adminTargetFeedback && (
                        <div
                          className={`text-[11px] font-medium ${
                            adminTargetFeedback.type === 'success'
                              ? 'text-emerald-400'
                              : 'text-rose-400'
                          }`}
                        >
                          {adminTargetFeedback.text}
                        </div>
                      )}
                    </div>

                    {/* Live Daily Profit-Lock & Dynamic TSL Telemetry Grid (8 Core Metrics) */}
                    <div className="px-5 py-4 grid grid-cols-2 sm:grid-cols-4 gap-x-5 gap-y-4 text-xs">
                      <div>
                        <div className="text-[11px] text-slate-500">Daily Target Amount (₹)</div>
                        <div className="font-mono font-bold text-white tabular-nums mt-0.5">
                          ₹{selectedProtectionOverview.dailyTarget.toLocaleString('en-IN')}
                        </div>
                      </div>
                      <div>
                        <div className="text-[11px] text-slate-500">Current Net MTM</div>
                        <div
                          className={`font-mono font-bold tabular-nums mt-0.5 ${
                            selectedProtectionOverview.currentNetProfit >= 0
                              ? 'text-emerald-400'
                              : 'text-rose-400'
                          }`}
                        >
                          {formatInr(selectedProtectionOverview.currentNetProfit, true)}
                        </div>
                      </div>
                      <div>
                        <div className="text-[11px] text-slate-500">Peak MTM</div>
                        <div
                          className={`font-mono font-bold tabular-nums mt-0.5 ${
                            selectedProtectionOverview.peakMtm > 0
                              ? 'text-emerald-400'
                              : 'text-slate-200'
                          }`}
                        >
                          {formatInr(selectedProtectionOverview.peakMtm, true)}
                        </div>
                      </div>
                      <div>
                        <div className="text-[11px] text-slate-500">Profit Lock Status</div>
                        <div
                          className={`font-semibold mt-0.5 inline-flex items-center gap-1 ${
                            selectedProtectionOverview.isExiting ||
                            selectedProtectionOverview.trailingSlStatus === 'TRIGGERED'
                              ? 'text-amber-400'
                              : selectedProtectionOverview.targetAchieved
                              ? 'text-emerald-400'
                              : 'text-slate-300'
                          }`}
                        >
                          {selectedProtectionOverview.targetAchieved && (
                            <CheckCircle2 size={13} strokeWidth={PB_ICON_STROKE} />
                          )}
                          <span>
                            {selectedProtectionOverview.isExiting
                              ? 'Exiting (Square-Off)'
                              : selectedProtectionOverview.trailingSlStatus === 'ACTIVE'
                              ? selectedProtectionOverview.protectedMinProfit >
                                selectedProtectionOverview.dailyTarget
                                ? 'Locked · Trailing Up'
                                : 'Profit Locked'
                              : selectedProtectionOverview.trailingSlStatus === 'TRIGGERED'
                              ? 'Floor Hit · Exiting'
                              : selectedProtectionOverview.trailingSlStatus === 'COMPLETED'
                              ? 'Locked & Closed'
                              : 'Standby'}
                          </span>
                        </div>
                      </div>
                      <div>
                        <div className="text-[11px] text-slate-500">Active Profit Floor (₹)</div>
                        <div className="font-mono font-semibold text-emerald-400 tabular-nums mt-0.5">
                          ₹{selectedProtectionOverview.protectedMinProfit.toLocaleString('en-IN')}
                        </div>
                      </div>
                      <div>
                        <div className="text-[11px] text-slate-500">Trailing Mode</div>
                        <div className="font-semibold text-white mt-0.5">
                          {selectedProtectionOverview.trailMode === 'FIXED_BUFFER'
                            ? 'Fixed-Buffer'
                            : 'Step-Trail'}
                        </div>
                      </div>
                      <div>
                        <div className="text-[11px] text-slate-500">Monitored Open Positions</div>
                        <div className="font-mono font-semibold text-white tabular-nums mt-0.5">
                          {selectedProtectionOverview.openPositions}
                        </div>
                      </div>
                      <div>
                        <div className="text-[11px] text-slate-500">Realized Net Profit</div>
                        <div
                          className={`font-mono font-semibold tabular-nums mt-0.5 ${
                            selectedProtectionOverview.finalRealizedNetProfit >= 0
                              ? 'text-emerald-400'
                              : 'text-rose-400'
                          }`}
                        >
                          {formatInr(selectedProtectionOverview.finalRealizedNetProfit, true)}
                        </div>
                      </div>
                    </div>
                  </div>
                )}
              </section>

              {/* ===========================================================
                  CARD 3: SUBSCRIBER MANAGEMENT
              =========================================================== */}
              <section className="bg-[#0B1221] border border-slate-800/90 rounded-xl overflow-hidden">
                <div className="px-5 py-4 bg-[#0F182B]/70 border-b border-slate-800/90 flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-3 min-w-0">
                    <IconBadge
                      icon={Users}
                      tone={pendingApprovalCount > 0 ? 'orange' : 'blue'}
                      size="md"
                    />
                    <div className="min-w-0">
                      <h2 className="font-display text-sm sm:text-base font-bold text-white flex items-center gap-2">
                        <span>Subscriber Management</span>
                        <span className="font-mono tabular-nums text-[11px] font-semibold text-slate-400">
                          · {subData?.summary.activeSubscriptionsCount ?? 0} Active · {pendingApprovalCount} Pending
                        </span>
                      </h2>
                      <p className="text-xs text-slate-400 mt-0.5">
                        Firestore-persisted subscriber access, active sessions, and pending approval queue.
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => handleNavigate('subscribers')}
                      title="Open full Subscriber Management directory"
                      className="min-h-[36px] px-3 py-1.5 rounded-lg bg-[#080E1B] hover:bg-slate-800 border border-slate-700 text-slate-200 text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer transition-colors"
                    >
                      <Users size={13} strokeWidth={PB_ICON_STROKE} />
                      <span>Directory</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleNavigate('approvals')}
                      title="Review pending subscription requests"
                      className="min-h-[36px] px-3 py-1.5 rounded-lg bg-orange-500/15 hover:bg-orange-500/25 border border-orange-500/40 text-orange-300 text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer transition-colors"
                    >
                      <UserCheck size={13} strokeWidth={PB_ICON_STROKE} />
                      <span>Approvals ({pendingApprovalCount})</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => toggleDashboardCard('subscribers')}
                      title={collapsedCards.subscribers ? 'Expand Subscriber Management' : 'Collapse Subscriber Management'}
                      aria-label={collapsedCards.subscribers ? 'Expand Subscriber Management' : 'Collapse Subscriber Management'}
                      aria-expanded={!collapsedCards.subscribers}
                      className="min-h-[36px] w-9 rounded-lg bg-[#080E1B] hover:bg-slate-800 border border-slate-800 text-slate-300 inline-flex items-center justify-center cursor-pointer transition-colors"
                    >
                      {collapsedCards.subscribers ? (
                        <ChevronDown size={16} strokeWidth={PB_ICON_STROKE} />
                      ) : (
                        <ChevronUp size={16} strokeWidth={PB_ICON_STROKE} />
                      )}
                    </button>
                  </div>
                </div>

                {!collapsedCards.subscribers && (
                  <div className="divide-y divide-slate-800/90">
                    {/* Subscriber Summary Metrics */}
                    <div className="grid grid-cols-2 sm:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-slate-800/90 bg-[#080E1B]">
                      <div className="p-4">
                        <div className="text-[11px] text-slate-400">Active Subscriptions</div>
                        <div className="mt-1 text-xl font-bold font-mono tabular-nums text-white">
                          {subData?.summary.activeSubscriptionsCount ?? 0}
                        </div>
                      </div>
                      <div className="p-4">
                        <div className="text-[11px] text-slate-400">Online Sessions</div>
                        <div className="mt-1 text-xl font-bold font-mono tabular-nums text-emerald-400">
                          {subData?.summary.activeSessionCount ?? 0}
                        </div>
                      </div>
                      <div className="p-4">
                        <div className="text-[11px] text-slate-400">Pending Approvals</div>
                        <div
                          className={`mt-1 text-xl font-bold font-mono tabular-nums ${
                            pendingApprovalCount > 0 ? 'text-orange-400' : 'text-white'
                          }`}
                        >
                          {pendingApprovalCount}
                        </div>
                      </div>
                      <div className="p-4">
                        <div className="text-[11px] text-slate-400">Static Outbound IP</div>
                        <div
                          className={`mt-1 text-sm font-mono font-bold ${
                            ipVerified ? 'text-emerald-400' : 'text-amber-300'
                          }`}
                        >
                          {ipVerified ? 'Verified' : conn?.staticIpVerificationStatus || 'Pending'}
                        </div>
                      </div>
                    </div>

                    {/* Pending Requests Quick List */}
                    <div className="divide-y divide-slate-800/70">
                      {pendingApprovalCount === 0 ? (
                        <div className="px-5 py-4 text-xs text-slate-400 flex items-center gap-2">
                          <CheckCircle2 size={15} className="text-emerald-400" />
                          <span>All subscriber requests are up to date. No pending approvals.</span>
                        </div>
                      ) : (
                        (subData?.subscriptionRequests || [])
                          .filter((r) => r.status === 'PENDING')
                          .slice(0, 4)
                          .map((req) => (
                            <div
                              key={req.id}
                              className="px-5 py-3 flex items-center justify-between gap-3 text-xs hover:bg-[#0F182B]/60 transition-colors"
                            >
                              <div className="min-w-0">
                                <div className="font-mono font-semibold text-white truncate">
                                  {req.mobileNumber}
                                </div>
                                <div className="text-[11px] text-slate-400 truncate">
                                  {req.subscriberName || 'Subscriber'} ·{' '}
                                  {req.selectedPlanName || 'Plan pending'}
                                </div>
                              </div>
                              <button
                                type="button"
                                onClick={() => handleNavigate('approvals')}
                                title={`Review and approve ${req.subscriberName || req.mobileNumber}`}
                                className="min-h-[32px] px-3 py-1 rounded-lg bg-orange-500 hover:bg-orange-400 text-slate-950 font-semibold inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap transition-colors"
                              >
                                <UserCheck size={13} strokeWidth={2} />
                                <span>Review</span>
                              </button>
                            </div>
                          ))
                      )}
                    </div>
                  </div>
                )}
              </section>

              {/* ===========================================================
                  CARD 4: SYSTEM LOGS (Alerts, Audit Trail & Target History)
              =========================================================== */}
              <section className="bg-[#0B1221] border border-slate-800/90 rounded-xl overflow-hidden">
                <div className="px-5 py-4 bg-[#0F182B]/70 border-b border-slate-800/90 flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-3 min-w-0">
                    <IconBadge
                      icon={FileText}
                      tone={unresolvedAlertsList.length > 0 ? 'red' : 'navy'}
                      size="md"
                    />
                    <div className="min-w-0">
                      <h2 className="font-display text-sm sm:text-base font-bold text-white flex items-center gap-2">
                        <span>System Logs</span>
                        <span className="font-mono tabular-nums text-[11px] font-semibold text-slate-400">
                          · {unresolvedAlertsList.length} Alerts · {recentAuditLogs.length} Audit Events
                        </span>
                      </h2>
                      <p className="text-xs text-slate-400 mt-0.5">
                        Broker/risk alerts, admin audit trail, and daily target adjustment history.
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => handleNavigate('notifications')}
                      title="Open full Notifications and Alert Center"
                      className="min-h-[36px] px-3 py-1.5 rounded-lg bg-[#080E1B] hover:bg-slate-800 border border-slate-700 text-slate-200 text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer transition-colors"
                    >
                      <Bell size={13} strokeWidth={PB_ICON_STROKE} />
                      <span>All Alerts</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => toggleDashboardCard('systemLogs')}
                      title={collapsedCards.systemLogs ? 'Expand System Logs' : 'Collapse System Logs'}
                      aria-label={collapsedCards.systemLogs ? 'Expand System Logs' : 'Collapse System Logs'}
                      aria-expanded={!collapsedCards.systemLogs}
                      className="min-h-[36px] w-9 rounded-lg bg-[#080E1B] hover:bg-slate-800 border border-slate-800 text-slate-300 inline-flex items-center justify-center cursor-pointer transition-colors"
                    >
                      {collapsedCards.systemLogs ? (
                        <ChevronDown size={16} strokeWidth={PB_ICON_STROKE} />
                      ) : (
                        <ChevronUp size={16} strokeWidth={PB_ICON_STROKE} />
                      )}
                    </button>
                  </div>
                </div>

                {!collapsedCards.systemLogs && (
                  <div className="divide-y divide-slate-800/90">
                    {/* Unresolved Broker / Risk Alerts */}
                    {unresolvedAlertsList.length > 0 && (
                      <div className="p-4 bg-rose-500/5 space-y-2">
                        <div className="text-[11px] font-semibold uppercase tracking-wider text-rose-300 flex items-center gap-1.5">
                          <ShieldAlert size={13} strokeWidth={PB_ICON_STROKE} />
                          <span>Unresolved Broker &amp; Risk Alerts ({unresolvedAlertsList.length})</span>
                        </div>
                        <div className="space-y-1.5">
                          {unresolvedAlertsList.slice(0, 4).map((alert) => (
                            <div
                              key={alert.id}
                              className="px-3 py-2 rounded-lg bg-[#080E1B] border border-rose-500/30 flex items-start justify-between gap-3 text-xs"
                            >
                              <div className="min-w-0">
                                <span className="font-mono font-semibold text-white">
                                  {alert.symbol}
                                </span>
                                <span className="text-slate-400 ml-2">{alert.message}</span>
                              </div>
                              <span className="font-mono text-[10px] text-rose-300 whitespace-nowrap shrink-0">
                                {alert.severity}
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* Recent Audit Log Table */}
                    <div className="px-5 py-3.5">
                      <div className="flex items-center justify-between gap-2 mb-2.5">
                        <h3 className="text-xs font-semibold text-slate-200 flex items-center gap-1.5">
                          <ShieldCheck size={14} className="text-slate-400" />
                          <span>Recent Admin Audit Events ({recentAuditLogs.length})</span>
                        </h3>
                      </div>
                      {recentAuditLogs.length === 0 ? (
                        <div className="text-xs text-slate-400 py-2">
                          No recent admin audit events recorded yet.
                        </div>
                      ) : (
                        <div className="overflow-x-auto">
                          <table className="w-full text-left border-collapse text-xs">
                            <thead>
                              <tr className="border-b border-slate-800 text-[11px] text-slate-400">
                                <th className="py-2 pr-3 font-semibold">Timestamp</th>
                                <th className="py-2 px-3 font-semibold">Action</th>
                                <th className="py-2 px-3 font-semibold">Target / Entity</th>
                                <th className="py-2 pl-3 font-semibold text-right">Actor</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-800/70">
                              {recentAuditLogs.map((log) => (
                                <tr key={log.id} className="hover:bg-[#0F182B]/70 transition-colors">
                                  <td className="py-2 pr-3 font-mono tabular-nums text-slate-400 whitespace-nowrap">
                                    {new Date(log.createdAt).toLocaleString('en-IN', {
                                      day: '2-digit',
                                      month: 'short',
                                      hour: '2-digit',
                                      minute: '2-digit',
                                    })}
                                  </td>
                                  <td className="py-2 px-3 font-mono font-semibold text-slate-200 whitespace-nowrap">
                                    {log.action}
                                  </td>
                                  <td className="py-2 px-3 text-slate-300 truncate max-w-[240px]">
                                    {log.targetEmail || log.entityType}
                                  </td>
                                  <td className="py-2 pl-3 text-right font-mono text-slate-400 whitespace-nowrap">
                                    {log.actorEmail}
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </div>

                    {/* Target Change History Log */}
                    <div className="px-5 py-3.5">
                      <div className="flex items-center justify-between gap-2 mb-2.5">
                        <h3 className="text-xs font-semibold text-slate-200 flex items-center gap-1.5">
                          <History size={14} className="text-slate-400" />
                          <span>Daily Target Change History ({profitTargetHistory.length})</span>
                        </h3>
                        <span className="text-[11px] text-slate-500">Date · Time · Updated Amount</span>
                      </div>

                      {profitTargetHistory.length === 0 ? (
                        <div className="text-xs text-slate-400 py-2">
                          No target changes recorded yet. Active global target is ₹
                          {activeGlobalProfitTarget.toLocaleString('en-IN')}.
                        </div>
                      ) : (
                        <div className="overflow-x-auto">
                          <table className="w-full text-left border-collapse text-xs">
                            <thead>
                              <tr className="border-b border-slate-800 text-[11px] text-slate-400">
                                <th className="py-2 pr-3 font-semibold">Date</th>
                                <th className="py-2 px-3 font-semibold">Time</th>
                                <th className="py-2 px-3 font-semibold">Account / Scope</th>
                                <th className="py-2 px-3 font-semibold">Previous</th>
                                <th className="py-2 px-3 font-semibold">Updated Amount</th>
                                <th className="py-2 pl-3 font-semibold text-right">Updated By</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-800/70">
                              {profitTargetHistory.slice(0, 6).map((entry) => (
                                <tr key={entry.id} className="hover:bg-[#0F182B]/70 transition-colors">
                                  <td className="py-2 pr-3 font-mono tabular-nums text-slate-300 whitespace-nowrap">
                                    {entry.changeDate}
                                  </td>
                                  <td className="py-2 px-3 font-mono tabular-nums text-slate-400 whitespace-nowrap">
                                    {entry.changeTime}
                                  </td>
                                  <td className="py-2 px-3 font-medium text-white whitespace-nowrap">
                                    {entry.subscriberName ||
                                      (entry.scope === 'GLOBAL'
                                        ? 'All Subscribers (Global)'
                                        : entry.subscriberId)}
                                  </td>
                                  <td className="py-2 px-3 font-mono tabular-nums text-slate-400 whitespace-nowrap">
                                    ₹{entry.previousTargetInr.toLocaleString('en-IN')}
                                  </td>
                                  <td className="py-2 px-3 font-mono font-bold tabular-nums text-orange-400 whitespace-nowrap">
                                    ₹{entry.updatedTargetInr.toLocaleString('en-IN')}
                                  </td>
                                  <td className="py-2 pl-3 text-right text-slate-400 whitespace-nowrap">
                                    <span className="font-semibold text-slate-200">
                                      {entry.changedByRole === 'ADMIN' ? 'Admin' : 'Subscriber'}
                                    </span>{' '}
                                    <span className="text-slate-500">· {entry.changedByIdentifier}</span>
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </section>
            </div>
          )}

          {/* ===============================================================
              2–4. SUBSCRIBERS, APPROVALS & PLANS
          =============================================================== */}
          {(activeSection === 'subscribers' ||
            activeSection === 'approvals' ||
            activeSection === 'plans') && (
            <ErrorBoundary compact sectionTitle="Subscriber Management">
              <Suspense fallback={<AdminSectionFallback />}>
                <AdminSubscribersAndPlansView
                  section={activeSection}
                  data={subData}
                  loading={loadingSub}
                  onDataUpdated={(next) => {
                    setSubData(next);
                    const pending =
                      (next.summary?.pendingRequestsCount || 0) +
                      (next.summary?.pendingApprovalCount || 0);
                    onPendingCountChange?.(pending);
                  }}
                  onNotify={notify}
                  onConfirm={openConfirm}
                  onViewSubscriberTrades={handleViewSubscriberTrades}
                />
              </Suspense>
            </ErrorBoundary>
          )}

          {/* ===============================================================
              5–11. LIVE TRADING, QUALIFIED, HISTORY, API, REPORTS, ALERTS, SETTINGS CONSOLE
          =============================================================== */}
          {(activeSection === 'live-trading' ||
            activeSection === 'qualified' ||
            activeSection === 'trade-history' ||
            activeSection === 'api-status' ||
            activeSection === 'reports' ||
            activeSection === 'notifications' ||
            activeSection === 'settings') && (
            <ErrorBoundary
              compact
              sectionTitle={activeSection === 'settings' ? 'Settings Console' : activeSectionTitle}
            >
              <Suspense fallback={<AdminSectionFallback />}>
                <AdminTradingAndSystemViews
                  section={activeSection}
                  scannerState={scannerState}
                  subData={subData}
                  foOverview={foOverview}
                  initialTradeSubscriberFilter={tradeSubFilter}
                  onClearInitialTradeSubscriberFilter={() => setTradeSubFilter(null)}
                  onRefreshAll={refreshAll}
                  onFoOverviewUpdated={(next) => setFoOverview(next)}
                  onSubDataUpdated={(next) => setSubData(next)}
                  onNotify={notify}
                  onConfirm={openConfirm}
                  soundEnabled={soundEnabled}
                  onToggleSound={onToggleSound}
                  vibrationEnabled={vibrationEnabled}
                  setVibrationEnabled={setVibrationEnabled}
                  notificationsEnabled={notificationsEnabled}
                  setNotificationsEnabled={setNotificationsEnabled}
                  sessionMode={scannerState?.mode || 'LIVE'}
                  onSetSessionMode={onSetSessionMode}
                />
              </Suspense>
            </ErrorBoundary>
          )}
          {activeSection === 'autonomous-trading' && (
            <ErrorBoundary compact sectionTitle="24/7 Auto Trading">
              <Suspense fallback={<AdminSectionFallback />}>
                <AdminAutonomousTradingPanel onNotify={notify} onConfirm={openConfirm} />
              </Suspense>
            </ErrorBoundary>
          )}
          {activeSection === 'precision-engine' && (
            <ErrorBoundary compact sectionTitle="Precision Rules Engine">
              <Suspense fallback={<AdminSectionFallback />}>
                <PrecisionTradingPanel
                  isAdmin
                  onNotify={notify}
                  onOpenMasterControl={() => handleNavigate('settings')}
                />
              </Suspense>
            </ErrorBoundary>
          )}
          {activeSection === 'directional-momentum' && (
            <ErrorBoundary compact sectionTitle="Directional Momentum">
              <Suspense fallback={<AdminSectionFallback />}>
                <DirectionalMomentumPanel isAdmin onNotify={notify} />
              </Suspense>
            </ErrorBoundary>
          )}
          {activeSection === 'high-volume-options' && (
            <ErrorBoundary compact sectionTitle="High Vol Options">
              <Suspense fallback={<AdminSectionFallback />}>
                <HighVolumeOptionsPanel isAdmin onNotify={notify} />
              </Suspense>
            </ErrorBoundary>
          )}
          {activeSection === 'sensex-options' && (
            <ErrorBoundary compact sectionTitle="SENSEX Options">
              <Suspense fallback={<AdminSectionFallback />}>
                <AdminSensexControlsPanel onNotify={notify} />
              </Suspense>
            </ErrorBoundary>
          )}
          {activeSection === 'static-ip' && (
            <ErrorBoundary compact sectionTitle="Static Outbound IP">
              <Suspense fallback={<AdminSectionFallback />}>
                <AdminStaticIpManagementPanel onNotify={notify} />
              </Suspense>
            </ErrorBoundary>
          )}
        </main>
      </div>

      {/* Modern Mobile Bottom Navigation for Admin (< lg viewports) */}
      <nav
        aria-label="Admin Mobile Navigation"
        className="lg:hidden fixed bottom-0 inset-x-0 z-30 bg-[#080E1C]/95 backdrop-blur-md border-t border-slate-800/90 pb-[env(safe-area-inset-bottom,0px)]"
      >
        <div className="grid grid-cols-5 h-16 max-w-lg mx-auto px-1">
          {MOBILE_ADMIN_TABS.map((tab) => {
            const Icon = tab.icon;
            const isActive = activeSection === tab.key;
            const badge = tab.key === 'approvals' && pendingApprovalCount > 0 ? pendingApprovalCount : null;
            return (
              <button
                key={tab.key}
                type="button"
                onClick={() => handleNavigate(tab.key)}
                aria-current={isActive ? 'page' : undefined}
                className={`relative flex flex-col items-center justify-center gap-1 min-h-[44px] cursor-pointer select-none transition-colors pb-icon-press ${
                  isActive ? 'text-orange-400' : 'text-slate-400 active:text-white'
                }`}
              >
                <span
                  className={`relative flex items-center justify-center w-10 h-7 rounded-xl border transition-colors ${
                    isActive
                      ? 'bg-orange-500/15 border-orange-500/35 text-orange-400 pb-nav-pop'
                      : 'bg-transparent border-transparent text-slate-400'
                  }`}
                >
                  <Icon size={17} strokeWidth={PB_ICON_STROKE} />
                  {badge !== null && (
                    <span className="absolute -top-1 -right-1 min-w-[16px] h-4 px-1 rounded-md bg-orange-500 text-slate-950 font-mono text-[9px] font-bold flex items-center justify-center leading-none tabular-nums">
                      {badge > 99 ? '99+' : badge}
                    </span>
                  )}
                </span>
                <span
                  className={`text-[10px] leading-none truncate max-w-[64px] ${
                    isActive ? 'font-semibold text-orange-300' : 'font-medium text-slate-400'
                  }`}
                >
                  {tab.label}
                </span>
              </button>
            );
          })}
        </div>
      </nav>

      {/* Unified Settings Console Modal */}
      {masterControlOpen && (
        <ErrorBoundary compact sectionTitle="Settings Console">
          <Suspense fallback={null}>
            <MasterTradingControlPanel
              isModal
              onClose={() => setMasterControlOpen(false)}
              sessionMode={scannerState?.mode || 'LIVE'}
              onSetSessionMode={onSetSessionMode}
              soundEnabled={soundEnabled}
              onToggleSound={onToggleSound}
              vibrationEnabled={vibrationEnabled}
              setVibrationEnabled={setVibrationEnabled}
              notificationsEnabled={notificationsEnabled}
              setNotificationsEnabled={setNotificationsEnabled}
              onNotify={notify}
              onConfirm={openConfirm}
              onSaved={() => {
                refreshAll(true);
              }}
            />
          </Suspense>
        </ErrorBoundary>
      )}

      {/* Confirmation Dialog for all Sensitive Actions */}
      <AdminConfirmDialog
        dialog={confirmDialog}
        busy={confirmBusy}
        onClose={() => {
          if (!confirmBusy) setConfirmDialog(null);
        }}
      />
    </div>
  );
};
